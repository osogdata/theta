import { and, asc, desc, eq, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  groupRules,
  groups,
  moderationFlagStatus,
  moderationFlags,
  moderationWords,
  posts,
} from "../db/schema/index.ts";
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
import type { DataContext } from "./context.ts";
import { flagInGroupQueue } from "../db/visibility.ts";
import { HELD_REASON } from "./content.ts";
import { rootPostIdSql } from "./thread.ts";

/**
 * MODERATION — the queue, the verdicts and the wordlist (spec §2.11)
 *
 * A NEW FILE RATHER THAN AN EXTENSION OF `src/data/groups.ts`, and that is
 * deliberate. `groupsRepo.listModerationFlags`, `findModerationFlag`,
 * `insertModerationFlag`, `reviewModerationFlag` and the two wordlist readers
 * were the `/theta/*` implementations: they are offset-paged, they return a
 * `total`, they used to select a `username` the v1 wire does not have (O-21),
 * and one of them is an unconditional UPDATE with no pending guard. Every one
 * of those properties is illegal in /api/v1 and was load-bearing in /theta/*.
 *
 * Changing them in place would have changed what a running stage did. So the
 * v1 shapes live here and the legacy ones stayed where they were. Step 4
 * deleted the routes that called them (cc6a7bf) and O-22 took the handle out
 * of their SELECT lists (drizzle/0023); the readers themselves are now
 * unreferenced and belong to whoever sweeps the legacy repository code.
 *
 * WHAT ROW-LEVEL SECURITY DOES AND DOES NOT DO HERE
 * PER-COMMAND SINCE drizzle/0017, and narrowed again by drizzle/0018. The
 * blanket `moderation_flags_all` / `moderation_words_all` policies drizzle/0006
 * shipped — one `FOR ALL USING (app_can_see_group_content(group_id) OR
 * app_is_staff())` apiece — ARE GONE, and nothing below is written against
 * them. What is there now:
 *
 *   SELECT (both tables)  `app_can_see_group_content(group_id) OR
 *                          app_is_staff()`. Deliberately wide: an ordinary
 *                          member reads `moderation_flags` on every feed page
 *                          (`flaggedByViewerFor`, for `can.flag`) and reads
 *                          `moderation_words` on every write (the matcher).
 *   INSERT (flags)        the same content rule AND `flagged_by_id IS NULL OR
 *                          flagged_by_id = app_current_user_id()`. A member
 *                          may file a report and only as themselves; the NULL
 *                          arm is the wordlist's automatic hold, which runs as
 *                          the posting member (drizzle/0018).
 *   UPDATE/DELETE (flags) `app_is_group_moderator(group_id) OR
 *                          app_is_staff()` — a VERDICT is a moderator's act.
 *   writes (words)        the same moderator rule (§2.11 #111).
 *
 * So a plain member's direct `UPDATE moderation_flags SET status = …` now
 * affects zero rows, and the application-layer checks in
 * src/routes/v1/moderation.ts are the layer that can 403 rather than the only
 * layer that refuses at all.
 *
 * Two consequences the routes are written around rather than around by
 * accident:
 *
 *   1. A flag in a group the viewer cannot read IS NOT HERE AT ALL, so every
 *      lookup below answers `null` and the route turns that into a 404 that is
 *      byte-identical to a flag that never existed (D7).
 *   2. PLATFORM STAFF ARE ADMITTED BY THE POLICY and are NOT admitted by
 *      `contentRuleAllows` (§6.1 ruling 3, no ambient superuser). A staff
 *      member who was never added to a private group can therefore SEE a flag
 *      row through this repository while the application layer refuses them.
 *      The routes apply the content rule explicitly for exactly that reason —
 *      see the header of src/routes/v1/moderation.ts. Without it a site admin
 *      would pass every application check and then have their `UPDATE posts`
 *      silently match zero rows, because `app_can_see_group_content` has no
 *      staff arm.
 */

/* rows */

