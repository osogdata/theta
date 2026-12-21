import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthUser } from "../../auth/session.ts";
import { hashToken } from "../../auth/tokens.ts";
import {
  authRepo,
  organisationsRepo,
  organisationVouchesRepo,
  sessionsRepo,
  twoStepRepo,
  userFeaturesRepo,
  usersRepo,
  type DataContext,
} from "../../data/index.ts";
import type { OrganisationRow } from "../../data/organisations.ts";
import { AUTHENTICATED, defineRoute, groupExists, STAFF } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { Problem } from "../../http/problems.ts";
import { avatarObject } from "../../http/serialize.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { currentLocale, t, withLocale } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import messages from "../../messages/organisations.ts";
import { isUniqueViolation } from "../../lib/pg-errors.ts";
import { requireMitidConfig } from "../../modules/auth/env.ts";
import { groupLinkSignupUrl } from "../../modules/auth/links.ts";
import { mintEmailToken } from "../../modules/auth/tokens.ts";
import { canAdminister } from "../../modules/groups/access.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { buildActivationEmail, sendEmailInTx } from "../../modules/mail/index.ts";
import { openClaim, sealClaim, verifyErhvervToken } from "../../modules/organisations/erhverv.ts";
import { requireFreshTwoStep } from "../../modules/two-step/service.ts";
import {
  AdminCreateOrganisationBodySchema,
  AdminUpdateOrganisationBodySchema,
  CreateOrganisationBodySchema,
  CreateOrganisationGroupInviteBodySchema,
  ErhvervLoginBodySchema,
  ErhvervLoginSchema,
  InviteIdParams,
  OrganisationClaimBodySchema,
  OrganisationGroupInviteSchema,
  OrganisationIdParams,
  OrganisationSearchQuery,
  OwnedOrganisationSchema,
  OwnerOfferBodySchema,
} from "../../schemas/organisations.ts";
import { UserSummarySchema } from "../../schemas/user.ts";
import type { UserSummary } from "../../schemas/user.ts";

/**
 * ============================================================================
 * ORGANISATIONSKONTI v1 (drizzle/0216)
 * ============================================================================
 *
 * An organisation's account is a `users` row that signs in with its own
 * address, password and (required) two-step; a verified PERSON stands behind
 * it as its owner. Four audiences, four sets of routes:
 *
 *   the owner      MitID Erhverv login → create; see what they own; reset the
 *                  account's two-step; hand it over; a signatory takes over
 *   the account    the groups that asked it in, accept or decline
 *   a group admin  ask an organisation in
 *   staff          make one by hand (no CVR), close one, allow a shared CVR
 *
 * Creating one is open to the people staff granted `organisations` on /admin
 * (the rollout: a handful of organisations first).
 */

const ACTIVATION_TTL_MS = 48 * 60 * 60 * 1000;
const RefParams = z.object({ ref: z.string().min(1).meta({ description: "Group id or slug" }) });
const GroupInviteParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
  id: InviteIdParams.shape.id,
});

/** The account's summary, marked as an organisation; drawn from the row when the reader has none. */
function accountSummary(people: Map<number, UserSummary>, userId: number, name: string | null): UserSummary {
  const label = name ?? "";
  const found = people.get(userId) ?? {
    id: userId,
    name: label,
    avatar: avatarObject({ name: label, avatarUploadId: null }),
    isBot: false,
    nameVerified: false,
  };
  return { ...found, isOrganisation: true };
}

function requireUser(request: FastifyRequest): AuthUser {
  const user = request.optionalUser();
  if (!user) throw new Problem("unauthenticated");
  return user;
}

/** A verified PERSON (MitID or Theta), not an organisation and not a bot. */
function requireVerifiedPerson(request: FastifyRequest): AuthUser {
  const user = requireUser(request);
  if (user.isOrganisation) throw new Problem("forbidden", { message: t(messages).personOnly });
  const method = request.authVerification;
  if (method !== "mitid" && method !== "theta") {
    throw new Problem("forbidden", { message: t(messages).verifiedPersonOnly });
  }
  return user;
}

