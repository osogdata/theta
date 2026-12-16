import type { DataContext } from "../../data/context.ts";
import { profileBadgesFor } from "../interop/verification/badges.ts";
import { authRepo, contactsRepo, dmsRepo, organisationsRepo, organisationVouchesRepo, usersRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { avatarObject } from "../../http/serialize.ts";
import { mediaUrlV1VariantOrNull } from "../media/sign-url.ts";
import { COVER_VARIANT, SQUARE_VARIANT_2X } from "../media/variants.ts";
import { isPublicTier, publicTierSet } from "../media/tier.ts";
import { groupSummary } from "../groups/serialize.ts";
import type {
  Block,
  MeProfile,
  UserProfile,
} from "../../schemas/user.ts";
import { mayBeContacts, userCapabilities, type UserRelationship } from "./capabilities.ts";
import { displayName } from "./display-name.ts";

/**
 * THE PROFILE DOCUMENT, ASSEMBLED ONCE
 *
 * `GET /users/{id}` and `PATCH /me` both need profile facts, and the way those
 * two drift is by each building its own object out of the same rows. So the
 * reads are here, batched into one `Promise.all` per document rather than one
 * query per field, and the routes call them.
 *
 * NOTHING IN THIS FILE DECIDES WHAT A VIEWER MAY SEE. `countProfilePosts`
 * carries `postVisible`, `listProfileGroups` carries `groupVisible`,
 * `findProfileGroupMembership` and `findAffiliation` carry it too — the
 * repository applied the predicate, this only shapes the rows (see
 * src/data/README).
 */

/**
 * The cap on the embedded group array.
 *
 * `UserProfile.groups` is an embedded FROZEN array (D9), not a collection, so
 * it must not be able to grow without bound — a member of two hundred groups
 * would otherwise ship a two-hundred-row document to every hover card.
 * Twenty-five is well past what any profile in the corpus has and well short
 * of a payload anybody notices; `hasMoreGroups` states the truth when it is
 * exceeded rather than silently truncating, which is the failure D4 is about.
 */
export const PROFILE_GROUP_LIMIT = 25;

export interface ProfileScope {
  /** The resolved `?inGroup=` group, or `null`. The caller applied the content rule. */
  groupId: number | null;
}

/**
 * The whole `UserProfile`, for one subject, as one viewer.
 *
 * `rel` carries the relationship facts (`sharesGroup`, the subject's DM
 * setting, `isBlockedByViewer`) that `can` is computed from; the caller reads
 * them because `GET /users/{id}/messaging` needs the same ones and must not read them twice
 * with two different predicates.
 */
export async function serializeUserProfile(
  ctx: DataContext,
  profile: usersRepo.UserProfileRow,
  rel: UserRelationship,
  scope: ProfileScope,
): Promise<UserProfile> {
  const [counts, groups, groupCount, membership, affiliation, coverIsPublic, badges, contact] =
    await Promise.all([
    authRepo.countProfilePosts(ctx, profile.id),
    // One extra row, so `hasMoreGroups` is honest without a second COUNT —
    // the same trick every cursor page in the surface uses (§1.3).
    authRepo.listProfileGroups(ctx, profile.id, PROFILE_GROUP_LIMIT + 1),
    authRepo.countProfileGroups(ctx, profile.id),
    scope.groupId == null
      ? Promise.resolve(null)
      : authRepo.findProfileGroupMembership(ctx, profile.id, scope.groupId),
    scope.groupId == null
      ? Promise.resolve(null)
      : authRepo.findAffiliation(ctx, profile.id, scope.groupId),
    /**
     * THE COVER'S TIER — asked, not assumed
     * `coverUrl` is `mediaUrlV1OrNull` now: inside `/api/v1`, so it survives
     * §2.14's deletion of `/theta/*`, and signed when the upload is protected
     * tier. `src/data/media.ts` puts `user_profiles.cover_image_id` in the
     * unconditional-PUBLIC column — a profile's RLS policy is `USING (true)`
     * — so this will answer `true` for every cover that exists, and it is
     * still ASKED rather than hardcoded `true`: the one thing that must never
     * happen here is an unsigned URL for an upload the derived predicate calls
     * protected, and hardcoding is the only way to produce one. It rides in
     * the `Promise.all` the document already runs, so it is not a round trip.
     */
    profile.coverImageId == null
      ? Promise.resolve(false)
      : isPublicTier(ctx, profile.coverImageId),
    // Contracts §6. Empty with THETA_INTEROP off.
    profileBadgesFor(ctx, profile.id),
    // Kontakter (OSO-2339): the viewer's own relation, never anybody else's;
    // `none` for two people who cannot be contacts (an organisation, a vouch).
    mayBeContacts(rel)
      ? contactsRepo.stateWith(ctx, rel.viewerId, profile.id)
      : Promise.resolve({ state: "none" as const, requestId: null }),
  ]);
  const organisation = profile.isOrganisation
    ? ((await organisationsRepo.factsByUserIds(ctx, [profile.id])).get(profile.id) ?? null)
    : null;
  // "Verificeret af <organisation>" (drizzle/0217, OSO-2344).
  const vouchedBy = profile.isOrganisation
    ? []
    : ((await organisationVouchesRepo.vouchedByForUsers(ctx, [profile.id])).get(profile.id) ?? []);

  const hasMoreGroups = groups.length > PROFILE_GROUP_LIMIT;
  const shown = hasMoreGroups ? groups.slice(0, PROFILE_GROUP_LIMIT) : groups;
  // Asked, not derived from the group's privacy — see the cover note above.
  const publicCovers = await publicTierSet(ctx, shown.map((g) => g.coverImageId));
  return {
    id: profile.id,
    // O-21: no `username`, and `displayName` rather than the raw column, so a
    // person with no name is not a person with no label.
    name: displayName(profile),
    // The stored halves, RAW (OSO-430) — the profile editor's seed, so no
    // `Bruger {id}` substitute here.
    firstName: profile.firstName,
    lastName: profile.lastName,
    avatar: avatarObject({
      name: displayName(profile),
      avatarUploadId: profile.avatarUploadId,
    }),
    // `cover`, not `full` — see COVER_VARIANT in `modules/media/variants.ts`.
    coverUrl: mediaUrlV1VariantOrNull(
      profile.coverImageId,
      COVER_VARIANT,
      coverIsPublic,
    ),
    bioText: profile.bioText,
    baseLocation: profile.baseLocation,
    links: profile.links,
    createdAt: profile.createdAt.toISOString(),
    mitIdVerifiedAt: profile.mitIdVerifiedAt?.toISOString() ?? null,
    thetaVerifiedAt: profile.thetaVerifiedAt?.toISOString() ?? null,
    verifiedName: wireVerifiedName(profile),
    verificationBadges: badges,
    postCount: counts.topics,
    commentCount: counts.comments,
    groups: shown.map((g) => ({
      ...groupSummary(g),
      role: g.role,
      // The cover's square (OSO-1429): both clients draw it as a 40 px tile.
      // It was `card`, the 3:1 picture 512 px wide.
      coverImageUrl: mediaUrlV1VariantOrNull(
        g.coverImageId,
        SQUARE_VARIANT_2X,
        publicCovers.has(g.coverImageId ?? 0),
      ),
    })),
    hasMoreGroups,
    groupCount,
    /**
     * BUILT FROM THE MEMBERSHIP'S OWN ROW, not from the group array above.
     *
     * It used to read the group's summary out of `shown` — the array this
     * function had just TRUNCATED at `PROFILE_GROUP_LIMIT` — so a subject with
     * more than 25 visible groups reported `membershipInGroup: null` for a
     * membership that was perfectly visible, which the client renders by
     * dropping the role badge and the "medlem her siden" line. The comment
     * that stood here said the disagreement "cannot happen today"; the cap two
     * lines above is exactly what made it happen. `findProfileGroupMembership`
     * already INNER JOINs `groups` under the same predicate, so it names the
     * group itself and there is nothing left to look up.
     */
    membershipInGroup: membership
      ? {
          group: groupSummary(membership.group),
          role: membership.role as "member" | "moderator" | "admin",
          joinedAt: membership.joinedAt?.toISOString() ?? null,
        }
      : null,
    affiliation: affiliation
      ? groupSummary(affiliation)
      : null,
    can: userCapabilities(rel),
    isBot: profile.isBot,
    contactState: contact.state,
    contactRequestId: contact.requestId,
    organisation: organisation
      ? {
          officialName: organisation.officialName,
          cvr: organisation.cvr,
          verifiedBy: organisation.method === "mitid_erhverv" ? "mitidErhverv" : "theta",
          verified: organisation.verified,
        }
      : null,
    vouchedBy,
  };
}

/**
 * The relationship facts every decision about a person is made from.
 *
 * ONE read each, all scoped to the single subject, so the profile document
 * and `GET /users/{id}/messaging` compute their answers from identical inputs.
 * `sharedGroupsFor` already excludes the viewer themself and already applies
 * `groupVisible`, so "shares a group with myself" is `false` and the `self`
 * arm of `messagingVerdict` is what answers for it.
 *
 * SIGNED-IN CALLERS ONLY, since OSO-695: `GET /users/{id}` throws its 401
 * before reaching this, `GET /users/{id}/messaging` is `AUTHENTICATED`, and
 * the invite route's `resolveInvitee` sits behind a group-admin gate. The
 * throw below is the type-level seam that keeps `UserRelationship.viewerId`
 * a plain `number`; it is not a reachable arm today.
 */
export async function loadRelationship(
  ctx: DataContext,
  subjectId: number,
): Promise<UserRelationship> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) throw new Problem("unauthenticated");

  const [shared, block, facts] = await Promise.all([
    dmsRepo.sharedGroupsFor(ctx, [subjectId]),
    usersRepo.findBlock(ctx, viewerId, subjectId),
    usersRepo.findMessagingFacts(ctx, viewerId, subjectId),
  ]);

  return {
    subjectId,
    viewerId,
    sharesGroup: (shared.get(subjectId)?.length ?? 0) > 0,
    ...facts,
    isBlockedByViewer: block != null,
  };
}

