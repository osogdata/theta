import type { FastifyInstance } from "fastify";
import { joinRequirementsFor } from "../../modules/interop/verification/rules.ts";
import { z } from "zod";
import {
  contentRepo,
  discoveryRepo,
  eventsRepo,
  groupChatRepo,
  groupRulesRepo,
  groupsRepo,
  LockScope,
  lockActor,
  notificationsRepo,
  uploadsRepo,
  usersRepo,
} from "../../data/index.ts";
import type { FeedSort } from "../../data/content.ts";
import type { DataContext } from "../../data/context.ts";
import type { Privacy } from "../../data/groups.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  groupExists,
  groupVisible,
  PUBLIC,
} from "../../http/define-route.ts";
import { ok, okPage, unchanged } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import { stateHit, stateOfParts, stateWithMedia } from "../../http/state.ts";
import { canAdminister } from "../../modules/groups/access.ts";
import { areaCentre, areasAt, areaTier, type Point } from "../../modules/places/areas.ts";
import { areasAround, viewerAreasOf } from "../../modules/groups/rank.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import {
  accessRowFromGroupRow,
  groupRender,
  groupSummary,
  serializeGroup,
  serializeGroupStats,
} from "../../modules/groups/serialize.ts";
import { mediaUrlV1VariantOrNull } from "../../modules/media/sign-url.ts";
import { isPublicTier, publicTierSet } from "../../modules/media/tier.ts";
import { forgetPublicMedia } from "../../modules/media/cache.ts";
import { serializeAttachment } from "../../modules/content/serialize.ts";
import { scopeAdmits } from "../../modules/uploads/scope.ts";
import {
  assembleCards,
  viewerForGroup,
} from "../../modules/content/assemble.ts";
import {
  composePost,
  pictureDescriptions,
  moderationVerdict,
  pollDefinitionIssues,
  rejectBodyPolls,
} from "../../modules/content/write.ts";
import {
  notifyModerationVerdict,
} from "../../modules/notifications/producers.ts";
import { publishPost } from "../../modules/content/publish.ts";
import {
  CreateGroupBodySchema,
  GROUP_SORTS,
  type Group,
  type GroupAudience,
  GroupCountSchema,
  GroupLocationSchema,
  GroupPointSchema,
  GroupSchema,
  GroupStatsSchema,
  locationTokenField,
  NearbyGroupsSchema,
  READ_ONLY_GROUP_FIELDS,
  UpdateGroupBodySchema,
} from "../../schemas/groups.ts";
import { GroupAttachmentSchema } from "../../schemas/group-attachments.ts";
import { CreatePostBodySchema, PostCardSchema } from "../../schemas/posts.ts";
import { groupBotRoutes } from "./group-bots.ts";
import { inviteLinkRoutes } from "./invite-links.ts";
import { inviteRoutes } from "./invites.ts";
import { membershipRoutes } from "./memberships.ts";
import { audienceOnTopLevel, subgroupRoutes } from "./subgroups.ts";
import { MAX_GROUP_DEPTH } from "../../modules/groups/tree.ts";
import problemMessages from "../../messages/problems.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";
import { storedCard } from "../../lib/group-sidebar-card.ts";
import sharedMessages from "../../messages/shared.ts";
import httpMessages from "../../messages/http.ts";
import { requireParticipation } from "../../modules/groups/suspension.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";

/** The per-day caps on new groups (`POST /groups`): ones the lists show, and Skjulte ones. */
export const LISTED_GROUPS_PER_DAY = 10;
export const HIDDEN_GROUPS_PER_DAY = 50;

/**
 * Whether a group shows in the lists outsiders read (Udforsk, search): not
 * Skjult, and top-level or an `open` sub-group. A members-only sub-group is
 * seen only by the parent's members (0136), so it counts as hidden. The SQL
 * twin is in `groupsRepo.countGroupsCreatedSince`.
 */
function isListed(privacy: Privacy, parentId: number | null, audience: GroupAudience | null | undefined): boolean {
  return privacy !== "secret_group" && (parentId == null || audience === "open");
}

/**
 * NEW GROUPS A DAY (2026-12-07): one account made 118 public groups in an
 * hour, named after parties, the royal house and companies, the night Theta
 * was in the news. What hurts is the lists, so the tight cap is on groups they
 * show (`isListed`: public and private, open sub-groups too):
 * `LISTED_GROUPS_PER_DAY`. Skjulte groups and members-only sub-groups are
 * only seen by members: `HIDDEN_GROUPS_PER_DAY`. 2026-12-10: a members-only
 * sub-group counted as listed, and an organisation setting up its local
 * branches under one parent was stopped after nine. Refuses with
 * `429 rateLimited` when `newListed`/`newHidden` more would cross a cap.
 *
 * Takes the member's own advisory lock first, so parallel requests are
 * counted one after another and a script cannot race past the cap. Call it
 * inside the transaction that then writes. Theta's staff are not capped.
 */
async function refuseOverGroupCaps(
  ctx: DataContext,
  user: { id: number; admin: boolean; moderator: boolean },
  newListed: number,
  newHidden: number,
): Promise<void> {
  if (user.admin || user.moderator || (newListed === 0 && newHidden === 0)) return;
  await lockActor(ctx, LockScope.groupCreation, user.id);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const made = await groupsRepo.countGroupsCreatedSince(ctx, user.id, since);
  if (newListed > 0 && made.listed + newListed > LISTED_GROUPS_PER_DAY) {
    throw new Problem("rateLimited", { message: t(groupMessages).listedGroupsPerDay(LISTED_GROUPS_PER_DAY) });
  }
  if (newHidden > 0 && made.hidden + newHidden > HIDDEN_GROUPS_PER_DAY) {
    throw new Problem("rateLimited", { message: t(groupMessages).hiddenGroupsPerDay(HIDDEN_GROUPS_PER_DAY) });
  }
}

/**
 * THE GROUP PAGE — spec §4.2, "the single best slice to prove the pipeline"
 *
 * Three of the slice's four endpoints live here. They were chosen because
 * between them they exercise every mechanism the rest of the port will
 * inherit, and because the fourth (`PUT /posts/{id}/reaction`, in ./posts.ts)
 * is the one mutation whose response is authoritative enough to splice.
 *
 *   GET  /groups/{ref}          the PAGE rule — a private or Skjult group's
 *                               shell is 200 for a stranger (OSO-932)
 *   GET  /groups/{ref}/posts    the CONTENT rule — the same private group's
 *                               posts are 404 for that same stranger, and the
 *                               404 is byte-identical to a group that does not
 *                               exist. That is the PR #107 regression test.
 *   POST /groups/{ref}/posts    a WRITE, so the refusal is a 403 and not a
 *                               404 (§1.5); attachments are rows; the
 *                               `Idempotency-Key` is required and honoured.
 *
 * SLUG OR ID IN ONE SEGMENT (D8). `{ref}` is `1487` or `gnf`, resolved by the
 * visibility guard before any handler runs, which is what deletes
 * `useGroupBySlug` and the by-slug -> id -> request waterfall behind it. The
 * disambiguation is a database invariant (`groups_legacy_slug_not_numeric`,
 * drizzle/0012), not a heuristic here. Since OSO-883 only a group that existed
 * then HAS a slug — the old one, kept so its links resolve; clients address a
 * group by id.
 *
 * WHAT IS NOT HERE. No `?include=`, no view layer, no `member_avatars` on the
 * group. Every independently-paginated region is its own request (D9).
 */

/** `422 groupTooDeep` on `path` (OSO-1375): the tree would pass `maxGroupDepth`. */
function groupTooDeep(path: string): Problem {
  return new Problem("groupTooDeep", {
    fields: [{ path, code: "groupTooDeep", message: t(problemMessages).groupTooDeep }],
  });
}

/**
 * Refuse a group cover the caller did not upload FOR a cover (OSO-2229).
 *
 * Ownership alone is not enough (§1.11): a cover is shown with the group, a
 * public group's to anyone, so a file uploaded for a conversation or a
 * private group must not become one just because the same person made it.
 * Admitted on an update (`groupId` given): `cover` for THIS group, what the
 * settings screens declare. On a create (`groupId` null): `avatar`, what both
 * create forms declare because the group has no id yet. `legacy` rows pass
 * (`scopeAdmits`), so every migrated file stays usable.
 *
 * One answer for every failure, as the event cover's (`resolveCover`):
 * telling "not yours" from "wrong scope" would be an oracle over upload ids.
 */
async function requireGroupCover(
  ctx: DataContext,
  userId: number,
  uploadId: number,
  groupId: number | null,
): Promise<void> {
  const upload = await uploadsRepo.findById(ctx, uploadId);
  const admitted =
    upload != null &&
    upload.userId === userId &&
    (groupId == null
      ? scopeAdmits(upload, { scope: "avatar", target: null })
      : scopeAdmits(upload, { scope: "cover", target: groupId }));
  if (!admitted) {
    throw new Problem("attachmentNotOwned", {
      fields: [
        {
          path: "coverImageUploadId",
          code: "notOwned",
          message: t(sharedMessages).fileNotFoundOrNotOwned,
        },
      ],
    });
  }
}

