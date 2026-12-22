import type { FastifyInstance } from "fastify";
import type { AuthUser } from "../../auth/session.ts";
import type { DataContext } from "../../data/context.ts";
import type { VerificationMethod } from "../../data/identity-verification.ts";
import { authRepo, dmsRepo, groupsRepo, identityVerificationRepo, notificationsRepo, organisationsRepo, organisationVouchesRepo, personalInvitesRepo, twoStepRepo, userFeaturesRepo, usersRepo, verifiedNamesRepo } from "../../data/index.ts";
import { AUTHENTICATED, defineRoute, VIEWER_SCOPED } from "../../http/define-route.ts";
import { ok, unchanged } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { prefillNewsPrefs } from "../../experiments/news/areas.ts";
import { avatarObject } from "../../http/serialize.ts";
import { canAdministerSite } from "../../modules/discovery/capabilities.ts";
import { verificationPolicy } from "../../modules/verification/policy.ts";
import { twoStepOffered } from "../../modules/two-step/policy.ts";
import { displayName } from "../../modules/users/display-name.ts";
import { stateHit, stateOfPayload, stateWithMedia } from "../../http/state.ts";
import { MeSchema, type Me } from "../../schemas/user.ts";
import { z } from "zod";

/**
 * `GET /api/v1/me` — survey operation 2, and the second of the two endpoints
 * §4.1 Step 1 carries through the new pipeline.
 *
 * THREE THINGS ARE BEING PROVEN HERE, none of them about the domain:
 *
 *  1. **Anonymous is a viewer.** Signed out this is `200 {"data": null}`, not
 *     401 and not 403 (§1.6). The always-mounted header can poll it on
 *     `/login` without a try/catch — which is what let the legacy
 *     `fetchCurrentUser`, whose whole body was that try/catch, be deleted.
 *  2. **`?ifChanged=` works** (§1.10 / D12) — the mechanism that replaces the
 *     three standing polls this endpoint answers today (5 min / 5 s / 10 s).
 *  3. **The `state` token is complete.** Here it is the hash of the serialized
 *     document itself, so "everything the document renders moves the token" is
 *     true by construction rather than by a list somebody maintains. See
 *     src/http/state.ts for why the expensive reads cannot do it this way.
 */

/**
 * The cadence hint (`meta.pollAfterMs`). The point of sending it at all is
 * that changing it is a server deploy rather than an App Store release.
 *
 * Fifteen seconds since the launch load tests (2026-12-03): `/me` was a large
 * share of all requests and almost always unchanged. Not slower than that,
 * because the web header's DM badge (`badges.unreadConversationCount`) rides
 * on this document and a new message should not wait half a minute for it.
 * A change the viewer makes is shown at once: the web client invalidates
 * `/me` after its own mutations. `groupActivity` (the groups-list marker)
 * and the DM badge can be up to fifteen seconds late instead of ten.
 */
const ME_POLL_AFTER_MS = 15_000;

const MeQuery = z.strictObject({
  /** The token from a previous read. A stale or unknown one simply misses. */
  ifChanged: z.string().optional(),
});