export function serializeBlock(row: usersRepo.BlockRow): Block {
  return { user: row.user, createdAt: row.createdAt.toISOString() };
}

/**
 * The `Me.profile` stanza (§2.2 #13).
 *
 * EXPORTED FOR `buildMe()` IN src/routes/v1/session.ts, which this domain does
 * not own. See the note on `MeProfileSchema` in src/schemas/user.ts: `Me` must
 * carry these fields for `PATCH /me`'s answer to be authoritative, and the
 * schema and `buildMe` have to gain them in the SAME change or `GET /me` fails
 * response serialization. One repository read, inside the transaction
 * `buildMe` already holds.
 *
 * It reads through `findUserProfileById`, so a user who has never opened their
 * settings gets the column defaults rather than a 404 — the read does not
 * create the row (§1.6: no GET has side effects).
 */
export async function buildMeProfile(
  ctx: DataContext,
  userId: number,
): Promise<MeProfile> {
  const row = await usersRepo.findUserProfileById(ctx, userId);
  if (!row) {
    return {
      bioText: null,
      coverUrl: null,
      baseLocation: null,
      mitIdVerifiedAt: null,
      thetaVerifiedAt: null,
    };
  }
  return {
    bioText: row.bioText,
    // The v1 builder, tier asked rather than assumed — see the note on
    // `coverIsPublic` in `serializeUserProfile`.
    coverUrl: mediaUrlV1VariantOrNull(
      row.coverImageId,
      COVER_VARIANT,
      row.coverImageId != null && (await isPublicTier(ctx, row.coverImageId)),
    ),
    baseLocation: row.baseLocation,
    mitIdVerifiedAt: row.mitIdVerifiedAt?.toISOString() ?? null,
    thetaVerifiedAt: row.thetaVerifiedAt?.toISOString() ?? null,
  };
}

