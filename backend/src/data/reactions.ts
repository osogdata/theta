import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  customEmojis,
  groups,
  pollOptions,
  pollVotes,
  polls,
  posts,
  reactions,
  uploads,
  userEmojiFrequencies,
  users,
} from "../db/schema/index.ts";
import {
  groupVisible,
  postReadable,
  publishedRow,
  publishedSql,
} from "../db/visibility.ts";
import {
  packKey,
  timestampKey,
  unpackKey,
  type CursorPosition,
} from "../http/cursor.ts";
import { mediaUrl } from "../modules/media/url.ts";
import type { DataContext } from "./context.ts";
/**
 * THE CARD'S poll shape, imported as a TYPE so `pollDetail` cannot build a
 * second one. `src/data/content.ts` owns it because the feed is where a poll
 * is rendered; the vote endpoints answer with the identical object.
 */
import {
  pollResultsVisibleTo,
  pollVotersByOption,
  type PollRow as ContentPollRow,
} from "./content.ts";

/**
 * REACTIONS, CUSTOM EMOJI AND POLLS — the repository
 *
 * Everything here hangs off a POST, and a post's visibility is the ONE
 * predicate in `src/db/visibility.ts`. That is why every read below either
 * selects from `posts` with `postReadable(...)` — the group half AND the
 * container half; `postVisible` alone was the anonymous leak on a private
 * event's discussion — or carries `visiblePost(...)` as an EXISTS against the
 * post it belongs to: a reaction row names the user who made it, so leaking
 * reactions on a private group's post leaks its membership. Row-level security covers `posts` itself; `reactions`, `polls`
 * and `custom_emojis` are NOT in the RLS table list (see the report), so here
 * the predicate is the only guard and it is applied without exception.
 *
 * WHAT IS DELIBERATELY ABSENT
 *
 *  - No `reaction_counts` table (quirk Q2). `reactions(post_id, emoji)` is
 *    indexed and one row per (user, post) makes `count(*) GROUP BY emoji`
 *    trivial. The old denormalised counter drifted; this cannot.
 *  - No `reaction_type`. Every reaction is an emoji, free-form.
 *  - No shortcode->URL cache. The plugin cached `emoji_map_for_category` in
 *    Rails.cache for an hour and then had to invalidate it from four
 *    callbacks; here it is an indexed lookup on `custom_emojis(group_id,
 *    shortcode)` inside the request's own transaction.
 */

/* The post a reaction/poll hangs off                                        */

export type ContainerType = "group" | "event";

export interface VisiblePost {
  id: number;
  groupId: number;
  containerType: ContainerType;
  containerId: number;
  authorId: number | null;
  /** OSO-1209: non-null on an event's feed card — not reactable or votable. */
  eventId: number | null;
  /** `null` on a root post. */
  parentId: number | null;
  /** OSO-2326: a "Nyheder fra Theta" post or a comment under one. */
  inThetaNews: boolean;
}

/**
 * TRUE when `postIdColumn` names a post this viewer may see. Used to scope
 * every table that hangs off a post but has no RLS policy of its own.
 *
 * `publishedSql` IS PART OF "MAY SEE" (OSO-490): a post still waiting on its
 * transcode is on its author's screen and nobody else's, so the reactor list
 * and the poll behind it are the author's alone too — a stranger who could
 * read "3 har reageret" on a row they cannot open would be reading it off a
 * post that, for them, is not there.
 */
function visiblePost(ctx: DataContext, postIdColumn: PgColumn | SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM posts p
    WHERE p.id = ${postIdColumn}
      AND p.deleted_at IS NULL
      AND ${publishedSql("p", ctx.viewer.id)}
      AND ${postReadable(
        sql`p.group_id`,
        sql`p.container_type`,
        sql`p.container_id`,
        ctx.viewer.id,
        sql`p.id`,
      )}
  )`;
}

/** The post, or null when it is absent OR invisible — the same answer. */
export async function findVisiblePost(
  ctx: DataContext,
  postId: number,
): Promise<VisiblePost | null> {
  const rows = await ctx.tx
    .select({
      id: posts.id,
      groupId: posts.groupId,
      containerType: posts.containerType,
      containerId: posts.containerId,
      authorId: posts.authorId,
      eventId: posts.eventId,
      parentId: posts.parentId,
      inThetaNews: sql<boolean>`COALESCE(${posts.groupId} = (SELECT app_theta_news_group_id()), false)`,
    })
    .from(posts)
    .where(
      and(
        eq(posts.id, postId),
        isNull(posts.deletedAt),
        /**
         * A HIDDEN POST IS NOT REACTABLE, VOTABLE OR INSPECTABLE — by anyone.
         *
         * This filter was missing, and the batch-3 review caught the residue
         * it left behind. `GET /posts/{id}` 404s a hidden post for everyone
         * but its author and a moderator (routes/v1/posts.ts), and the flag
         * route now copies that rule — but the five routes that come through
         * here (react PUT/DELETE, the reactor list, and both poll-vote verbs)
         * did not, so a plain member who was refused the post could still read
         * who had reacted to it and could still vote in its poll.
         *
         * The rule here is stricter than the read rule ON PURPOSE, and the
         * difference is worth stating: the author and a moderator may SEE a
         * hidden post, and neither may keep INTERACTING with it. Hiding a post
         * withdraws it from circulation; a hidden post that still accepts
         * reactions and ballots has not really been withdrawn.
         */
        isNull(posts.hiddenAt),
        /**
         * A POST WAITING ON ITS TRANSCODE IS ITS AUTHOR'S ALONE (OSO-490),
         * and the five routes that come through here therefore answer the
         * same 404 an absent post gets — the answer `GET /posts/{id}` already
         * gives the same principal, so the address and the interaction agree.
         *
         * The AUTHOR is admitted, unlike the `hidden_at` filter directly
         * above, and the difference is real: a hold WITHDRAWS a post from
         * circulation (nobody may keep interacting with it, its author
         * included), while an unpublished post is simply not on anyone else's
         * page yet. Its author is looking at their own card, `can.react` is
         * true on it, and refusing the tap would be a `true` on the card over
         * a 404 on the route — D11's rule, in the direction that admits.
         */
        publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
        /**
         * THE CONTAINER TOO, AND IT WAS THE OTHER HALF OF THE ANONYMOUS LEAK.
         *
         * `postVisible` is `groupVisible` over the denormalised `group_id`, so
         * this reader — the one behind `GET /posts/{id}/reactions`, both
         * reaction verbs and both poll-vote verbs — served a PRIVATE event's
         * reactor list, names included, to anyone who could see the PUBLIC
         * group its discussion is filed under. `postReadable` adds
         * `eventVisible`, the same predicate `/events/*` applies.
         */
        postReadable(
          posts.groupId,
          posts.containerType,
          posts.containerId,
          ctx.viewer.id,
          posts.id,
        ),
      ),
    )
    .limit(1);

  return (rows[0] as VisiblePost | undefined) ?? null;
}

