import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { PostCardSchema, PostCommentSchema } from "./posts.ts";

/**
 * The home feed, on the wire — spec §2.6 #43.
 *
 * `GET /feed` is one cursor-paged collection: the posts of the groups the
 * viewer is an active member of. `GET /theta/feed` did the same thing with two
 * different pagination schemes bolted together (a `?before=` timestamp for
 * `newest`, an OFFSET for `popular`/`recent_comments`); this is one operation
 * with one cursor.
 *
 * IT WAS A UNION. Until ruling O-23 the feed interleaved a second stream —
 * remote fediverse items — and `FeedEntry` was a union discriminated on
 * `kind`. That feature is removed, there is one stream, and the row is a plain
 * object: a one-armed discriminated union is a `switch` every client has to
 * write and no client can ever take the other branch of.
 */

/**
 * ONE ROW OF THE HOME FEED.
 *
 * `sortedAt` IS THE INSTANT THIS PAGE PUT THE ROW AT, so a list can be
 * rendered and grouped by one field without the client re-deriving the
 * server's ordering rule (and getting it wrong for exactly the rows the viewer
 * has taken part in). Concretely:
 *
 *   sort=newest           the post's `createdAt`, which IS that page's key
 *                         (OSO-1478; it used to be `bumpedAt` for a thread the
 *                         viewer had taken part in)
 *   sort=recent_comments  the post's `bumpedAt`, which IS that page's key
 *   sort=popular          THE ONE EXCEPTION: that page is ordered by a
 *                         dimensionless engagement score, which is not a time
 *                         and cannot be published as one. `sortedAt` falls
 *                         back to the row's own instant (`feedAt`), so it
 *                         remains a true fact about the post — it is simply
 *                         not the ordering there, and a client must not group
 *                         a `popular` list by it.
 *
 * It used to be `feedAt` under every sort, which made a correctly DESCENDING
 * `recent_comments` list carry timestamps that ASCENDED.
 */
export const FeedEntrySchema = z
  .object({
    sortedAt: timestamp(),
    post: PostCardSchema,
  })
  .meta({ id: "FeedEntry" });

export type FeedEntry = z.infer<typeof FeedEntrySchema>;

/**
 * A SAVED COMMENT, OUT OF ITS THREAD (OSO-2354) — `GET /me/saved`.
 *
 * The comment as its thread carries it (`PostComment`, so `isBookmarked` and
 * `can` are the thread's own), less `state`: a deleted comment is never
 * listed, so there is no tombstone to mark. `parentId` is the comment it
 * answers, `null` under the post itself. What the thread would have supplied
 * around it is added, as `FlaggedComment` does for the moderation queue.
 */
export const SavedCommentSchema = PostCommentSchema.omit({ state: true })
  .extend({
    /**
     * The post it is a comment on, however deep in the thread: its id and the
     * start of its body, for "Kommentar til …". `excerpt` is null when the
     * post has no text (a picture alone). Never a post's title. The same
     * shape as `SearchCommentHit.post`.
     */
    post: z.object({ id: entityId("post"), excerpt: z.string().nullable() }),
    /** The post's group. */
    group: GroupSummarySchema,
    /** The post's address with `#kommentar-{id}`, which opens it at the comment. */
    permalink: z.string(),
  })
  .meta({ id: "SavedComment" });

/**
 * ONE ROW OF "GEMTE" — `GET /me/saved`, newest saved first. A union on `kind`
 * because the list mixes saved posts and saved comments in one order.
 * `savedAt` is when it was saved. A `post` row carries the same card
 * `GET /me/bookmarks` does.
 */
export const SavedItemSchema = z
  .discriminatedUnion("kind", [
    z
      .object({ kind: z.literal("post"), savedAt: timestamp(), post: PostCardSchema })
      .meta({ id: "SavedPostItem" }),
    z
      .object({ kind: z.literal("comment"), savedAt: timestamp(), comment: SavedCommentSchema })
      .meta({ id: "SavedCommentItem" }),
  ])
  .meta({ id: "SavedItem" });

export type SavedItem = z.infer<typeof SavedItemSchema>;