const RefParams = z.object({
  /** A group id or a group slug (D8). Resolved by the visibility guard. */
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const FEED_SORTS = ["newest", "recent_comments", "popular"] as const;

/**
 * The group feed's cadence hint (§1.10 / D12).
 *
 * The screen polls at 1 Hz today, hard-coded in `useGroupFeed.ts`. One second
 * is kept — this is the surface where "did somebody just post" is the whole
 * point — but it is now a number the SERVER sends, so changing it is a deploy
 * rather than an App Store release. The conditional read is what makes 1 Hz
 * affordable: in the steady state each tick is one fingerprint query and a
 * `data: null`.
 */
const FEED_POLL_AFTER_MS = 1_000;

const FeedQuery = z.strictObject({
  sort: z.enum(FEED_SORTS).optional(),
  ...paginationFields,
  /** §1.10. A stale or unknown token simply MISSES and gets the document. */
  ifChanged: z.string().optional(),
});

/**
 * `?public=true` — "KUN OFFENTLIGE" (OSO-1430): only groups with public
 * privacy, whether or not joining needs approval (the cards' "Offentlig").
 * On every read the /grupper list and map draw from — `/groups`,
 * `/group-count`, `/group-locations`, `/group-points`, `/groups/near` — so the
 * list, its count and the map agree. Only `true`: leave it out for every
 * group, rather than send a `false` the server would have to read as "no
 * filter" (§1.4).
 */
const publicOnlyField = z
  .literal("true")
  .transform(() => true)
  .optional()
  .meta({ description: "`true`: only groups with public privacy (Kun offentlige)." });

/**
 * `GET /groups`'s filter set (§1.4 — STRICT, so `?statuss=` is a
 * `400 unknownParameter` rather than a silently unfiltered list).
 *
 * `?member=me` rather than `?mine=true`: the parameter names the RELATIONSHIP,
 * which leaves room for the other values that relationship can take without a
 * second boolean that has to be mutually exclusive with the first.
 */
const GroupListQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(GROUP_SORTS).optional(),
  /** A group ref (id or slug), or the literal `none` for top-level only. */
  parent: z.string().min(1).optional(),
  /**
   * OSO-1452 (D14): every live descendant of this group (a ref), at any
   * depth, listed to the viewer, in TREE PRE-ORDER (a parent before its
   * children, siblings by `createdAt` then id). One page, never paginated:
   * `sort`, `limit` and `cursor` are ignored, at most 500 rows, and
   * `page.hasMore` is true only when that cap cut the list. Not with `parent`.
   */
  ancestor: z.string().min(1).optional(),
  /**
   * `me`: the groups the viewer is an active member of. `invited`: the listed
   * groups the viewer has an open invitation to (OSO-1505); a Skjult one's
   * invitation opens by its e-mail link only. `following`: the public
   * groups the viewer follows (OSO-1524), the side menu's Følger.
   */
  member: z.enum(["me", "invited", "following"]).optional(),
  /**
   * Only groups that can be put on the map — the explore map's dataset.
   *
   * `false` NOW MEANS `false`. It used to be read as `if (filters.hasLocation)`
   * in the repository, so `?hasLocation=false` passed the enum, reached the
   * query and was ignored — a parameter the caller sent, the schema accepted
   * and the answer did not honour, which is the §1.4 failure spelled with a
   * valid value instead of an unknown key.
   */
  hasLocation: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  /** Only groups with (`true`) or without (`false`) a pin (OSO-1342); `false` pairs with `/group-points`. */
  hasPoint: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  /**
   * The DRILL-DOWN half of `GET /group-locations`: the groups at ONE place.
   *
   * A facet row says "4 groups in kommune:0101"; this is how a client gets
   * those four. The two run one predicate, so the count and the list cannot
   * disagree — see `GroupListFilters.location`.
   */
  location: locationTokenField.optional(),
  public: publicOnlyField,
  ...paginationFields,
});

/** `GET /group-count`: `?parent=`, `?q=` and `?public=` as on `/groups` and `/group-locations`. */
const GroupCountQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  parent: z.string().min(1).optional(),
  public: publicOnlyField,
});

/** `GET /group-locations`. `?parent=`, `?q=` and `?public=` behave exactly as they do on `/groups`. */
const GroupLocationQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  parent: z.string().min(1).optional(),
  public: publicOnlyField,
  /** `false`: only the area-only groups, so the map's pins (`/group-points`) are not counted twice (OSO-1342). */
  hasPoint: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  ...paginationFields,
});

/** `GET /group-points`: `?parent=`, `?q=` and `?public=` as on `/group-locations`, with the standard page limit. */
const GroupPointQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  parent: z.string().min(1).optional(),
  public: publicOnlyField,
  ...paginationFields,
});

const AttachmentQuery = z.strictObject({
  kind: z.enum(["image", "video"]).optional(),
  ...paginationFields,
});

/**
 * A GROUP HAS AN AREA OR A PIN (OSO-1329: one "Placering" field).
 *
 * A point in the body (in Denmark, else `pinOutsideDenmark` on `point`) sets
 * the pin, and the area becomes the pin's kommune; a `baseLocation` beside it
 * is ignored. Without a point, an area that differs from the stored one sets
 * that area and clears the pin; an echo of the stored area changes nothing,
 * since the forms send it back with unrelated edits. `point: null` clears the
 * pin and keeps the area (a pinned group's is the pin's kommune).
 * Returns the columns to write; an absent key is left alone.
 */
function resolvePin(
  body: { baseLocation?: string | null | undefined; point?: Point | null | undefined },
  existing: { baseLocation: string | null },
): { baseLocation?: string | null; point?: Point | null } {
  if (body.point) {
    const kommune = areasAt(body.point).find((a) => a.startsWith("kommune:"));
    if (!kommune) {
      throw new Problem("pinOutsideDenmark", {
        fields: [{ path: "point", code: "pinOutsideDenmark", message: t(groupMessages).pinOutsideDenmark }],
      });
    }
    return { baseLocation: kommune, point: body.point };
  }
  const out: { baseLocation?: string | null; point?: Point | null } = {};
  if (body.point === null) out.point = null;
  if (body.baseLocation !== undefined && body.baseLocation !== existing.baseLocation) {
    out.baseLocation = body.baseLocation;
    out.point = null;
  }
  return out;
}