/**
 * The Postgres labels, read off the enum itself so the two cannot drift.
 *
 * They are the wire's words too since drizzle/0032 — which is what deleted the
 * two translation maps that used to sit in src/schemas/moderation.ts. Nothing
 * asserts that correspondence, because nothing has to: the serializer assigns
 * a `FlagStatus` straight into `Flag.status` and the `?status=` filter assigns
 * a wire value straight into this type, so a label that drifts from the wire
 * vocabulary fails to compile in both directions.
 */
export type FlagStatus = (typeof moderationFlagStatus.enumValues)[number];

/** One row of the queue, before the identities and the content are attached. */
export interface FlagRow {
  id: number;
  postId: number;
  groupId: number;
  groupName: string;
  status: FlagStatus;
  reason: string | null;
  reviewNote: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
  /**
   * The reporter, or `null` — and `null` has TWO causes that must not be
   * confused: no reporter ever (the wordlist raised it) and a reporter whose
   * `users` row has since been erased (the FK is `ON DELETE SET NULL`).
   * `isAutomatic` is what tells them apart; do not re-derive it from here.
   */
  flaggedById: number | null;
  /**
   * THE WORDLIST OR APPROVAL MODE RAISED THIS, and no person did.
   *
   * Written by the insert, never inferred from `flaggedById` — see the column
   * comment in src/db/schema/moderation.ts and drizzle/0018. A human report
   * whose reporter has been erased keeps `isAutomatic: false`, so the queue
   * says "reported by somebody who is no longer here" rather than "the
   * wordlist did it", which is the opposite of what happened.
   */
  isAutomatic: boolean;
  reviewedById: number | null;
  /** The cited rule (OSO-648) — see the note on `flagColumns`. */
  ruleId: number | null;
  rulePosition: number | null;
  ruleTitle: string | null;
  /** The rule the REPORTER pointed at — a claim, never merged into `ruleId`. */
  reportedRuleId: number | null;
  reportedRulePosition: number | null;
  reportedRuleTitle: string | null;
  /** The copy the report took (OSO-699) — see the column in src/db/schema. */
  snapshotTitle: string | null;
  snapshotBodyHtml: string | null;
}

