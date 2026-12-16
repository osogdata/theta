import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import {
  notificationPreferences,
  posts,
  thetaNewsPosts,
  thetaNewsReaders,
  users,
} from "../db/schema/index.ts";
import { heldPostVisible, publishedRow, thetaNewsReadable } from "../db/visibility.ts";
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
import type { DataContext } from "./context.ts";

/**
 * NYHEDER FRA THETA (OSO-2326): the miniblog's own rows. The posts are
 * ordinary `posts` rows in the hidden `theta_news` system group
 * (drizzle/0209); this is the side table beside them, the per-member card
 * state, and the publisher's reads.
 *
 * Every read of a post here carries `thetaNewsReadable` beside the RLS policy
 * that states the same rule (D7): a scheduled post is a site admin's alone.
 */

/** The system group's id, named by its marker (`app_theta_news_group_id()`). */
export async function thetaNewsGroupId(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx.execute<{ id: string | number | null }>(
    sql`SELECT app_theta_news_group_id() AS id`,
  );
  const id = rows[0]?.id;
  if (id == null) throw new Error("the Nyheder fra Theta group is missing (drizzle/0209)");
  return Number(id);
}

/** The viewer is a site admin (`users.admin`), the RLS policies' own answer. */
export async function viewerIsSiteAdmin(ctx: DataContext): Promise<boolean> {
  if (ctx.viewer.id == null) return false;
  const rows = await ctx.tx.execute<{ admin: boolean }>(sql`SELECT app_is_platform_admin() AS admin`);
  return rows[0]?.admin === true;
}

export interface ThetaNewsRow {
  postId: number;
  headline: string;
  publishAt: Date;
  pushedAt: Date | null;
  commentsClosed: boolean;
  /** `publish_at <= now()` on the DATABASE's clock, the one the read rule uses. */
  published: boolean;
}

const rowColumns = {
  postId: thetaNewsPosts.postId,
  headline: thetaNewsPosts.headline,
  publishAt: thetaNewsPosts.publishAt,
  pushedAt: thetaNewsPosts.pushedAt,
  commentsClosed: thetaNewsPosts.commentsClosed,
  published: sql<boolean>`(${thetaNewsPosts.publishAt} <= now())`,
};

/**
 * The posts a list or the card may show this viewer: readable (D7), not
 * deleted, not held from them, not waiting on a video. The same conditions
 * `hydrateFeed` applies, so a page is never shortened after the fact.
 */
function shownPost(ctx: DataContext): SQL[] {
  return [
    isNull(posts.deletedAt),
    thetaNewsReadable(posts.id, posts.groupId, ctx.viewer.id),
    heldPostVisible(posts.hiddenAt, posts.staffHiddenAt, posts.authorId, posts.groupId, ctx.viewer),
    publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
  ];
}