/* Reactions                                                                 */

export interface ReactionRow {
  id: number;
  userId: number;
  name: string | null;
  /** For the v1 `Reactor`'s avatar object; the legacy sheet did not show one. */
  avatarUploadId: number | null;
  nameVerified: boolean;
  postId: number;
  emoji: string;
  customEmojiUrl: string | null;
  createdAt: Date;
}

export interface ReactionPage {
  rows: ReactionRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * ONE PAGE of a post's reactors, oldest first (QR7's `created_at, id`).
 *
 * WHY THIS EXISTS: D4, "one cursor scheme on every collection, no exceptions".
 * `GET /posts/{id}/reactions` shipped as a bare array in the first slice, on
 * the grounds that a reaction sheet is a dozen rows. D4 answers that
 * explicitly and extends the rule to twelve-row lists, because retrofitting
 * paging is the one thing that cannot be added later without breaking every
 * client that consumed the array. A popular post in a large group is not a
 * dozen rows anyway. Ruling D-B; the array shape is gone.
 *
 * THE ORDER ASCENDS, unlike every other page in this file. The sheet reads
 * "who reacted, in the order they did", so the keyset comparison is `>` where
 * the descending pages use `<` — spelled out rather than parameterised,
 * because a direction flag on a keyset predicate is the kind of thing that is
 * silently wrong in one of its two branches.
 *
 * THE `emoji` FILTER IS IN THE SQL, not applied afterwards. Filtering a fetched
 * page in JavaScript makes `hasMore` and the row count describe the UNFILTERED
 * set, so a filtered page reports the wrong tail and repeats or drops rows. It
 * is also in the cursor fingerprint at the route.
 */
export async function listReactionsPage(
  ctx: DataContext,
  postId: number,
  opts: { limit: number; after: CursorPosition | null; emoji?: string | undefined },
): Promise<ReactionPage> {
  // NOTHING FOR AN ANONYMOUS VIEWER — OSO-695. Reactors are people; the route
  // is `AUTHENTICATED`, and the rule is applied HERE too, where the rows are
  // read (the `goingAvatars` principle), so no future caller can forget it.
  if (ctx.viewer.id == null) return { rows: [], hasMore: false, last: null };
  const after = opts.after;
  const cursorPredicate =
    after == null
      ? sql`TRUE`
      : sql`(${reactions.createdAt} > ${after.key}::timestamptz
             OR (${reactions.createdAt} = ${after.key}::timestamptz
                 AND ${reactions.id} > ${after.id}))`;

  const rows = await ctx.tx
    .select({
      id: reactions.id,
      userId: reactions.userId,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      nameVerified: users.nameVerified,
      postId: reactions.postId,
      emoji: reactions.emoji,
      customEmojiUrl: reactions.customEmojiUrl,
      createdAt: reactions.createdAt,
      // `::text`, not the Date: Postgres stores microseconds and a Date holds
      // milliseconds, so a bound rendered from one drops every row sharing
      // that millisecond — which is what a bulk import writes. `timestampKey`
      // is the chokepoint that makes the mistake loud.
      sortKey: sql<string>`${reactions.createdAt}::text`,
    })
    .from(reactions)
    .innerJoin(users, eq(users.id, reactions.userId))
    .where(
      and(
        eq(reactions.postId, postId),
        visiblePost(ctx, reactions.postId),
        opts.emoji == null ? sql`TRUE` : eq(reactions.emoji, opts.emoji),
        cursorPredicate,
      ),
    )
    .orderBy(asc(reactions.createdAt), asc(reactions.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];

  return {
    rows: page.map(({ sortKey: _key, ...row }) => row) as ReactionRow[],
    hasMore,
    last:
      tail === undefined
        ? null
        : { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id },
  };
}

export interface ReactionCountRow {
  emoji: string;
  count: number;
  url: string | null;
  mine: boolean;
}

/**
 * A post or comment holds at most this many DIFFERENT emojis. Far past what
 * people reach — a long row folds under "Vis flere" (Thea, 2026-11-24, who
 * lifted OSO-1242's 20) — it is there so a script cannot pile thousands of
 * different strings into every feed that carries the post. Joining one
 * already there is always allowed.
 */
export const MAX_DISTINCT_REACTIONS = 100;

/**
 * `[{ emoji, count, url, mine }]` in the order each emoji was FIRST used
 * (OSO-1242, as Slack), so a pill never moves under a finger as counts change.
 * Ties broken by emoji so the order is stable between two renders.
 *
 * `mine` is computed in the same aggregate rather than by a second query, so
 * it cannot disagree with `count` — the old controller merged it in Ruby from
 * a separately-read row.
 */
export async function reactionCounts(
  ctx: DataContext,
  postId: number,
): Promise<ReactionCountRow[]> {
  const viewerId = ctx.viewer.id;
  const rows = await ctx.tx
    .select({
      emoji: reactions.emoji,
      count: sql<number>`count(*)::int`.as("count"),
      // One snapshot per emoji; every row for a given custom emoji on a given
      // post carries the same URL, so max() is a pick, not a reduction.
      url: sql<string | null>`max(${reactions.customEmojiUrl})`.as("url"),
      mine:
        viewerId == null
          ? sql<boolean>`false`.as("mine")
          : sql<boolean>`bool_or(${reactions.userId} = ${viewerId})`.as("mine"),
    })
    .from(reactions)
    .where(and(eq(reactions.postId, postId), visiblePost(ctx, reactions.postId)))
    .groupBy(reactions.emoji)
    .orderBy(sql`min(${reactions.createdAt})`, asc(reactions.emoji));

  return rows as ReactionCountRow[];
}

/** How many emojis a notification row shows by its faces (OSO-1590). */
const NOTIFICATION_REACTION_EMOJIS = 3;

/**
 * WHAT OTHER PEOPLE REACTED WITH, per post: the distinct emojis, newest first,
 * at most `NOTIFICATION_REACTION_EMOJIS` each (OSO-1590, the bell's cluster by
 * the faces). `url` is the stored snapshot, as in `reactionCounts`.
 *
 * Read LIVE from `reactions` and not from the notification rows, which hold
 * one emoji per reactor (`data.reaction`) while a person may leave several
 * (OSO-1242): a reaction taken back is simply not here any more. The viewer's
 * own are left out, because nobody is notified of their own reaction.
 *
 * One statement for a whole page of the bell, which is polled; a post holds at
 * most `MAX_DISTINCT_REACTIONS` emojis, so the cap is applied on the way out.
 *
 * THE CALLER HAS CHECKED THE POSTS: `readablePostIds` are those whose
 * `subjectPost.reactionsReadable` is true (`notificationMemberActorsByIds`),
 * which is `visiblePost`'s rule. Asking it again here would read `posts` a
 * second time beside the RLS policy on `reactions`, which still applies.
 */
export async function reactionEmojisByPost(
  ctx: DataContext,
  readablePostIds: readonly number[],
): Promise<Map<number, { emoji: string; url: string | null }[]>> {
  const out = new Map<number, { emoji: string; url: string | null }[]>();
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(readablePostIds)];
  if (viewerId == null || unique.length === 0) return out;

  const rows = await ctx.tx
    .select({
      postId: reactions.postId,
      emoji: reactions.emoji,
      url: sql<string | null>`max(${reactions.customEmojiUrl})`,
    })
    .from(reactions)
    .where(
      and(
        inArray(reactions.postId, unique),
        ne(reactions.userId, viewerId),
      ),
    )
    .groupBy(reactions.postId, reactions.emoji)
    .orderBy(sql`max(${reactions.createdAt}) DESC`, sql`max(${reactions.id}) DESC`);

  for (const row of rows) {
    const list = out.get(row.postId) ?? [];
    if (list.length < NOTIFICATION_REACTION_EMOJIS) list.push({ emoji: row.emoji, url: row.url });
    out.set(row.postId, list);
  }
  return out;
}