export interface FlagPage {
  rows: FlagRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * The facts a VERDICT is decided from, and nothing else.
 *
 * Deliberately not `FlagRow`: the three verdict routes do not render the flag
 * before they act on it, they decide from it. `postParentId` says whether the
 * flagged row is a comment (so the thread counters need recomputing after a
 * delete), and `postDeletedAt` says whether a previous verdict already removed
 * it (so `delete-post` is a no-op rather than a second notification to an
 * author who has already had one). Neither is selected by the legacy query.
 */
export interface FlagReviewRow {
  id: number;
  groupId: number;
  postId: number;
  status: FlagStatus;
  postParentId: number | null;
  postRootId: number;
  postHiddenAt: Date | null;
  /**
   * Hidden by `approval_mode`'s hold ("Afventer godkendelse", the reason
   * `insertPost` writes), not by a moderator. A held post's author was never
   * told it was hidden, so a `hide-post` verdict on it still tells them; one a
   * moderator already hid was, and is not told twice (OSO-672).
   */
  postHeld: boolean;
  postDeletedAt: Date | null;
}

export interface BannedWordRow {
  id: number;
  word: string;
  createdAt: Date;
}

export interface BannedWordPage {
  rows: BannedWordRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/* flags */

/**
 * The reporter's cited rule, joined under its own alias — `group_rules`
 * appears twice in the flag reads (once for the verdict's citation, once for
 * the reporter's), and one table joined twice needs two names.
 */
const reportedRules = alias(groupRules, "reported_rules");

const flagColumns = {
  id: moderationFlags.id,
  postId: moderationFlags.postId,
  groupId: sql<number>`${moderationFlags.groupId}`.mapWith(Number),
  groupName: groups.name,
  status: moderationFlags.status,
  reason: moderationFlags.reason,
  reviewNote: moderationFlags.reviewNote,
  createdAt: moderationFlags.createdAt,
  reviewedAt: moderationFlags.reviewedAt,
  flaggedById: moderationFlags.flaggedById,
  isAutomatic: moderationFlags.isAutomatic,
  reviewedById: moderationFlags.reviewedById,
  /**
   * The cited rule (OSO-648), live-joined: `rule_id` survives a rule's
   * deletion as NULL (the FK is SET NULL), and position/title are the rule's
   * CURRENT values — the queue shows what "regel 3" means today, while the
   * author's notification keeps the verdict-time snapshot.
   */
  ruleId: moderationFlags.ruleId,
  rulePosition: groupRules.position,
  ruleTitle: groupRules.title,
  /** The reporter's claim — same live-join semantics, separate column. */
  reportedRuleId: moderationFlags.reportedRuleId,
  reportedRulePosition: reportedRules.position,
  reportedRuleTitle: reportedRules.title,
  snapshotTitle: moderationFlags.snapshotTitle,
  snapshotBodyHtml: moderationFlags.snapshotBodyHtml,
};

/**
 * ONE PAGE OF THE QUEUE, keyset-paged on `(created_at DESC, id DESC)`.
 *
 * `groupsRepo.listModerationFlags` cannot serve this: it is `LIMIT/OFFSET` and
 * it returns a `total`, both of which D4 forbids without exception ("no
 * `total`; where a count is product-visible it is a domain field" — and this
 * one already is, as `Group.pendingCounts.flags`).
 *
 * `limit + 1` rows are fetched so `hasMore` is honest rather than inferred
 * from a second COUNT (§1.3), and the sort key is selected `::text` because
 * `created_at` is a `timestamptz` storing MICROSECONDS while a JavaScript
 * `Date` holds milliseconds — the truncation silently drops any row sharing a
 * millisecond with a page boundary. `timestampKey` refuses a `Date` so the
 * mistake cannot be made quietly. See src/http/cursor.ts.
 */
/** The event a post lives in, or null for a group post (or one hidden from the reader). */
export async function eventIdOfPost(ctx: DataContext, postId: number): Promise<number | null> {
  const rows = await ctx.tx.execute<{ id: string | number }>(
    sql`SELECT container_id AS id FROM posts WHERE id = ${postId} AND container_type = 'event'`,
  );
  return rows[0] ? Number(rows[0].id) : null;
}

export async function listFlagsPage(
  ctx: DataContext,
  groupId: number,
  input: {
    /** `null` means every status — the queue's "Alle" tab. */
    status: FlagStatus | null;
    limit: number;
    after: CursorPosition | null;
  },
): Promise<FlagPage> {
  const where = [flagInGroupQueue(moderationFlags.groupId, moderationFlags.postId, groupId)];
  if (input.status) where.push(eq(moderationFlags.status, input.status));
  if (input.after) {
    where.push(
      sql`(${moderationFlags.createdAt}, ${moderationFlags.id}) < (${input.after.key}::timestamptz, ${input.after.id})`,
    );
  }

  const rows = await ctx.tx
    .select({
      ...flagColumns,
      sortKey: sql<string>`${moderationFlags.createdAt}::text`,
    })
    .from(moderationFlags)
    .innerJoin(groups, eq(groups.id, moderationFlags.groupId))
    .leftJoin(groupRules, eq(groupRules.id, moderationFlags.ruleId))
    .leftJoin(reportedRules, eq(reportedRules.id, moderationFlags.reportedRuleId))
    .where(and(...where))
    .orderBy(desc(moderationFlags.createdAt), desc(moderationFlags.id))
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page.map(({ sortKey: _key, ...row }) => row as FlagRow),
    hasMore,
    last: tail
      ? { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id }
      : null,
  };
}

/** One row of the "Skjult" tab, before its content and people are attached. */
export interface HiddenPostRow {
  postId: number;
  groupId: number;
  groupName: string;
  hiddenAt: Date;
  hiddenReason: string | null;
  /** NULL for a hide from before drizzle/0185, or a moderator since erased. */
  hiddenById: number | null;
}

export interface HiddenPostPage {
  rows: HiddenPostRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * WHAT THE GROUP'S MODERATORS HAVE HIDDEN, newest hide first: posts and
 * comments, however they were hidden (a verdict in the queue or the ⋮ menu).
 *
 * Until drizzle/0185 the "Skjult" tab listed flags whose verdict was a hide, so
 * a post hidden from its menu, with no report behind it, was on no list at all.
 *
 * Left out: a post approval mode is HOLDING (it waits in "Afventer", and is not
 * a moderator's decision), one Theta's staff hid (the group's moderators may
 * not read it, and only the staff undo it), and a deleted one, or a comment
 * whose top post is deleted or staff-hidden. The scope is the
 * queue's: the group's own posts, and posts in events shared in it.
 *
 * Keyset-paged on `(hidden_at DESC, id DESC)`, the sort key read as `::text`
 * for the reason `listFlagsPage` gives.
 */
export async function listHiddenPostsPage(
  ctx: DataContext,
  groupId: number,
  input: { limit: number; after: CursorPosition | null },
): Promise<HiddenPostPage> {
  const where = [
    flagInGroupQueue(posts.groupId, posts.id, groupId),
    isNotNull(posts.hiddenAt),
    sql`${posts.deletedAt} IS NULL`,
    sql`${posts.staffHiddenAt} IS NULL`,
    sql`${posts.hiddenReason} IS DISTINCT FROM ${HELD_REASON}`,
    // A comment goes with its thread: one under a deleted top post, or one
    // Theta's staff hid, is gone for the moderators too, and its "Vis igen"
    // could never succeed. A root the viewer cannot read walks to NULL.
    sql`EXISTS (SELECT 1 FROM posts rp
                 WHERE rp.id = ${rootPostIdSql(posts.id)}
                   AND rp.deleted_at IS NULL AND rp.staff_hidden_at IS NULL)`,
  ];
  if (input.after) {
    where.push(
      sql`(${posts.hiddenAt}, ${posts.id}) < (${input.after.key}::timestamptz, ${input.after.id})`,
    );
  }

  const rows = await ctx.tx
    .select({
      postId: posts.id,
      groupId: sql<number>`${posts.groupId}`.mapWith(Number),
      groupName: groups.name,
      hiddenAt: posts.hiddenAt,
      hiddenReason: posts.hiddenReason,
      hiddenById: posts.hiddenById,
      sortKey: sql<string>`${posts.hiddenAt}::text`,
    })
    .from(posts)
    .innerJoin(groups, eq(groups.id, posts.groupId))
    .where(and(...where))
    .orderBy(desc(posts.hiddenAt), desc(posts.id))
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page.map(({ sortKey: _key, ...row }) => row as HiddenPostRow),
    hasMore,
    last: tail
      ? { unpinned: true, key: timestampKey(tail.sortKey), id: tail.postId }
      : null,
  };
}

/** One flag, in the shape the queue renders. `null` = absent, or invisible. */
export async function findFlag(
  ctx: DataContext,
  flagId: number,
): Promise<FlagRow | null> {
  const rows = await ctx.tx
    .select(flagColumns)
    .from(moderationFlags)
    .innerJoin(groups, eq(groups.id, moderationFlags.groupId))
    .leftJoin(groupRules, eq(groupRules.id, moderationFlags.ruleId))
    .leftJoin(reportedRules, eq(reportedRules.id, moderationFlags.reportedRuleId))
    .where(eq(moderationFlags.id, flagId))
    .limit(1);
  return (rows[0] as FlagRow | undefined) ?? null;
}

/**
 * One flag, in the shape a VERDICT is decided from.
 *
 * The join to `posts` is a LEFT join and the row is still returned when it
 * misses, because "the flagged post is unreadable" and "there is no flag" are
 * different answers and only the first is a 200. In practice it cannot miss:
 * `moderation_flags.post_id` is `ON DELETE CASCADE`, so a flag whose post row
 * is gone is itself gone, and `posts_all` has no `deleted_at` filter, so a
 * soft-deleted post is still readable to anybody who may read the group.
 */
export async function findFlagForReview(
  ctx: DataContext,
  flagId: number,
): Promise<FlagReviewRow | null> {
  const rows = await ctx.tx.execute<{
    id: string | number;
    group_id: string | number;
    post_id: string | number;
    status: FlagStatus;
    post_parent_id: string | number | null;
    post_root_id: string | number | null;
    post_hidden_at: Date | null;
    post_held: boolean | null;
    post_deleted_at: Date | null;
  }>(sql`
    SELECT f.id, f.group_id, f.post_id, f.status,
           p.parent_id  AS post_parent_id,
           p.hidden_at  AS post_hidden_at,
           (p.hidden_at IS NOT NULL AND p.hidden_reason = ${HELD_REASON}) AS post_held,
           p.deleted_at AS post_deleted_at,
           (WITH RECURSIVE up AS (
              SELECT r.id, r.parent_id FROM posts r WHERE r.id = f.post_id
              UNION ALL
              SELECT r.id, r.parent_id FROM posts r JOIN up ON r.id = up.parent_id
            )
            SELECT id FROM up WHERE parent_id IS NULL LIMIT 1) AS post_root_id
      FROM moderation_flags f
      LEFT JOIN posts p ON p.id = f.post_id
     WHERE f.id = ${flagId}
     LIMIT 1
  `);

  const row = [...rows][0];
  if (!row) return null;
  const postId = Number(row.post_id);
  return {
    id: Number(row.id),
    groupId: Number(row.group_id),
    postId,
    status: row.status,
    postParentId: row.post_parent_id == null ? null : Number(row.post_parent_id),
    postRootId: row.post_root_id == null ? postId : Number(row.post_root_id),
    postHiddenAt: row.post_hidden_at,
    postHeld: row.post_held === true,
    postDeletedAt: row.post_deleted_at,
  };
}

/**
 * File a report.
 *
 * Returns the row rather than `void` (which is all
 * `groupsRepo.insertModerationFlag` gives) because `POST /posts/{id}/flags`
 * answers `201` with the created `Flag` and a `Location` header, and building
 * that response from the request body would be a second definition of what a
 * flag is.
 *
 * `null` MEANS "THIS VIEWER HAS ALREADY REPORTED THIS POST" — from the
 * CONSTRAINT, not from a read
 * The route still checks `can.flag` first, because that is what decides WHICH
 * refusal to name (not a member / your own post / a moderator / already
 * reported) and because D11 requires the capability and the guard to be one
 * function. But a check is not an invariant: `flaggedByViewerFor` runs in a
 * different statement, so three simultaneous taps from one member all read
 * "not flagged yet" and all inserted — three queue rows and three moderator
 * notification fan-outs from one report, verified against a live database.
 *
 * `ON CONFLICT DO NOTHING` against `moderation_flags_post_flagged_by_uniq`
 * (drizzle/0018) is what makes the second one lose: it BLOCKS on the
 * concurrent uncommitted insert and then reports the conflict, which is
 * exactly the serialisation `idempotencyRepo.claim` relies on for the same
 * reason. The caller turns `null` into the 409 the capability promised.
 */
export async function insertFlag(
  ctx: DataContext,
  input: {
    postId: number;
    groupId: number;
    flaggedById: number;
    reason: string | null;
    /** The reporter's cited rule; the route has verified it is this group's. */
    reportedRuleId: number | null;
  },
): Promise<{ id: number; createdAt: Date } | null> {
  /**
   * THE COPY IS TAKEN HERE, IN THE SAME STATEMENT (OSO-699), off the row the
   * route has just checked the reporter may read — so it is the post as it
   * stands WHEN THE REPORT LANDS, not as it stood when the route read it.
   * The gap between the two is real under READ COMMITTED: an edit that
   * commits in it is copied in its edited form (which is then also what the
   * queue shows, so nothing is lost), and an AUTHOR'S DELETE that commits in
   * it has already run 0053's scrub — the row says `''`, and copying that
   * would make the queue assert a copy was preserved over an empty body. The
   * `deleted_at` guard takes NO copy instead: an honest "nothing left to
   * copy", the same answer 0054's backfill gives a pre-scrubbed post.
   */
  const reported = (column: typeof posts.title | typeof posts.bodyHtml) =>
    sql`(SELECT CASE WHEN ${posts.deletedAt} IS NULL THEN ${column} END
           FROM ${posts} WHERE ${posts.id} = ${input.postId})`;
  const rows = await ctx.tx
    .insert(moderationFlags)
    .values({
      ...input,
      status: "pending",
      isAutomatic: false,
      snapshotTitle: reported(posts.title),
      snapshotBodyHtml: reported(posts.bodyHtml),
    })
    .onConflictDoNothing({
      target: [moderationFlags.postId, moderationFlags.flaggedById],
    })
    .returning({
      id: moderationFlags.id,
      createdAt: moderationFlags.createdAt,
    });
  return rows[0] ?? null;
}

/**
 * How many posts and comments one person has reported to group moderators
 * since `since`, for the daily cap (OSO-2216). Counted on `flagged_by_id`, so
 * the word list's automatic flags (no reporter) never count. Under RLS, as the
 * reporter: a report in a group they can no longer see is not counted.
 */
export async function countFlagsCreatedSince(ctx: DataContext, userId: number, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(moderationFlags)
    .where(and(eq(moderationFlags.flaggedById, userId), gte(moderationFlags.createdAt, since)));
  return rows[0]?.n ?? 0;
}

/**
 * THE VERDICT, A LOCKED READ THEN ONE UPDATE — the S4 pattern
 *
 * `groupsRepo.reviewModerationFlag` is an unconditional UPDATE that returns
 * nothing, and the legacy `reviewFlag` handler had NO status guard at all. So
 * a resolved flag could be reviewed again: the author was sent a second "your
 * post was removed", the post was hidden a second time, and the record of WHO
 * closed the case, WHEN, and what they wrote was silently overwritten. The
 * queue only ever drew the buttons on pending rows, which is why nobody saw
 * it — the C21 class again.
 *
 * The pending rows are read `FOR UPDATE`, so the check holds until the write.
 * A plain read-then-write leaves a window in which two moderators both read
 * `pending` and both act, which is exactly what `test/concurrency.test.ts`
 * exists to catch; with the lock the second waits, finds the flag closed, and
 * the route answers `409 conflict`.
 *
 * `false` = it did not apply, because the flag is not pending (or is not
 * visible, or does not exist — the caller has already distinguished those).
 */
export async function reviewFlagIfPending(
  ctx: DataContext,
  flag: { id: number; postId: number },
  patch: {
    status: Exclude<FlagStatus, "pending">;
    reviewedById: number;
    reviewNote: string | null;
    /** The cited rule (OSO-648); the verdict route has already checked it belongs to the flag's group. */
    ruleId?: number | null;
  },
): Promise<boolean> {
  /**
   * ONE VERDICT ANSWERS EVERY OPEN REPORT ON THE SAME POST OR COMMENT. The
   * queue shows one card per reported thing, so the other reports are closed
   * with the same ruling instead of asking about it again.
   *
   * Locked in id order first, so two moderators ruling on two reports of one
   * post queue behind each other instead of deadlocking; the lock waits out
   * the first verdict, and the second then finds its flag closed (409).
   */
  const pending = await ctx.tx
    .select({ id: moderationFlags.id })
    .from(moderationFlags)
    .where(and(eq(moderationFlags.postId, flag.postId), eq(moderationFlags.status, "pending")))
    .orderBy(asc(moderationFlags.id))
    .for("update");
  const ids = pending.map((r) => r.id);
  if (!ids.includes(flag.id)) return false;
  await ctx.tx
    .update(moderationFlags)
    .set({ ...patch, reviewedAt: new Date() })
    .where(inArray(moderationFlags.id, ids));
  return true;
}

/**
 * Empty up to `limit` report copies past their retention (OSO-699). The flag
 * row stays — it is the record of the verdict, or of a report still waiting
 * on one.
 *
 * TWO CLOCKS, so the retention promise holds for every path a case can take:
 *
 *   CLOSED   `reviewed_at < cutoff`. `reviewed_at` is written with the
 *            verdict (`reviewFlagIfPending`), and only reports filed or
 *            still open since drizzle/0054 carry a copy, so every closed one
 *            that does has it.
 *   PENDING  `created_at < cutoff`. The queue's verdict routes are the ONLY
 *            closer: a report handled by hiding or deleting the post
 *            directly — or simply never ruled on — stays `pending` forever,
 *            and its copy of somebody's words would never be purged at all.
 *            So a copy lives at most the retention window past the report
 *            that took it; the flag stays in the queue and a live post is
 *            still fully rulable, only the frozen copy is gone.
 *
 * See `runPurgeExpiredDataJob`.
 */
export async function clearClosedSnapshotsForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: moderationFlags.id })
    .from(moderationFlags)
    .where(
      and(
        isNotNull(moderationFlags.snapshotBodyHtml),
        or(
          lt(moderationFlags.reviewedAt, cutoff),
          and(
            eq(moderationFlags.status, "pending"),
            lt(moderationFlags.createdAt, cutoff),
          ),
        ),
      ),
    )
    // In id order, skipping rows a verdict holds: a verdict locks every open
    // report on a post at once, and an unordered batch could deadlock with it.
    .orderBy(asc(moderationFlags.id))
    .limit(limit)
    .for("update", { skipLocked: true });
  const rows = await ctx.tx
    .update(moderationFlags)
    .set({ snapshotTitle: null, snapshotBodyHtml: null })
    .where(inArray(moderationFlags.id, batch))
    .returning({ id: moderationFlags.id });
  return rows.length;
}

