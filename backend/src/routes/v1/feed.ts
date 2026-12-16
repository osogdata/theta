import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { contentRepo, groupsRepo, notificationsRepo } from "../../data/index.ts";
import type { FeedSort } from "../../data/content.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
  type CursorPosition,
} from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { okPage, unchanged } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { stateHit, stateOfParts, stateWithMedia } from "../../http/state.ts";
import { assembleCards, assembleThread, viewersForGroups } from "../../modules/content/assemble.ts";
import { defaultPermalink } from "../../modules/content/serialize.ts";
import { bodyStart } from "../../modules/discovery/serialize.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { FeedEntrySchema, SavedItemSchema } from "../../schemas/feed.ts";
import type { FeedEntry, SavedItem } from "../../schemas/feed.ts";

/**
 * THE HOME FEED — spec §2.6 #43
 *
 * `GET /theta/feed` had TWO pagination schemes bolted together: a `?before=`
 * timestamp under `sort=newest`, and an OFFSET under `popular` /
 * `recent_comments`. #43 merges them into ONE cursor-paged operation, which is
 * also what makes the read pollable: a page defined by "where it left off" is
 * stable under insertion, and a page defined by "how many rows came before it"
 * is not — on a feed that polls, that is the normal case, not a corner one.
 *
 * One stream, one ID space — ruling O-23. Under `sort=newest` this feed used to
 * INTERLEAVE a second stream: the remote fediverse items of the accounts the
 * viewer followed. Two id spaces sharing the cursor's one `i` slot is why the
 * key was a `packKey([<sortedAt>, <stream tag>])` composite, why the
 * repositories took `id: null` at the boundary instant, and why the route
 * re-sorted a page SQL had already ordered.
 *
 * That feature is REMOVED. There is one stream, so the id is unambiguous and
 * the cursor key is the bare sort key. The whole apparatus is gone rather than
 * left inert — a stream discriminator with one value is a tie-break rule
 * nobody can read the point of. `packKey`/`unpackKey` stay in
 * `src/http/cursor.ts`; other domains genuinely need them.
 *
 * The page still comes back from the repository in the order SQL produced, and
 * the cursor is minted from its last row, so the ordering rule lives in the
 * query that produced the page: `homeFeedRankedPageQuery` (every sort, keyed
 * by `feedSortKeySql`) in `src/data/content.ts`.
 */

/**
 * §1.10, and the cadence `useHomeFeed` hard-codes today. It is a number the
 * SERVER sends now, so changing it is a deploy rather than an App Store
 * release. The conditional read is what makes it affordable: in the steady
 * state each tick is one fingerprint query and a `data: null`.
 */
const FEED_POLL_AFTER_MS = 10_000;

const FEED_SORTS = ["newest", "recent_comments", "popular"] as const;

const FeedQuery = z.strictObject({
  sort: z.enum(FEED_SORTS).optional(),
  ...paginationFields,
  /** §1.10. A stale or unknown token simply MISSES and gets the document. */
  ifChanged: z.string().optional(),
});