function requireOrganisationSession(request: FastifyRequest): AuthUser {
  const user = requireUser(request);
  if (!user.isOrganisation) throw new Problem("forbidden");
  return user;
}

async function requireGrant(ctx: DataContext, userId: number): Promise<void> {
  if (!(await userFeaturesRepo.isGranted(ctx, userId, "organisations"))) {
    throw new Problem("forbidden", { message: t(messages).notGranted });
  }
}

/** Is this person a verified person (the owner rule), read for somebody else. */
async function isVerifiedPerson(ctx: DataContext, userId: number): Promise<boolean> {
  const method = await usersRepo.verificationMethodOf(ctx, userId);
  return method === "mitid" || method === "theta";
}

async function serializeOwned(ctx: DataContext, rows: OrganisationRow[]) {
  const ids = rows.flatMap((r) => [r.userId, r.ownerId, r.pendingOwnerId]).filter((id): id is number => id != null);
  const people = await usersRepo.userSummariesByIds(ctx, ids);
  const summary = (id: number | null): UserSummary | null => (id == null ? null : (people.get(id) ?? null));
  const hasPassword = new Map(
    await Promise.all(rows.map(async (r) => [r.userId, await authRepo.hasPassword(ctx, r.userId)] as const)),
  );
  const vouching = await organisationVouchesRepo.withVouchers(ctx, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    account: accountSummary(people, r.userId, r.name),
    email: r.email,
    officialName: r.officialName,
    cvr: r.cvr,
    verifiedBy: r.method === "mitid_erhverv" ? ("mitidErhverv" as const) : ("theta" as const),
    erhvervRole: r.erhvervRole,
    owner: summary(r.ownerId),
    pendingOwner: summary(r.pendingOwnerId),
    activated: r.active && hasPassword.get(r.userId) === true,
    hasTwoStep: r.hasTwoStep,
    verified: r.verified,
    sharedCvrAllowed: r.sharedCvrAllowed,
    cvrFlaggedAt: r.cvrFlaggedAt?.toISOString() ?? null,
    closedAt: r.closedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    vouching: vouching.has(r.id),
  }));
}

/** The activation mail to the organisation's own address: whoever reads it there chooses the password. */
async function mailActivation(ctx: DataContext, request: FastifyRequest, userId: number, email: string): Promise<void> {
  const token = mintEmailToken();
  await authRepo.createEmailToken(ctx, {
    userId,
    email,
    tokenHash: hashToken(token),
    scope: "signup",
    expiresAt: new Date(Date.now() + ACTIVATION_TTL_MS),
  });
  await sendEmailInTx(
    ctx,
    withLocale(currentLocale(), () => buildActivationEmail({ to: email, url: groupLinkSignupUrl(token) })),
    request.log,
  );
}

/** The owner's own organisation, open, or 404 (also to somebody who is not its owner). */
async function ownedOrganisation(ctx: DataContext, id: number, ownerId: number): Promise<OrganisationRow> {
  const row = await organisationsRepo.findById(ctx, id);
  if (!row || row.closedAt || row.ownerId !== ownerId) throw new Problem("notFound");
  return row;
}

async function serializeInvites(ctx: DataContext, rows: organisationsRepo.GroupInviteRow[]) {
  const people = await usersRepo.userSummariesByIds(
    ctx,
    rows.flatMap((r) => [r.organisationUserId, r.invitedById]).filter((id): id is number => id != null),
  );
  return rows.flatMap((r) => {
    const organisation = people.get(r.organisationUserId);
    if (!organisation) return [];
    return [
      {
        id: r.id,
        group: groupSummary({ id: r.groupId, name: r.groupName }),
        organisation: { ...organisation, isOrganisation: true },
        invitedBy: r.invitedById == null ? null : (people.get(r.invitedById) ?? null),
        createdAt: r.createdAt.toISOString(),
      },
    ];
  });
}

