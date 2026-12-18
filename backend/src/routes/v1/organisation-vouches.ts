import type { FastifyInstance, FastifyRequest } from "fastify";
import { hashPassword } from "../../auth/password.ts";
import { admitPasswordWork } from "../../auth/password-work.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import type { AuthUser } from "../../auth/session.ts";
import { adoptSession, bodyToken, startSession } from "../../auth/session.ts";
import { hashToken, mintToken } from "../../auth/tokens.ts";
import {
  authRepo,
  groupsRepo,
  organisationsRepo,
  organisationVouchesRepo,
  usersRepo,
  type DataContext,
} from "../../data/index.ts";
import type { VouchRow } from "../../data/organisation-vouches.ts";
import { AUTHENTICATED, defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { currentLocale, t, withLocale } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import messages from "../../messages/organisations.ts";
import { canAdministerSite } from "../../modules/discovery/capabilities.ts";
import { announceAfterSignup, joinParentChain, missingParents, type ParentJoin } from "../../modules/groups/parent-chain.ts";
import { reportError } from "../../sentry.ts";
import { tellInviterOfActivation } from "./registrations.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { buildOrganisationVouchEmail, sendEmailInTx } from "../../modules/mail/index.ts";
import { appUrl } from "../../modules/mail/templates.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import { activateOrHoldLinkJoins } from "../../modules/verification/held.ts";
import { userSummary } from "../../modules/users/serialize.ts";
import { RegistrationSchema } from "../../schemas/auth.ts";
import {
  CreateVouchBodySchema,
  GrantVoucherBodySchema,
  OrganisationIdParams,
  OrganisationVouchingSchema,
  OrganisationVouchSchema,
  PublicVouchSchema,
  VouchAcceptedSchema,
  VoucherParams,
  VouchParams,
  VouchRegistrationBodySchema,
  VouchTokenParams,
} from "../../schemas/organisations.ts";
import type { UserSummary } from "../../schemas/user.ts";
import { completeHeld } from "./verification-completion.ts";

/**
 * ============================================================================
 * ORGANISATION VOUCHES, phase 1 (drizzle/0217, OSO-2344)
 * ============================================================================
 *
 * Staff give a verified person "Kan verificere" for an organisation. That
 * person invites an adult by name and address into one or more of the groups
 * the organisation runs, ticking "Personen er fyldt 18 år". The invitee takes
 * it up (signing up first when new) and counts as verified in the groups the
 * organisation runs, and only there (src/db/verified.ts, `vouched` on
 * `defineRoute`, drizzle/0217's triggers).
 *
 *   staff            grant and revoke the role; only staff give the FIRST one
 *   the role holder  the page: invite, send again, remove; offer the role on
 *   the owner        sees the page once staff switched it on; removes the role
 *   the invitee      the invitation's page, accept, or sign up
 */

const VOUCH_TTL_DAYS = 30;
const VOUCH_TTL_MS = VOUCH_TTL_DAYS * 24 * 60 * 60 * 1000;
const DAILY_CAP = 50;
const RESEND_COOLDOWN_MS = 10 * 60 * 1000;
const LIST_LIMIT = 500;

/** The invitation's page on the web. Not under `/invitationer`: the shipped app claims that path and has no screen for it. */
export function vouchUrl(token: string): string {
  return appUrl(`/organisationsinvitation/${token}`);
}

function requireUser(request: FastifyRequest): AuthUser {
  const user = request.optionalUser();
  if (!user) throw new Problem("unauthenticated");
  return user;
}

/** Verified with MitID or by Theta, a person: the role's rule, at grant and at use. */
function isVerifiedPersonMethod(method: string | null): boolean {
  return method === "mitid" || method === "theta";
}

/** The organisation, open, or 404. */
async function openOrganisation(ctx: DataContext, id: number) {
  const row = await organisationsRepo.findById(ctx, id);
  if (!row || row.closedAt) throw new Problem("notFound");
  return row;
}

/**
 * A live role holder of the organisation, verified NOW (not only when the
 * role was given): who vouches, and sends an invitation again. Staff pass
 * where `staffToo` says so (removing a vouch), but do not vouch themselves
 * without the role.
 */
async function requireVoucher(
  request: FastifyRequest,
  ctx: DataContext,
  organisationId: number,
  opts: { staffToo: boolean },
): Promise<AuthUser> {
  const user = requireUser(request);
  if (opts.staffToo && canAdministerSite(user)) return user;
  if (!(await organisationVouchesRepo.isVoucher(ctx, organisationId, user.id))) throw new Problem("notFound");
  if (user.isOrganisation || !isVerifiedPersonMethod(request.authVerification)) {
    throw new Problem("forbidden", { message: t(messages).voucherMustBeVerified });
  }
  return user;
}

/**
 * WHO MANAGES THE ROLE and sees the organisation's page: a live role holder
 * (verified now), staff, and its owner (verified now) once vouching is
 * switched on for it, i.e. staff have offered somebody the role. Until then the
 * owner gets 404 like anybody else: the feature is not announced yet.
 */
async function requireManager(
  request: FastifyRequest,
  ctx: DataContext,
  organisation: { id: number; ownerId: number | null },
): Promise<{ user: AuthUser; canVouch: boolean }> {
  const user = requireUser(request);
  const holder = await organisationVouchesRepo.isVoucher(ctx, organisation.id, user.id);
  const verified = !user.isOrganisation && isVerifiedPersonMethod(request.authVerification);
  const owner =
    organisation.ownerId === user.id && (await organisationVouchesRepo.withVouchers(ctx, [organisation.id])).has(organisation.id);
  if (holder || owner) {
    if (!verified) throw new Problem("forbidden", { message: t(messages).voucherMustBeVerified });
    return { user, canVouch: holder };
  }
  if (canAdministerSite(user)) return { user, canVouch: false };
  throw new Problem("notFound");
}

/** The role's holders and open offers, with who offered it. */
async function serializeVouchers(ctx: DataContext, organisationId: number) {
  const rows = await organisationVouchesRepo.listVouchers(ctx, organisationId);
  const people = await usersRepo.userSummariesByIds(
    ctx,
    rows.flatMap((r) => [r.userId, r.grantedById]).filter((id): id is number => id != null),
  );
  return rows.flatMap((r) => {
    const user = people.get(r.userId);
    if (!user) return [];
    return [
      {
        user,
        status: r.acceptedAt ? ("active" as const) : ("offered" as const),
        grantedBy: r.grantedById == null ? null : (people.get(r.grantedById) ?? null),
        grantedAt: r.grantedAt.toISOString(),
        acceptedAt: r.acceptedAt?.toISOString() ?? null,
      },
    ];
  });
}

function statusOf(row: VouchRow, now = Date.now()): "invited" | "accepted" | "expired" | "removed" {
  if (row.revokedAt) return "removed";
  if (row.acceptedAt) return "accepted";
  if (row.expiresAt.getTime() <= now) return "expired";
  return "invited";
}

async function serializeVouches(ctx: DataContext, organisationId: number, rows: VouchRow[]) {
  const people = await usersRepo.userSummariesByIds(
    ctx,
    rows.flatMap((r) => [r.userId, r.vouchedById]).filter((id): id is number => id != null),
  );
  const names = new Map((await organisationVouchesRepo.runGroups(ctx, organisationId)).map((g) => [g.id, g.name]));
  const person = (id: number | null): UserSummary | null => (id == null ? null : (people.get(id) ?? null));
  return rows.map((r) => ({
    id: r.id,
    name: r.vouchedName,
    email: r.email,
    // A group the organisation no longer runs is left out: the vouch no longer reaches it.
    groups: r.groupIds.flatMap((id) => {
      const name = names.get(id);
      return name == null ? [] : [groupSummary({ id, name })];
    }),
    status: statusOf(r),
    user: person(r.userId),
    vouchedBy: person(r.vouchedById),
    adultConfirmedAt: r.adultConfirmedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    acceptedAt: r.acceptedAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
  }));
}

/** Mail the invitation, in the role holder's language (they wrote it; the invitee has none on Theta yet). */
async function mailVouch(
  ctx: DataContext,
  request: FastifyRequest,
  input: { to: string; organisationName: string; voucherName: string | null; groupNames: string[]; token: string },
): Promise<void> {
  await sendEmailInTx(
    ctx,
    withLocale(currentLocale(), () =>
      buildOrganisationVouchEmail({
        to: input.to,
        organisationName: input.organisationName,
        voucherName: input.voucherName,
        groupNames: input.groupNames,
        url: vouchUrl(input.token),
        days: VOUCH_TTL_DAYS,
      }),
    ),
    request.log,
  );
}

/** An invitation that may still be taken up, by its token; anything else is one 410. */
async function liveVouch(ctx: DataContext, token: string) {
  const vouch = await organisationVouchesRepo.findVouchByTokenHash(ctx, hashToken(token));
  if (!vouch) throw new Problem("notFound");
  if (vouch.acceptedAt || vouch.revokedAt || vouch.organisationClosed || vouch.expiresAt.getTime() <= Date.now()) {
    throw new Problem("gone", { message: t(messages).vouchSpent });
  }
  return vouch;
}

/**
 * Take the invitation up and join its groups, in ONE transaction: the vouch
 * first, so every membership below is written by somebody who already counts
 * as verified there (`refuseHeldBack`, drizzle/0217's membership check). A
 * group the organisation no longer runs is skipped, as is one the person was
 * banned or expelled from. False when the invitation was taken in between.
 */
/** Every parent `groupId` requires (drizzle/0146) and `userId` still lacks is one the vouch reaches, with no ban there. */
async function parentsOpen(ctx: DataContext, groupId: number, userId: number): Promise<boolean> {
  for (const parent of await missingParents(ctx, groupId, userId)) {
    if (!(await organisationVouchesRepo.scopeHas(ctx, userId, parent.id))) return false;
    const row = await authRepo.findMembership(ctx, userId, parent.id);
    if (row?.status === "banned" || row?.status === "expelled") return false;
  }
  return true;
}

async function acceptAndJoin(
  ctx: DataContext,
  /** `groups` as `findVouchByTokenHash` read them: the names, whatever the reader may see yet. */
  vouch: { id: number; groups: { id: number; name: string }[]; vouchedById: number | null },
  userId: number,
): Promise<{ joined: { id: number; name: string }[]; parentJoins: ParentJoin[] } | null> {
  if (!(await organisationVouchesRepo.acceptVouch(ctx, vouch.id, userId))) return null;
  const joined: { id: number; name: string }[] = [];
  const parentJoins: ParentJoin[] = [];
  for (const group of vouch.groups) {
    const groupId = group.id;
    if (!(await organisationVouchesRepo.scopeHas(ctx, userId, groupId))) continue;
    await groupsRepo.lockMembershipJoin(ctx, groupId, userId);
    const existing = await authRepo.findMembership(ctx, userId, groupId);
    if (existing?.status === "banned" || existing?.status === "expelled") continue;
    // The parents a members-only sub-group requires: all inside the vouch and
    // none barring them, or this group is skipped and the rest still joined.
    if (existing?.status !== "active" && !(await parentsOpen(ctx, groupId, userId))) continue;
    if (existing?.status !== "active") {
      // Announced by the route after the commit (`announceAfterSignup`): a
      // registration's transaction has no viewer for the bell rows.
      const parents = await joinParentChain(ctx, {
        groupId,
        subGroupName: group.name,
        userId,
        invitedById: vouch.vouchedById,
        announce: false,
      });
      for (const parent of parents) {
        parentJoins.push({ parentGroupId: parent.id, subGroupId: groupId, subGroupName: group.name, userId });
      }
      if (existing) await authRepo.activateMembership(ctx, userId, groupId);
      else {
        await authRepo.createMembership(ctx, {
          userId,
          groupId,
          status: "active",
          role: "member",
          joinedAt: new Date(),
        });
      }
    }
    joined.push({ id: groupId, name: group.name });
  }
  return { joined, parentJoins };
}

export async function organisationVouchRoutes(app: FastifyInstance): Promise<void> {
  /* ------------------------------------------------- "Kan verificere" */

  defineRoute(app, {
    method: "GET",
    url: "/organisations/:id/vouching",
    visibility: AUTHENTICATED,
    summary: "Organisationens side for verificering.",
    description:
      "For a live holder of \"Kan verificere\", the organisation's owner once " +
      "staff have offered somebody the role (both verified with MitID or by " +
      "Theta now), and site admins: who holds " +
      "the role or has been offered it, the groups the organisation runs " +
      "(the invitation form's choices), and ALL its vouches, newest first, " +
      "whoever made them. `can.vouch` is true for a live holder only. " +
      "Anybody else gets 404.",
    schema: { params: OrganisationIdParams },
    response: { data: OrganisationVouchingSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          // Staff read a closed organisation's page too (the audit); nobody acts on it.
          const found = await organisationsRepo.findById(ctx, request.params.id);
          const staff = canAdministerSite(requireUser(request));
          if (!found || (found.closedAt && !staff)) throw new Problem("notFound");
          const organisation = found;
          const closed = organisation.closedAt != null;
          const { canVouch } = closed ? { canVouch: false } : await requireManager(request, ctx, organisation);
          const groups = await organisationVouchesRepo.runGroups(ctx, organisation.id);
          const rows = await organisationVouchesRepo.listVouches(ctx, organisation.id, LIST_LIMIT);
          return {
            organisation: { id: organisation.id, name: organisation.name ?? organisation.officialName },
            groups: groups.map(groupSummary),
            vouchers: await serializeVouchers(ctx, organisation.id),
            vouches: await serializeVouches(ctx, organisation.id, rows),
            can: { vouch: canVouch, manageVouchers: !closed },
          };
        }),
      ),
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/vouchers",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Tilbyd en kollega \"Kan verificere\".",
    description:
      "By a live holder of the role or a site admin, so the first holder is " +
      "always given it by staff (the owner alone gets 403). The colleague must be verified with MitID or by Theta (an " +
      "organisation's vouch is not enough), and the role is live once they " +
      "accept it (`POST /organisations/{id}/vouchers/accept`). Offering it " +
      "again changes nothing. The row records who offered it and when.",
    schema: { params: OrganisationIdParams, body: GrantVoucherBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      await request.data(async (ctx) => {
        const organisation = await openOrganisation(ctx, request.params.id);
        const { user, canVouch } = await requireManager(request, ctx, organisation);
        // Only staff give the first role; after that its holders pass it on. Not the owner alone.
        if (!canVouch && !canAdministerSite(user)) throw new Problem("forbidden");
        const userId = request.body.userId;
        if (
          !isVerifiedPersonMethod(await usersRepo.verificationMethodOf(ctx, userId)) ||
          (await organisationsRepo.isOrganisationAccount(ctx, userId))
        ) {
          throw new Problem("validationFailed", { message: t(messages).voucherMustBeVerified });
        }
        await organisationVouchesRepo.offerVoucher(ctx, { organisationId: organisation.id, userId, grantedById: user.id });
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/vouchers/accept",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Tag imod \"Kan verificere\".",
    description:
      "The offered person, verified with MitID or by Theta now. 404 when " +
      "there is no open offer to them.",
    schema: { params: OrganisationIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      if (user.isOrganisation || !isVerifiedPersonMethod(request.authVerification)) {
        throw new Problem("forbidden", { message: t(messages).voucherMustBeVerified });
      }
      const taken = await request.data(async (ctx) => {
        const organisation = await openOrganisation(ctx, request.params.id);
        return organisationVouchesRepo.acceptVoucher(ctx, organisation.id, user.id);
      });
      if (!taken) throw new Problem("notFound");
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/organisations/:id/vouchers/:userId",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Fjern \"Kan verificere\" fra en person.",
    description:
      "By the organisation's owner, a live holder of the role, or a site " +
      "admin; and by the person themself (stepping down, or saying no to " +
      "an offer). The last holder may go too: the owner or staff offer it " +
      "again. Only the role goes: the vouches the person made are the " +
      "organisation's and stay as they are. 404 when there is nothing to remove.",
    schema: { params: VoucherParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      const removed = await request.data(async (ctx) => {
        const organisation = await organisationsRepo.findById(ctx, request.params.id);
        if (!organisation) throw new Problem("notFound");
        if (request.params.userId !== user.id) await requireManager(request, ctx, organisation);
        return organisationVouchesRepo.revokeVoucher(ctx, organisation.id, request.params.userId, user.id);
      });
      if (!removed) throw new Problem("notFound");
    },
  });

  /* ------------------------------------------------------- the vouches */

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/vouches",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Invitér en voksen, som organisationen bekræfter.",
    description:
      "The role holder's form: a name, an address, groups the organisation " +
      "runs, and `adult` (\"Personen er fyldt 18 år\"), which must be true. " +
      `Mails a single-use link that works for ${VOUCH_TTL_DAYS} days. At most ` +
      `${DAILY_CAP} a day per role holder (429).`,
    schema: { params: OrganisationIdParams, body: CreateVouchBodySchema },
    response: { data: OrganisationVouchSchema },
    handler: async (request) => {
      const body = request.body;
      if (!body.adult) throw new Problem("validationFailed", { message: t(messages).adultRequired });
      return ok(
        await request.data(async (ctx) => {
          const organisation = await openOrganisation(ctx, request.params.id);
          const voucher = await requireVoucher(request, ctx, organisation.id, { staffToo: false });
          if (body.email === voucher.email.trim().toLowerCase()) {
            throw new Problem("validationFailed", { message: t(messages).vouchSelf });
          }
          const run = new Map((await organisationVouchesRepo.runGroups(ctx, organisation.id)).map((g) => [g.id, g.name]));
          const groupIds = [...new Set(body.groupIds)];
          if (groupIds.some((id) => !run.has(id))) {
            throw new Problem("validationFailed", { message: t(messages).vouchGroupNotRun });
          }
          await organisationVouchesRepo.lockVoucherCap(ctx, voucher.id);
          const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
          if ((await organisationVouchesRepo.countVouchesSince(ctx, voucher.id, since)) >= DAILY_CAP) {
            throw new Problem("rateLimited", { message: t(messages).vouchDailyCap(DAILY_CAP) });
          }
          const token = mintToken();
          const row = await organisationVouchesRepo.insertVouch(ctx, {
            organisationId: organisation.id,
            email: body.email,
            vouchedName: body.name,
            vouchedById: voucher.id,
            groupIds,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + VOUCH_TTL_MS),
          });
          await mailVouch(ctx, request, {
            to: body.email,
            organisationName: organisation.name ?? organisation.officialName,
            voucherName: voucher.name,
            groupNames: groupIds.map((id) => run.get(id)!),
            token,
          });
          return (await serializeVouches(ctx, organisation.id, [row]))[0]!;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisations/:id/vouches/:vouchId/resend",
    visibility: AUTHENTICATED,
    summary: "Send invitationen igen.",
    description:
      "A new link, and the days counted from now; the old link stops working. " +
      "Only for one that has not been taken up or removed (an expired one " +
      "may be sent again). Not twice within ten minutes (429).",
    schema: { params: VouchParams },
    response: { data: OrganisationVouchSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          const organisation = await openOrganisation(ctx, request.params.id);
          const voucher = await requireVoucher(request, ctx, organisation.id, { staffToo: false });
          const row = await organisationVouchesRepo.findVouch(ctx, organisation.id, request.params.vouchId);
          if (!row) throw new Problem("notFound");
          if (row.acceptedAt || row.revokedAt) throw new Problem("conflict", { message: t(messages).vouchSpent });
          const elapsed = Date.now() - row.sentAt.getTime();
          if (elapsed < RESEND_COOLDOWN_MS) {
            throw new Problem("rateLimited", {
              message: t(messages).vouchResendTooSoon,
              retryAfter: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000),
            });
          }
          const token = mintToken();
          const expiresAt = new Date(Date.now() + VOUCH_TTL_MS);
          if (!(await organisationVouchesRepo.renewVouch(ctx, row.id, { tokenHash: hashToken(token), expiresAt }))) {
            throw new Problem("conflict", { message: t(messages).vouchSpent });
          }
          const run = new Map((await organisationVouchesRepo.runGroups(ctx, organisation.id)).map((g) => [g.id, g.name]));
          await mailVouch(ctx, request, {
            to: row.email,
            organisationName: organisation.name ?? organisation.officialName,
            voucherName: voucher.name,
            groupNames: row.groupIds.flatMap((id) => (run.has(id) ? [run.get(id)!] : [])),
            token,
          });
          const fresh = await organisationVouchesRepo.findVouch(ctx, organisation.id, row.id);
          return (await serializeVouches(ctx, organisation.id, [fresh!]))[0]!;
        }),
      ),
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/organisations/:id/vouches/:vouchId",
    visibility: AUTHENTICATED,
    status: 204,
    summary: "Fjern en invitation eller en bekræftelse.",
    description:
      "By a role holder of the organisation or a site admin. An invitation " +
      "stops working; a vouch that was taken up stops counting, and the " +
      "person leaves the groups the organisation runs unless they count " +
      "there otherwise (verified with MitID or by Theta, or vouched for by " +
      "another organisation that runs the group). They keep their account, " +
      "read-only where the vouch was what let them write. Removing one " +
      "already removed is a 404.",
    schema: { params: VouchParams },
    response: { noContent: true },
    handler: async (request) => {
      await request.data(async (ctx) => {
        const organisation = await organisationsRepo.findById(ctx, request.params.id);
        if (!organisation) throw new Problem("notFound");
        const actor = await requireVoucher(request, ctx, organisation.id, { staffToo: true });
        const row = await organisationVouchesRepo.findVouch(ctx, organisation.id, request.params.vouchId);
        const revoked = row ? await organisationVouchesRepo.revokeVouch(ctx, row.id, actor.id) : null;
        if (!row || !revoked) throw new Problem("notFound");
        // Who the UPDATE found, not the read above: an acceptance may have committed in between.
        if (revoked.userId != null) await organisationVouchesRepo.leaveOrganisationGroups(ctx, row.id);
      });
    },
  });

  /* --------------------------------------------------------- the invitee */

  defineRoute(app, {
    method: "GET",
    url: "/organisation-vouches/token/:token",
    visibility: PUBLIC,
    summary: "Invitationen bag et link fra en organisation.",
    description:
      "What the invitation's page shows before anybody signs in: the " +
      "organisation, the name it gave, the address, its groups, and whether " +
      "the address already has an account (then: sign in and accept; " +
      "otherwise: sign up). The token is the proof, as for a group " +
      "invitation. Unknown is 404; taken up, removed, expired or the " +
      "organisation closed is 410.",
    schema: { params: VouchTokenParams },
    response: { data: PublicVouchSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          const vouch = await liveVouch(ctx, request.params.token);
          const existing = await authRepo.findUserByEmail(ctx, vouch.email);
          const voucher =
            vouch.vouchedById == null ? null : (await usersRepo.userSummariesByIds(ctx, [vouch.vouchedById])).get(vouch.vouchedById);
          return {
            organisation: { name: vouch.organisationName },
            name: vouch.vouchedName,
            email: vouch.email,
            groups: vouch.groups.map(groupSummary),
            invitedBy: voucher?.name ? { name: voucher.name } : null,
            isExistingUser: existing != null && existing.active,
            expiresAt: vouch.expiresAt.toISOString(),
          };
        }),
      ),
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisation-vouches/token/:token/accept",
    unverified: "allowed",
    // Their own: the vouch is what makes them count, in its groups only.
    vouched: "anywhere",
    visibility: AUTHENTICATED,
    summary: "Tag imod organisationens invitation.",
    description:
      "For the account with the invitation's address (403 for any other). " +
      "The vouch becomes theirs, they join its groups, and what they had " +
      "waiting for verification in those groups is carried out. Somebody " +
      "already verified with MitID or by Theta takes it up too, for the " +
      "badge. Not for an organisation's account.",
    schema: { params: VouchTokenParams },
    response: { data: VouchAcceptedSchema },
    handler: async (request) => {
      const viewer = requireUser(request);
      if (viewer.isOrganisation) throw new Problem("forbidden", { message: t(messages).personOnly });
      const joined = await request.data(async (ctx) => {
        const vouch = await liveVouch(ctx, request.params.token);
        if (viewer.email.trim().toLowerCase() !== vouch.email.trim().toLowerCase()) {
          throw new Problem("forbidden", { message: t(messages).vouchOtherEmail });
        }
        await refuseReviewAccount(ctx, viewer.id);
        const accepted = await acceptAndJoin(ctx, vouch, viewer.id);
        if (!accepted) throw new Problem("gone", { message: t(messages).vouchSpent });
        return accepted;
      });
      await announceAfterSignup(request.log, joined.parentJoins);
      // Kept joins into the organisation's groups, now that the vouch counts there.
      await completeHeld(viewer.id, request.log);
      return ok({ groups: joined.joined.map(groupSummary) });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/organisation-vouches/token/:token/registrations",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 201,
    summary: "Opret en konto med organisationens invitation.",
    description:
      "For an address with no account. The mail went to that address, so " +
      "the account is ACTIVE and signed in at once, as a signup from a group " +
      "invitation's mail is. The vouch is taken up and its groups joined in " +
      "the same transaction. A never-activated account with no password on " +
      "the address is this signup, half finished: it is activated with the " +
      "password typed here. Any other account on the address is 409: sign " +
      "in and accept instead.",
    schema: { params: VouchTokenParams, body: VouchRegistrationBodySchema },
    response: { data: RegistrationSchema },
    handler: async (request, reply) => {
      const body = request.body;
      const firstName = body.firstName.trim();
      const lastName = body.lastName.trim();
      const work = admitPasswordWork(request);
      chargeAuthAttempt(request, "registration", request.params.token);
      // Hashed before anything is looked up, as `POST /registrations` does.
      const hash = await hashPassword(body.password, work);

      const created = await request.data(async (ctx) => {
        const vouch = await liveVouch(ctx, request.params.token);
        const existing = await authRepo.findUserByEmail(ctx, vouch.email);
        // An inactive account that already has a password is not taken over:
        // the password typed here would be ignored, so it is "sign in" instead.
        if (
          existing &&
          (existing.active ||
            (await organisationsRepo.isOrganisationAccount(ctx, existing.id)) ||
            (await authRepo.hasPassword(ctx, existing.id)))
        ) {
          throw new Problem("conflict", { message: t(authMessages).emailTaken });
        }
        let user: { id: number };
        let tookOver = false;
        let firstActivation = false;
        let parentJoins: ParentJoin[] = [];
        if (existing) {
          /**
           * A NEVER-ACTIVATED ACCOUNT on the address (an open link's or an
           * event sign-up's, whose mail was never answered) is this signup,
           * half finished: the invitation's mail proved the address, as an
           * activation link does, so it is activated here as
           * `POST /registrations/activate` would. The password only when it
           * has none; the name only when it has none. Before the vouch, so
           * what its own signup left waiting is kept or joined by the
           * ordinary rule, not by the vouch.
           */
          user = { id: existing.id };
          tookOver = true;
          await authRepo.setPassword(ctx, existing.id, hash);
          firstActivation = await authRepo.activateUser(ctx, existing.id);
          await authRepo.ensureProfile(ctx, existing.id);
          await authRepo.claimEmailInvites(ctx, existing.id);
          const joins = await activateOrHoldLinkJoins(ctx, existing.id, { parents: true });
          parentJoins = joins.map((j) => ({ ...j, userId: existing.id }));
          await authRepo.setUserNameIfUnnamed(ctx, existing.id, { firstName, lastName });
        } else {
          user = await authRepo.createUser(ctx, {
            firstName,
            lastName,
            email: vouch.email,
            passwordHash: hash,
            active: true,
          });
          await authRepo.ensureProfile(ctx, user.id);
        }
        const accepted = await acceptAndJoin(ctx, vouch, user.id);
        if (!accepted) throw new Problem("gone", { message: t(messages).vouchSpent });
        parentJoins = [...parentJoins, ...accepted.parentJoins];
        const started = await startSession(ctx, reply, request, user.id);
        const named = await usersRepo.findUserById(ctx, user.id);
        return {
          followUps: { tookOver, firstActivation, parentJoins, started, record: named },
          user: userSummary({
            id: user.id,
            name: named?.name ?? `${firstName} ${lastName}`,
            avatarUploadId: null,
            isBot: false,
            nameVerified: false,
          }),
          session: {
            sessionId: started.sessionId,
            ...bodyToken(request, started),
            expiresAt: started.expiresAt.toISOString(),
          },
          requiresActivation: false,
        };
      });
      /**
       * A taken-over account's follow-ups, as `POST /registrations/activate`
       * does them after its commit: the inviter told, the parents' admins
       * told, and what its own signup kept waiting carried out. None of them
       * fails the signup, which has committed.
       */
      const { followUps, ...registered } = created;
      await announceAfterSignup(request.log, followUps.parentJoins);
      if (followUps.tookOver) {
        /**
         * UNDER THE NEWCOMER'S SESSION, as the activation route does through
         * `authenticatedSession`: the request arrived anonymous, and the
         * inviter's bell row is inserted as the person who joined.
         */
        if (followUps.firstActivation && followUps.record) {
          adoptSession(request, followUps.started, followUps.record);
          await tellInviterOfActivation(request, registered.user.id);
        }
        try {
          await completeHeld(registered.user.id, request.log);
        } catch (err) {
          reportError(err, { requestId: request.id, where: "organisation-vouch-held-joins" });
        }
      }
      void reply.header("Location", `/api/v1/users/${registered.user.id}`);
      return ok(registered);
    },
  });
}
