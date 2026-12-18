import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { postReads, posts } from "../db/schema/index.ts";
import { isForeignKeyViolation } from "../lib/pg-errors.ts";
import {
  groupVisible,
  heldPostVisible,
  publishedRow,
} from "../db/visibility.ts";
import type { DataContext } from "./context.ts";

/**
 * POST READS — the viewer's high-water mark per thread (OSO-622).
 *
 * The WRITE half of the unread-comment feature. The read half deliberately
 * does not live here: `viewerLastSeenAt` rides `FeedPostRow` out of
 * `hydrateFeed` (src/data/content.ts) like `viewerBookmarked` does, and the
 * unread count is computed in `commentPreviewsFor`'s existing whole-thread
 * pass — a second read path here would be a second definition of "which
 * comments does the card show".
 *
 * Two invariants every writer in this file preserves, because the client
 * builds sticky highlights on top of them (see `PostCard.viewerLastSeenAt`):
 *
 *   FORWARD-ONLY. `GREATEST(existing, incoming)` on conflict — a late or
 *   duplicate call cannot move the mark back, which is what makes the routes
 *   idempotent by construction (D10b) with no `Idempotency-Key`.
 *
 *   CLAMPED. `LEAST(incoming, now())` — the incoming instant is a
 *   SERVER-ISSUED timestamp the client read off the card payload and echoed
 *   back (`max(post.createdAt, ...comments.createdAt)`), so an honest client
 *   can never send the future; the clamp is what stops a dishonest clock
 *   from marking comments as seen before they exist.
 */

/** The upserted value: forward-only and clamped — see the file header. */
const advancedMarkSql = sql`GREATEST(
  "post_reads"."last_seen_at",
  LEAST(excluded.last_seen_at, now())
)`;

export interface PostReadMark {
  id: number;
  seenAt: Date;
}

/**
 * Advance the viewer's marks on a batch of root posts. The route's entry.
 *
 * Returns which ids were `marked` — an id missing from the set is not a
 * visible root post FOR THIS VIEWER, and the route derives its per-id
 * `not_found` as `!marked.has(id)` rather than failing the batch: a dwell
 * flush races deletions and moderation holds, and a 404 for one card would
 * roll back the marks for the nineteen others (same argument as
 * `POST /notifications/read`).
 *
 * The filter is the same predicate stack `hydrateFeed` admits cards through
 * (root, not deleted, group container, visible group, published, not held) —
 * so exactly the posts a viewer can be shown are the posts they can mark.
 * RLS on `post_reads` (drizzle/0049) backstops the user axis: even a bug
 * here could only ever write the caller's own rows.
 */
export async function markPostsSeen(
  ctx: DataContext,
  marks: PostReadMark[],
): Promise<{ marked: Set<number> }> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null || marks.length === 0) {
    return { marked: new Set() };
  }

  // Duplicates in one batch collapse to the newest instant BEFORE the upsert:
  // `ON CONFLICT DO UPDATE` raises "cannot affect row a second time" when one
  // statement names the same (user, post) twice.
  const newestById = new Map<number, Date>();
  for (const mark of marks) {
    const held = newestById.get(mark.id);
    if (held === undefined || mark.seenAt > held) newestById.set(mark.id, mark.seenAt);
  }

  const candidateIds = [...newestById.keys()];
  const visibleRows = await ctx.tx
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        inArray(posts.id, candidateIds),
        // The mark is per-CARD: a comment id is `unknown`, never silently
        // resolved to its root — the client only ever holds root ids here.
        isNull(posts.parentId),
        isNull(posts.deletedAt),
        eq(posts.containerType, "group"),
        // Not for a staff peek (drizzle/0220): read-only, so no read marks.
        groupVisible(posts.groupId, viewerId, { staffPeek: false }),
        publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
        heldPostVisible(posts.hiddenAt, posts.staffHiddenAt, posts.authorId, posts.groupId, ctx.viewer),
      ),
    );

  const marked = new Set(visibleRows.map((r) => r.id));
  if (marked.size === 0) return { marked };
  try {
    // In a savepoint, so the refusal below leaves the request's transaction usable.
    await ctx.tx.transaction((tx) =>
      tx
        .insert(postReads)
        .values(
          // Sorted for the same deadlock hygiene as the client's sorted flush
          // (usePostReads.ts): its ordering is void unless the server's insert
          // order is deterministic too — a SELECT has no order of its own.
          [...marked].sort((a, b) => a - b).map((postId) => ({
            userId: viewerId,
            postId,
            // Clamped on INSERT too, not only on conflict: the first row a
            // future-dated `seenAt` creates must not start ahead of the clock.
            lastSeenAt: sql`LEAST(${newestById.get(postId)!.toISOString()}::timestamptz, now())`,
          })),
        )
        .onConflictDoUpdate({
          target: [postReads.userId, postReads.postId],
          set: {
            lastSeenAt: advancedMarkSql,
            updatedAt: sql`now()`,
          },
        }),
    );
  } catch (error) {
    // The account was deleted while a flush from its still-valid session was
    // in flight (Sentry THETA-APP-A3): there is nobody left to mark for.
    if (!isForeignKeyViolation(error, "post_reads_user_id_fkey")) throw error;
    return { marked: new Set() };
  }

  return { marked };
}

/**
 * The internal advance for the viewer's OWN activity: writing a comment is
 * proof they had the thread on screen, so their mark moves to the comment's
 * own `created_at` in the same transaction — which is what keeps a comment
 * from ever counting as new to its own author, belt on top of the
 * `author_id != viewer` braces in the unread predicate.
 *
 * Separate from `markPostsSeen` on purpose: no visibility filter. The caller
 * (the comment route) has already passed every access check for the very
 * thread it just wrote into, and re-filtering here would refuse the advance
 * exactly when the thread is the author's own held one.
 *
 * Callers hand it a ROOT id (`PostForWrite.rootId`), and a server-issued
 * instant — never the wall clock, which could swallow a comment that arrived
 * between the write and this advance.
 */
export async function advanceOwnMark(
  ctx: DataContext,
  rootPostId: number,
  seenAt: Date,
): Promise<void> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return;

  await ctx.tx
    .insert(postReads)
    .values({
      userId: viewerId,
      postId: rootPostId,
      lastSeenAt: sql`LEAST(${seenAt.toISOString()}::timestamptz, now())`,
    })
    .onConflictDoUpdate({
      target: [postReads.userId, postReads.postId],
      set: {
        lastSeenAt: advancedMarkSql,
        updatedAt: sql`now()`,
      },
    });
}
