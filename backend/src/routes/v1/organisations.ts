import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthUser } from "../../auth/session.ts";
import { hashToken, mintToken } from "../../auth/tokens.ts";
import {
  ANONYMOUS,
  authRepo,
  organisationsRepo,
  organisationVouchesRepo,
  sessionsRepo,
  twoStepRepo,
  userFeaturesRepo,
  usersRepo,
  withData,
  type DataContext,
} from "../../data/index.ts";
import type { OrganisationRow } from "../../data/organisations.ts";
import { AUTHENTICATED, defineRoute, groupExists, PUBLIC, STAFF } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { Problem } from "../../http/problems.ts";
import { avatarObject } from "../../http/serialize.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { currentLocale, t, withLocale } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import messages from "../../messages/organisations.ts";
import { isUniqueViolation } from "../../lib/pg-errors.ts";
import { mitidConfig, requireMitidConfig } from "../../modules/auth/env.ts";
import { groupLinkSignupUrl } from "../../modules/auth/links.ts";
import { mintEmailToken } from "../../modules/auth/tokens.ts";
import { canAdminister } from "../../modules/groups/access.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { buildActivationEmail, sendEmailInTx } from "../../modules/mail/index.ts";
import { appUrl } from "../../modules/mail/templates.ts";
import { openClaim, REQUEST_HOLDER, sealClaim, verifyErhvervToken, type ErhvervClaim } from "../../modules/organisations/erhverv.ts";
import { requireFreshTwoStep } from "../../modules/two-step/service.ts";
import {
  AdminCreateOrganisationBodySchema,
  AdminUpdateOrganisationBodySchema,
  CreateOrganisationBodySchema,
  CreateOrganisationGroupInviteBodySchema,
  ErhvervLoginBodySchema,
  ErhvervLoginSchema,
  ErhvervRequestConfirmBodySchema,
  ErhvervRequestIdParams,
  ErhvervRequestLoginSchema,
  ErhvervRequestSchema,
  ErhvervRequestTokenParams,
  InviteIdParams,
  OrganisationClaimBodySchema,
  OrganisationGroupInviteSchema,
  OrganisationIdParams,
  OrganisationSearchQuery,
  OwnedOrganisationSchema,
  OwnerOfferBodySchema,
  PublicErhvervRequestSchema,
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
 *                  account's two-step; hand it over; a signatory takes over.
 *                  Or a link for somebody else's MitID Erhverv (drizzle/0220):
 *                  whoever holds it opens the link, logs in and gives the
 *                  owner access, and the owner goes on as after their own
 *   the account    the groups that asked it in, accept or decline
 *   a group admin  ask an organisation in
 *   staff          make one by hand (no CVR), close one, allow a shared CVR
 *
 * Creating one is open to the people staff granted `organisations` on /admin
 * (the rollout: a handful of organisations first).
 */

const ACTIVATION_TTL_MS = 48 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a request's link waits for somebody with MitID Erhverv. */
const REQUEST_TTL_MS = 7 * DAY_MS;
/** How long the would-be owner has, once the access is given. */
const CONFIRMED_TTL_MS = 14 * DAY_MS;
/** Open requests one person may have at a time. */
const OPEN_REQUESTS_CAP = 5;

/** The request's page on the web. Not under a path the shipped app claims (lib/appLinks.ts). */
export function erhvervRequestUrl(token: string): string {
  return appUrl(`/organisationsbekraeftelse/${token}`);
}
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

/** The open organisation already on the CVR, as `ErhvervLogin.existing` says it, for this would-be owner. */
async function existingOnCvr(ctx: DataContext, cvr: string, role: ErhvervClaim["role"], personId: number) {
  const row = (await organisationsRepo.findLiveByCvr(ctx, cvr))[0];
  if (!row) return null;
  const people = await usersRepo.userSummariesByIds(ctx, [row.userId]);
  return {
    id: row.id,
    account: accountSummary(people, row.userId, row.name),
    ownerActive: row.ownerActive,
    canTakeOver: role === "signatory" && row.ownerId !== personId,
  };
}

/**
 * A request's claim spends the request, in the same transaction as what it
 * made; a second use is refused. A claim from the owner's own login has no
 * request and spends nothing.
 */
async function spendRequest(ctx: DataContext, claim: ErhvervClaim, personId: number): Promise<void> {
  if (claim.requestId === undefined) return;
  if (!(await organisationsRepo.useErhvervRequest(ctx, claim.requestId, personId))) {
    throw new Problem("validationFailed", { message: t(messages).claimExpired });
  }
}

/** The owner's view of their open requests; a confirmed one carries a fresh claim. */
async function serializeRequests(
  ctx: DataContext,
  secret: string,
  personId: number,
  rows: organisationsRepo.ErhvervRequestRow[],
  urls: Map<number, string> = new Map(),
) {
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      ...(urls.has(r.id) ? { url: urls.get(r.id)! } : {}),
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      confirmed:
        r.confirmedAt && r.cvr && r.erhvervRole && r.erhvervSubjectHash
          ? {
              claim: sealClaim(secret, {
                personId,
                cvr: r.cvr,
                officialName: r.officialName ?? `CVR ${r.cvr}`,
                role: r.erhvervRole,
                subjectHash: r.erhvervSubjectHash,
                requestId: r.id,
              }),
              cvr: r.cvr,
              officialName: r.officialName ?? `CVR ${r.cvr}`,
              role: r.erhvervRole,
              confirmedAt: r.confirmedAt.toISOString(),
              existing: await existingOnCvr(ctx, r.cvr, r.erhvervRole, personId),
            }
          : null,
    })),
  );
}