export async function groupRoutes(app: FastifyInstance): Promise<void> {
  /* the shell */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref",
    // EXISTENCE, not content: a private group's shell is readable by a
    // stranger, because applying to join it is the product.
    visibility: groupExists,
    summary: "Én gruppe, med indstillinger, medlemskab og rettigheder.",
    description:
      "`{ref}` is the group's numeric id or its slug (D8). A private or " +
      "Skjult (`secret_group`) group answers 200 here and 404 on its posts. " +
      "A Skjult group's legacy slug or old number resolves only for its " +
      "members, and is otherwise a 404 identical to a group that does not exist.",
    schema: { params: RefParams },
    response: { data: GroupSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;

      const group = await request.data(async (ctx) => {
        const row = await groupsRepo.findGroupById(ctx, access.groupId);
        // The guard already resolved this id under the same rule, so `null`
        // here means the row went away between two transactions. Same answer.
        if (!row) throw new Problem("notFound");
        const requirement = (await joinRequirementsFor(ctx, [row.id])).get(row.id) ?? null;
        return serializeGroup(row, access, viewerId, await coverIsPublic(ctx, row), requirement, await groupRender(ctx, [row]));
      });

      return ok(group);
    },
  });

  /* the feed */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/posts",
    // CONTENT. This is the line PR #107 was on the wrong side of.
    visibility: groupVisible,
    pollable: true,
    summary: "Gruppens opslag, nyeste først. Kan pollet med ?ifChanged=.",
    description:
      "Cursor-paginated (§1.3). Pollable (§1.10): pass the previous " +
      "`meta.state` as `?ifChanged=` and receive `{data: null, meta: " +
      "{unchanged: true}}` while nothing the page renders has changed. " +
      "Anonymous works for a public group; for a private one this is a 404 " +
      "that is byte-identical to a nonexistent group's.",
    schema: { params: RefParams, querystring: FeedQuery },
    response: { collection: PostCardSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const sort: FeedSort = request.query.sort ?? "newest";
      const limit = limitOf(request.query);

      /**
       * §1.3: the cursor is fingerprinted against the sort AND the filter set,
       * so a cursor from `sort=newest` fed into `sort=popular` is a
       * `400 cursorMismatch` rather than a subtly wrong page. The group is in
       * the fingerprint too — a cursor is not portable between feeds.
       */
      const fingerprint = cursorFingerprint("groupPosts", access.groupId, sort);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const viewer = viewerForGroup(access, request.viewer.id);

      const result = await request.data(async (ctx) => {
        // The state token is computed from a VERSION COUNTER, not from the
        // payload: building the payload is the cost the conditional read
        // exists to avoid (src/http/state.ts). OSO-1668: the counter replaced
        // `groupFeedFingerprint`, whose ~25 aggregates ran on every poll and
        // saturated the database at launch-test load. Triggers bump it on
        // every write to anything the cards render (migration 0166), so the
        // elements are no longer enumerated here — but the viewer-specific
        // inputs below still are, because no group write moves them.
        const feed = await contentRepo.groupFeedVersion(ctx, access.groupId);
        const muteMark = await notificationsRepo.postMuteMark(ctx);
        const state = stateOfParts(
          "groupPosts",
          "v2",
          access.groupId,
          sort,
          limit,
          request.query.cursor ?? "",
          // The viewer's own relationship: it decides `can` on every card and
          // `mine` on every reaction, and it can change without a post moving.
          request.viewer.id ?? 0,
          access.status ?? "",
          access.role ?? "",
          String(access.parentAdmin),
          feed.version,
          // A poll crossing `close_at` flips its card and writes nothing.
          feed.pollsClosed,
          // `bookmarked` on a card: the viewer's own, private, so not a group
          // write the counter may see.
          feed.bookmarkMark,
          // OSO-1640: `notificationsMuted` on every card — the viewer's own
          // mutes, which are not group writes.
          muteMark,
        );

        /**
         * `stateHit`, not `===`. A group feed's attachments are SIGNED for any
         * private or secret group, and a signature is part of what the
         * response renders: the token carries the earliest `exp` in the page
         * so a polling client is told to re-read before the images on its
         * screen start 404ing (src/http/state.ts). The echoed token is the
         * CLIENT'S, because the deadline that matters is the one attached to
         * the payload they are still holding.
         */
        if (stateHit(request.query.ifChanged, state)) {
          return { state: request.query.ifChanged as string, page: null };
        }

        const page = await contentRepo.groupFeedPage(ctx, access.groupId, {
          sort,
          limit,
          after,
        });
        const cards = await assembleCards(ctx, page.rows, viewer);
        return { state: stateWithMedia(state, cards), page, cards };
      });

      if (!result.page) {
        return unchanged(result.state, FEED_POLL_AFTER_MS);
      }

      return okPage(
        result.cards ?? [],
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
        { state: result.state, pollAfterMs: FEED_POLL_AFTER_MS },
      );
    },
  });

  /* the write */

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/posts",
    /**
     * EXISTENCE, not content, and this is the one place the two rules diverge
     * from "reads use content, everything else follows".
     *
     * §1.5: a denied READ is a 404, a denied WRITE is a 403. A non-member of a
     * PRIVATE group is looking at that group's shell right now — answering
     * their post attempt with a 404 would invent a secret out of a group in
     * front of them. So the guard applies the weaker rule and the handler
     * refuses with `403 membershipRequired`.
     */
    visibility: groupExists,
    status: 201,
    summary: "Skriv et opslag i gruppen.",
    description:
      "Requires an `Idempotency-Key` header (D13): a replay of the same key " +
      "with the same body returns the original post and `meta.idempotentReplay`, " +
      "and the same key with a different body is a 409. Attachments are " +
      "upload ids, not markdown tokens (§1.12).",
    schema: { params: RefParams, body: CreatePostBodySchema },
    response: { data: PostCardSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      const { access } = requireGroupScope(request);
      const body = request.body;

      // A write is refused with a 403, not a 404 — see the visibility note.
      // An ACTIVE membership row, not an effective one: an inherited parent
      // admin may moderate a sub-group they never joined and may not post in
      // it as a member, which is what the RLS write policies also say. A
      // suspended member is one, and is told until when (OSO-1105).
      requireParticipation(access, t(groupMessages).memberToPost);

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);
      const viewer = viewerForGroup(access, user.id);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            const group = await contentRepo.findGroupForWrite(ctx, access.groupId);
            if (!group) throw new Problem("notFound");

            /**
             * §1.12: `isAnonymous` is a REQUEST FIELD and a group that forbids
             * it answers `422 anonymousNotAllowed`. The old controller
             * silently dropped the flag instead, which is a UI promising
             * something the server does not keep — and the promise here is
             * that nobody learns who wrote it.
             */
            if (body.isAnonymous === true && !group.allowAnonymousPosts) {
              throw new Problem("anonymousNotAllowed");
            }

            const composed = await composePost(ctx, {
              raw: body.bodyMarkdown,
              title: body.title,
              anonymous: body.isAnonymous,
              // The write path still speaks the repository's snake_case shape.
              attachments: body.attachments?.map((a) => ({
                upload_id: a.uploadId,
                alt_text: a.altText,
              })),
              allowAnonymous: group.allowAnonymousPosts,
              // The group whose `:shortcode:` custom emoji resolve (OSO-431).
              groupId: access.groupId,
              /**
               * §1.11's third condition, and the one that was missing: an
               * upload must be OWNED, UNCONSUMED **and SCOPE-COMPATIBLE**. A
               * file minted for a secret group cannot be attached here, which
               * is what stopped the cross-scope attach that flipped it to
               * public tier. See `contentRepo.findUploads`.
               */
              attachmentScope: { scope: "group", target: access.groupId },
              /**
               * §1.12: A POLL IS ROWS HERE, NOT BBCODE IN THE BODY. Until
               * now the only way to create one on /api/v1 was to write a
               * `[poll]` block into `bodyMarkdown` and let `composePost`
               * parse it back out — a side channel no generated client could
               * discover, while `PostCard.polls` was already on the wire.
               */
              pollSource: "rows",
              ...(body.polls !== undefined ? { polls: body.polls } : {}),
            });

            rejectBodyPolls(composed.bodyPollCount);
            const pollIssues = pollDefinitionIssues(body.polls ?? []);
            if (pollIssues.length > 0) {
              throw new Problem("validationFailed", { fields: pollIssues });
            }

            /**
             * ATTACHMENTS ARE VERIFIED, NOT TRUSTED (§1.11). `composePost`
             * silently drops an upload id the viewer cannot see; here that
             * silence becomes `422 attachmentNotOwned`, per field, because a
             * composer that posted without the picture the author attached is
             * a bug the author cannot see and cannot report.
             */
            const requested = body.attachments ?? [];
            if (requested.length !== composed.attachments.length) {
              const kept = new Set(composed.attachments.map((a) => a.uploadId));
              throw new Problem("attachmentNotOwned", {
                fields: requested
                  .map((a, index) => ({ a, index }))
                  .filter(({ a }) => !kept.has(a.uploadId))
                  .map(({ index }) => ({
                    path: `attachments.${index}.uploadId`,
                    code: "notOwned" as const,
                    message: t(sharedMessages).fileNotFoundOrNotOwned,
                  })),
              });
            }

            if (
              composed.bodyRaw.trim() === "" &&
              composed.attachments.length === 0 &&
              composed.polls.length === 0
            ) {
              throw new Problem("bodyEmpty");
            }

            const verdict = await moderationVerdict(ctx, {
              groupId: access.groupId,
              moderationMode: group.moderationMode,
              role: access.role,
              text: composed.bodyRaw,
              descriptions: pictureDescriptions(composed),
            });

            const post = await contentRepo.insertPost(
              ctx,
              {
                groupId: access.groupId,
                parentId: null,
                authorId: user.id,
                bodyRaw: composed.bodyRaw,
                bodyHtml: composed.bodyHtml,
                bodyBlocks: composed.bodyBlocks,
                title: composed.title,
                isAnonymous: composed.isAnonymous,
                // OSO-568: the link whose preview the author closed in the
                // composer, or `null`. Stored, because the card is derived at
                // read time and there is nothing else to read the intent off.
                dismissedLinkPreviewUrl: body.dismissedLinkPreviewUrl ?? null,
                hidden: verdict?.hold ?? false,
              },
              composed.attachments,
              composed.mentionUserIds,
            );
            await contentRepo.replacePolls(ctx, post.id, composed.polls);

            if (verdict) {
              await contentRepo.flagPostForReview(ctx, {
                postId: post.id,
                groupId: access.groupId,
                reason: verdict.reason,
              });
              // Which of the two queue sentences is `notifyModerationVerdict`'s
              // call to make, and it is the only caller's job to hand it the
              // verdict — see there for why the dispatch does not live here.
              await notifyModerationVerdict(ctx, {
                postId: post.id,
                groupId: access.groupId,
                verdict,
              });
            }
            /**
             * PUBLISH IT — UNLESS SOMETHING IS STILL BEING TRANSCODED.
             *
             * `insertPost` leaves `published_at` NULL and this is what stamps
             * it and fires the after-effects. For every post with no video —
             * which is very nearly all of them — the call happens inline, in
             * this transaction, and behaviour is exactly what it always was.
             *
             * With a `processing` attachment the route stops here and answers
             * 201 anyway: the row exists, the author can see it, and
             * `settleReferrers` publishes it when the worker is done. The
             * question is asked of the DATABASE rather than of the request,
             * because an edit can change the set and the row is the only place
             * that knows what ended up on it — see `hasPendingAttachments`.
             *
             * A post HELD for review notifies nobody until it is approved
             * (quirk NP5), and `held` carries that in rather than the branch
             * carrying it: a held post is still PUBLISHED — nothing is
             * transcoding — it is merely hidden.
             */
            if (!(await contentRepo.hasPendingAttachments(ctx, post.id))) {
              await publishPost(ctx, {
                postId: post.id,
                actorId: user.id,
                held: verdict?.hold ?? false,
              });
            }

            /**
             * The response is the POST, read back through the same hydration
             * the feed uses, so "what a post looks like" has ONE definition.
             * `findPostAsAuthor` rather than `findFeedItem` because a group in
             * `approval_mode` has just hidden this post pending review, and
             * the author still has to be told what they wrote.
             */
            const row = await contentRepo.findPostAsAuthor(ctx, post.id);
            if (!row) throw new Problem("internalError");
            const [card] = await assembleCards(ctx, [row], viewer);
            if (!card) throw new Problem("internalError");
            return card;
          },
        ),
      );

      void reply.header("Location", `/api/v1/posts/${created.result.id}`);
      return ok(
        created.result,
        created.replay ? { idempotentReplay: true } : {},
      );
    },
  });

  /**
   * THE REST OF THE DOMAIN, registered from here rather than from
   * `routes/v1/index.ts`.
   *
   * `groupRoutes` is what index.ts registers, and these three modules are the
   * same domain: the catalogue and the two writes below, memberships (§2.4)
   * and invitations (§2.5). Registering them as CHILDREN of this plugin puts
   * them inside the /api/v1 scope — the Zod compilers, the problem handler,
   * the client-header guard and `installRouteGuard`'s boot-time visibility
   * check are all inherited by an encapsulated child — so they are guarded
   * exactly as the routes above are, and a route added to any of them without
   * a `visibility` declaration still takes the process down at start-up.
   */
  await app.register(groupCatalogueRoutes);
  await app.register(membershipRoutes);
  await app.register(subgroupRoutes);
  await app.register(inviteRoutes);
  await app.register(inviteLinkRoutes);
  await app.register(groupBotRoutes);
}