export async function sessionRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/me",
    visibility: VIEWER_SCOPED,
    // Never from the session cache: verification shows the moment MitID is done.
    freshSession: true,
    summary: "Den aktuelle bruger, eller null når man ikke er logget ind.",
    description:
      "Pollable: pass the previous `meta.state` as `?ifChanged=` and receive " +
      "`{data: null, meta: {unchanged: true}}` while nothing rendered has " +
      "changed. Signed out this is 200 with `data: null`, never 401.",
    schema: { querystring: MeQuery },
    response: { data: MeSchema.nullable() },
    handler: async (request) => {
      const user = request.optionalUser();
      const me = user
        ? await request.data((ctx) => buildMe(ctx, user, request.authVerification))
        : null;

      /**
       * The hash is over the document with any media CREDENTIAL redacted, and
       * the payload's earliest `exp` rides on the published token instead —
       * one mechanism for all nine pollable reads, and the one that keeps a
       * client from holding a dead URL while being told `unchanged`
       * (src/http/state.ts).
       *
       * `hashesTheDocument` because THIS state IS the hash of THIS document,
       * rebuilt on every poll — so the OSO-415 hole, a public URL whose TIER
       * is revoked underneath it, cannot hide here. `Me`'s only media is the
       * viewer's own avatar, and an upload `users.avatar_upload_id` points at
       * is public tier unconditionally (`data/media.ts`); the only way it
       * stops being one is the reference going away, which changes the address
       * in this document and moves the hash. Taking a public-tier deadline
       * here would cost every signed-in client a full `/me` re-read once per
       * media window and buy nothing. A SIGNED URL would still deadline this
       * token; `Me` has none today.
       */
      const state = stateOfPayload(me);
      if (stateHit(request.query.ifChanged, state)) {
        return unchanged(request.query.ifChanged as string, ME_POLL_AFTER_MS);
      }
      return ok(me, {
        state: stateWithMedia(state, me, { hashesTheDocument: true }),
        pollAfterMs: ME_POLL_AFTER_MS,
      });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/me/experiments/:feature",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå et eksperiment til eller fra for mig selv.",
    description:
      "204. The person's own opt-in to an experiment granted to them " +
      "(OSO-1077), on every device: `Me.enabledExperiments` lists what is on. " +
      "Switching on an experiment they are not granted is 403; switching " +
      "off always succeeds. Revoking the grant switches it off. The first " +
      "switch-on of `news` fills its settings from the profile's base location.",
    schema: {
      params: z.object({ feature: z.string().min(1).max(64) }),
      body: z.strictObject({ enabled: z.boolean() }).meta({ id: "SetMyExperimentBody" }),
    },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.requireUser();
      const { feature } = request.params;
      const { enabled } = request.body;
      await request.data(async (ctx) => {
        const granted = await userFeaturesRepo.setOptIn(ctx, feature, enabled);
        if (enabled && !granted) throw new Problem("forbidden");
        if (enabled && feature === "news") await prefillNewsPrefs(ctx, user.id);
      });
    },
  });
}

/**
 * `Me` for a PENDING session (OSO-2223): the identity from the account row
 * and nothing read as the viewer, who has passed one factor of two. The
 * sign-in answers carry it with `twoStepRequired: true`; a client shows the
 * two-step screen and reads `GET /me` after.
 */
export function pendingMe(user: AuthUser): Me {
  return {
    id: user.id,
    name: displayName(user),
    firstName: user.firstName,
    lastName: user.lastName,
    nameChangesLeft: 0,
    verifiedName: null,
    email: user.email,
    hasPassword: false,
    avatar: avatarObject({ name: displayName(user), avatarUploadId: user.avatarUploadId }),
    badges: {
      unreadNotificationCount: 0,
      unreadConversationCount: 0,
      unreadMessageCount: 0,
      hasUnseenDmActivity: false,
    },
    can: { createGroup: false, administerSite: false, handleReports: false, invite: false },
    locale: user.locale ?? null,
    theme: user.theme ?? null,
    textSize: user.textSize ?? null,
    boldText: user.boldText ?? null,
    highContrast: user.highContrast ?? null,
    dmSharedGroupsOnly: false,
    whoCanMessage: "everyone",
    experiments: [],
    enabledExperiments: [],
    welcome: false,
    groupActivity: null,
    verification: { isVerified: false, method: null, ...verificationPolicy() },
    staffLocked: null,
    twoStepOffer: false,
  };
}

/**
 * The `Me` document.
 *
 * The counters come from the repositories that already own them — the
 * notification badge from `unreadNotificationCount`, the DM badge from
 * `unreadSummary`, which excludes muted conversations so the badge is always
 * one the user can actually clear. Recomputing either here is how two numbers
 * that mean the same thing start disagreeing.
 *
 * Both run inside the caller's `request.data()` transaction, so they see the
 * viewer pinned on the connection and RLS applies exactly as it does to every
 * other read.
 */