/**
 * The open request behind a link, whose requester may still create: 404 for
 * an unknown link, 410 when it is spent, withdrawn, run out, or its requester
 * is no longer a verified person granted `organisations`.
 */
async function liveRequest(ctx: DataContext, token: string): Promise<organisationsRepo.ErhvervRequestRow> {
  const row = await organisationsRepo.findOpenErhvervRequestByToken(ctx, hashToken(token));
  if (!row) throw new Problem("gone", { message: t(messages).requestGone });
  /**
   * AS THE REQUESTER: the page's reader is usually signed out, and a
   * person's grants and verification are theirs to read (user_features,
   * user_profiles RLS), so the question is put as them.
   */
  const mayCreate = await withData({ id: row.requesterId, isStaff: false }, async (asRequester) =>
    (await isVerifiedPerson(asRequester, row.requesterId)) &&
    !(await organisationsRepo.isOrganisationAccount(asRequester, row.requesterId)) &&
    (await userFeaturesRepo.isGranted(asRequester, row.requesterId, "organisations")),
  );
  if (!mayCreate) throw new Problem("gone", { message: t(messages).requestGone });
  return row;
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
      const existing = await request.data((ctx) => existingOnCvr(ctx, facts.cvr, facts.role, user.id));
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
      "`422 validationFailed`; one from a request spends it, once, " +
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
        // First: a spent request says so, rather than "the CVR is taken" by the account it made.
        await spendRequest(ctx, claim, user.id);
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
        await spendRequest(ctx, claim, user.id);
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
          detail: { from: row.ownerId, to: user.id, how: "signatory", ...(claim.requestId ? { requestId: claim.requestId } : {}) },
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
      "make one (a verified person granted `organisations`), and `requests`: " +
      "their open links for somebody else's MitID Erhverv (only while they may).",
    response: {
      data: z.object({
        organisations: z.array(OwnedOrganisationSchema),
        canCreate: z.boolean(),
        requests: z.array(ErhvervRequestSchema),
      }),
    },
    handler: async (request) => {
      const user = requireUser(request);
      if (user.isOrganisation) return ok({ organisations: [], canCreate: false, requests: [] });
      const verified = request.authVerification === "mitid" || request.authVerification === "theta";
      const secret = mitidConfig()?.cprHmacSecret;
      return ok(
        await request.data(async (ctx) => {
          const canCreate = verified && (await userFeaturesRepo.isGranted(ctx, user.id, "organisations"));
          return {
            organisations: await serializeOwned(ctx, await organisationsRepo.listForOwner(ctx, user.id)),
            canCreate,
            requests:
              canCreate && secret
                ? await serializeRequests(ctx, secret, user.id, await organisationsRepo.listOpenErhvervRequests(ctx, user.id))
                : [],
          };
        }),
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

  /* ------------------------------------- somebody else's MitID Erhverv (drizzle/0220) */

  defineRoute(app, {
    method: "POST",
    url: "/organisations/erhverv-requests",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Bed en anden om at bekræfte organisationen med MitID Erhverv.",
    description:
      "A link for whoever holds the organisation's MitID Erhverv, when it is " +
      "not the caller. They open it, log in and give the caller access to " +
      "create and run the organisation's account; the caller then goes on as " +
      "after their own login (`GET /me/organisations`, `requests[].confirmed`). " +
      "`url` is in this answer only. Lives 7 days. At most 5 open at a time " +
      "(`409 conflict`). A verified person granted `organisations` only.",
    response: { data: ErhvervRequestSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const cfg = requireMitidConfig(request.id);
      return ok(
        await request.data(async (ctx) => {
          await requireGrant(ctx, user.id);
          if ((await organisationsRepo.listOpenErhvervRequests(ctx, user.id)).length >= OPEN_REQUESTS_CAP) {
            throw new Problem("conflict", { message: t(messages).requestsCap });
          }
          const token = mintToken();
          const row = await organisationsRepo.insertErhvervRequest(ctx, {
            requesterId: user.id,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
          });
          const [answer] = await serializeRequests(ctx, cfg.cprHmacSecret, user.id, [row], new Map([[row.id, erhvervRequestUrl(token)]]));
          return answer!;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/erhverv-requests/:id/link",
    visibility: AUTHENTICATED,
    summary: "Lav et nyt link til en anmodning.",
    description:
      "For a request nobody has answered yet: a new link that lives 7 days, " +
      "and the old one stops working. `url` is in this answer only.",
    schema: { params: ErhvervRequestIdParams },
    response: { data: ErhvervRequestSchema },
    handler: async (request) => {
      const user = requireVerifiedPerson(request);
      const cfg = requireMitidConfig(request.id);
      return ok(
        await request.data(async (ctx) => {
          await requireGrant(ctx, user.id);
          const token = mintToken();
          const row = await organisationsRepo.replaceErhvervRequestToken(
            ctx,
            request.params.id,
            user.id,
            hashToken(token),
            new Date(Date.now() + REQUEST_TTL_MS),
          );
          if (!row) throw new Problem("notFound");
          const [answer] = await serializeRequests(ctx, cfg.cprHmacSecret, user.id, [row], new Map([[row.id, erhvervRequestUrl(token)]]));
          return answer!;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/organisations/erhverv-requests/:id",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Træk en anmodning tilbage.",
    description: "The requester only. The link stops working, and a given access can no longer be used. Idempotent.",
    schema: { params: ErhvervRequestIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      await request.data((ctx) => organisationsRepo.cancelErhvervRequest(ctx, request.params.id, user.id));
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/organisation-erhverv-requests/token/:token",
    visibility: PUBLIC,
    summary: "Anmodningen bag et link: hvem der beder om adgang.",
    description:
      "What the request's page shows before anybody logs in: the person who " +
      "asks to run the organisation's account. The token is the proof. " +
      "Answered, withdrawn, run out, or a requester who may no longer create, is `410 gone`.",
    schema: { params: ErhvervRequestTokenParams },
    response: { data: PublicErhvervRequestSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          const row = await liveRequest(ctx, request.params.token);
          if (row.confirmedAt) throw new Problem("gone", { message: t(messages).requestAnswered });
          const people = await usersRepo.userSummariesByIds(ctx, [row.requesterId]);
          const requester = people.get(row.requesterId);
          if (!requester) throw new Problem("gone", { message: t(messages).requestGone });
          return { requester, expiresAt: row.expiresAt.toISOString() };
        }),
      ),
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisation-erhverv-requests/token/:token/erhverv",
    visibility: PUBLIC,
    unverified: "allowed",
    summary: "Log ind med MitID Erhverv på en anmodning.",
    description:
      "The id token of a MitID Erhverv login on the request's page, by " +
      "whoever holds it; no Theta account needed. Read as `POST " +
      "/organisations/erhverv` reads it, and nothing is stored: the answer " +
      "says what the login vouches for, and `confirmation` is what `POST " +
      ".../confirm` takes when they press \"Giv adgang\" (30 minutes, this " +
      "request only).",
    schema: { params: ErhvervRequestTokenParams, body: ErhvervLoginBodySchema },
    response: { data: ErhvervRequestLoginSchema },
    handler: async (request) => {
      const cfg = requireMitidConfig(request.id);
      const row = await request.data(async (ctx) => {
        const r = await liveRequest(ctx, request.params.token);
        if (r.confirmedAt) throw new Problem("gone", { message: t(messages).requestAnswered });
        return r;
      });
      const facts = await verifyErhvervToken(request, cfg, request.body.idToken);
      const existing = await request.data((ctx) => existingOnCvr(ctx, facts.cvr, facts.role, row.requesterId));
      return ok({
        confirmation: sealClaim(cfg.cprHmacSecret, { personId: REQUEST_HOLDER, ...facts, requestId: row.id }),
        cvr: facts.cvr,
        officialName: facts.officialName,
        role: facts.role,
        existing: existing ? { name: existing.account.name ?? facts.officialName, canTakeOver: existing.canTakeOver } : null,
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisation-erhverv-requests/token/:token/confirm",
    visibility: PUBLIC,
    unverified: "allowed",
    status: 204,
    summary: "Giv adgang: personen må oprette og styre organisationens konto.",
    description:
      "The holder of the MitID Erhverv login gives the requester access: the " +
      "business facts go on the request, which the requester may use for 14 " +
      "days to create the organisation's account (or, for a signatory's, take " +
      "the existing one over). A `confirmation` of another request, or an " +
      "expired one, is `422 validationFailed`; an answered request is `410 gone`.",
    schema: { params: ErhvervRequestTokenParams, body: ErhvervRequestConfirmBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      const cfg = requireMitidConfig(request.id);
      const claim = openClaim(cfg.cprHmacSecret, request.body.confirmation);
      await request.data(async (ctx) => {
        const row = await liveRequest(ctx, request.params.token);
        if (!claim || claim.personId !== REQUEST_HOLDER || claim.requestId !== row.id) {
          throw new Problem("validationFailed", { message: t(messages).claimExpired });
        }
        const confirmed = await organisationsRepo.confirmErhvervRequest(
          ctx,
          row.id,
          { cvr: claim.cvr, officialName: claim.officialName, role: claim.role, subjectHash: claim.subjectHash },
          CONFIRMED_TTL_MS,
        );
        if (!confirmed) throw new Problem("gone", { message: t(messages).requestAnswered });
      });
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
      await request.data(async (ctx) => {
        const invite = await organisationsRepo.takeGroupInvite(ctx, request.params.id, { organisationUserId: user.id });
        if (!invite) throw new Problem("notFound");
        return invite;
      }).then((invite) =>
        /**
         * WITH NO VIEWER: the invitation, spent above by its addressee, is
         * the authority. An organisation may not make itself a group's admin
         * under the membership policies, and should not need to.
         */
        withData(ANONYMOUS, async (ctx) => {
          // A ban holds: an invitation from before it does not lift it.
          if (!(await organisationsRepo.makeGroupAdmin(ctx, invite.groupId, user.id))) throw new Problem("forbidden");
        }),
      );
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