/**
 * The viewer's MOST RECENT emoji on a post, or null. A person may hold several
 * since OSO-1242; this one is the summary's `mine`, the single reaction an app
 * build from before then knows how to draw and take back.
 */
export async function findViewerReaction(
  ctx: DataContext,
  postId: number,
): Promise<string | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  const rows = await ctx.tx
    .select({ emoji: reactions.emoji })
    .from(reactions)
    .where(
      and(
        eq(reactions.postId, postId),
        eq(reactions.userId, viewerId),
        visiblePost(ctx, reactions.postId),
      ),
    )
    .orderBy(desc(reactions.createdAt), desc(reactions.id))
    .limit(1);

  return rows[0]?.emoji ?? null;
}

/**
 * Serialise reaction writes on one post (OSO-1242). Two quick taps (❤️ then 👍)
 * are two transactions, and at read committed each would answer a summary
 * missing the other's row: the client splices the later answer and a pill
 * vanishes until the next read. The 20-emoji cap is a check-then-write with no
 * constraint to lean on, the case `src/data/context.ts` prescribes this for.
 * CALL IT FIRST, before any read.
 */
export async function lockPostReactions(ctx: DataContext, postId: number): Promise<void> {
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('post_reactions:' || ${postId}::text, 0))`,
  );
}

/**
 * Add one of the viewer's reactions. One row per (user, post, emoji) since
 * OSO-1242: a second emoji is a second row, the same emoji again is nothing.
 */
export async function setReaction(
  ctx: DataContext,
  input: {
    postId: number;
    userId: number;
    emoji: string;
    customEmojiUrl: string | null;
  },
): Promise<void> {
  await ctx.tx
    .insert(reactions)
    .values({
      postId: input.postId,
      userId: input.userId,
      emoji: input.emoji,
      customEmojiUrl: input.customEmojiUrl,
    })
    .onConflictDoNothing({
      target: [reactions.userId, reactions.postId, reactions.emoji],
    });
}

/**
 * Remove one of the viewer's reactions: the one with `emoji`, or with `null`
 * the most recent (an app build from before OSO-1242, which only knows the
 * one `mine` the summary names). Returns true when there was one.
 */
export async function deleteReaction(
  ctx: DataContext,
  postId: number,
  userId: number,
  emoji: string | null,
): Promise<boolean> {
  const own = and(eq(reactions.postId, postId), eq(reactions.userId, userId));
  const target =
    emoji != null
      ? eq(reactions.emoji, emoji)
      : eq(
          reactions.id,
          ctx.tx
            .select({ id: reactions.id })
            .from(reactions)
            .where(own)
            .orderBy(desc(reactions.createdAt), desc(reactions.id))
            .limit(1),
        );
  const rows = await ctx.tx
    .delete(reactions)
    .where(and(own, target))
    .returning({ id: reactions.id });
  return rows.length > 0;
}

/* Custom emoji                                                              */

export interface CustomEmojiRow {
  id: number;
  shortcode: string;
  uploadId: number;
  createdById: number | null;
  createdByName: string | null;
  createdByAvatarUploadId: number | null;
  createdByNameVerified: boolean | null;
  createdAt: Date;
}

const emojiColumns = {
  id: customEmojis.id,
  shortcode: customEmojis.shortcode,
  uploadId: customEmojis.uploadId,
  createdById: customEmojis.createdById,
  createdByName: users.name,
  createdByAvatarUploadId: users.avatarUploadId,
  createdByNameVerified: users.nameVerified,
  createdAt: customEmojis.createdAt,
};

export async function findCustomEmoji(
  ctx: DataContext,
  groupId: number,
  emojiId: number,
): Promise<CustomEmojiRow | null> {
  const rows = await ctx.tx
    .select(emojiColumns)
    .from(customEmojis)
    .innerJoin(uploads, eq(uploads.id, customEmojis.uploadId))
    .leftJoin(users, eq(users.id, customEmojis.createdById))
    .where(
      and(
        eq(customEmojis.id, emojiId),
        eq(customEmojis.groupId, groupId),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
      ),
    )
    .limit(1);

  return (rows[0] as CustomEmojiRow | undefined) ?? null;
}

export async function customEmojiExists(
  ctx: DataContext,
  groupId: number,
  shortcode: string,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: customEmojis.id })
    .from(customEmojis)
    .where(
      and(
        eq(customEmojis.groupId, groupId),
        eq(customEmojis.shortcode, shortcode),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function createCustomEmoji(
  ctx: DataContext,
  input: {
    groupId: number;
    createdById: number;
    shortcode: string;
    uploadId: number;
  },
): Promise<number> {
  const rows = await ctx.tx
    .insert(customEmojis)
    .values(input)
    .returning({ id: customEmojis.id });
  const id = rows[0]?.id;
  if (id == null) throw new Error("custom emoji insert returned no row");
  return id;
}

/**
 * The same lookup, BY SHORTCODE — the address `/api/v1` uses (§2.7 #64/#65).
 *
 * `findCustomEmoji` is by numeric row id, which the legacy DELETE path took.
 * The v1 delete and the availability check both address by shortcode, and the
 * delete needs `createdById` back so the route can apply ruling 5's
 * creator-OR-group-admin test. `customEmojiExists` returns a bare boolean and
 * cannot answer that.
 */
export async function findCustomEmojiByShortcode(
  ctx: DataContext,
  groupId: number,
  shortcode: string,
): Promise<CustomEmojiRow | null> {
  const rows = await ctx.tx
    .select(emojiColumns)
    .from(customEmojis)
    .innerJoin(uploads, eq(uploads.id, customEmojis.uploadId))
    .leftJoin(users, eq(users.id, customEmojis.createdById))
    .where(
      and(
        eq(customEmojis.groupId, groupId),
        eq(customEmojis.shortcode, shortcode),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
      ),
    )
    .limit(1);

  return (rows[0] as CustomEmojiRow | undefined) ?? null;
}

/**
 * Remove one, addressed the way the v1 path addresses it.
 *
 * A HARD DELETE, where the port decided on a soft one (Q13, now OSO-469). It
 * is safe today for a reason that is worth stating, because it is not the
 * reason the design gave: reactions carry a URL SNAPSHOT rather than an FK, so
 * removing this row cannot cascade into them, and nothing collects the upload
 * it leaves behind — the reaper (OSO-701) never takes an upload stamped
 * `reap_after = 'infinity'`, which every emoji's image is from the moment it
 * becomes one (a trigger, drizzle/0060). Under the recorded design the
 * `deleted_at` would be what keeps a past reaction resolvable; here it is the
 * copy, plus that stamp. See `reactions` in db/schema/posts.ts.
 */
export async function deleteCustomEmojiByShortcode(
  ctx: DataContext,
  groupId: number,
  shortcode: string,
): Promise<boolean> {
  const rows = await ctx.tx
    .delete(customEmojis)
    .where(
      and(
        eq(customEmojis.groupId, groupId),
        eq(customEmojis.shortcode, shortcode),
      ),
    )
    .returning({ id: customEmojis.id });
  return rows.length > 0;
}

export interface CustomEmojiPage {
  rows: CustomEmojiRow[];
  /** Honest: computed by asking for `limit + 1` (§1.3). */
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * A group's emoji, CURSOR-PAGED over `(created_at, id) DESC` — D4, which
 * admits no exceptions.
 *
 * The unpaged whole-group read this replaced went with `/theta/*`. The picker
 * relies on `hasMore: false` meaning "you have them all, filter locally",
 * which is why the route lets `limit` go to 100 —
 * a group with more custom emoji than that is not a group any picker was
 * designed for, and the honest answer is a second page rather than a silent
 * truncation.
 *
 * The key is selected `::text`. `created_at` is a `timestamptz` and Postgres
 * stores microseconds; a JS `Date` holds milliseconds, so a bound rendered
 * from one silently drops every row sharing that millisecond — two emoji added
 * in one transaction, which is exactly what a bulk import does. See
 * `timestampKey` in src/http/cursor.ts.
 */