/** One Nyt post's side row, when the viewer may read the post. */
export async function findThetaNewsPost(ctx: DataContext, postId: number): Promise<ThetaNewsRow | null> {
  const rows = await ctx.tx
    .select(rowColumns)
    .from(thetaNewsPosts)
    .innerJoin(posts, eq(posts.id, thetaNewsPosts.postId))
    .where(and(eq(thetaNewsPosts.postId, postId), ...shownPost(ctx)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * An article's link preview (OSO-2326 v2): its headline and body, when the
 * viewer may read it, under the same read rule as every other read here.
 */
export async function findThetaNewsArticle(
  ctx: DataContext,
  postId: number,
): Promise<{ postId: number; headline: string; bodyHtml: string } | null> {
  const rows = await ctx.tx
    .select({ postId: thetaNewsPosts.postId, headline: thetaNewsPosts.headline, bodyHtml: posts.bodyHtml })
    .from(thetaNewsPosts)
    .innerJoin(posts, eq(posts.id, thetaNewsPosts.postId))
    .where(and(eq(thetaNewsPosts.postId, postId), sql`${thetaNewsPosts.publishAt} <= now()`, ...shownPost(ctx)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * `GET /theta-news`: newest first by publish time, keyset-paged on
 * (`publish_at`, `post_id`). A site admin's page holds the scheduled posts
 * too, at their place in time (D7); everybody else's starts at the newest
 * published one.
 */
export async function thetaNewsPage(
  ctx: DataContext,
  page: { limit: number; after: CursorPosition | null },
): Promise<{ rows: ThetaNewsRow[]; hasMore: boolean; last: CursorPosition | null }> {
  // The key is the column rendered by Postgres, microseconds and all
  // (`timestampKey`): a Date would drop rows sharing a millisecond.
  const after = page.after
    ? sql`(${thetaNewsPosts.publishAt}, ${thetaNewsPosts.postId}) < (${page.after.key}::timestamptz, ${page.after.id})`
    : undefined;
  const rows = await ctx.tx
    .select({ ...rowColumns, sortKey: sql<string>`${thetaNewsPosts.publishAt}::text` })
    .from(thetaNewsPosts)
    .innerJoin(posts, eq(posts.id, thetaNewsPosts.postId))
    .where(and(...shownPost(ctx), ...(after ? [after] : [])))
    .orderBy(desc(thetaNewsPosts.publishAt), desc(thetaNewsPosts.postId))
    .limit(page.limit + 1);
  const hasMore = rows.length > page.limit;
  const shown = rows.slice(0, page.limit);
  const tail = shown[shown.length - 1];
  return {
    rows: shown.map(({ sortKey: _key, ...row }) => row),
    hasMore,
    last: tail ? { unpinned: true, key: timestampKey(tail.sortKey), id: tail.postId } : null,
  };
}

/** The newest PUBLISHED post the viewer may read: the feed card's candidate (D8). */
export async function newestPublished(ctx: DataContext): Promise<ThetaNewsRow | null> {
  const rows = await ctx.tx
    .select(rowColumns)
    .from(thetaNewsPosts)
    .innerJoin(posts, eq(posts.id, thetaNewsPosts.postId))
    .where(and(sql`${thetaNewsPosts.publishAt} <= now()`, ...shownPost(ctx)))
    .orderBy(desc(thetaNewsPosts.publishAt), desc(thetaNewsPosts.postId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The time to store for a publish time asked for: `null` ("Udgiv nu") and a
 * time already past are the DATABASE's now, the clock the read rule and the
 * publisher read, so a post published now is never briefly in the future
 * under a skewed app clock (review round 1).
 */
function publishAtSql(asked: Date | null): SQL {
  return asked == null ? sql`now()` : sql`GREATEST(${asked.toISOString()}::timestamptz, now())`;
}

export async function insertThetaNewsPost(
  ctx: DataContext,
  input: { postId: number; headline: string; publishAt: Date | null; commentsClosed: boolean; createdById: number },
): Promise<void> {
  await ctx.tx.insert(thetaNewsPosts).values({ ...input, publishAt: publishAtSql(input.publishAt) });
}

/**
 * Change what the side row holds. `publishAt` is refused by the caller once
 * the post is out; here it is a plain write, and `pushed_at` is never moved:
 * an edit never pushes again (D13).
 */
export async function updateThetaNewsPost(
  ctx: DataContext,
  postId: number,
  patch: { headline?: string; publishAt?: Date; commentsClosed?: boolean },
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  const { publishAt, ...rest } = patch;
  await ctx.tx
    .update(thetaNewsPosts)
    .set({ ...rest, ...(publishAt ? { publishAt: publishAtSql(publishAt) } : {}), updatedAt: sql`now()` })
    .where(eq(thetaNewsPosts.postId, postId));
}

/**
 * Lock the side row for a write (D13): an edit, a reschedule or a delete
 * waits for a publisher that is pushing it, and then sees `pushed_at`.
 */
export async function lockThetaNewsPost(ctx: DataContext, postId: number): Promise<ThetaNewsRow | null> {
  const rows = await ctx.tx
    .select(rowColumns)
    .from(thetaNewsPosts)
    .where(eq(thetaNewsPosts.postId, postId))
    .for("update");
  return rows[0] ?? null;
}

/* per member */

export interface ThetaNewsReaderState {
  /** "Notifikationer om nyheder" (v2): on unless the member turned it off. */
  push: boolean;
  /** D9: "Vis i mit feed". */
  inFeed: boolean;
  /** The publish time of the newest card they have seen. */
  seenAt: Date | null;
  /** When the account was made: a post from before it is no card for them. */
  signedUpAt: Date | null;
}

/** The viewer's state; defaults for a member who has touched nothing. */
export async function readerState(ctx: DataContext, userId: number): Promise<ThetaNewsReaderState> {
  const rows = await ctx.tx.execute<{
    push: boolean | null;
    in_feed: boolean | null;
    seen_at: string | Date | null;
    signed_up_at: string | Date | null;
  }>(sql`
    SELECT (SELECT np.push_theta_news FROM notification_preferences np WHERE np.user_id = ${userId}) AS push,
           tr.in_feed, tr.seen_at,
           (SELECT u.created_at FROM users u WHERE u.id = ${userId}) AS signed_up_at
      FROM (SELECT 1) one
      LEFT JOIN theta_news_readers tr ON tr.user_id = ${userId}`);
  const row = rows[0];
  return {
    push: row?.push ?? true,
    inFeed: row?.in_feed ?? true,
    seenAt: row?.seen_at == null ? null : new Date(row.seen_at),
    signedUpAt: row?.signed_up_at == null ? null : new Date(row.signed_up_at),
  };
}

/** `PUT /me/theta-news`: each field given is written; absent ones stay. */
export async function setReaderState(
  ctx: DataContext,
  userId: number,
  patch: { push?: boolean; inFeed?: boolean },
): Promise<void> {
  if (patch.push !== undefined) {
    await ctx.tx
      .insert(notificationPreferences)
      .values({ userId, pushThetaNews: patch.push })
      .onConflictDoUpdate({
        target: notificationPreferences.userId,
        set: { pushThetaNews: patch.push, updatedAt: new Date() },
      });
  }
  if (patch.inFeed !== undefined) {
    await ctx.tx
      .insert(thetaNewsReaders)
      .values({ userId, inFeed: patch.inFeed })
      .onConflictDoUpdate({
        target: thetaNewsReaders.userId,
        set: { inFeed: patch.inFeed, updatedAt: new Date() },
      });
  }
}

/**
 * The card for the post published at `publishAt` was seen (D8). Only ever
 * forward: a late mark for an older card does not bring back one already seen.
 */
export async function markSeen(ctx: DataContext, userId: number, publishAt: Date): Promise<void> {
  await ctx.tx
    .insert(thetaNewsReaders)
    .values({ userId, seenAt: publishAt })
    .onConflictDoUpdate({
      target: thetaNewsReaders.userId,
      set: {
        seenAt: sql`GREATEST(${thetaNewsReaders.seenAt}, excluded.seen_at)`,
        updatedAt: new Date(),
      },
    });
}

/**
 * D13: "Udgiv og send til N" — the members a post published now would be
 * pushed to. The publisher's audience (`pushRecipientsForJob`), counted.
 */
export async function pushAudienceCount(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .leftJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
    .where(and(wantsThetaNews(), ...liveRecipient()));
  return rows[0]?.n ?? 0;
}

/** "Notifikationer om nyheder" is on unless turned off (v2): no row, or null, is yes. */
function wantsThetaNews(): SQL {
  return sql`${notificationPreferences.pushThetaNews} IS DISTINCT FROM false`;
}

/**
 * Who a Nyt push may reach: a person who can be reached (`active AND NOT
 * staged`, as `data/users.ts` DS13 and the digests read it: no unconfirmed
 * signup, no invite placeholder), not deleted, not a bot, not suspended (a
 * suspended account has no session, so a push would open a page it cannot
 * use).
 */
function liveRecipient(): SQL[] {
  return [
    eq(users.active, true),
    eq(users.staged, false),
    isNull(users.deletedAt),
    eq(users.isBot, false),
    sql`(${users.suspendedTill} IS NULL OR ${users.suspendedTill} <= now())`,
  ];
}

/* the publisher (system context, `modules/notifications/theta-news-publish.ts`) */

export interface DuePost {
  postId: number;
  headline: string;
  authorId: number | null;
  /** Deleted, held, or not readable: it is marked pushed and nobody is told. */
  silent: boolean;
}

/**
 * CLAIM ONE DUE POST, for this transaction alone: published by now, not
 * pushed yet, not waiting on a video. `FOR UPDATE SKIP LOCKED`, so a second
 * replica running the same tick takes the next one or none, and `pushed_at`
 * is set in the same statement's transaction: a post is pushed once, whoever
 * runs it. A post whose video is still encoding waits for a later tick.
 */
export async function claimDuePostForJob(ctx: DataContext): Promise<DuePost | null> {
  const rows = await ctx.tx.execute<{
    post_id: string | number;
    headline: string;
    author_id: string | number | null;
    silent: boolean;
  }>(sql`
    WITH due AS (
      SELECT tn.post_id
        FROM theta_news_posts tn
        JOIN posts p ON p.id = tn.post_id
       WHERE tn.pushed_at IS NULL
         AND tn.publish_at <= now()
         AND (p.published_at IS NOT NULL OR p.deleted_at IS NOT NULL)
       ORDER BY tn.publish_at, tn.post_id
       LIMIT 1
       FOR UPDATE OF tn SKIP LOCKED
    )
    UPDATE theta_news_posts tn SET pushed_at = now(), updated_at = now()
      FROM due, posts p
     WHERE tn.post_id = due.post_id AND p.id = tn.post_id
    RETURNING tn.post_id, tn.headline, p.author_id,
              (p.deleted_at IS NOT NULL OR p.hidden_at IS NOT NULL) AS silent`);
  const row = rows[0];
  if (!row) return null;
  return {
    postId: Number(row.post_id),
    headline: row.headline,
    authorId: row.author_id == null ? null : Number(row.author_id),
    silent: row.silent === true,
  };
}

/** Everybody who has not turned it off (v2), live accounts only. */
export async function pushRecipientsForJob(ctx: DataContext): Promise<number[]> {
  const rows = await ctx.tx
    .select({ userId: users.id })
    .from(users)
    .leftJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
    .where(and(wantsThetaNews(), ...liveRecipient()));
  return rows.map((r) => Number(r.userId));
}