/**
 * Group rows to `Group`s for a list: ONE tier statement for every cover and one
 * read for the join requirements, so a page does not cost a read per row. The
 * synthetic access row is projected from columns the rows already selected.
 * Shared by `GET /groups` and `GET /groups/near`.
 */
export async function serializeGroupRows(
  ctx: DataContext,
  rows: groupsRepo.GroupRow[],
  viewerId: number | null,
): Promise<Group[]> {
  const publicCovers = await publicTierSet(ctx, rows.map((row) => row.coverImageId));
  // Contracts §6, one batched read for the page, like the covers.
  const requirements = await joinRequirementsFor(ctx, rows.map((row) => row.id));
  const render = await groupRender(ctx, rows);
  return rows.map((row) =>
    serializeGroup(
      row,
      accessRowFromGroupRow(row),
      viewerId,
      row.coverImageId != null && publicCovers.has(row.coverImageId),
      requirements.get(row.id) ?? null,
      render,
    ),
  );
}

/** `GET /groups/near`: both or neither of the coordinates. */
const coordinate = (max: number) =>
  // An empty value is absent: `z.coerce.number()` would read "" as 0.
  z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().min(-max).max(max).optional());
const GroupNearQuery = z.strictObject({ lat: coordinate(90), lng: coordinate(180), public: publicOnlyField });
const NEAR_LIMIT = 50;

/**
 * THE REST OF §2.3 — discovery, the two writes, the gallery and the stats
 *
 * Registered in a SECOND plugin function rather than appended to the one
 * above: the slice's three operations are §4.2's worked example and are
 * referred to by line from the build log, and a file that grows a thousand
 * lines under them stops being readable as one. Both are registered by
 * `routes/v1/index.ts` and share this file's `RefParams`.
 */