export async function organisationRoutes(app: FastifyInstance): Promise<void> {
  /* ----------------------------------------------------------- the owner */

  defineRoute(app, {
    method: "POST",
    url: "/organisations/erhverv",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Bekræft en organisation med MitID Erhverv.",
    description:
      "The id token of a MitID Erhverv login (`acr_values=" +
      "urn:grn:authn:dk:mitid:business`), verified as a private MitID token is " +
      "(src/modules/organisations/erhverv.ts). A private login is " +
      "`422 validationFailed`. Nothing is stored: the answer carries the CVR, " +
      "the registered name, the role (`employee` or `signatory`) and a sealed " +
      "`claim` that `POST /organisations` or `POST /organisations/{id}/takeover` " +
      "redeems within 30 minutes, for this caller only. `existing` is the open " +
      "organisation already on the CVR. A verified person granted `organisations` only.",
    schema: { body: ErhvervLoginBodySchema },
    response: { data: ErhvervLoginSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const cfg = requireMitidConfig(request.id);
      await request.data((ctx) => requireGrant(ctx, user.id));
      const facts = await verifyErhvervToken(request, cfg, request.body.idToken);
      const existing = await request.data(async (ctx) => {
        const rows = await organisationsRepo.findLiveByCvr(ctx, facts.cvr);
        const row = rows[0];
        if (!row) return null;
        const people = await usersRepo.userSummariesByIds(ctx, [row.userId]);
        return {
          id: row.id,
          account: accountSummary(people, row.userId, row.name),
          ownerActive: row.ownerActive,
          canTakeOver: facts.role === "signatory" && row.ownerId !== user.id,
        };
      });
      return ok({
        claim: sealClaim(cfg.cprHmacSecret, { personId: user.id, ...facts }),
        cvr: facts.cvr,
        officialName: facts.officialName,
        role: facts.role,
        existing,
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Opret en organisationskonto.",
    description:
      "Redeems a MitID Erhverv `claim` (this caller's, not expired, else " +
      "`422 validationFailed`): makes the account, inactive and with no " +
      "password, with the caller as its owner, and mails an activation link " +
      "to `email`, where the organisation chooses its password. `409 conflict` " +
      "when an open organisation already has the CVR, or the address is taken.",
    schema: { body: CreateOrganisationBodySchema },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const cfg = requireMitidConfig(request.id);
      const claim = openClaim(cfg.cprHmacSecret, request.body.claim);
      if (!claim || claim.personId !== user.id) {
        throw new Problem("validationFailed", { message: t(messages).claimExpired });
      }
      const { name, email } = request.body;
      const created = await request.data(async (ctx) => {
        await requireGrant(ctx, user.id);
        const holder = await authRepo.findUserByEmail(ctx, email);
        if (holder) {
          // The owner's own address is the usual slip: say which, and what to do instead.
          throw new Problem("conflict", {
            message: holder.id === user.id ? t(messages).ownEmail : t(authMessages).emailTaken,
          });
        }
        let ids: { id: number; userId: number };
        try {
          ids = await organisationsRepo.insertOrganisation(ctx, {
            name,
            email,
            officialName: claim.officialName,
            cvr: claim.cvr,
            method: "mitid_erhverv",
            erhvervRole: claim.role,
            erhvervSubjectHash: claim.subjectHash,
            ownerId: user.id,
            verifiedById: user.id,
          });
        } catch (error) {
          if (error instanceof organisationsRepo.CvrTakenError) {
            throw new Problem("conflict", { message: t(messages).cvrTaken });
          }
          throw error;
        }
        await authRepo.ensureProfile(ctx, ids.userId);
        await mailActivation(ctx, request, ids.userId, email);
        const row = await organisationsRepo.findById(ctx, ids.id);
        return (await serializeOwned(ctx, [row!]))[0]!;
      });
      return ok(created);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/takeover",
    visibility: AUTHENTICATED,
    summary: "Overtag en organisationskonto som tegningsberettiget.",
    description:
      "A company signatory's MitID Erhverv `claim` for the organisation's CVR " +
      "makes the caller its owner at once, whoever owned it: the recovery when " +
      "an owner has left. An employee's claim, another CVR's or an expired one " +
      "is refused.",
    schema: { params: OrganisationIdParams, body: OrganisationClaimBodySchema },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const cfg = requireMitidConfig(request.id);
      const claim = openClaim(cfg.cprHmacSecret, request.body.claim);
      if (!claim || claim.personId !== user.id) {
        throw new Problem("validationFailed", { message: t(messages).claimExpired });
      }
      if (claim.role !== "signatory") throw new Problem("forbidden", { message: t(messages).signatoryOnly });
      const answer = await request.data(async (ctx) => {
        const row = await organisationsRepo.findById(ctx, request.params.id);
        if (!row || row.closedAt || row.cvr !== claim.cvr) throw new Problem("notFound");
        await organisationsRepo.setOwner(ctx, row.id, user.id, {
          erhvervRole: "signatory",
          erhvervSubjectHash: claim.subjectHash,
          officialName: claim.officialName,
        });
        await twoStepRepo.insertSecurityEvent(ctx, {
          userId: row.userId,
          actorId: user.id,
          sessionId: request.authSession?.id ?? null,
          kind: "organisation_owner_changed",
          detail: { from: row.ownerId, to: user.id, how: "signatory" },
        });
        return (await serializeOwned(ctx, [(await organisationsRepo.findById(ctx, row.id))!]))[0]!;
      });
      return ok(answer);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/organisations",
    visibility: AUTHENTICATED,
    summary: "De organisationer, du står bag.",
    description:
      "The open organisations the caller owns, and those offered to them " +
      "(`pendingOwner` is the caller). Also `canCreate`: whether the caller may " +
      "make one (a verified person granted `organisations`).",
    response: {
      data: z.object({ organisations: z.array(OwnedOrganisationSchema), canCreate: z.boolean() }),
    },
    handler: async (request) => {
      const user = requireUser(request);
      if (user.isOrganisation) return ok({ organisations: [], canCreate: false });
      const verified = request.authVerification === "mitid" || request.authVerification === "theta";
      return ok(
        await request.data(async (ctx) => ({
          organisations: await serializeOwned(ctx, await organisationsRepo.listForOwner(ctx, user.id)),
          canCreate: verified && (await userFeaturesRepo.isGranted(ctx, user.id, "organisations")),
        })),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/activation-mail",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Send aktiveringsmailen til organisationen igen.",
    description: "The owner only, while the account has no password yet. `409 conflict` once it is activated.",
    schema: { params: OrganisationIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      await request.data(async (ctx) => {
        const row = await ownedOrganisation(ctx, request.params.id, user.id);
        if (row.active && (await authRepo.hasPassword(ctx, row.userId))) {
          throw new Problem("conflict", { message: t(messages).alreadyActivated });
        }
        await mailActivation(ctx, request, row.userId, row.email);
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/two-step-reset",
    visibility: AUTHENTICATED,
    summary: "Nulstil organisationskontoens totrinsbekræftelse.",
    description:
      "The owner only, after a fresh second factor of their own (`403 " +
      "twoStepStepUpRequired`) when they have two-step. Every factor and " +
      "recovery code of the organisation's account goes and it is signed out " +
      "everywhere; it is read-only until it sets two-step up again. A lost " +
      "password is the ordinary \"Glemt adgangskode\" to the organisation's address.",
    schema: { params: OrganisationIdParams },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      requireFreshTwoStep(request);
      const answer = await request.data(async (ctx) => {
        const row = await ownedOrganisation(ctx, request.params.id, user.id);
        const removed = await organisationsRepo.resetTwoStepAsOwner(ctx, row.userId);
        await sessionsRepo.revokeAllSessions(ctx, row.userId);
        await twoStepRepo.insertSecurityEvent(ctx, {
          userId: row.userId,
          actorId: user.id,
          sessionId: request.authSession?.id ?? null,
          kind: "two_step_reset_by_owner",
          detail: { factors: removed },
        });
        return (await serializeOwned(ctx, [(await organisationsRepo.findById(ctx, row.id))!]))[0]!;
      });
      return ok(answer);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/organisations/:id/owner-offer",
    visibility: AUTHENTICATED,
    summary: "Tilbyd en anden at overtage organisationen.",
    description:
      "The owner offers the organisation to another verified person, who " +
      "accepts with `POST /organisations/{id}/owner-offer/accept`. A new offer " +
      "replaces the old one.",
    schema: { params: OrganisationIdParams, body: OwnerOfferBodySchema },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const target = request.body.userId;
      const answer = await request.data(async (ctx) => {
        const row = await ownedOrganisation(ctx, request.params.id, user.id);
        if (target === user.id || !(await isVerifiedPerson(ctx, target)) || (await organisationsRepo.isOrganisationAccount(ctx, target))) {
          throw new Problem("validationFailed", { message: t(messages).ownerMustBeVerified });
        }
        if (!(await organisationsRepo.setPendingOwner(ctx, row.id, target, user.id))) throw new Problem("notFound");
        return (await serializeOwned(ctx, [(await organisationsRepo.findById(ctx, row.id))!]))[0]!;
      });
      return ok(answer);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/organisations/:id/owner-offer",
    visibility: AUTHENTICATED,
    summary: "Træk et tilbud om at overtage organisationen tilbage.",
    description: "The owner withdraws the offer, or the offered person declines it. Idempotent.",
    schema: { params: OrganisationIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      await request.data(async (ctx) => {
        const row = await organisationsRepo.findById(ctx, request.params.id);
        if (!row || (row.ownerId !== user.id && row.pendingOwnerId !== user.id)) throw new Problem("notFound");
        await organisationsRepo.setPendingOwner(ctx, row.id, null, row.ownerId === user.id ? user.id : undefined);
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/owner-offer/accept",
    visibility: AUTHENTICATED,
    summary: "Overtag organisationen.",
    description: "The offered person, verified, becomes the owner. `404` when there is no offer to them.",
    schema: { params: OrganisationIdParams },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const answer = await request.data(async (ctx) => {
        const before = await organisationsRepo.findById(ctx, request.params.id);
        if (!before || !(await organisationsRepo.acceptOwnership(ctx, request.params.id, user.id))) {
          throw new Problem("notFound");
        }
        await twoStepRepo.insertSecurityEvent(ctx, {
          userId: before.userId,
          actorId: user.id,
          sessionId: request.authSession?.id ?? null,
          kind: "organisation_owner_changed",
          detail: { from: before.ownerId, to: user.id, how: "handover" },
        });
        return (await serializeOwned(ctx, [(await organisationsRepo.findById(ctx, before.id))!]))[0]!;
      });
      return ok(answer);
    },
  });

  /* ---------------------------------------------------------- the account */

  defineRoute(app, {
    method: "GET",
    url: "/me/organisation-invites",
    visibility: AUTHENTICATED,
    summary: "Grupper, der har bedt organisationen om at være administrator.",
    description: "The organisation's own session only; anybody else gets an empty list.",
    response: { data: z.array(OrganisationGroupInviteSchema) },
    handler: async (request) => {
      const user = requireUser(request);
      if (!user.isOrganisation) return ok([]);
      return ok(
        await request.data(async (ctx) =>
          serializeInvites(ctx, await organisationsRepo.listGroupInvitesForOrganisation(ctx, user.id)),
        ),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/organisation-invites/:id/accept",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Bliv administrator i gruppen som organisation.",
    description:
      "The organisation's own session: the invitation is spent and the " +
      "organisation becomes an active admin of the group, and the group shows " +
      "\"Drevet af\" it. A members-only sub-group needs the organisation in its " +
      "parent first (`403 parentMembershipRequired`).",
    schema: { params: InviteIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireOrganisationSession(request);
      /**
       * ONE TRANSACTION, AS THE ORGANISATION ITSELF. The invitation, spent by
       * its addressee, is the authority; the membership row is the
       * organisation's own, which the memberships policies let it write and
       * read back (`user_id = app_current_user_id()`). Run with no viewer, as
       * this once was, the upsert's RETURNING needed `app_can_see_memberships`,
       * which a private group refuses to nobody: every accept into a private
       * group failed with 403, after the invitation was already spent. Now a
       * refusal rolls the spend back too.
       */
      await request.data(async (ctx) => {
        const invite = await organisationsRepo.takeGroupInvite(ctx, request.params.id, { organisationUserId: user.id });
        if (!invite) throw new Problem("notFound");
        // A ban holds: an invitation from before it does not lift it.
        if (!(await organisationsRepo.makeGroupAdmin(ctx, invite.groupId, user.id))) throw new Problem("forbidden");
      });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/organisation-invites/:id",
    visibility: AUTHENTICATED,
    summary: "Afvis en invitation til at være administrator.",
    description: "The organisation's own session. Idempotent.",
    schema: { params: InviteIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireOrganisationSession(request);
      await request.data((ctx) => organisationsRepo.takeGroupInvite(ctx, request.params.id, { organisationUserId: user.id }));
    },
  });

  /* ------------------------------------------------------- a group admin */

  defineRoute(app, {
    method: "GET",
    url: "/organisations",
    visibility: AUTHENTICATED,
    summary: "Find en verificeret organisation.",
    description: "Verified organisations whose name contains `q`, at most 20, for a group admin's invitation.",
    schema: { querystring: OrganisationSearchQuery },
    response: { data: z.array(UserSummarySchema) },
    handler: async (request) => {
      requireUser(request);
      return ok(
        await request.data(async (ctx) => {
          const ids = await usersRepo.searchVerifiedOrganisationIds(ctx, request.query.q, 20);
          const people = await usersRepo.userSummariesByIds(ctx, ids);
          return ids.flatMap((id) => {
            const s = people.get(id);
            return s ? [{ ...s, isOrganisation: true }] : [];
          });
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/organisation-invites",
    visibility: groupExists,
    summary: "Gruppens åbne invitationer til organisationer.",
    description: "Group admins only.",
    schema: { params: RefParams },
    response: { data: z.array(OrganisationGroupInviteSchema) },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      if (!canAdminister(access)) throw new Problem("forbidden");
      return ok(
        await request.data(async (ctx) =>
          serializeInvites(ctx, await organisationsRepo.listGroupInvitesForGroup(ctx, access.groupId)),
        ),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/organisation-invites",
    visibility: groupExists,
    status: 201,
    summary: "Bed en organisation om at være administrator i gruppen.",
    description:
      "Group admins only. The organisation must be verified (`422 " +
      "validationFailed` otherwise); it accepts while signed in as itself. " +
      "Idempotent per organisation.",
    schema: { params: RefParams, body: CreateOrganisationGroupInviteBodySchema },
    response: { data: OrganisationGroupInviteSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const { access } = requireGroupScope(request);
      if (!canAdminister(access)) throw new Problem("forbidden");
      const orgUserId = request.body.organisationUserId;
      return ok(
        await request.data(async (ctx) => {
          const org = await organisationsRepo.findByUserId(ctx, orgUserId);
          if (!org || org.closedAt || !org.verified) {
            throw new Problem("validationFailed", { message: t(messages).notAnOrganisation });
          }
          // Already its admin: nothing to ask. Banned: an invitation must not undo the ban.
          const status = await organisationsRepo.groupStatusOf(ctx, access.groupId, orgUserId);
          if (status === "admin" || status === "banned") throw new Problem("conflict");
          const row = await organisationsRepo.insertGroupInvite(ctx, {
            groupId: access.groupId,
            organisationUserId: orgUserId,
            invitedById: user.id,
          });
          return (await serializeInvites(ctx, [row]))[0]!;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/groups/:ref/organisation-invites/:id",
    visibility: groupExists,
    summary: "Træk en invitation til en organisation tilbage.",
    description: "Group admins only. Idempotent.",
    schema: { params: GroupInviteParams },
    response: { noContent: true },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      if (!canAdminister(access)) throw new Problem("forbidden");
      await request.data((ctx) => organisationsRepo.takeGroupInvite(ctx, request.params.id, { groupId: access.groupId }));
    },
  });

  /* ---------------------------------------------------------------- staff */

  defineRoute(app, {
    method: "GET",
    url: "/admin/organisations",
    visibility: STAFF,
    tier: "internal",
    summary: "Alle organisationskonti.",
    description: "Site admins only. Newest first, closed ones included, at most 500.",
    response: { data: z.array(OwnedOrganisationSchema) },
    handler: async (request) => {
      requireSiteAdmin(request);
      return ok(await request.data(async (ctx) => serializeOwned(ctx, await organisationsRepo.listAll(ctx, 500))));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/organisations",
    visibility: STAFF,
    tier: "internal",
    status: 201,
    summary: "Opret en organisationskonto i hånden.",
    description:
      "Site admins only, after a meeting: an organisation with no CVR (a " +
      "forening's vedtægter and referat), or one staff vouch for otherwise. " +
      "`ownerId` must be a verified person. Mails the activation link as " +
      "`POST /organisations` does.",
    schema: { body: AdminCreateOrganisationBodySchema },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const staff = requireUser(request);
      const body = request.body;
      return ok(
        await request.data(async (ctx) => {
          if (!(await isVerifiedPerson(ctx, body.ownerId)) || (await organisationsRepo.isOrganisationAccount(ctx, body.ownerId))) {
            throw new Problem("validationFailed", { message: t(messages).ownerMustBeVerified });
          }
          if (await authRepo.findUserByEmail(ctx, body.email)) {
            throw new Problem("conflict", { message: t(authMessages).emailTaken });
          }
          let ids: { id: number; userId: number };
          try {
            ids = await organisationsRepo.insertOrganisation(ctx, {
              name: body.name,
              email: body.email,
              officialName: body.officialName,
              cvr: body.cvr,
              method: "theta",
              erhvervRole: null,
              erhvervSubjectHash: null,
              ownerId: body.ownerId,
              verifiedById: staff.id,
              sharedCvrAllowed: body.sharedCvrAllowed ?? false,
            });
          } catch (error) {
            if (error instanceof organisationsRepo.CvrTakenError) {
              throw new Problem("conflict", { message: t(messages).cvrTaken });
            }
            throw error;
          }
          await authRepo.ensureProfile(ctx, ids.userId);
          await mailActivation(ctx, request, ids.userId, body.email);
          return (await serializeOwned(ctx, [(await organisationsRepo.findById(ctx, ids.id))!]))[0]!;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/admin/organisations/:id",
    visibility: STAFF,
    tier: "internal",
    summary: "Ret en organisationskonto.",
    description:
      "Site admins only: allow a second organisation on the CVR, close or " +
      "reopen it, or give it a new owner (a verified person).",
    schema: { params: OrganisationIdParams, body: AdminUpdateOrganisationBodySchema },
    response: { data: OwnedOrganisationSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const staff = requireUser(request);
      const body = request.body;
      return ok(
        await request.data(async (ctx) => {
          const row = await organisationsRepo.findById(ctx, request.params.id);
          if (!row) throw new Problem("notFound");
          if (body.ownerId !== undefined) {
            if (!(await isVerifiedPerson(ctx, body.ownerId)) || (await organisationsRepo.isOrganisationAccount(ctx, body.ownerId))) {
              throw new Problem("validationFailed", { message: t(messages).ownerMustBeVerified });
            }
            await organisationsRepo.setOwner(ctx, row.id, body.ownerId);
            await twoStepRepo.insertSecurityEvent(ctx, {
              userId: row.userId,
              actorId: staff.id,
              sessionId: request.authSession?.id ?? null,
              kind: "organisation_owner_changed",
              detail: { from: row.ownerId, to: body.ownerId, how: "staff" },
            });
          }
          try {
            await organisationsRepo.updateByStaff(ctx, row.id, {
              ...(body.sharedCvrAllowed === undefined ? {} : { sharedCvrAllowed: body.sharedCvrAllowed }),
              ...(body.closed === undefined ? {} : { closed: body.closed }),
            });
            // Its vouches count only while it is open (drizzle/0217).
            if (body.closed !== undefined) await organisationVouchesRepo.forgetVouchedSessions(ctx, row.id);
          } catch (error) {
            if (isUniqueViolation(error, "organisations_live_cvr_key")) {
              throw new Problem("conflict", { message: t(messages).cvrTaken });
            }
            throw error;
          }
          return (await serializeOwned(ctx, [(await organisationsRepo.findById(ctx, row.id))!]))[0]!;
        }),
      );
    },
  });
}