export async function feedRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/feed",
    /**
     * THE HOME FEED IS "MY GROUPS", so there is no anonymous answer to shape:
     * an anonymous viewer has no memberships and the honest response is not an
     * empty feed but "sign in". That is narrower than `groupVisible` on
     * purpose — `FeedQuery.base_user_topic_scope` — and it is why this is
     * `authenticated` where `GET /groups/{ref}/posts` is `viewerScoped`.
     */
    visibility: AUTHENTICATED,
    pollable: true,
    summary: "Dit hjemmefeed. Kan pollet med ?ifChanged=.",
    description:
      "The viewer's active groups, newest first. Cursor-paged (§1.3) and " +
      "pollable (§1.10): pass the previous `meta.state` as `?ifChanged=`.",
    schema: { querystring: FeedQuery },
    response: { collection: FeedEntrySchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      const sort: FeedSort = request.query.sort ?? "newest";
      const limit = limitOf(request.query);

      const result = await request.data(async (ctx) => {
        const fingerprint = cursorFingerprint(
          "feed",
          sort,
          request.viewer.id ?? 0,
          // OSO-802 changed the ranked sorts' ORDER (pinned no longer first),
          // so a cursor minted before it would page the new order from an old
          // position and skip rows: it gets `cursorMismatch` instead.
          //
          // `newest` keeps its cursors across OSO-1478 (participation-aware
          // feed time to `created_at`) ON PURPOSE. The new key is never above
          // the old one (`bumped_at` >= `created_at`), so an old position skips
          // nothing; at worst a bumped thread already shown repeats, and both
          // clients dedupe by id. Refusing would instead strand every reader
          // whose feed was open across the deploy: the poll token does not
          // change, so the client keeps its old `nextCursor` and retries a 400.
          ...(sort === "newest" ? [] : ["key:unpinned-order"]),
        );
        const after = request.query.cursor
          ? decodeCursor(request.query.cursor, fingerprint)
          : null;

        /**
         * THE STATE TOKEN. Hashing the payload the way `GET /me` does is not
         * available here: building the payload is exactly the cost the
         * conditional read exists to avoid (§1.10).
         *
         * Which means the watched elements are enumerated BY HAND, and §1.10
         * says this is the read most likely to be got wrong. See
         * `homeFeedFingerprint` for what each mark is for, and
         * `test/api-v1-feed.test.ts` for the harness that mutates every
         * rendered element in turn and asserts the token moved.
         */
        const marks = await contentRepo.homeFeedFingerprint(ctx);
        const muteMark = await notificationsRepo.postMuteMark(ctx);

        const state = stateOfParts(
          "feed",
          sort,
          limit,
          request.query.cursor ?? "",
          // The viewer decides `can` on every card and `mine` on every
          // reaction, and two viewers must never share a token.
          request.viewer.id ?? 0,
          marks.postCount,
          marks.maxId,
          marks.maxBumped,
          marks.maxEdited,
          marks.maxPinned,
          marks.pinnedCount,
          marks.publicMark, // OSO-931
          // OSO-582. A held post now STAYS on its author's and a moderator's
          // page, dimmed and marked, instead of leaving it — so `postCount`
          // and `maxId` no longer report the hide, and nothing else above
          // moves. The count is the arm that sees the row come back, since
          // clearing `hidden_at` lowers the max.
          marks.hiddenCount,
          marks.maxHidden,
          // OSO-490 §4. A post of the viewer's own that was waiting on a
          // transcode is already on their page and in `postCount`/`maxId`, so
          // this is the only mark that moves when its video lands and the
          // placeholder card becomes a real one.
          marks.maxPublished,
          // OSO-565, the other end of that wait. A transcode that FAILED
          // publishes nothing and edits nothing — `settleReferrers` only
          // notifies — so `maxPublished` and every count above stay put while
          // the author's own card goes on saying "Videoen behandles…".
          marks.mediaMark,
          marks.replyTotal,
          marks.reactionCount,
          marks.maxReaction,
          marks.bookmarkCount,
          // OSO-1640: `notificationsMuted` on every card.
          muteMark,
          marks.pollVoteCount,
          marks.maxPollVote,
          marks.pollMark,
          /**
           * THE COMMENT PREVIEWS, which every card renders and which no mark
           * above watches: `feedItemPredicateSql` requires `parent_id IS
           * NULL`, so a comment being hidden, edited, approved or deleted
           * moved nothing at all. §1.10's named failure — a moderator hides
           * an abusive comment and the polling client is told `unchanged`
           * until some unrelated post moves the token. See
           * `homeFeedFingerprint` for what each of the five is for.
           */
          marks.commentCount,
          marks.maxCommentId,
          marks.maxCommentEdited,
          marks.maxCommentHidden,
          // …and the same arm one level down (OSO-582).
          marks.commentHiddenCount,
          marks.maxCommentDeleted,
          // The viewer's GROUP SET and their role in each — §1.10 names it for
          // this read specifically. Joining or leaving rewrites the whole
          // document without touching a single post.
          marks.membershipMark,
          // …and the groups' own names and slugs, which every card renders.
          marks.groupMark,
          // OSO-1209: the answers to the events this feed has cards for.
          marks.rsvpMark,
        );

        /**
         * `stateHit`, not `===`: a token also carries THE DEADLINE OF THE
         * SIGNED MEDIA URLS in the payload it was minted for, and a client
         * holding a page of protected attachments has to be told to re-read
         * before those URLs start 404ing (src/http/state.ts). The token echoed
         * back on this branch is the CLIENT'S — it is the one that knows when
         * the payload on their screen dies.
         */
        if (stateHit(request.query.ifChanged, state)) {
          return {
            state: request.query.ifChanged as string,
            fingerprint,
            page: null,
          };
        }

        /**
         * `limit + 1` is asked for inside `homeFeedPage`, so `hasMore` is
         * honest without a COUNT (§1.3).
         */
        const posts = await contentRepo.homeFeedPage(ctx, {
          sort,
          limit,
          after,
        });

        /**
         * ONE batched group-access read for the whole page, not one per card
         * and not one per distinct group. See `viewersForGroups`.
         */
        const access = await groupsRepo.loadGroupAccessMany(
          ctx,
          posts.entries.map((e) => e.row.groupId),
        );
        const cards = await assembleCards(
          ctx,
          posts.entries.map((e) => e.row),
          viewersForGroups(access, request.viewer.id),
          { unreadFirst: true },
        );

        /**
         * The cards come back in row order, so they zip with the entries the
         * page was built from — which is where the sort key lives.
         *
         * `key` IS THE CURSOR KEY AND `sortedAt` IS THE WIRE FIELD, and they
         * are deliberately not the same value. Under `sort=popular` the cursor
         * key is a NUMERIC engagement score, not a time —
         * `new Date(score).toISOString()` throws, which is how this was found.
         * `sortedAt` is always a real instant: the time key itself under
         * `newest` (`createdAt`) and `recent_comments` (`bumpedAt`), and the
         * row's `feedAt` under `popular`.
         */
        const entries: FeedEntry[] = posts.entries.map((entry, index) => ({
          sortedAt: sortedAtFor(sort, entry.key, entry.row.feedAt),
          post: cards[index]!,
        }));

        const tail = posts.entries[posts.entries.length - 1];

        return {
          // The published token carries the earliest `exp` among the
          // attachments on this page, when there is one at all.
          state: stateWithMedia(state, entries),
          fingerprint,
          page: {
            entries,
            hasMore: posts.hasMore,
            last:
              tail === undefined
                ? null
                : ({
                    // Always `true` since the home feed stopped ordering
                    // pinned first (OSO-802); the cursor shape is shared with
                    // the group feed, which still does.
                    unpinned: tail.unpinned,
                    key: tail.key,
                    id: tail.row.id,
                  } satisfies CursorPosition),
          },
        };
      });

      if (!result.page) {
        return unchanged(result.state, FEED_POLL_AFTER_MS);
      }

      return okPage(
        result.page.entries,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint: result.fingerprint,
          last: result.page.last,
        }),
        { state: result.state, pollAfterMs: FEED_POLL_AFTER_MS },
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/bookmarks",
    visibility: AUTHENTICATED,
    summary: "Dine gemte opslag.",
    description:
      "The posts the caller saved (`PUT /posts/{id}/bookmark`), newest saved " +
      "first, as the same `FeedEntry` rows `GET /feed` returns; `sortedAt` is " +
      "when the post was saved. Cursor-paged (§1.3), not pollable. Only posts " +
      "the caller can still see: a saved post they lost access to is left " +
      "out, and comes back if they regain it. An event's card is left out " +
      "too: it cannot be saved yet.",
    schema: { querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: FeedEntrySchema },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const limit = limitOf(request.query);

      const page = await request.data(async (ctx) => {
        const fingerprint = cursorFingerprint("bookmarks", request.viewer.id ?? 0);
        const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;
        const saved = await contentRepo.bookmarksPage(ctx, { limit, after });
        const access = await groupsRepo.loadGroupAccessMany(
          ctx,
          saved.entries.map((e) => e.row.groupId),
        );
        const cards = await assembleCards(
          ctx,
          saved.entries.map((e) => e.row),
          viewersForGroups(access, request.viewer.id),
        );
        const entries: FeedEntry[] = saved.entries.map((entry, index) => ({
          sortedAt: sortedAtFor("newest", entry.key, entry.row.feedAt),
          post: cards[index]!,
        }));
        return { entries, hasMore: saved.hasMore, fingerprint, last: saved.last };
      });

      return okPage(
        page.entries,
        pageInfo({
          limit,
          hasMore: page.hasMore,
          fingerprint: page.fingerprint,
          last: page.last === null ? null : { unpinned: true, ...page.last },
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/saved",
    visibility: AUTHENTICATED,
    summary: "Dine gemte opslag og kommentarer.",
    description:
      "OSO-2354. Everything the caller saved (`PUT /posts/{id}/bookmark`), " +
      "posts and comments in one list, newest saved first; `savedAt` is when. " +
      "A `post` row carries the same `PostCard` `GET /me/bookmarks` does; a " +
      "`comment` row carries the comment with its post's id and the start of " +
      "its body (never its title), its group, and a permalink to " +
      "`#kommentar-{id}`. Cursor-paged (§1.3), not pollable. Only what the " +
      "caller can still see: a saved post or comment they lost access to is " +
      "left out, and comes back if they regain it; so is a deleted or held " +
      "comment, and an event's card. `q` keeps the rows whose own text, or " +
      "whose author's name, contains it (case-insensitive; never an anonymous " +
      "author's name); blank is no filter, and a cursor is bound to its `q`. " +
      "`GET /me/bookmarks` stays posts only, for the clients that read it.",
    schema: {
      querystring: z.strictObject({
        ...paginationFields,
        q: z.string().trim().max(200).optional(),
      }),
    },
    response: { collection: SavedItemSchema },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const limit = limitOf(request.query);
      const q = request.query.q || null;

      const page = await request.data(async (ctx) => {
        const fingerprint = cursorFingerprint("saved", request.viewer.id ?? 0, q ?? "");
        const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;
        const saved = await contentRepo.savedPage(ctx, { limit, after, q });
        const access = await groupsRepo.loadGroupAccessMany(
          ctx,
          saved.entries.map((e) => (e.kind === "post" ? e.row.groupId : e.groupId)),
        );
        const viewerOf = viewersForGroups(access, request.viewer.id);
        const postEntries = saved.entries.flatMap((e) => (e.kind === "post" ? [e] : []));
        const commentEntries = saved.entries.flatMap((e) => (e.kind === "comment" ? [e] : []));
        const groupOfComment = new Map(commentEntries.map((e) => [e.row.id, e.groupId]));
        const [cards, comments] = await Promise.all([
          assembleCards(ctx, postEntries.map((e) => e.row), viewerOf),
          assembleThread(
            ctx,
            commentEntries.map((e) => ({ ...e.row, depth: 0 })),
            viewerOf,
            (id) => groupOfComment.get(id)!,
          ),
        ]);
        const cardById = new Map(cards.map((card) => [card.id, card]));
        const commentById = new Map(comments.map((comment) => [comment.id, comment]));

        const entries = saved.entries.flatMap((entry): SavedItem[] => {
          const savedAt = new Date(entry.key).toISOString();
          if (entry.kind === "post") {
            const post = cardById.get(entry.row.id);
            return post ? [{ kind: "post", savedAt, post }] : [];
          }
          const serialized = commentById.get(entry.row.id);
          // Never a tombstone: `savedPage` drops a deleted comment.
          if (!serialized || serialized.state !== "comment") return [];
          const { depth: _depth, state: _state, ...comment } = serialized;
          return [
            {
              kind: "comment",
              savedAt,
              comment: {
                ...comment,
                post: { id: entry.rootId, excerpt: bodyStart(entry.rootBodyHtml) },
                group: groupSummary({ id: entry.groupId, name: entry.groupName }),
                // The anchor a notification's link carries (and search's).
                permalink: `${defaultPermalink({ id: entry.rootId, groupId: entry.groupId })}#kommentar-${entry.row.id}`,
              },
            },
          ];
        });
        return { entries, hasMore: saved.hasMore, fingerprint, last: saved.last };
      });

      return okPage(
        page.entries,
        pageInfo({
          limit,
          hasMore: page.hasMore,
          fingerprint: page.fingerprint,
          last: page.last === null ? null : { unpinned: true, ...page.last },
        }),
      );
    },
  });
}

/* helpers */

/**
 * `FeedEntry.sortedAt` — THE INSTANT THIS PAGE PUT THE ROW AT.
 *
 * The schema documents it as "the value this page was ordered by", and it was
 * always `feedAt`, which is `created_at` for a post the viewer has not taken
 * part in. Under `sort=recent_comments` the page is ordered by `bumped_at`, so
 * a correctly descending list carried timestamps that ascended — a client
 * grouping by the field it was told to group by drew a broken list.
 *
 * So the two TIME-ORDERED sorts take the value from the cursor key itself,
 * which IS the ordering value (`created_at::text` / `bumped_at::text`, at
 * Postgres' own microsecond precision).
 *
 * `popular` HAS NO INSTANT TO REPORT: its key is a dimensionless engagement
 * score, and `new Date(score)` is not a time. It reports `feedAt`, the row's
 * own instant, and the schema says so — a rendered timestamp on a
 * popularity-ordered list is a fact about the post, not about the ordering.
 */
function sortedAtFor(sort: FeedSort, key: string, feedAt: Date): string {
  if (sort === "popular" || key === "") return feedAt.toISOString();
  const at = new Date(key);
  return Number.isNaN(at.getTime()) ? feedAt.toISOString() : at.toISOString();
}