export async function groupCatalogueRoutes(app: FastifyInstance): Promise<void> {
  /* the discovery */

  defineRoute(app, {
    method: "GET",
    url: "/groups",
    /**
     * PUBLIC, and that is a widening. Every legacy listing began with
     * `request.requireUser()`, so the explore page could not be
     * server-rendered for a visitor and the map was signed-in-only — while
     * each individual group's shell has always been anonymously readable.
     * §1.6 makes anonymous a viewer; the LISTED rule in the repository is
     * what keeps Skjult groups out of the answer for everybody outside them.
     */
    visibility: PUBLIC,
    summary: "Find grupper: udforsk, mine grupper, undergrupper og kortet.",
    description:
      "FOUR legacy listings in one collection (§2.14): explore, my groups " +
      "and a parent's sub-groups are `?sort=`, `?member=me` and `?parent=` " +
      "here. Cursor-paged (§1.3), never a `total`. The LISTED rule: a " +
      "private group keeps a shell so it can be found and applied to, a " +
      "Skjult group appears only to its members. The map is the fourth — but its facet " +
      "list with counts is not a boolean `?hasLocation=`, so the aggregate " +
      "is `GET /group-locations` and `?location=<token>` is its drill-down: " +
      "the two run one predicate, so a facet count and the list behind it " +
      "cannot disagree.",
    schema: { querystring: GroupListQuery },
    response: { collection: GroupSchema },
    handler: async (request) => {
      const query = request.query;
      // `favourite` is a DEPRECATED ALIAS of `recommended` (OSO-1430): the
      // installed 1.0.x apps send it by default and old links carry it, and
      // they get Anbefalet without an update. Mapped before the fingerprint,
      // so the two share cursors and a pre-OSO-1430 favourite cursor is a
      // clean `cursorMismatch` (its fingerprint says `favourite`).
      const sort = query.sort === "favourite" ? "recommended" : (query.sort ?? "recent_activity");
      const limit = limitOf(query);
      const viewerId = request.viewer.id;

      if (query.ancestor !== undefined) {
        if (query.parent !== undefined) {
          throw new Problem("badRequest", { message: t(groupMessages).ancestorOrParent });
        }
        const ancestorId = await resolveParentFilter(request, query.ancestor, "ancestor");
        // `none` names no group; an unknown or unlisted ref has no subtree.
        const subtree =
          ancestorId == null || ancestorId < 0
            ? { rows: [], hasMore: false }
            : await request.data(async (ctx) => {
                const found = await groupsRepo.listSubtree(ctx, ancestorId);
                return { rows: await serializeGroupRows(ctx, found.rows, viewerId), hasMore: found.hasMore };
              });
        // One page, no cursor (plan 3.6): clients never page this call.
        return okPage(subtree.rows, {
          nextCursor: null,
          prevCursor: null,
          hasMore: subtree.hasMore,
          limit: groupsRepo.SUBTREE_LIMIT,
        });
      }

      const parentId = await resolveParentFilter(request, query.parent);

      const filters = {
        ...(query.q !== undefined ? { q: query.q } : {}),
        ...(parentId !== undefined ? { parentId } : {}),
        ...(query.member === "me" ? { memberOnly: true } : {}),
        ...(query.member === "invited" ? { invitedOnly: true } : {}),
        ...(query.member === "following" ? { followingOnly: true } : {}),
        ...(query.hasLocation !== undefined ? { hasLocation: query.hasLocation } : {}),
        ...(query.hasPoint !== undefined ? { hasPoint: query.hasPoint } : {}),
        ...(query.location !== undefined ? { location: query.location } : {}),
        ...(query.public ? { publicOnly: true } : {}),
      };

      /**
       * §1.3: the fingerprint covers the sort AND EVERY FILTER. A cursor from
       * `?member=me` fed into the unfiltered list would otherwise be a page of
       * silently wrong rows — the failure nobody reports because it looks like
       * data.
       *
       * AND THE KEY'S VERSION, WHICH IS THE SAME ARGUMENT ONE STEP FURTHER.
       * A filter change moves which rows are in the list; a change to what the
       * SORT KEY MEANS moves where a stored bound lands in it, and the
       * fingerprint cannot tell the difference by itself. OSO-401 re-keyed
       * `?sort=largest` from `GREATEST(live, imported)` to the live count
       * alone, so a cursor minted before that deploy carries a bound like 5000
       * that no live count reaches — the keyset then admits essentially the
       * whole table and "next page" re-serves the top of the list. §1.3's own
       * rule applies: a cursor that cannot mean what it said is `400
       * cursorMismatch`, not a subtly wrong page. Scoped to the one sort whose
       * key moved, so the other three keep paging across the deploy.
       *
       * WHICH IS WHY IT IS SPREAD IN AND NOT PASSED AS `""`. The fingerprint is
       * a hash of the parts JOINED (src/http/cursor.ts), so an extra part
       * shifts the input for EVERY sort even when it is empty — and the secret
       * is the `cursor` purpose key, stable across deploys until a key rotation, so those other cursors do
       * otherwise survive one. A visitor mid-scroll on the default list would
       * have got a `400 cursorMismatch` on "load more" instead of page 2.
       */
      const fingerprint = cursorFingerprint(
        "groups",
        sort,
        ...(sort === "largest" ? ["key:live-members"] : []),
        // Anbefalet's key, (own group, match tier, score), versioned so the
        // next change to it is a new part here. rank-3: the whole key in the
        // cursor again, with the score sealed (`sealKeyPart`).
        ...(sort === "recommended" ? ["key:rank-3"] : []),
        query.q ?? "",
        parentId === undefined ? "" : String(parentId),
        query.member ?? "",
        String(query.hasLocation ?? ""),
        query.location ?? "",
        // Spread in, not passed as `""`: an extra part would shift every
        // pre-deploy cursor's fingerprint (see the note above).
        ...(query.hasPoint !== undefined ? [`hasPoint:${query.hasPoint}`] : []),
        ...(query.public ? ["public"] : []),
      );
      const after = query.cursor ? decodeCursor(query.cursor, fingerprint) : null;

      const page = await request.data(async (ctx) => {
        const result = await groupsRepo.listGroupsPage(ctx, {
          sort,
          limit,
          after,
          filters,
          ...(sort === "recommended"
            ? { viewerAreas: viewerAreasOf(await groupsRepo.findViewerBaseLocation(ctx)) }
            : {}),
        });
        return {
          rows: await serializeGroupRows(ctx, result.rows, viewerId),
          hasMore: result.hasMore,
          last: result.last,
        };
      });

      return okPage(
        page.rows,
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/groups/near",
    visibility: PUBLIC,
    summary: "Nærmest: grupper med et punkt efter afstand, og grupper med kun et område.",
    description:
      "THE 'NÆRMEST' DIRECTORY SORT (OSO-1342). `near` is pinned groups by " +
      "great-circle distance; `inYourArea` is groups with only an area (no pin) " +
      "whose area contains the origin, smallest area first. The origin is " +
      "`?lat=&lng=` (both or neither; never stored), else the centre of the " +
      "signed-in viewer's own profile area with `approximate: true`, else " +
      "`null` and both lists are empty. Without coordinates only areas at " +
      "least as large as the profile area are offered. The LISTED rule " +
      "applies. Up to 50 of each; no paging.",
    schema: { querystring: GroupNearQuery },
    response: { data: NearbyGroupsSchema },
    handler: async (request) => {
      const { lat, lng, public: publicOnly } = request.query;
      if ((lat === undefined) !== (lng === undefined)) {
        const path = lat === undefined ? "lat" : "lng";
        throw new Problem("validationFailed", {
          fields: [{ path, code: "validationFailed", message: t(groupMessages).latLngTogether }],
        });
      }
      const viewerId = request.viewer.id;
      const data = await request.data(async (ctx) => {
        let origin: { point: Point; approximate: boolean } | null = null;
        let tokens: string[] = [];
        if (lat !== undefined && lng !== undefined) {
          origin = { point: { lat, lng }, approximate: false };
          tokens = areasAt(origin.point);
        } else {
          const profile = await groupsRepo.findViewerBaseLocation(ctx);
          const centre = profile ? areaCentre(profile) : null;
          if (profile && centre) {
            origin = { point: centre, approximate: true };
            // The profile area and the larger areas around it — Anbefalet's
            // nearness reads the same set (`viewerAreasOf`).
            tokens = [...areasAround(profile)];
          }
        }
        if (!origin) return { origin, near: [], inYourArea: [] };

        // Smallest area first: postnummer, kommune, region, land.
        tokens.sort((a, b) => areaTier(a) - areaTier(b));
        const nearIds = await groupsRepo.listNearGroups(ctx, { origin: origin.point, limit: NEAR_LIMIT, publicOnly });
        const areaIds = await groupsRepo.listGroupsInAreas(ctx, { tokens, limit: NEAR_LIMIT, publicOnly });
        const rows = await groupsRepo.findListedGroupsByIds(ctx, [...nearIds.map((n) => n.id), ...areaIds]);
        const byId = new Map((await serializeGroupRows(ctx, rows, viewerId)).map((g) => [g.id, g]));
        return {
          origin,
          near: nearIds.flatMap((n) => {
            const group = byId.get(n.id);
            return group ? [{ group, distanceM: n.distanceM }] : [];
          }),
          inYourArea: areaIds.flatMap((id) => byId.get(id) ?? []),
        };
      });
      return ok(data);
    },
  });

  /* the count */

  defineRoute(app, {
    method: "GET",
    url: "/group-count",
    /** PUBLIC, on the same terms as `/groups` and `/group-locations`: the LISTED predicate keeps Skjult groups out. */
    visibility: PUBLIC,
    summary: "Hvor mange grupper en søgning finder, og hvor mange af dem der ikke har et sted.",
    description:
      "THE NUMBER BESIDE A LIST OR ABOVE A MAP. The same groups " +
      "`/group-locations` counts per place, counted once: `total` is the sum " +
      "of its rows and `withoutLocation` its `null` row. A list's count costs " +
      "one query instead of the facet walked page by page. Cached for the " +
      "facet's minute, and answered from the facet when that is cached.",
    schema: { querystring: GroupCountQuery },
    response: { data: GroupCountSchema },
    handler: async (request) => {
      const parentId = await resolveParentFilter(request, request.query.parent);
      const q = request.query.q;
      const count = await request.data((ctx) =>
        groupsRepo.countListedGroups(ctx, {
          ...(parentId !== undefined ? { parentId } : {}),
          ...(q ? { q } : {}),
          ...(request.query.public ? { publicOnly: true } : {}),
        }),
      );
      return ok(count);
    },
  });

  /* the location facet */

  defineRoute(app, {
    method: "GET",
    url: "/group-locations",
    /**
     * PUBLIC, on the same terms as `GET /groups` above, and the same legacy
     * `request.requireUser()` widened: the LISTED predicate is what keeps
     * Skjult groups out of the counts.
     */
    visibility: PUBLIC,
    summary: "Kortets steder: hvor mange grupper der er hvert sted.",
    description:
      "THE MAP'S FACETS. §2.14 retires the legacy locations route as " +
      "\"filters on `/groups`\", but `?hasLocation=` is a boolean and the map " +
      "reads a facet list with counts: 30,000 markers is 300 pages at the " +
      "maximum `limit`. This is the AGGREGATE — one row per distinct " +
      "`baseLocation`, plus the row whose `location` is `null` for the groups " +
      "that declared none. Ordered so the `null` row is always on page one. " +
      "Drill down with `GET /groups?location=<token>`, which runs the SAME " +
      "predicate, so a facet count and the list behind it cannot disagree; " +
      "`?q=` is `/groups`' search, so the map can show what the list finds. " +
      "NO `meta.scope`: nothing here counts a group the caller may not know " +
      "exists.",
    schema: { querystring: GroupLocationQuery },
    response: { collection: GroupLocationSchema },
    handler: async (request) => {
      const limit = limitOf(request.query);
      const parentId = await resolveParentFilter(request, request.query.parent);

      const q = request.query.q;
      const hasPoint = request.query.hasPoint;
      const publicOnly = request.query.public;
      // §1.3: the fingerprint covers every filter. A cursor minted under
      // `?parent=` or `?q=` fed into the unfiltered facet list would be a page
      // of silently wrong rows.
      const fingerprint = cursorFingerprint(
        "groupLocations",
        parentId === undefined ? "" : String(parentId),
        ...(q ? [q] : []),
        ...(hasPoint !== undefined ? [`hasPoint:${hasPoint}`] : []),
        ...(publicOnly ? ["public"] : []),
      );
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data(async (ctx) => {
        const result = await groupsRepo.listGroupLocationFacetsPage(ctx, {
          limit,
          after,
          ...(parentId !== undefined ? { parentId } : {}),
          ...(q ? { q } : {}),
          ...(hasPoint !== undefined ? { hasPoint } : {}),
          ...(publicOnly ? { publicOnly } : {}),
        });
        // Signed here, never cached: a signature expires, the cached facet
        // holds only the upload id. One tier statement for the page.
        const toPoint = await mapPointSerializer(
          ctx,
          result.rows.map((row) => row.soleGroup?.coverImageId ?? null),
        );
        return {
          ...result,
          rows: result.rows.map(({ soleGroup, ...row }) => ({
            ...row,
            group: soleGroup ? toPoint(soleGroup) : null,
          })),
        };
      });

      return okPage(
        page.rows,
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* the pinned groups */

  defineRoute(app, {
    method: "GET",
    url: "/group-points",
    /** PUBLIC, on the same terms as `/group-locations`: the LISTED predicate keeps Skjult groups out. */
    visibility: PUBLIC,
    summary: "Kortets nåle: de grupper der har en præcis position.",
    description:
      "The pinned groups, one marker each (OSO-1342). The area-only groups " +
      "are `GET /group-locations?hasPoint=false`, so the two together draw " +
      "every listed group once. `?parent=` and `?q=` behave exactly as on " +
      "`/group-locations`. Keyset by id, standard page limit.",
    schema: { querystring: GroupPointQuery },
    response: { collection: GroupPointSchema },
    handler: async (request) => {
      const limit = limitOf(request.query);
      const parentId = await resolveParentFilter(request, request.query.parent);
      const q = request.query.q;
      const publicOnly = request.query.public;
      const fingerprint = cursorFingerprint(
        "groupPoints",
        parentId === undefined ? "" : String(parentId),
        ...(q ? [q] : []),
        ...(publicOnly ? ["public"] : []),
      );
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;

      const page = await request.data(async (ctx) => {
        const result = await groupsRepo.listGroupPointsPage(ctx, {
          limit,
          after,
          ...(parentId !== undefined ? { parentId } : {}),
          ...(q ? { q } : {}),
          ...(publicOnly ? { publicOnly } : {}),
        });
        const toPoint = await mapPointSerializer(ctx, result.rows.map((row) => row.coverImageId));
        return { ...result, rows: result.rows.map((row) => ({ ...toPoint(row), point: row.point })) };
      });

      return okPage(page.rows, pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }));
    },
  });

  /* the create */

  defineRoute(app, {
    method: "POST",
    url: "/groups",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Opret en gruppe. Du bliver dens administrator.",
    description:
      "The creator becomes the group's admin in the SAME transaction — " +
      "without that membership row RLS refuses their very next write to it. " +
      "A non-public group always requires approval. `Idempotency-Key` is " +
      "accepted and honoured but not required: D13's list is the creating " +
      "POSTs whose duplicate is expensive to undo, and a group is not one.",
    schema: { body: CreateGroupBodySchema },
    response: { data: GroupSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const body = request.body;

      /**
       * `Idempotency-Key` is OPTIONAL HERE, and honoured when it is sent.
       *
       * D13 requires it on the creating POSTs whose duplicate is expensive to
       * undo, and group creation is not one — a group made twice is visible,
       * named and deletable by the person who made it. But a client that DOES
       * send a key (and `@theta/api-client` sends one on every POST) must not
       * get two groups out of one retried form submission, so the header is
       * honoured on exactly the same terms as everywhere else. The bounds come
       * from the shared constants rather than being re-hardcoded — see the
       * note on `IDEMPOTENCY_KEY_MIN_LENGTH`.
       */
      const rawKey = request.headers["idempotency-key"];
      const key = (Array.isArray(rawKey) ? rawKey[0] : rawKey)?.trim() ?? "";
      if (
        key !== "" &&
        (key.length < IDEMPOTENCY_KEY_MIN_LENGTH ||
          key.length > IDEMPOTENCY_KEY_MAX_LENGTH)
      ) {
        throw new Problem("badRequest", {
          message: t(httpMessages).idempotencyKeyLength(IDEMPOTENCY_KEY_MIN_LENGTH, IDEMPOTENCY_KEY_MAX_LENGTH),
        });
      }
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) => {
        const make = async (): Promise<Group> => {
          await refuseReviewAccount(ctx, user.id);
          const privacy: Privacy = body.privacyLevel ?? "public_group";
          let parentId: number | null = null;
          let audience: GroupAudience | undefined;
          // A top-level group has no audience (D1).
          if (body.audience !== undefined && body.parentGroupId == null) throw audienceOnTopLevel();
          // `subGroups` below the new group must still fit the tree (OSO-1375).
          let newDepth = 1;
          if (body.parentGroupId != null) {
            const parent = await groupsRepo.loadGroupAccess(ctx, body.parentGroupId);
            // A parent the viewer cannot see is a parent that does not exist.
            if (!parent) {
              throw new Problem("validationFailed", {
                fields: [
                  {
                    path: "parentGroupId",
                    code: "notFound",
                    message: t(groupMessages).groupNotFound,
                  },
                ],
              });
            }
            // Only an (effective) ADMIN of the parent may hang a sub-group off
            // it, an ancestor's admin included (D6) — otherwise any member could
            // give themselves an admin role inside somebody else's hierarchy.
            if (!canAdminister(parent)) {
              throw new Problem("forbidden", {
                message: t(groupMessages).onlyParentAdminsCreateSubgroups,
              });
            }
            /**
             * `maxGroupDepth` (3 since OSO-1375), ENFORCED here with a named
             * answer; the trigger is the backstop. A parent at the deepest
             * level cannot have a sub-group.
             */
            if (parent.depth >= MAX_GROUP_DEPTH) throw groupTooDeep("parentGroupId");
            parentId = parent.groupId;
            newDepth = parent.depth + 1;
            // D5: a new sub-group is for the parent's members unless it says
            // otherwise. D7: its privacy is the one asked for, looser too.
            audience = body.audience ?? "members_only";
          }
          if (body.subGroups?.length && newDepth >= MAX_GROUP_DEPTH) throw groupTooDeep("subGroups");
          // The caps (`refuseOverGroupCaps`), once the parent is known; the
          // sub-groups made here count too, each by its own privacy and audience.
          {
            const listed = [
              isListed(privacy, parentId, audience),
              ...(body.subGroups ?? []).map((sg) => isListed(sg.privacyLevel, 0, sg.audience ?? "members_only")),
            ];
            const newListed = listed.filter(Boolean).length;
            await refuseOverGroupCaps(ctx, user, newListed, listed.length - newListed);
          }

          /**
           * A non-public group ALWAYS requires approval. Without it "private"
           * would mean "anyone may join and then read everything", which is the
           * one thing the privacy level exists to prevent.
           */
          const requiresApproval =
            privacy !== "public_group" ? true : (body.requiresApproval ?? false);

          if (body.coverImageUploadId != null) {
            await requireGroupCover(ctx, user.id, body.coverImageUploadId, null);
          }

          const place = resolvePin(body, { baseLocation: null });
          const id = await groupsRepo.createGroup(
            ctx,
            {
              name: body.name,
              description: body.description ?? null,
              privacyLevel: privacy,
              requiresApproval,
              applicationQuestions: body.applicationQuestions ?? [],
              coverImageId: body.coverImageUploadId ?? null,
              parentId,
              audience,
              moderationMode: body.moderationMode ?? "flag_mode",
              // A sub-group made here is never behind a hidden tab (OSO-1034).
              hiddenTabs: (body.hiddenTabs ?? []).filter(
                (tab) => !(body.subGroups?.length && tab === "undergrupper"),
              ),
              allowAnonymousPosts: body.allowAnonymousPosts ?? false,
              allowPublicPosts: body.allowPublicPosts,
              baseLocation: place.baseLocation ?? null,
              point: place.point ?? null,
              documentsWhoCanUpload: body.documentsWhoCanUpload,
              customEmojisEnabled: body.customEmojisEnabled,
              customEmojisWhoCanAdd: body.customEmojisWhoCanAdd,
            },
            user.id,
          );

          for (const rule of body.rules ?? []) {
            await groupRulesRepo.insertGroupRule(ctx, id, { title: rule.title, body: rule.body || null });
          }
          // After `createGroup`: the chat seats its creator, whose admin
          // membership is the one that exists by now.
          if (body.chat) await groupChatRepo.createGroupChat(ctx, id);
          // After `createGroup`, so the creator's admin row in the new group
          // exists and the members-only guard admits their row in each child.
          for (const sub of body.subGroups ?? []) {
            await groupsRepo.createGroup(
              ctx,
              {
                name: sub.name,
                description: null,
                privacyLevel: sub.privacyLevel,
                requiresApproval: sub.privacyLevel !== "public_group",
                applicationQuestions: [],
                coverImageId: null,
                parentId: id,
                audience: sub.audience ?? "members_only",
                moderationMode: "flag_mode",
                hiddenTabs: [],
                allowAnonymousPosts: false,
                baseLocation: null,
              },
              user.id,
            );
          }

          const access = await groupsRepo.loadGroupAccess(ctx, id);
          const row = await groupsRepo.findGroupById(ctx, id);
          if (!access || !row) throw new Problem("internalError");
          return serializeGroup(row, access, user.id, await coverIsPublic(ctx, row), null, await groupRender(ctx, [row]));
        };

        if (key === "") return { replay: false, result: await make() };
        return once(ctx, { userId: user.id, key, requestHash, status: 201 }, make);
      });

      void reply.header("Location", `/api/v1/groups/${created.result.id}`);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });

  /* the patch */

  defineRoute(app, {
    method: "PATCH",
    url: "/groups/:ref",
    /**
     * EXISTENCE, not content, for the same reason the creating POST above it
     * declares it: a stranger looking at a private group's shell who tries to
     * edit it must be told 403, not 404 — a 404 would invent a secret out of
     * a group in front of them (§1.5). A SECRET group they are not in is
     * still refused by the guard, with the byte-identical 404.
     */
    visibility: groupExists,
    summary: "Ret gruppens indstillinger.",
    description:
      "ONE settings document, where three legacy verbs used to write three " +
      "(§2.14). §1.7 semantics: an absent key is untouched, `null` clears. " +
      "Server-owned fields answer `400 readOnlyField` BY NAME rather than " +
      "being silently ignored. A group that stops being public starts " +
      "requiring approval, because otherwise 'private' would mean 'anyone " +
      "may join and read everything'.",
    schema: { params: RefParams, body: UpdateGroupBodySchema },
    response: { data: GroupSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const body = request.body as Record<string, unknown>;

      // A denied WRITE on a thing the caller can already see is a 403 (§1.5).
      if (!canAdminister(access)) {
        throw new Problem("forbidden", {
          message: t(groupMessages).onlyAdminsChangeSettings,
        });
      }

      /**
       * §1.7's server-owned rule, and the reason it is a check rather than a
       * schema omission: `strictObject` would answer "unknown key", which
       * tells a settings form that echoes back the document it was given that
       * something was wrong without saying WHICH field it may not set.
       */
      const readOnly: ProblemField[] = READ_ONLY_GROUP_FIELDS.filter(
        (field) => body[field] !== undefined,
      ).map((field) => ({
        path: field,
        code: "readOnlyField" as const,
        message: t(sharedMessages).fieldReadOnly,
      }));
      if (readOnly.length > 0) {
        throw new Problem("readOnlyField", { fields: readOnly });
      }

      const patched = await request.data(async (ctx) => {
        const patch: groupsRepo.GroupPatch = {};
        const b = request.body;
        if (b.name !== undefined) patch.name = b.name;
        if (b.description !== undefined) patch.description = b.description;
        if (b.privacyLevel !== undefined) patch.privacyLevel = b.privacyLevel;
        if (b.requiresApproval !== undefined) patch.requiresApproval = b.requiresApproval;
        if (b.moderationMode !== undefined) patch.moderationMode = b.moderationMode;
        if (b.allowAnonymousPosts !== undefined) {
          patch.allowAnonymousPosts = b.allowAnonymousPosts;
        }
        if (b.allowPublicPosts !== undefined) {
          patch.allowPublicPosts = b.allowPublicPosts;
          // OSO-931 (review M2): switching it OFF takes every public post's
          // files back to protected. The memo is per id with no group key, so
          // it is cleared whole — in this process; another replica keeps its
          // copy for up to the memo's TTL (modules/media/cache.ts).
          if (!b.allowPublicPosts) forgetPublicMedia();
        }
        if (b.sharePostsInChat !== undefined) patch.sharePostsInChat = b.sharePostsInChat;
        if (b.shareEventsInChat !== undefined) patch.shareEventsInChat = b.shareEventsInChat;
        if (b.customEmojisEnabled !== undefined) {
          patch.customEmojisEnabled = b.customEmojisEnabled;
        }
        if (b.documentsWhoCanUpload !== undefined) {
          patch.documentsWhoCanUpload = b.documentsWhoCanUpload;
        }
        if (b.whoCanInvite !== undefined) patch.whoCanInvite = b.whoCanInvite;
        if (b.customEmojisWhoCanAdd !== undefined) {
          patch.customEmojisWhoCanAdd = b.customEmojisWhoCanAdd;
        }
        if (b.hiddenTabs !== undefined) patch.hiddenTabs = [...new Set(b.hiddenTabs)];
        if (b.audience !== undefined) {
          // A top-level group has no audience (D1).
          if (access.parentId == null) throw audienceOnTopLevel();
          if (b.audience === "members_only" && access.audience !== "members_only") {
            /**
             * P16: an admin who is not a member of the parent would remove
             * themselves, and the re-read below would then find nothing. They
             * are told why, before anything is written.
             */
            if (!access.viewerInParent) {
              const parentName = (await groupsRepo.findGroupById(ctx, access.groupId))?.parentName;
              throw new Problem("parentMembershipRequired", {
                message: t(groupMessages).notParentMemberFlip(parentName ?? t(groupMessages).theParentGroup),
              });
            }
            /**
             * D5: the switch removes everybody who is not in the parent. Not
             * without the admin having seen who (`GET …/audience-preview`)
             * and said yes. Nobody is told (D15).
             */
            if (b.confirmRemovals !== true) {
              const removed = await groupsRepo.previewAudienceFlip(ctx, access.groupId);
              if (removed.length > 0) throw new Problem("audienceChangeRemovesMembers");
            }
            // Open invitations stay (OSO-1495): accepting one joins the parent too.
          }
          patch.audience = b.audience;
        }
        if (b.applicationQuestions !== undefined) {
          patch.applicationQuestions = b.applicationQuestions;
        }
        if (b.sidebarCards !== undefined) patch.sidebarCards = b.sidebarCards.map(storedCard);
        if (b.baseLocation !== undefined || b.point !== undefined) {
          const before = await groupsRepo.lockGroupPlace(ctx, access.groupId);
          // The group exists (access above); a null row is RLS refusing the FOR UPDATE,
          // the same role-change race `updateGroup` reports as `false` below.
          if (!before) throw new Problem("forbidden", { message: t(groupMessages).onlyAdminsChangeSettings });
          const place = resolvePin(b, before);
          if (place.baseLocation !== undefined) patch.baseLocation = place.baseLocation;
          if (place.point !== undefined) patch.point = place.point;
        }
        if (b.coverImageUploadId !== undefined) {
          if (b.coverImageUploadId != null) {
            await requireGroupCover(ctx, user.id, b.coverImageUploadId, access.groupId);
          }
          patch.coverImageId = b.coverImageUploadId;
        }

        /**
         * THE TWO INVARIANTS THE CALLER IS NOT TRUSTED WITH.
         *
         * A group that is not public requires approval, and does not federate
         * — the second is a CHECK constraint
         * (`groups_activity_pub_public_only`) that would otherwise reject the
         * whole update with a 500 for a field the caller never mentioned.
         * Ruling O-23 removed the fediverse feature and `UpdateGroupBody` has
         * no way to turn federation ON — OSO-418 then took the field off the
         * representation as well. This is the arm that turns it off, and it is
         * kept precisely because the column still exists.
         */
        const newPrivacy = patch.privacyLevel ?? access.privacyLevel;
        // A hidden group that enters the lists (Skjult made public or private,
        // members-only made open): the listed cap applies, or 50 hidden groups
        // flipped one by one would get round it.
        if (
          !isListed(access.privacyLevel, access.parentId, access.audience) &&
          isListed(newPrivacy, access.parentId, patch.audience ?? access.audience)
        ) {
          await refuseOverGroupCaps(ctx, user, 1, 0);
        }
        if (newPrivacy !== "public_group") {
          patch.requiresApproval = true;
          patch.activityPubEnabled = false;
        }

        // `updateGroup` reports an RLS refusal as `false`. `canAdminister`
        // above asks the same question `groups_update`'s USING clause asks,
        // so this is a race with a role change, not an expected path.
        const ok2 = await groupsRepo.updateGroup(ctx, access.groupId, patch);
        if (!ok2) {
          throw new Problem("forbidden", {
            message: t(groupMessages).onlyAdminsChangeSettings,
          });
        }
        // OSO-1209: a group made open must not keep the card of a members-only
        // event — its new readers may not list that event.
        if (patch.privacyLevel !== undefined && patch.privacyLevel !== access.privacyLevel) {
          await eventsRepo.syncGroupEventCards(ctx, access.groupId);
        }

        // Re-read the access row: the privacy level may have just changed, and
        // `can` on the answer must describe the group as it is NOW.
        const fresh = await groupsRepo.loadGroupAccess(ctx, access.groupId);
        const row = await groupsRepo.findGroupById(ctx, access.groupId);
        if (!fresh || !row) throw new Problem("internalError");
        /**
         * RE-READ AFTER THE WRITE, like `fresh` above. The patch may have just
         * changed the cover, and a tier resolved before the update would
         * describe the old one. (A privacy flip no longer moves a cover's
         * tier: since OSO-932 every live group's shell, cover included, is
         * anonymously readable by link.)
         *
         * The per-id MEMO in front of the query is still a window on top of
         * that (`modules/media/cache.ts`, default 60 s, and the same window
         * the byte route serves under). This does not defeat it and is not
         * trying to: it removes the ordering mistake, which is the half that
         * is a bug rather than a documented, configurable staleness.
         */
        const requirement = (await joinRequirementsFor(ctx, [row.id])).get(row.id) ?? null;
        return serializeGroup(row, fresh, user.id, await coverIsPublic(ctx, row), requirement, await groupRender(ctx, [row]));
      });

      return ok(patched);
    },
  });

  /* the delete */

  defineRoute(app, {
    method: "DELETE",
    url: "/groups/:ref",
    visibility: groupExists,
    summary: "Slet gruppen permanent.",
    description:
      "204, no body. A HARD delete: the foreign keys cascade and the posts, " +
      "memberships, documents and emoji go with it (quirk G3 — " +
      "`groups.deleted_at` is written by nothing and a soft delete would " +
      "leave the content readable by its own members). A group with " +
      "SUB-GROUPS is `422` until those are dealt with.",
    schema: { params: RefParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);

      if (!canAdminister(access)) {
        throw new Problem("forbidden", {
          message: t(groupMessages).onlyAdminsDelete,
        });
      }

      await request.data(async (ctx) => {
        if (await groupsRepo.hasSubGroups(ctx, access.groupId)) {
          throw new Problem("validationFailed", {
            message: (await groupsRepo.subGroupsAllClosed(ctx, access.groupId))
              ? t(groupMessages).subgroupClosedByTheta
              : t(groupMessages).deleteSubgroupsFirst,
          });
        }
        const removed = await groupsRepo.deleteGroup(ctx, access.groupId);
        // RLS refused — the same race as `updateGroup` above.
        if (!removed) {
          throw new Problem("forbidden", {
            message: t(groupMessages).onlyAdminsDelete,
          });
        }
      });
    },
  });

  /* the stats */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/stats",
    visibility: groupVisible,
    /**
     * §1.9's SECOND DECLARED CARVE-OUT, in the document as well as on the
     * wire: these totals count across a parent's sub-groups whether or not
     * the reader is inside each one.
     */
    aggregateScope: "administrative",
    summary: "Gruppens statistik: medlemmer, aktivitet og undergrupper.",
    description:
      "Group ADMINS only, and a non-admin gets `404` — not `403`. This is a " +
      "READ, and D7 makes every denied read a 404 byte-identical to a " +
      "missing resource; the same answer is given to a member, a moderator, " +
      "a stranger and an anonymous caller, so none of them can tell which of " +
      "the two they are.",
    schema: { params: RefParams },
    response: { data: GroupStatsSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      // The moderator-gated READ rule for this whole domain, pinned in
      // test/api-v1-groups.test.ts: below the gate, 404. Never 403.
      if (!canAdminister(access)) throw new Problem("notFound");

      const stats = await request.data(async (ctx) => {
        const [totals, members, activity, subGroups] = await Promise.all([
          discoveryRepo.groupStatTotals(ctx, access.groupId),
          discoveryRepo.groupStatMembers(ctx, access.groupId),
          discoveryRepo.groupStatActivity(ctx, access.groupId),
          discoveryRepo.groupStatSubGroups(ctx, access.groupId),
        ]);
        return serializeGroupStats({
          groupId: access.groupId,
          totals,
          members,
          activity,
          subGroups,
        });
      });

      // The runtime half of the carve-out: a client reading this knows the
      // number in front of it is not a number about them.
      return ok(stats, { scope: "administrative" });
    },
  });

  /* the gallery */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/attachments",
    visibility: groupVisible,
    summary: "Gruppens medier: billeder og video, nyeste først.",
    description:
      "The gallery, as ATTACHMENTS rather than as posts-with-images. Each " +
      "row is the same frozen `Attachment` a post card carries — real " +
      "renditions included, so the grid stops downloading full-size " +
      "originals — plus the post it hangs off. `postId` is the ROOT post " +
      "(quirk G6): an attachment on a comment links to the thread it is in. " +
      "An anonymous post's `author` is `null`.",
    schema: { params: RefParams, querystring: AttachmentQuery },
    response: { collection: GroupAttachmentSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const limit = limitOf(request.query);
      const kind = request.query.kind;
      // The gallery is pictures and video; `?kind=` narrows it to one. A
      // document is not a gallery tile — `GET /groups/{ref}/documents` is the
      // paginated region for those (D9).
      const kinds = kind ? ([kind] as const) : (["image", "video"] as const);

      const fingerprint = cursorFingerprint(
        "groupAttachments",
        access.groupId,
        kind ?? "",
      );
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data(async (ctx) => {
        const result = await groupsRepo.listGroupAttachmentsPage(ctx, access.groupId, {
          limit,
          after,
          kinds: [...kinds],
        });

        /**
         * ONE identity query for the whole page, through the batched reader
         * every domain shares (`usersRepo.userSummariesByIds`) — never one
         * per row, and never a second hand-rolled summary builder.
         *
         * An ANONYMOUS post's author is not looked up at all: not "looked up
         * and hidden", not looked up. There is nothing to leak by accident
         * downstream if the id never enters the map.
         */
        const authorIds = result.rows
          .filter((row) => !row.isAnonymous && row.authorId != null)
          .map((row) => row.authorId!);
        const people = await usersRepo.userSummariesByIds(ctx, authorIds);

        /**
         * ONE TIER STATEMENT FOR THE WHOLE GALLERY PAGE.
         *
         * `mediaUrlV1` signs a protected-tier URL and leaves a public one
         * plain, and which of the two an upload is is a QUERY — `src/data/
         * media.ts`'s anonymous verdict — not the privacy of the group this
         * route is scoped to. Deriving it from `access.privacyLevel`, which is
         * two lines up, would be a second statement of that predicate; it
         * would also be wrong for an image cross-posted into a public group.
         */
        const publicUploads = await publicTierSet(
          ctx,
          result.rows.map((row) => row.uploadId),
        );

        return {
          rows: result.rows.map((row) => ({
            ...serializeAttachment({
              id: row.id,
              postId: row.postId,
              uploadId: row.uploadId,
              position: row.position,
              kind: row.kind,
              status: row.status,
              host: row.host,
              url: row.url,
              filename: row.filename,
              extension: row.extension,
              contentType: row.contentType,
              filesize: row.filesize,
              width: row.width,
              height: row.height,
              durationSeconds: row.durationSeconds,
              waveform: row.waveform,
              unplayable: row.unplayable,
              altText: row.altText,
            }, publicUploads.has(row.uploadId)),
            // The PERMALINK target, which is the thread's root (quirk G6).
            postId: row.rootPostId,
            postTitle: row.postTitle,
            createdAt: row.createdAt.toISOString(),
            author:
              row.isAnonymous || row.authorId == null
                ? null
                : (people.get(row.authorId) ?? null),
          })),
          hasMore: result.hasMore,
          last: result.last,
        };
      });

      return okPage(
        page.rows,
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });
}