export async function buildMe(
  ctx: DataContext,
  user: AuthUser,
  /**
   * OSO-1577: how the account is verified, when the caller already knows:
   * a request that arrived signed in has it from the session lookup
   * (`request.authVerification`). Omitted by the routes that have just signed
   * somebody in, where the request arrived anonymous: asked of the database.
   */
  verification?: VerificationMethod | null,
): Promise<Me> {
  const [unreadNotifications, dm, grants, invitation, groupActivity, hasPassword, whoCanMessage, verified, nameChangesLeft, verifiedName, offer, vouchedBy, vouching, vouchingOffers] =
    await Promise.all([
      notificationsRepo.unreadNotificationCount(ctx, user.id),
      dmsRepo.unreadSummary(ctx),
      userFeaturesRepo.listGrantedFeatures(ctx, user.id),
      personalInvitesRepo.invitationOf(ctx, user.id),
      groupsRepo.groupActivityMarker(ctx),
      authRepo.hasPassword(ctx, user.id),
      usersRepo.findWhoCanMessage(ctx, user.id),
      verification === undefined ? identityVerificationRepo.methodOf(ctx, user.id) : verification,
      authRepo.nameChangesLeftOf(ctx, user.id),
      verifiedNamesRepo.verifiedNameOf(ctx, user.id),
      twoStepRepo.offerState(ctx, user.id),
      // OSO-2344 (drizzle/0217): who vouches for them, and for whom they may vouch.
      organisationVouchesRepo.vouchedByForUsers(ctx, [user.id]),
      organisationVouchesRepo.vouchingFor(ctx, user.id),
      organisationVouchesRepo.vouchingFor(ctx, user.id, { offered: true }),
    ]);

  return {
    id: user.id,
    // O-21/O-22: there is no `username` to omit any more; `displayName` so
    // `Me` cannot be a person with no label either — the settings screens
    // render this.
    name: displayName(user),
    // The stored halves, RAW (OSO-430): the editor binds to these, and a
    // person who never gave a name must see empty fields, not "Bruger {id}".
    firstName: user.firstName,
    lastName: user.lastName,
    nameChangesLeft,
    verifiedName: verifiedName ? { legalName: verifiedName.legalName, source: verifiedName.source } : null,
    email: user.email,
    hasPassword,
    avatar: avatarObject({
      name: displayName(user),
      avatarUploadId: user.avatarUploadId,
    }),
    badges: {
      unreadNotificationCount: unreadNotifications,
      unreadConversationCount: dm.conversations,
      unreadMessageCount: dm.messages,
      // The DM-inbox signal, from the same summary the counts come from. Not a
      // count, and not in the bell — see `BadgeCountsSchema`.
      hasUnseenDmActivity: dm.activity,
    },
    can: {
      // `POST /theta/groups` requires a session and nothing else — the
      // capability is computed from the same fact the route checks (D11).
      // Not on an organisation's vouch alone (drizzle/0217): `POST /groups` refuses it.
      createGroup: verified !== "organisation",
      /**
       * THE SAME PREDICATE `/admin/*` ENFORCES, imported rather than restated.
       * It used to be `user.admin || user.moderator` while every `/admin/*`
       * handler asks `canAdministerSite` — `users.admin` only, ruling O-20 —
       * so a site MODERATOR was told `true` and got a 403 on every click of the
       * admin nav their own client had drawn from this field. D11 is not "a
       * capability that looks about right"; it is the same function.
       */
      administerSite: canAdministerSite(user),
      // `Viewer.isStaff`, the `STAFF` guard on the report queues (drizzle/0218).
      handleReports: user.admin || user.moderator,
      // The column `POST /me/invite-links` reads (OSO-454).
      invite: invitation?.canInvite ?? false,
    },
    locale: user.locale ?? null,
    theme: user.theme ?? null,
    textSize: user.textSize ?? null,
    boldText: user.boldText ?? null,
    highContrast: user.highContrast ?? null,
    // Installed apps read the two-level field: anything but Alle is `true`.
    dmSharedGroupsOnly: whoCanMessage !== "everyone",
    whoCanMessage,
    experiments: grants.map((g) => g.feature),
    enabledExperiments: grants.filter((g) => g.optedIn).map((g) => g.feature),
    welcome: invitation?.welcomePending ?? false,
    groupActivity,
    verification: {
      isVerified: verified !== null,
      // A bot's, and an organisation's vouch (drizzle/0217, OSO-2344): verified
      // with no method, so an app that predates the vouch treats it as verified.
      method: verified === "mitid" || verified === "theta" ? verified : null,
      ...verificationPolicy(),
    },
    staffLocked: user.staffLocked,
    twoStepOffer: twoStepOffered(offer, verified),
    organisation: user.isOrganisation ? await meOrganisation(ctx, user.id) : null,
    vouchedBy: vouchedBy.get(user.id) ?? [],
    vouching,
    vouchingOffers,
  };
}

/** `Me.organisation` for an organisation's own session (drizzle/0216). */
async function meOrganisation(ctx: DataContext, userId: number): Promise<Me["organisation"]> {
  const row = await organisationsRepo.findByUserId(ctx, userId);
  if (!row) return null;
  return {
    id: row.id,
    officialName: row.officialName,
    cvr: row.cvr,
    needsTwoStep: !row.hasTwoStep,
    ownerActive: row.ownerActive && !row.closedAt,
  };
}