/** The profile row's confirmed name, as others see it: the source, never the legal name. */
function wireVerifiedName(row: {
  verifiedLegalName: string | null;
  verifiedNameSource: string | null;
}): { source: "mitid" | "theta" } | null {
  if (row.verifiedLegalName == null) return null;
  return { source: row.verifiedNameSource === "theta" ? "theta" : "mitid" };
}

/**
 * THE ONE BUILDER FOR THE `UserSummary` STANZA — ruling O-21
 *
 * Every v1 representation that names a person embeds this shape: a post's
 * author, a comment's author, a document's publisher, a reactor, a DM
 * participant, a notification actor, a search hit. Before O-21 each site built
 * the object inline, and each one spelled `name: row.authorName` — which was
 * survivable only because `username` was there as a fallback.
 *
 * With the handle gone that inline spelling is a person with no label, so the
 * construction moves HERE and the sites call this. `displayName()` is applied
 * exactly once, which is what makes `name` non-nullable on the wire: the
 * server always writes a label, so no client needs a null branch and no two
 * clients can invent different ones.
 *
 * `avatarUploadId` is the only avatar input. The old `avatarObject({username})`
 * signature took the handle to build a letter-avatar URL from it; the letter
 * avatar is now derived from the label, so the handle is not needed for that
 * either.
 */
export function userSummary(row: {
  id: number;
  name: string | null;
  avatarUploadId: number | null;
  /**
   * REQUIRED, not defaulted — same reasoning as `serializePoll`'s/
   * `serializePostComment`'s `viewer`: a default would let a new call site
   * mislabel a bot as a person (or vice versa) by omission. Pass the real
   * `users.is_bot` column where the row can carry a bot as its subject (a
   * post/comment author, a DM message author/participant); pass `false`
   * literally everywhere else in v1, since nothing else can be a bot yet.
   */
  isBot: boolean;
  /**
   * REQUIRED, like `isBot`: `users.name_verified` (drizzle/0199). A default
   * would let a reader that forgot the column hide the badge of a person
   * whose name is confirmed. Every row that names a person selects it.
   */
  nameVerified: boolean;
  /** `users.is_organisation` where the row carries it (drizzle/0216); left off the wire otherwise. */
  isOrganisation?: boolean | null | undefined;
}): {
  id: number;
  name: string;
  avatar: { small: string; medium: string; large: string };
  isBot: boolean;
  nameVerified: boolean;
  isOrganisation?: boolean;
} {
  const label = displayName(row);
  return {
    id: row.id,
    name: label,
    avatar: avatarObject({ name: label, avatarUploadId: row.avatarUploadId }),
    isBot: row.isBot,
    nameVerified: row.nameVerified,
    // Only when it is one, as `toUserSummary` (src/data/users.ts) does.
    ...(row.isOrganisation ? { isOrganisation: true } : {}),
  };
}