/**
 * `?parent=` — a group REF (id or slug) or the literal `none`, resolved to the
 * filter the repository takes.
 *
 * `undefined` = every parent, `null` = top-level only, a number = that group's
 * children. Shared by `GET /groups` and `GET /group-locations` because the two
 * are one query apart and a parameter that meant something different on the
 * facet than on the listing behind it is exactly the drift this collapse of
 * four legacy listings was for.
 *
 * A PARENT THE VIEWER MAY NOT KNOW EXISTS FILTERS TO NOTHING rather than
 * 404-ing: the listing itself is readable, and the answer "there are no
 * sub-groups of a group you cannot see" is both true and free of the
 * enumeration a 404-vs-200 difference would hand over. `-1` is a group id that
 * cannot exist, so the predicate is honest SQL rather than a special case the
 * next reader can drop.
 */
async function resolveParentFilter(
  request: { data: <T>(fn: (ctx: DataContext) => Promise<T>) => Promise<T> },
  parent: string | undefined,
  field: "parent" | "ancestor" = "parent",
): Promise<number | null | undefined> {
  if (parent === undefined) return undefined;
  if (parent === "none") return null;

  const ref = parseGroupRef(parent);
  if (!ref) {
    throw new Problem("validationFailed", {
      fields: [
        { path: field, code: "validationFailed", message: t(groupMessages).unknownGroup },
      ],
    });
  }
  const found = await request.data((ctx) => groupsRepo.loadGroupAccessByRef(ctx, ref));
  return found ? found.groupId : -1;
}