/* banned words */

/**
 * The wordlist, keyset-paged on `(word ASC, id ASC)`.
 *
 * A TWELVE-ROW LIST STILL GETS A CURSOR, and D4 admits no exception for size:
 * retrofitting pagination onto a shipped collection is the one thing that
 * cannot be done additively, and "it is short today" is not a property of the
 * contract. The legacy route returned a bare `{words: [...]}`.
 *
 * `word` is the sort key and it is TEXT, so it goes back into the predicate as
 * a plain bound parameter with no cast — the timestamp hazard `timestampKey`
 * guards does not exist here, and neither does a `::text` to remember.
 */
export async function listBannedWordsPage(
  ctx: DataContext,
  groupId: number,
  input: { limit: number; after: CursorPosition | null },
): Promise<BannedWordPage> {
  const where = [eq(moderationWords.groupId, groupId)];
  if (input.after) {
    where.push(
      sql`(${moderationWords.word}, ${moderationWords.id}) > (${input.after.key}, ${input.after.id})`,
    );
  }

  const rows = await ctx.tx
    .select({
      id: moderationWords.id,
      word: moderationWords.word,
      createdAt: moderationWords.createdAt,
    })
    .from(moderationWords)
    .where(and(...where))
    .orderBy(asc(moderationWords.word), asc(moderationWords.id))
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page,
    hasMore,
    last: tail ? { unpinned: true, key: tail.word, id: tail.id } : null,
  };
}