export async function customEmojiPage(
  ctx: DataContext,
  groupId: number,
  opts: { limit: number; after: CursorPosition | null },
): Promise<CustomEmojiPage> {
  const after = opts.after;
  const cursorPredicate =
    after == null
      ? sql`TRUE`
      : sql`(${customEmojis.createdAt} < ${after.key}::timestamptz
             OR (${customEmojis.createdAt} = ${after.key}::timestamptz
                 AND ${customEmojis.id} < ${after.id}))`;

  const rows = await ctx.tx
    .select({ ...emojiColumns, sortKey: sql<string>`${customEmojis.createdAt}::text` })
    .from(customEmojis)
    .innerJoin(uploads, eq(uploads.id, customEmojis.uploadId))
    .leftJoin(users, eq(users.id, customEmojis.createdById))
    .where(
      and(
        eq(customEmojis.groupId, groupId),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
        cursorPredicate,
      ),
    )
    .orderBy(desc(customEmojis.createdAt), desc(customEmojis.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];

  return {
    rows: page.map(({ sortKey: _key, ...row }) => row) as CustomEmojiRow[],
    hasMore,
    last:
      tail === undefined
        ? null
        : { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id },
  };
}

export interface OwnEmojiRow {
  id: number;
  shortcode: string;
  uploadId: number;
}

/**
 * One of the viewer's OWN emoji, by id, in a group they can still see: the
 * source of `POST /groups/{ref}/emojis {fromEmojiId}` (OSO-1530). `null` for
 * anybody else's, and for one in a group the viewer has left.
 */
export async function findOwnEmojiUpload(
  ctx: DataContext,
  emojiId: number,
  userId: number,
): Promise<{ uploadId: number } | null> {
  const rows = await ctx.tx
    .select({ uploadId: customEmojis.uploadId })
    .from(customEmojis)
    .where(
      and(
        eq(customEmojis.id, emojiId),
        eq(customEmojis.createdById, userId),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * THE VIEWER'S OWN EMOJI, ACROSS GROUPS (OSO-1530): what "Dine emojis" offers
 * when adding an emoji somewhere new.
 *
 * ONE ROW PER IMAGE. Moving an emoji to a group re-uploads the same bytes, so
 * the same picture soon lives in several groups; it is offered once, under its
 * newest row (`NOT EXISTS` a newer visible row of the viewer's with the same
 * `sha1`, which keeps the outer `(created_at, id)` cursor honest where a
 * `DISTINCT ON` would need a subquery to page).
 *
 * `exceptGroupId` drops every image that group already has. Its rows are
 * matched under `groupVisible` too, so naming a group the viewer cannot see
 * cannot be used to ask whether it holds a copy of one of their pictures.
 */
export async function ownEmojiPage(
  ctx: DataContext,
  userId: number,
  opts: {
    exceptGroupId: number | null;
    limit: number;
    after: CursorPosition | null;
    /**
     * What `POST … {fromEmojiId}` will accept, so the row never offers a
     * picture the create refuses: an old Discourse-era emoji can be over the
     * size ceiling, or have no image type. The route passes its own rules.
     */
    usable: { maxBytes: number; imageExtensions: readonly string[] };
  },
): Promise<{ rows: OwnEmojiRow[]; hasMore: boolean; last: CursorPosition | null }> {
  const after = opts.after;
  const cursorPredicate =
    after == null
      ? sql`TRUE`
      : sql`(${customEmojis.createdAt} < ${after.key}::timestamptz
             OR (${customEmojis.createdAt} = ${after.key}::timestamptz
                 AND ${customEmojis.id} < ${after.id}))`;
  const newerCopy = sql`NOT EXISTS (
    SELECT 1 FROM custom_emojis e2 JOIN uploads u2 ON u2.id = e2.upload_id
    WHERE e2.created_by_id = ${userId}
      AND u2.sha1 = ${uploads.sha1}
      AND (e2.created_at, e2.id) > (${customEmojis.createdAt}, ${customEmojis.id})
      AND ${groupVisible(sql`e2.group_id`, ctx.viewer.id)}
  )`;
  const alreadyThere =
    opts.exceptGroupId == null
      ? sql`TRUE`
      : sql`NOT EXISTS (
          SELECT 1 FROM custom_emojis e3 JOIN uploads u3 ON u3.id = e3.upload_id
          WHERE e3.group_id = ${opts.exceptGroupId}
            AND u3.sha1 = ${uploads.sha1}
            AND ${groupVisible(sql`e3.group_id`, ctx.viewer.id)}
        )`;

  const rows = await ctx.tx
    .select({
      id: customEmojis.id,
      shortcode: customEmojis.shortcode,
      uploadId: customEmojis.uploadId,
      sortKey: sql<string>`${customEmojis.createdAt}::text`,
    })
    .from(customEmojis)
    .innerJoin(uploads, eq(uploads.id, customEmojis.uploadId))
    .where(
      and(
        eq(customEmojis.createdById, userId),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
        newerCopy,
        alreadyThere,
        sql`${uploads.filesize} <= ${opts.usable.maxBytes}`,
        sql`(CASE WHEN ${uploads.contentType} IS NOT NULL
                  THEN ${uploads.contentType} LIKE 'image/%'
                  ELSE lower(coalesce(${uploads.extension}, '')) = ANY(${sql.param(opts.usable.imageExtensions)}::text[])
             END)`,
        cursorPredicate,
      ),
    )
    .orderBy(desc(customEmojis.createdAt), desc(customEmojis.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];
  return {
    rows: page.map(({ sortKey: _key, ...row }) => row),
    hasMore,
    last:
      tail === undefined
        ? null
        : { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id },
  };
}

/**
 * THE TWO COLUMNS THAT DECIDE WHO MAY ADD AN EMOJI, and nothing else.
 *
 * `Theta::CustomEmojisController#ensure_can_add_emojis` asks two questions of
 * the group row: is the feature on, and is adding restricted to admins. The
 * alternative to this function is `groupsRepo.findGroupById` inside every
 * emoji route, which pulls the full group with its six counter subqueries to
 * read two booleans — or widening `GroupAccessRow`, which is the Groups
 * domain's file and is the better long-term shape (see the hand-off note).
 * This is the narrow read, in the domain that owns custom emoji.
 *
 * NO VISIBILITY PREDICATE, deliberately: every caller has already been through
 * the `group:` visibility guard, which resolved the group under the existence
 * rule and would have 404'd a secret group. Re-deriving it here from a group
 * id would be a second statement of the rule the guard already applied.
 */
export interface GroupEmojiSettings {
  customEmojisEnabled: boolean;
  customEmojisWhoCanAdd: string;
}

export async function groupEmojiSettings(
  ctx: DataContext,
  groupId: number,
): Promise<GroupEmojiSettings | null> {
  const rows = await ctx.tx
    .select({
      customEmojisEnabled: groups.customEmojisEnabled,
      customEmojisWhoCanAdd: groups.customEmojisWhoCanAdd,
    })
    .from(groups)
    .where(and(eq(groups.id, groupId), isNull(groups.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The shortcode -> upload-url map for one group. Used to resolve a reaction's
 * shortcode at write time, and to re-resolve the picker's frequently-used row.
 */
export async function customEmojiMap(
  ctx: DataContext,
  groupIds: readonly number[],
): Promise<Map<number, Map<string, string>>> {
  const result = new Map<number, Map<string, string>>();
  if (groupIds.length === 0) return result;

  const rows = await ctx.tx
    .select({
      groupId: customEmojis.groupId,
      shortcode: customEmojis.shortcode,
      // The media URL, built here so no caller has to remember to. The join
      // into `uploads` stays only because the FK is RESTRICT-not-NOT NULL at
      // the read layer and an emoji whose upload vanished should vanish too.
      uploadId: customEmojis.uploadId,
    })
    .from(customEmojis)
    .innerJoin(uploads, eq(uploads.id, customEmojis.uploadId))
    .where(
      and(
        inArray(customEmojis.groupId, [...groupIds]),
        groupVisible(customEmojis.groupId, ctx.viewer.id),
      ),
    );

  for (const row of rows) {
    let group = result.get(row.groupId);
    if (!group) {
      group = new Map<string, string>();
      result.set(row.groupId, group);
    }
    group.set(row.shortcode, mediaUrl(row.uploadId));
  }
  return result;
}

/* Group permission facts                                                    */

/**
 * `app_is_group_admin` is the SQL function the RLS policies themselves call
 * (drizzle/0001_rls_and_invariants.sql). Calling it rather than re-expressing
 * "is an admin, or an admin of the parent group" in TypeScript is what stops
 * the service layer and the database disagreeing about who may write — the
 * exact way the plugin's four separate copies of `GroupAccess.can_admin?`
 * drifted. `src/routes/v1/emojis.ts` is the caller.
 *
 * THIS IS THE ONE `isGroupAdmin` LEFT. There were three — `authRepo`'s
 * hand-written EXISTS and `discoveryRepo`'s `app_is_group_admin() OR
 * app_is_platform_admin()` were the other two, both stranded when `/theta`
 * went and both deleted. A bare grep for the name cannot tell three
 * definitions apart, which is how they survived one sweep; ask who imports
 * WHICH FILE. An `isActiveMember` sat under this same header for the same
 * reason and went the same way: `notificationsRepo`'s twin is the live one,
 * and a loaded `access` row (`modules/groups/access.ts`) is where every route
 * gets membership now.
 */
export async function isGroupAdmin(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute(
    sql`SELECT app_is_group_admin(${groupId}) AS ok`,
  );
  return Boolean((rows as unknown as { ok: boolean }[])[0]?.ok);
}

/* Emoji frequencies (shared with the DM domain)                             */

/**
 * Bump the picker's "frequently used" counter.
 *
 * SHARED ON PURPOSE: DM message reactions (`src/routes/dms.ts`) write the same
 * rows. Call this from there rather than repeating the upsert — the plugin's
 * `Theta::EmojiFrequency.record!` was already the one thing the two reaction
 * managers shared, and that is the right shape.
 *
 * Only ever called on ADDING a reaction, never on removing one: the row is a
 * record of historical use, not of currently-live reactions, so toggling a
 * reaction off must not erase it.
 */
export async function recordEmojiFrequency(
  ctx: DataContext,
  input: { userId: number; emoji: string; customEmojiUrl: string | null },
): Promise<void> {
  await ctx.tx
    .insert(userEmojiFrequencies)
    .values({
      userId: input.userId,
      emoji: input.emoji,
      customEmojiUrl: input.customEmojiUrl,
      count: 1,
      lastUsedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [userEmojiFrequencies.userId, userEmojiFrequencies.emoji],
      set: {
        count: sql`${userEmojiFrequencies.count} + 1`,
        lastUsedAt: sql`now()`,
        customEmojiUrl: sql`excluded.custom_emoji_url`,
      },
    });
}

export interface EmojiFrequencyRow {
  emoji: string;
  customEmojiUrl: string | null;
  /**
   * How many times this viewer has used it. Already the ORDER BY key, so
   * selecting it is free — and `EmojiUseSchema` declares it, which means
   * without this column the field would have been serialized as whatever a
   * missing key becomes. §2.6 #61.
   */
  count: number;
}

export interface EmojiFrequencyPage {
  rows: EmojiFrequencyRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * ONE PAGE of the viewer's most-used emoji — `GET /me/emoji-frequencies`.
 *
 * D4 / RULING D-B, and QR13's `limit * 3` WINDOW IS GONE WITH IT.
 * The legacy row over-fetched three times what it wanted because the caller
 * dropped rows AFTERWARDS — a custom shortcode belonging to a group the picker
 * is not showing (OSO-389). An over-fetch window and a cursor cannot coexist:
 * `hasMore` and the tail would describe the UNFILTERED set, so the page would
 * report a boundary at a row the caller never emitted.
 *
 * So THE FILTER MOVES INTO THE SQL. `allowedCustom` is the set of shortcodes
 * the caller will actually render, which it has already resolved through
 * `customEmojiMap` (the function that applies `groupVisible`). A row with a
 * `custom_emoji_url` and a shortcode outside that set is not selected at all,
 * so `limit + 1` is honest and OSO-389 is enforced by the query rather than by
 * a loop the next reader could reorder.
 *
 * THE SORT KEY IS COMPOSITE: `(count DESC, last_used_at DESC, id DESC)`.
 * `count` alone is not a total order — a picker row where two emoji tie on 4
 * uses would otherwise repeat one and drop the other at a page boundary — and
 * `last_used_at` is a `timestamptz`, hence `::text` at Postgres' own
 * precision. `packKey` carries the two components in the cursor's one key
 * slot; see the note on composite keys in src/http/cursor.ts.
 */
export async function emojiFrequencyPage(
  ctx: DataContext,
  userId: number,
  opts: {
    limit: number;
    after: CursorPosition | null;
    /** Shortcodes whose CUSTOM rows may appear. Standard emoji are unaffected. */
    allowedCustom: readonly string[];
  },
): Promise<EmojiFrequencyPage> {
  const after = opts.after;
  const cursorPredicate = (() => {
    if (after == null) return sql`TRUE`;
    const [countPart = "", usedPart = ""] = unpackKey(after.key, 2);
    const count = Number(countPart);
    if (!Number.isFinite(count) || usedPart === "") return sql`TRUE`;
    const c = userEmojiFrequencies.count;
    const t = userEmojiFrequencies.lastUsedAt;
    return sql`(${c} < ${count}
           OR (${c} = ${count} AND (${t} < ${usedPart}::timestamptz
           OR (${t} = ${usedPart}::timestamptz
               AND ${userEmojiFrequencies.id} < ${after.id}))))`;
  })();

  /**
   * A row is offered when it is a STANDARD emoji (no snapshotted image), or a
   * custom one whose shortcode is in a group the caller named. An EMPTY
   * `allowedCustom` therefore means "standard emoji only" — which is exactly
   * what the DM picker asks for before its shared groups have loaded, and why
   * `inArray` is not called with an empty list.
   */
  const visible =
    opts.allowedCustom.length === 0
      ? isNull(userEmojiFrequencies.customEmojiUrl)
      : sql`(${userEmojiFrequencies.customEmojiUrl} IS NULL
             OR ${inArray(userEmojiFrequencies.emoji, [...opts.allowedCustom])})`;

  const rows = await ctx.tx
    .select({
      id: userEmojiFrequencies.id,
      emoji: userEmojiFrequencies.emoji,
      customEmojiUrl: userEmojiFrequencies.customEmojiUrl,
      count: userEmojiFrequencies.count,
      lastUsedKey: sql<string>`${userEmojiFrequencies.lastUsedAt}::text`,
    })
    .from(userEmojiFrequencies)
    .where(and(eq(userEmojiFrequencies.userId, userId), visible, cursorPredicate))
    .orderBy(
      desc(userEmojiFrequencies.count),
      desc(userEmojiFrequencies.lastUsedAt),
      desc(userEmojiFrequencies.id),
    )
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];

  return {
    rows: page.map((row) => ({
      emoji: row.emoji,
      customEmojiUrl: row.customEmojiUrl,
      count: row.count,
    })),
    hasMore,
    last:
      tail === undefined
        ? null
        : {
            unpinned: true,
            key: packKey([tail.count, timestampKey(tail.lastUsedKey)]),
            id: tail.id,
          },
  };
}

/* Polls                                                                     */

export interface PollRow {
  id: number;
  postId: number;
  name: string;
  type: string;
  status: string;
  results: string;
  votersVisible: boolean;
  chartType: string;
  min: number | null;
  max: number | null;
  closeAt: Date | null;
}

const pollColumns = {
  id: polls.id,
  postId: polls.postId,
  name: polls.name,
  type: polls.type,
  status: polls.status,
  results: polls.results,
  votersVisible: polls.votersVisible,
  chartType: polls.chartType,
  min: polls.min,
  max: polls.max,
  closeAt: polls.closeAt,
};

/**
 * `FOR UPDATE` ON THE POLL LOOKUP — IT IS THE READ A WRITE DEPENDS ON
 *
 * `findPollById` (by id, `/api/v1/posts/{id}/polls/{pollId}/vote`) is the ONLY
 * way a vote reaches its poll row, and every caller of it is a WRITE: cast or
 * retract. It is not on a read path. (Its by-NAME twin was the legacy
 * `/theta/polls/vote` contract and went with that route; the lock is the half
 * of it that had to survive.)
 *
 * It takes a row lock because `PATCH /api/v1/posts/{id} {polls}` replaces a
 * post's polls with `DELETE FROM polls WHERE post_id = $1`, which cascades
 * through `poll_votes_poll_id_polls_id_fk`. Without the lock the two
 * transactions ran straight through each other under READ COMMITTED and lost
 * a ballot that had already been answered `200`, or made the voter's INSERT
 * violate the foreign key and surface as a `500`.
 *
 * `contentRepo.lockPollsAndCheckVotes` takes the OTHER side of the same lock
 * before its gate; see the header there for the two interleavings. What it
 * buys HERE is the second one: when the replacement wins the race, this
 * locking read waits for it, then finds the row deleted and returns `null`, so
 * the vote is a clean `404` instead of a driver error.
 *
 * The lock is on `polls` only — the `visiblePost` subquery's tables are not in
 * this statement's FROM and are not locked by it.
 */

/**
 * ONE POLL, ADDRESSED BY ID AND SCOPED TO ITS POST — `/api/v1` §2.6 #56/#57.
 *
 * The legacy lookup was by NAME — the `/polls/vote` contract's
 * `{post_id, poll_name}`. The v1 path is
 * `/posts/{id}/polls/{pollId}/vote`, so the lookup is by id.
 *
 * IT STILL TAKES THE POST ID, and that is not redundancy. A bare id lookup
 * would let a caller vote in a poll hanging off a DIFFERENT post than the one
 * in the URL — the post whose visibility the route just checked. Scoping to
 * both means the URL's own two segments have to agree, and `visiblePost`
 * applies the same predicate every other read in this file does, so a poll on
 * a post the viewer cannot see is simply absent (QR1/QR2).
 */
export async function findPollById(
  ctx: DataContext,
  postId: number,
  pollId: number,
): Promise<PollRow | null> {
  const rows = await ctx.tx
    .select(pollColumns)
    .from(polls)
    .where(
      and(
        eq(polls.id, pollId),
        eq(polls.postId, postId),
        visiblePost(ctx, polls.postId),
      ),
    )
    .limit(1)
    .for("update");
  return (rows[0] as PollRow | undefined) ?? null;
}

export interface PollOptionRow {
  id: number;
  digest: string;
  html: string;
  votes: number;
}

/** A poll's options with their vote totals, in display order. */
async function pollOptionsWithVotes(
  ctx: DataContext,
  pollId: number,
): Promise<PollOptionRow[]> {
  const rows = await ctx.tx
    .select({
      id: pollOptions.id,
      digest: pollOptions.digest,
      html: pollOptions.html,
      votes: sql<number>`(
        SELECT count(*)::int FROM poll_votes pv
        WHERE pv.poll_option_id = ${pollOptions.id}
      )`.as("votes"),
    })
    .from(pollOptions)
    .where(eq(pollOptions.pollId, pollId))
    .orderBy(asc(pollOptions.position), asc(pollOptions.id));
  return rows as PollOptionRow[];
}

/** Distinct people who voted in this poll. */
async function pollVoterCount(
  ctx: DataContext,
  pollId: number,
): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(DISTINCT ${pollVotes.userId})::int`.as("n") })
    .from(pollVotes)
    .where(eq(pollVotes.pollId, pollId));
  return rows[0]?.n ?? 0;
}

/** The viewer's own picks, as option digests. */
export async function viewerPollVotes(
  ctx: DataContext,
  pollId: number,
): Promise<string[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];

  const rows = await ctx.tx
    .select({ digest: pollOptions.digest })
    .from(pollVotes)
    .innerJoin(pollOptions, eq(pollOptions.id, pollVotes.pollOptionId))
    .where(and(eq(pollVotes.pollId, pollId), eq(pollVotes.userId, viewerId)))
    .orderBy(asc(pollOptions.position), asc(pollOptions.id));

  return rows.map((r) => r.digest);
}

/**
 * ONE POLL, in the SHAPE THE FEED CARD RENDERS — `contentRepo.PollRow`.
 *
 * The two vote verbs answer with the full v1 `Poll` (§2.6: `→ Poll`), and the
 * v1 serializer (`modules/content/serialize.ts#serializePoll`) takes the
 * content repository's row: options with digests and vote totals, the distinct
 * voter count, and the viewer's own picks. Only `contentRepo.pollsFor` built
 * that shape, and only in batch by post id.
 *
 * So the single-poll read is here, assembled from the three existing pieces —
 * NOT a fourth query with its own idea of what a poll looks like. A poll
 * spliced into a feed card after a vote and the same poll delivered by the
 * next poll of that feed have to be the same object, or the client sees the
 * tally jump when it refreshes.
 */
export async function pollDetail(
  ctx: DataContext,
  poll: PollRow,
  /**
   * Arm 2 of `pollVotersVisibleTo` — the same `PostViewer.isActiveMember` the
   * caller is about to hand `serializePoll`. Passed rather than assumed
   * `true`: both verbs do run behind `requireMembership`, but a gate that
   * reads the fact cannot be broken by a third verb that does not.
   */
  viewerIsActiveMember: boolean,
): Promise<ContentPollRow> {
  const [options, voters, currentUserVotes] = await Promise.all([
    pollOptionsWithVotes(ctx, poll.id),
    pollVoterCount(ctx, poll.id),
    viewerPollVotes(ctx, poll.id),
  ]);

  /**
   * OSO-447, and it is `contentRepo`'s query rather than a fourth one of our
   * own — for the reason this whole function exists: a poll spliced into a
   * card after a vote and the same poll delivered by the next read of that
   * feed have to be the same object. An avatar stack that appeared only after
   * a refresh would be exactly the jump this header warns about.
   *
   * NO CONDITIONAL HERE. `pollVotersByOption` takes the poll row and applies
   * `pollVotersVisibleTo` itself, so this call site cannot get the privacy
   * rule wrong and cannot fall out of step with the feed's. It follows the
   * `Promise.all` rather than joining it only because the `on_vote` arm reads
   * `currentUserVotes`; for every poll the gate refuses it issues no query at
   * all.
   */
  const voterStacks = await pollVotersByOption(ctx, [
    {
      id: poll.id,
      votersVisible: poll.votersVisible,
      results: poll.results,
      status: poll.status,
      closeAt: poll.closeAt,
      viewerHasVoted: currentUserVotes.length > 0,
      viewerIsActiveMember,
    },
  ]);

  return {
    id: poll.id,
    postId: poll.postId,
    name: poll.name,
    type: poll.type,
    status: poll.status,
    results: poll.results,
    votersVisible: poll.votersVisible,
    chartType: poll.chartType,
    min: poll.min,
    max: poll.max,
    closeAt: poll.closeAt,
    voters,
    // The same reading of `results` the feed card makes in `pollsFor` — the
    // vote response and the card must withhold the same numbers (OSO-462).
    resultsVisible: pollResultsVisibleTo(ctx, {
      results: poll.results,
      status: poll.status,
      closeAt: poll.closeAt,
      viewerHasVoted: currentUserVotes.length > 0,
    }),
    // `id` on the option IS the digest — the public id (§1.12). The naming is
    // the content repository's and is kept so the two producers of this shape
    // are literally interchangeable.
    options: options.map((o) => ({
      id: o.digest,
      html: o.html,
      votes: o.votes,
      voters: voterStacks.get(`${poll.id}:${o.digest}`) ?? [],
    })),
    currentUserVotes,
  };
}

/** Option ids for a set of digests, so an unknown digest is detectable. */
export async function pollOptionIdsForDigests(
  ctx: DataContext,
  pollId: number,
  digests: readonly string[],
): Promise<{ id: number; digest: string }[]> {
  if (digests.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: pollOptions.id, digest: pollOptions.digest })
    .from(pollOptions)
    .where(
      and(eq(pollOptions.pollId, pollId), inArray(pollOptions.digest, [...digests])),
    );
  return rows;
}

/**
 * Replace the viewer's ballot wholesale. A vote is not additive: re-voting on
 * a multiple-choice poll sends the full new selection and it replaces what was
 * there, which is what `PollDisplay.tsx` does with "Skift svar".
 */
export async function replacePollVotes(
  ctx: DataContext,
  input: { pollId: number; userId: number; optionIds: readonly number[] },
): Promise<void> {
  await ctx.tx
    .delete(pollVotes)
    .where(
      and(
        eq(pollVotes.pollId, input.pollId),
        eq(pollVotes.userId, input.userId),
      ),
    );

  if (input.optionIds.length === 0) return;

  await ctx.tx.insert(pollVotes).values(
    input.optionIds.map((pollOptionId) => ({
      pollId: input.pollId,
      pollOptionId,
      userId: input.userId,
    })),
  );
}