/**
 * A group as the map draws it (`GroupMapPoint`): its summary and the cover at
 * the marker's sizes. Signed per request, never cached. One tier statement for
 * the whole page of covers.
 */
async function mapPointSerializer(ctx: DataContext, coverImageIds: (number | null)[]) {
  const publicCovers = await publicTierSet(ctx, coverImageIds);
  return (group: { id: number; name: string; coverImageId: number | null }) => {
    const isPublic = group.coverImageId != null && publicCovers.has(group.coverImageId);
    return {
      ...groupSummary(group),
      imageUrl: mediaUrlV1VariantOrNull(group.coverImageId, "s120", isPublic),
      imageUrl2x: mediaUrlV1VariantOrNull(group.coverImageId, "s240", isPublic),
      cardImageUrl2x: mediaUrlV1VariantOrNull(group.coverImageId, "s512", isPublic),
    };
  };
}

/**
 * "MAY THIS COVER BE ADDRESSED UNSIGNED?" — the ONE-GROUP form
 *
 * `Group.coverImageUrl` is built by `mediaUrlV1OrNull`, which needs the tier.
 * The four single-group answers on this route file each name ONE upload, so
 * they go through `publicTierSet` with a list of one rather than through a
 * second, single-row predicate — same function, same memo, same fail-safe
 * direction (an id it cannot answer for is PROTECTED and gets signed).
 *
 * It is not `row.privacyLevel`, and that is worth spelling out because the
 * shortcut is right here in scope: the tier for a group cover is `groupExists`
 * for the anonymous viewer, which admits a PRIVATE (and, since OSO-932, a
 * Skjult) group's shell — not "is the group public". Restating that here would be a
 * second copy of `src/data/media.ts`'s table, and covers are only one of the
 * eight reference classes an upload can have.
 *
 * A group with no cover answers `false` without asking anything: there is no
 * URL to sign, and `mediaUrlV1OrNull` returns `null` for it either way.
 */
export async function coverIsPublic(
  ctx: DataContext,
  row: { coverImageId: number | null },
): Promise<boolean> {
  if (row.coverImageId == null) return false;
  return isPublicTier(ctx, row.coverImageId);
}