/**
 * Add a word. `null` when it is already on the list — the unique index
 * `(group_id, word)` decides, and `onConflictDoNothing` turns that into an
 * empty result rather than an exception the route would have to sniff.
 *
 * The caller lower-cases before calling, so a capitalised duplicate is not a
 * second row meaning one rule. The matcher (`lib/moderation-words.ts`) folds
 * further than that (NFKC, invisible characters dropped, OSO-2215), and the
 * word is stored only lower-cased: `ＦＯＲＢＵＤＴ` and `forbudt` can still be two
 * rows that match the same text.
 */
export async function insertBannedWord(
  ctx: DataContext,
  groupId: number,
  word: string,
): Promise<BannedWordRow | null> {
  const rows = await ctx.tx
    .insert(moderationWords)
    .values({ groupId, word })
    .onConflictDoNothing()
    .returning({
      id: moderationWords.id,
      word: moderationWords.word,
      createdAt: moderationWords.createdAt,
    });
  return rows[0] ?? null;
}

/**
 * Remove a word, SCOPED TO THE GROUP.
 *
 * `(id, group_id)` rather than `id` alone, so a word id belonging to another
 * group is a miss — `false`, which the route answers 404 — rather than a
 * cross-group delete performed by a moderator who has no business there. RLS
 * would also refuse it for a group the caller cannot see, but a moderator of
 * group A CAN see group B's list if B is public, so the scope has to be in the
 * statement as well.
 */
export async function deleteBannedWord(
  ctx: DataContext,
  groupId: number,
  wordId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .delete(moderationWords)
    .where(
      and(eq(moderationWords.id, wordId), eq(moderationWords.groupId, groupId)),
    )
    .returning({ id: moderationWords.id });
  return rows.length > 0;
}
