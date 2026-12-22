import { config } from "../config.ts";
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { descendantIds } from "../db/tree.ts";
import {
  broadcasts,
  feedbackReplies,
  feedbacks,
  feedbackUploads,
  groups,
  postMentions,
  posts,
  users,
} from "../db/schema/index.ts";
import {
  eventFindable,
  groupListed,
  groupVisible,
  inEffectiveMemberships,
  publishedSql,
  eventRowSql,
} from "../db/visibility.ts";
import { packKey, timestampKey } from "../http/cursor.ts";
import {
  escapeLike,
  HEADLINE_START,
  HEADLINE_STOP,
} from "../modules/discovery/tsquery.ts";
import type { Block } from "../lib/body-blocks.ts";
import { cancellable, type DataContext } from "./context.ts";
import { contactOfViewerSql } from "./users.ts";
import { peopleNameMatch, peopleNameTier, peopleTermLongEnough } from "../db/people-match.ts";
import type { Locale } from "../lib/i18n.ts";

/**
 * `toPrefixTsQuery`'s query, as words AND as typed. The Danish config stems
 * and drops stop words before `:*` applies, so a term that IS one — the "da"
 * of "Danmark", the "om" of "omsorg", the "for" of "forening" — became an
 * empty query that matched nothing. `simple` keeps it as typed; the Danish
 * half still finds "huse" in a post that says "hus". Either is a `tsquery`
 * over the same Danish `tsvector`, so the index serves both.
 */
const prefixQuery = (tsQuery: string): SQL =>
  sql`(to_tsquery('danish', ${tsQuery}) || to_tsquery('simple', ${tsQuery}))`;

/**
 * DISCOVERY — search, people lookup, broadcasts, statistics.
 *
 * The rules are `src/data/groups.ts`'s: `ctx` first, a predicate from
 * `src/db/visibility.ts` on every content read, and "invisible reads as
 * absent". Two things here are worth reading before you edit:
 *
 * 1. SEARCH IS THE READ PATH THAT LEAKED. `posts.raw ILIKE '%term%'` over a
 *    hand-computed list of "categories the user may not see"
 *    (search_controller.rb:14-27) is exactly the shape of PR #107: a set
 *    subtraction, recomputed per call site, that has to be right every time.
 *    Here it is `groupVisible()` inside the query, and RLS underneath it.
 *
 * 2. THE STATISTICS FUNCTIONS ARE THE ONE PLACE THAT LOOKS PAST THE VIEWER'S
 *    OWN MEMBERSHIPS, and they do it in SQL, not here. `app_group_stat_*` and
 *    `app_admin_stat_*` (drizzle/0002) are SECURITY DEFINER and assert the
 *    caller's right as their first statement. A parent group's admin is
 *    entitled to post counts for a sub-group they never joined; a plain query
 *    would silently return 0 for it, which is worse than an error because it
 *    looks like an answer. The routes still check permission first, so the
 *    in-SQL guard should be unreachable — if it ever fires it is a bug, and it
 *    surfaces as a 500 on purpose.
 */

// Broadcasts (mass-posting from a parent group into its sub-groups)

export interface SubGroupRow {
  id: number;
  name: string;
}

export interface BroadcastRow {
  id: number;
  title: string | null;
  bodyRaw: string;
  status: "pending" | "processing" | "completed" | "failed";
  targetCount: number;
  createdCount: number;
  createdAt: Date;
  authorId: number | null;
  parentGroupId: number;
}

/**
 * WHY THESE READS DO NOT TOUCH THE `broadcasts` TABLE.
 *
 * `theta_app` — the role every request runs as — holds SELECT on exactly two
 * columns of `broadcasts`: `id` and `parent_group_id` (drizzle/0021). Those
 * two are the "Fra <overgruppe>" badge, and the badge belongs to anyone who
 * can read a post the fan-out produced, down to an anonymous visitor to a
 * public sub-group. Everything else on the row — `title`, `body_raw`,
 * `status`, `created_at`, `author_id`, and above all `filters` (the ids of
 * every targeted sub-group, SECRET ONES INCLUDED) and `target_count` (a
 * cardinality oracle over the same set) — belongs to the PARENT GROUP'S
 * ADMINS and to nobody else.
 *
 * A predicate cannot express that split, because RLS is row-level. A column
 * grant can, so that is where it lives, and `broadcast_admin_details` is the
 * door: a view owned by the migration role, gated on
 * `app_is_group_admin(parent_group_id)` — the same predicate `canBroadcast`
 * enforces at the route, so the answer the route gives and the answer the
 * database gives cannot drift.
 *
 * SELECTING FROM `broadcasts` HERE WOULD NOT LEAK; IT WOULD RAISE
 * `permission denied for table broadcasts`. That is deliberate: the 0019
 * defect this replaced was a leak with no error anywhere, and the repair is
 * built to fail loudly instead.
 *
 * Written as SQL rather than a drizzle relation because the schema carries no
 * view objects at all (`grep pgView src/` is empty) and inventing the first
 * one for two queries would mean a schema file this domain does not own plus a
 * `drizzle-kit generate` this batch is not allowed to run.
 */
interface BroadcastDetailRow extends Record<string, unknown> {
  id: string | number;
  title: string | null;
  body_raw: string;
  status: "pending" | "processing" | "completed" | "failed";
  target_count: number;
  created_at: Date;
  author_id: string | number | null;
  parent_group_id: string | number;
  created_count: number;
}

/**
 * `created_count` — how many posts the fan-out has produced. The old system
 * stored this twice (a `theta_broadcast_topics` join table AND a custom field
 * on every produced topic) and the two could disagree; `posts.broadcast_id` is
 * the only copy now (quirk Q3).
 *
 * Counted through the guarded SQL function, not with a plain subquery: the
 * produced posts sit in sub-groups the parent's admin may not be a member of,
 * so RLS would filter them out of the count and the progress poll would never
 * reach `target_count`. See drizzle/0002.
 */
const broadcastDetailColumns = sql`
  b.id, b.title, b.body_raw, b.status, b.target_count, b.created_at,
  b.author_id, b.parent_group_id,
  app_broadcast_created_count(b.id)::int AS created_count`;

const toBroadcastRow = (row: BroadcastDetailRow): BroadcastRow => ({
  id: Number(row.id),
  title: row.title,
  bodyRaw: row.body_raw,
  status: row.status,
  targetCount: Number(row.target_count),
  createdCount: Number(row.created_count),
  createdAt: new Date(row.created_at),
  authorId: row.author_id == null ? null : Number(row.author_id),
  parentGroupId: Number(row.parent_group_id),
});

/**
 * Every live group BELOW a top-level group, at any depth (OSO-1452, D14) —
 * the set a broadcast's targets are intersected with. Listed to the viewer,
 * which for the broadcasting admin is the whole subtree (D6).
 */
export async function listSubtreeGroups(
  ctx: DataContext,
  rootGroupId: number,
): Promise<SubGroupRow[]> {
  return ctx.tx
    .select({
      id: groups.id,
      name: groups.name,
    })
    .from(groups)
    .where(
      and(
        sql`${groups.id} IN ${descendantIds(sql`${rootGroupId}::bigint`)}`,
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
      ),
    )
    // Oldest first — by id until OSO-883 made ids random.
    .orderBy(asc(groups.createdAt), asc(groups.id));
}

export async function findBroadcast(
  ctx: DataContext,
  parentGroupId: number,
  id: number,
): Promise<BroadcastRow | null> {
  const rows = await ctx.tx.execute<BroadcastDetailRow>(sql`
    SELECT ${broadcastDetailColumns}
      FROM broadcast_admin_details b
     WHERE b.id = ${id} AND b.parent_group_id = ${parentGroupId}
     LIMIT 1`);
  const row = [...rows][0];
  return row ? toBroadcastRow(row) : null;
}

export async function createBroadcast(
  ctx: DataContext,
  input: {
    parentGroupId: number;
    authorId: number;
    title: string | null;
    bodyRaw: string;
    filters: Record<string, unknown>;
    targetCount: number;
  },
): Promise<BroadcastRow> {
  const inserted = await ctx.tx
    .insert(broadcasts)
    .values({ ...input, status: "pending" })
    .returning({ id: broadcasts.id });

  const id = inserted[0]?.id;
  if (id == null) throw new Error("broadcast insert returned no row");

  const row = await findBroadcast(ctx, input.parentGroupId, id);
  if (!row) throw new Error("broadcast vanished after insert");
  return row;
}

export async function setBroadcastStatus(
  ctx: DataContext,
  id: number,
  status: "pending" | "processing" | "completed" | "failed",
): Promise<void> {
  await ctx.tx.update(broadcasts).set({ status }).where(eq(broadcasts.id, id));
}

/**
 * One produced post of a fan-out.
 *
 * `ON CONFLICT DO NOTHING` against `posts_broadcast_id_group_id_key` is what
 * makes the job safe to retry: a broadcast lands in each target group exactly
 * once, whatever the queue does. That uniqueness was the old
 * `theta_broadcast_topics(broadcast_id, category_id)` constraint.
 *
 * NO `RETURNING`. Under RLS, `INSERT ... RETURNING` also has to satisfy the
 * SELECT policy — and the author of a broadcast is, by design, writing into
 * sub-groups they are not a member of and therefore cannot read. The insert
 * itself is authorised by `posts_broadcast_insert` (drizzle/0002); asking for
 * the new row back turns a legitimate write into
 * "new row violates row-level security policy". Nothing needs the id.
 */
export async function insertBroadcastPost(
  ctx: DataContext,
  input: {
    broadcastId: number;
    groupId: number;
    authorId: number;
    title: string | null;
    bodyRaw: string;
    bodyHtml: string;
    bodyBlocks: Block[];
  },
): Promise<void> {
  await ctx.tx
    .insert(posts)
    .values({
      containerType: "group",
      containerId: input.groupId,
      groupId: input.groupId,
      authorId: input.authorId,
      title: input.title,
      bodyRaw: input.bodyRaw,
      bodyHtml: input.bodyHtml,
      bodyBlocks: input.bodyBlocks,
      broadcastId: input.broadcastId,
      // BORN PUBLISHED (OSO-490): a mass-post carries no attachments, so
      // it can never be pending on a transcode. Stamped here because this
      // insert does not go through `publishPost` — its fan-out
      // notification is `notifyBroadcastPosts`, which is not the same
      // audience and must not be run twice.
      publishedAt: sql`now()`,
    })
    .onConflictDoNothing();
}

export interface BroadcastPostRow {
  id: number;
  groupId: number;
  groupName: string | null;
}

/**
 * The posts a fan-out produced, read back on the ADMIN connection.
 *
 * The author cannot do this themselves and that is not an accident: a parent
 * group's admin writes into sub-groups they are not a member of — which is
 * exactly what `posts_broadcast_insert` (drizzle/0002) admits and what the
 * missing `RETURNING` on `insertBroadcastPost` is about — so the rows are
 * invisible to them the moment they exist. Everything DERIVED from those posts
 * (their `post_mentions`, the notifications about them) therefore has to be
 * written by the system, not by the author. The authorisation decision has
 * already been taken, by the database, at insert time.
 */
export async function broadcastPostsForJob(
  ctx: DataContext,
  broadcastId: number,
): Promise<BroadcastPostRow[]> {
  const rows = await ctx.tx
    .select({
      id: posts.id,
      groupId: sql<number>`${posts.groupId}`.mapWith(Number),
      groupName: groups.name,
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .where(eq(posts.broadcastId, broadcastId))
    .orderBy(asc(posts.id));
  return rows as BroadcastPostRow[];
}

/**
 * Every `(post, mentioned user)` pair of a fan-out, in one insert.
 *
 * `ON CONFLICT DO NOTHING` against `post_mentions_post_id_user_id_key` for the
 * same reason `insertBroadcastPost` has one: the job is at-least-once, and a
 * retry after a crash must finish rather than fail.
 */
export async function insertPostMentionsForJob(
  ctx: DataContext,
  rows: { postId: number; userId: number }[],
): Promise<void> {
  if (rows.length === 0) return;
  await ctx.tx.insert(postMentions).values(rows).onConflictDoNothing();
}

// Statistics

export interface GroupStatTotals {
  isParent: boolean;
  groupCount: number;
  currentMembers: number;
  activeMembers: number;
  postCount: number;
  commentCount: number;
}

export async function groupStatTotals(
  ctx: DataContext,
  groupId: number,
): Promise<GroupStatTotals> {
  const rows = await ctx.tx.execute<{
    is_parent: boolean;
    group_count: number;
    current_members: string;
    active_members: string;
    post_count: string;
    comment_count: string;
  }>(sql`SELECT * FROM app_group_stat_totals(${groupId})`);

  const row = rows[0];
  if (!row) throw new Error("app_group_stat_totals returned no row");
  return {
    isParent: row.is_parent,
    groupCount: Number(row.group_count),
    currentMembers: Number(row.current_members),
    activeMembers: Number(row.active_members),
    postCount: Number(row.post_count),
    commentCount: Number(row.comment_count),
  };
}

export async function groupStatMembers(
  ctx: DataContext,
  groupId: number,
): Promise<{ date: string; members: number }[]> {
  const rows = await ctx.tx.execute<{ captured_on: string; members: string }>(
    sql`SELECT captured_on::text AS captured_on, members
          FROM app_group_stat_members(${groupId})`,
  );
  return rows.map((row) => ({
    date: row.captured_on,
    members: Number(row.members),
  }));
}

export async function groupStatActivity(
  ctx: DataContext,
  groupId: number,
): Promise<{ date: string; posts: number; comments: number }[]> {
  const rows = await ctx.tx.execute<{
    month: string;
    post_count: string;
    comment_count: string;
  }>(
    sql`SELECT month::text AS month, post_count, comment_count
          FROM app_group_stat_activity(${groupId})`,
  );
  return rows.map((row) => ({
    date: row.month,
    posts: Number(row.post_count),
    comments: Number(row.comment_count),
  }));
}

export async function groupStatSubGroups(
  ctx: DataContext,
  groupId: number,
): Promise<
  { id: number; name: string; members: number; postCount: number }[]
> {
  const rows = await ctx.tx.execute<{
    group_id: string;
    name: string;
    members: string;
    post_count: string;
  }>(sql`SELECT * FROM app_group_stat_sub_groups(${groupId})`);

  return rows.map((row) => ({
    id: Number(row.group_id),
    name: row.name,
    members: Number(row.members),
    postCount: Number(row.post_count),
  }));
}

export interface AdminTotals {
  users: number;
  groups: number;
  posts: number;
  comments: number;
  events: number;
  memberships: number;
  /** Direct messages sent, 1:1 and group DMs; not a group's own chat (drizzle/0180). */
  dmMessages: number;
}

export async function adminTotals(ctx: DataContext): Promise<AdminTotals> {
  const rows = await ctx.tx.execute<{
    user_count: string;
    group_count: string;
    post_count: string;
    comment_count: string;
    event_count: string;
    membership_count: string;
  }>(sql`SELECT * FROM app_admin_stat_totals()`);
  // Its own function, not a column on the one above: that one's row type stays
  // as the previous build prepared it (drizzle/0180).
  const dm = await ctx.tx.execute<{ n: string }>(
    sql`SELECT app_admin_stat_dm_message_count() AS n`,
  );

  const row = rows[0];
  if (!row) throw new Error("app_admin_stat_totals returned no row");
  return {
    users: Number(row.user_count),
    groups: Number(row.group_count),
    posts: Number(row.post_count),
    comments: Number(row.comment_count),
    events: Number(row.event_count),
    memberships: Number(row.membership_count),
    dmMessages: Number(dm[0]?.n ?? 0),
  };
}

/** One day of the dashboard's charts: what was new that day, and the total at its end. */
export interface AdminActivityDay {
  date: string;
  users: number;
  groups: number;
  posts: number;
  comments: number;
  events: number;
  dmMessages: number;
  totals: {
    users: number;
    groups: number;
    posts: number;
    comments: number;
    events: number;
    dmMessages: number;
  };
}

/**
 * `app_admin_stat_activity_totals` (drizzle/0195), which replaced
 * `app_admin_stat_activity`: the day's new rows AND the running total as of
 * the day's end, per kind, so the dashboard can draw cumulative lines whose
 * last point is the figure on the card above them.
 */
export async function adminActivity(
  ctx: DataContext,
  days: number,
): Promise<AdminActivityDay[]> {
  const rows = await ctx.tx.execute<{
    day: string;
    user_count: string;
    group_count: string;
    post_count: string;
    comment_count: string;
    event_count: string;
    dm_message_count: string;
    user_total: string;
    group_total: string;
    post_total: string;
    comment_total: string;
    event_total: string;
    dm_message_total: string;
  }>(
    sql`SELECT day::text AS day,
               user_count, group_count, post_count, comment_count, event_count, dm_message_count,
               user_total, group_total, post_total, comment_total, event_total, dm_message_total
          FROM app_admin_stat_activity_totals(${days})`,
  );

  return rows.map((row) => ({
    date: row.day,
    users: Number(row.user_count),
    groups: Number(row.group_count),
    posts: Number(row.post_count),
    comments: Number(row.comment_count),
    events: Number(row.event_count),
    dmMessages: Number(row.dm_message_count),
    totals: {
      users: Number(row.user_total),
      groups: Number(row.group_total),
      posts: Number(row.post_total),
      comments: Number(row.comment_total),
      events: Number(row.event_total),
      dmMessages: Number(row.dm_message_total),
    },
  }));
}

/**
 * The dashboard's "top users" panel.
 *
 * `app_admin_stat_top_users` declared `username` in its RETURNS TABLE and was
 * dropped and recreated without it in drizzle/0023 — a plpgsql body is not a
 * `pg_depend` edge, so dropping the column alone would have left this working
 * until the first admin opened the dashboard. The panel never showed the
 * handle: `serializeAdminStats` builds its rows through `userSummary()`.
 */
export async function adminTopUsers(
  ctx: DataContext,
  days: number,
  limit: number,
): Promise<
  {
    id: number;
    name: string | null;
    avatarUploadId: number | null;
    nameVerified: boolean;
    postCount: number;
  }[]
> {
  const rows = await ctx.tx.execute<{
    id: string;
    name: string | null;
    avatar_upload_id: string | null;
    name_verified: boolean | null;
    post_count: string;
  }>(
    sql`SELECT t.id, t.name, t.avatar_upload_id, t.post_count, u.name_verified
          FROM app_admin_stat_top_users(${days}, ${limit}) WITH ORDINALITY t
          LEFT JOIN users u ON u.id = t.id
         ORDER BY t.ordinality`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    avatarUploadId: row.avatar_upload_id == null ? null : Number(row.avatar_upload_id),
    nameVerified: row.name_verified ?? false,
    postCount: Number(row.post_count),
  }));
}

export async function adminTopGroups(
  ctx: DataContext,
  days: number,
  limit: number,
): Promise<
  {
    id: number;
    name: string;
    coverImageId: number | null;
    memberCount: number;
    postCount: number;
  }[]
> {
  const rows = await ctx.tx.execute<{
    id: string;
    name: string;
    cover_image_id: string | null;
    member_count: string;
    post_count: string;
  }>(
    // The cover is joined on here rather than added to the function, whose
    // row type the previous build has prepared statements against (0083).
    // `groups_select` admits every live group (0080).
    // WITH ORDINALITY keeps the function's ranking: the join may reorder.
    sql`SELECT t.id, t.name, t.member_count, t.post_count, g.cover_image_id
          FROM app_admin_stat_top_groups(${days}, ${limit}) WITH ORDINALITY t
          LEFT JOIN groups g ON g.id = t.id
         ORDER BY t.ordinality`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    coverImageId: row.cover_image_id == null ? null : Number(row.cover_image_id),
    memberCount: Number(row.member_count),
    postCount: Number(row.post_count),
  }));
}

/** The dashboard's "Nye brugere": the newest people, bots left out (0083). */
export async function adminNewUsers(
  ctx: DataContext,
  limit: number,
): Promise<
  {
    id: number;
    name: string | null;
    avatarUploadId: number | null;
    nameVerified: boolean;
    createdAt: Date;
  }[]
> {
  const rows = await ctx.tx.execute<{
    id: string;
    name: string | null;
    avatar_upload_id: string | null;
    name_verified: boolean | null;
    created_at: Date;
  }>(
    sql`SELECT t.id, t.name, t.avatar_upload_id, t.created_at, u.name_verified
          FROM app_admin_stat_new_users(${limit}) WITH ORDINALITY t
          LEFT JOIN users u ON u.id = t.id
         ORDER BY t.ordinality`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    avatarUploadId: row.avatar_upload_id == null ? null : Number(row.avatar_upload_id),
    nameVerified: row.name_verified ?? false,
    createdAt: new Date(row.created_at),
  }));
}

/**
 * The dashboard's "Nye grupper": the newest groups, Skjult ones left out —
 * as every other listing leaves them out (0083).
 */
export async function adminNewGroups(
  ctx: DataContext,
  limit: number,
): Promise<
  {
    id: number;
    name: string;
    coverImageId: number | null;
    memberCount: number;
    createdAt: Date;
  }[]
> {
  const rows = await ctx.tx.execute<{
    id: string;
    name: string;
    cover_image_id: string | null;
    member_count: string;
    created_at: Date;
  }>(sql`SELECT * FROM app_admin_stat_new_groups(${limit})`);

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    coverImageId: row.cover_image_id == null ? null : Number(row.cover_image_id),
    memberCount: Number(row.member_count),
    createdAt: new Date(row.created_at),
  }));
}

export async function adminTopPosts(
  ctx: DataContext,
  days: number,
  limit: number,
): Promise<
  {
    id: number;
    excerpt: string | null;
    /** Added by drizzle/0019 so the v1 route can build a `GroupSummary`. */
    groupId: number;
    groupName: string;
    commentCount: number;
    reactionCount: number;
  }[]
> {
  const rows = await ctx.tx.execute<{
    id: string;
    excerpt: string | null;
    group_id: string;
    group_name: string;
    comment_count: string;
    reaction_count: string;
  }>(sql`SELECT * FROM app_admin_stat_top_posts(${days}, ${limit})`);

  return rows.map((row) => ({
    id: Number(row.id),
    excerpt: row.excerpt,
    groupId: Number(row.group_id),
    groupName: row.group_name,
    commentCount: Number(row.comment_count),
    reactionCount: Number(row.reaction_count),
  }));
}

// Feedback triage (admin)

/**
 * `feedbacks` CARRIES ROW-LEVEL SECURITY AS OF drizzle/0019 — it did not when
 * this comment was first written, and "the gate is the caller's explicit check
 * and nothing else" was the defect, not the design. `feedbacks_read` admits
 * `app_is_platform_admin()` (which is `users.admin` only — never `moderator`)
 * OR the AUTHOR of the row, the second arm being what makes
 * `INSERT … RETURNING id` legal for the person submitting the widget.
 *
 * THE EXPLICIT CALLER CHECK STAYS, and is not redundant: the policy decides
 * which rows a triage query returns, while the check decides whether the
 * caller may run it at all — an admin-only list that silently returned the
 * caller's own submissions to a plain user would be a 200 where the contract
 * owes a 403. It is `requireSiteAdmin(request)`, the first statement of every
 * `/admin/*` handler (src/routes/v1/admin.ts), which asks `canAdministerSite`
 * — `users.admin`, off the session, ruling O-20. This file used to export a
 * repository twin of it (`isPlatformAdmin`, one `SELECT app_is_platform_admin()`
 * per call); its only callers were the `/theta` handlers deleted at Step 4, and
 * a third spelling of "who may administer the site" is the drift D11 warns
 * about, so it went with them. Every function below assumes the check has
 * already passed; none re-derives it, and none is reachable from a non-admin
 * route.
 */

export async function setFeedbackStatus(
  ctx: DataContext,
  id: number,
  status: "open" | "solved" | "ignored",
): Promise<void> {
  await ctx.tx
    .update(feedbacks)
    .set({
      status,
      // The FIRST close starts the retention clock; solved → ignored does not
      // restart it, and reopening stops it.
      closedAt: status === "open" ? null : sql`coalesce(${feedbacks.closedAt}, now())`,
    })
    .where(eq(feedbacks.id, id));
}

/**
 * Delete up to `limit` feedbacks closed before `cutoff`. Open feedback is never
 * matched (`closed_at` is NULL while open). `feedback_uploads` cascade; the
 * files become unreferenced and the reaper takes them. `runPurgeExpiredDataJob`.
 */
export async function deleteClosedFeedbackForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: feedbacks.id })
    .from(feedbacks)
    .where(and(ne(feedbacks.status, "open"), lt(feedbacks.closedAt, cutoff)))
    .limit(limit);
  const rows = await ctx.tx
    .delete(feedbacks)
    .where(inArray(feedbacks.id, batch))
    .returning({ id: feedbacks.id });
  return rows.length;
}

/**
 * Claiming the right to create one feedback's Linear issue — drizzle/0022.
 *
 * The constraint behind "one issue per feedback" is this statement rather than
 * anything the route reads. Two concurrent taps both used to
 * SELECT a row with no issue on it and both call Linear; here the second
 * blocks on the row lock, re-evaluates the predicate against the committed
 * row and matches NOTHING, so exactly one request is ever told it owns the
 * create. `Idempotency-Key` cannot do this job: it serialises only requests
 * that SHARE a key, and the generated client mints a fresh one per POST.
 *
 * Returns the claim's TOKEN — the `claimed_at` this statement wrote, as text —
 * or `null` when somebody else holds it. The token is what `release` compares
 * on, so a request cannot clear a claim that has since been taken over from
 * it (see `staleAfterSeconds`). TEXT rather than a `Date`: it is an opaque
 * token to every caller, and the round trip through `timestamptz`'s own
 * output preserves the microseconds a `Date` would round away.
 *
 * IT IS A SHORT TRANSACTION OF ITS OWN. The whole point is that the Linear
 * conversation happens with NO transaction open — see the handler.
 */
export async function claimFeedbackForLinearIssue(
  ctx: DataContext,
  id: number,
  input: {
    adminId: number;
    /**
     * How old a standing claim must be before this request may take it over.
     * A claim is released on every failure path, so a standing one means
     * either a request in flight or a process that died mid-create; without a
     * takeover the second case would strand the row forever. The caller
     * derives the number from the work the claim covers rather than picking
     * one — `src/routes/v1/admin.ts`.
     */
    staleAfterSeconds: number;
  },
): Promise<string | null> {
  const rows = await ctx.tx.execute<{ claimed_at: string }>(sql`
    UPDATE feedbacks
       SET linear_issue_claimed_at = now(),
           linear_issue_claimed_by = ${input.adminId}
     WHERE id = ${id}
       AND linear_issue_url IS NULL
       AND (
         linear_issue_claimed_at IS NULL
         OR linear_issue_claimed_at
              < now() - make_interval(secs => ${input.staleAfterSeconds})
       )
    RETURNING linear_issue_claimed_at::text AS claimed_at
  `);

  const row = rows[0];
  return row ? row.claimed_at : null;
}

/**
 * Give the claim back, so the next tap is a first attempt rather than a
 * `409`. Every failure path calls this — a Linear outage must not strand the
 * row for the whole takeover window.
 *
 * COMPARE-AND-SET ON THE TOKEN: if this claim was already taken over (the row
 * having stood past `staleAfterSeconds`), the token no longer matches and
 * this statement does nothing rather than clearing somebody else's claim.
 */
export async function releaseFeedbackLinearIssueClaim(
  ctx: DataContext,
  id: number,
  token: string,
): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE feedbacks
       SET linear_issue_claimed_at = NULL,
           linear_issue_claimed_by = NULL
     WHERE id = ${id}
       AND linear_issue_url IS NULL
       AND linear_issue_claimed_at = ${token}::timestamptz
  `);
}

/**
 * Record the created issue and drop the claim, IF the row is still unlinked.
 *
 * `false` means somebody else recorded an issue on this row first — only
 * reachable when a claim was taken over — and the caller then has an issue in
 * Linear that this database will not point at. It is logged with the
 * identifier, which is the only thing that makes that issue findable by a
 * human; nothing here can adopt it, because Linear was never told which
 * feedback it belongs to.
 */
export async function recordFeedbackLinearIssue(
  ctx: DataContext,
  id: number,
  issue: { identifier: string; url: string },
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ ok: number }>(sql`
    UPDATE feedbacks
       SET linear_issue_identifier = ${issue.identifier},
           linear_issue_url = ${issue.url},
           linear_issue_claimed_at = NULL,
           linear_issue_claimed_by = NULL
     WHERE id = ${id}
       AND linear_issue_url IS NULL
    RETURNING 1 AS ok
  `);
  return rows.length > 0;
}

export async function setFeedbackTranscript(
  ctx: DataContext,
  id: number,
  transcript: string,
  now: Date,
): Promise<void> {
  await ctx.tx
    .update(feedbacks)
    .set({ transcript, transcribedAt: now })
    .where(eq(feedbacks.id, id));
}

export async function setFeedbackReply(
  ctx: DataContext,
  id: number,
  reply: { subject: string; body: string; adminId: number; at: Date },
): Promise<void> {
  await ctx.tx
    .update(feedbacks)
    .set({
      replySubject: reply.subject,
      replyBody: reply.body,
      repliedAt: reply.at,
      repliedById: reply.adminId,
    })
    .where(eq(feedbacks.id, id));
}

/* ------------------------------------------- the reply log (drizzle/0132) */

export interface FeedbackReplyRow {
  id: number;
  feedbackId: number;
  subject: string;
  body: string;
  repliedById: number | null;
  linearCommentId: string | null;
  createdAt: Date;
}

/**
 * Log a reply. ALSO writes the row's `reply_*` columns, which stay the latest
 * reply on the wire (`replySubject`/`replyBody`/`repliedAt`).
 */
export async function addFeedbackReply(
  ctx: DataContext,
  id: number,
  reply: { subject: string; body: string; adminId: number; at: Date },
): Promise<number> {
  await setFeedbackReply(ctx, id, reply);
  const rows = await ctx.tx
    .insert(feedbackReplies)
    .values({
      feedbackId: id,
      subject: reply.subject,
      body: reply.body,
      repliedById: reply.adminId,
      createdAt: reply.at,
    })
    .returning({ id: feedbackReplies.id });
  return Number(rows[0]!.id);
}

/** Every reply on these rows, oldest first, in one query. */
export async function feedbackRepliesFor(
  ctx: DataContext,
  feedbackIds: readonly number[],
): Promise<Map<number, FeedbackReplyRow[]>> {
  const out = new Map<number, FeedbackReplyRow[]>();
  if (feedbackIds.length === 0) return out;
  const rows = await ctx.tx
    .select()
    .from(feedbackReplies)
    .where(inArray(feedbackReplies.feedbackId, [...feedbackIds]))
    .orderBy(asc(feedbackReplies.createdAt), asc(feedbackReplies.id));
  for (const row of rows) {
    const shaped: FeedbackReplyRow = {
      ...row,
      id: Number(row.id),
      feedbackId: Number(row.feedbackId),
      repliedById: row.repliedById == null ? null : Number(row.repliedById),
    };
    const list = out.get(shaped.feedbackId) ?? [];
    list.push(shaped);
    out.set(shaped.feedbackId, list);
  }
  return out;
}

/**
 * Record the Linear comment a reply became. Conditional on it still being
 * unrecorded, so two pushes racing record one id; `false` means this
 * caller's comment is a duplicate (the caller logs it).
 */
export async function recordFeedbackReplyComment(
  ctx: DataContext,
  replyId: number,
  commentId: string,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(feedbackReplies)
    .set({ linearCommentId: commentId })
    .where(and(eq(feedbackReplies.id, replyId), isNull(feedbackReplies.linearCommentId)))
    .returning({ id: feedbackReplies.id });
  return rows.length > 0;
}

/**
 * Link a row to an EXISTING Linear issue (one issue may carry several rows).
 * Only an unlinked row with no live create claim — the predicate
 * `claimFeedbackForLinearIssue` uses — so a link cannot race a create into
 * two issues on one row. `false` when the row is linked or being linked.
 */
export async function linkFeedbackLinearIssue(
  ctx: DataContext,
  id: number,
  issue: { identifier: string; url: string },
  staleAfterSeconds: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ id: string }>(sql`
    UPDATE feedbacks
       SET linear_issue_identifier = ${issue.identifier},
           linear_issue_url = ${issue.url},
           linear_issue_claimed_at = NULL,
           linear_issue_claimed_by = NULL
     WHERE id = ${id}
       AND linear_issue_url IS NULL
       AND (
         linear_issue_claimed_at IS NULL
         OR linear_issue_claimed_at < now() - make_interval(secs => ${staleAfterSeconds})
       )
    RETURNING id
  `);
  return rows.length > 0;
}

/**
 * The issue is done: `solved`, the retention clock started, and `fixed_at`
 * stamped (the first one kept) so the row enters "Fikset – mangler svar".
 */
/**
 * An issue Linear now names otherwise (moved to another team: "OSO-12" became
 * "BAS-3"). Every row linked to it takes the new name, so the next sync finds
 * it in the batched read instead of spending a one-at-a-time lookup on it again.
 */
export async function renameFeedbackLinearIssue(ctx: DataContext, from: string, to: string): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE feedbacks SET linear_issue_identifier = ${to} WHERE linear_issue_identifier = ${from}
  `);
}

export async function markFeedbackFixed(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx
    .update(feedbacks)
    .set({
      status: "solved",
      closedAt: sql`coalesce(${feedbacks.closedAt}, now())`,
      fixedAt: sql`coalesce(${feedbacks.fixedAt}, now())`,
    })
    .where(eq(feedbacks.id, id));
}

/** "Intet svar nødvendigt", or undoing it. */
export async function setFeedbackFixReplyDismissed(
  ctx: DataContext,
  id: number,
  dismissed: boolean,
): Promise<void> {
  await ctx.tx
    .update(feedbacks)
    .set({ fixReplyDismissedAt: dismissed ? sql`now()` : null })
    .where(eq(feedbacks.id, id));
}

// /api/v1 — THE RANKED SEARCH UNION, PAGED BROADCASTS, PAGED TRIAGE
//
// Everything below this line was added for §2.13 and is used by
// src/routes/v1/{search,broadcasts,admin}.ts. The `/theta/*` surface's own
// readers used to sit above it and were deleted with it in §4.1 Step 4; what
// is left up there is shared with v1.
//
// WHY THE SEARCH IS ONE `UNION ALL` AND NOT THREE QUERIES MERGED IN TYPESCRIPT
// §1.3 admits no un-cursored collection, and a cursor is a WHERE clause the
// client hands back. Merging three independently-limited result sets in
// TypeScript produces an ORDER that exists only in memory: there is no
// predicate that resumes it, so page 2 would have to re-run all three queries
// with larger limits and re-slice — which silently drops rows the moment one
// arm's limit is reached. One query with one ORDER BY has a keyset, and the
// keyset is the page.
//
// THE TIEBREAK IS NOT THE ID. Group 5 and post 5 are both "id 5", so
// `(rank, id)` is not a total order across a heterogeneous union — two rows
// can compare equal and the page repeats or skips one. The sort key is
// `(rank, resultType, sortAt, id)`; the first three are packed into the
// cursor's one text slot by `packKey` (src/http/cursor.ts names this case
// explicitly).
//
// `sortAt` IS A POST'S `created_at` AND `-infinity` FOR EVERYTHING ELSE
// (2026-10-19). Ids are random, so "newest id" orders nothing; a short term's
// posts all rank 0.3 and are listed newest first, which needs the time in the
// key. Groups and events keep a constant there, so among themselves they sort
// exactly as before: `(rank, resultType, id)`.
//
// ALL FOUR COMPONENTS DESCEND, so the keyset is one row-value comparison
// rather than the many-branch OR a mixed-direction sort needs. `resultType`
// descending happens to read as user > post > group > event, which is also the order
// a reader wants at equal relevance.

/**
 * THE RANK FORMULA. §1.4 makes a sort formula server-owned and named rather
 * than composed by the caller, and there was no legacy formula to port — the
 * old endpoint returned 8 posts and 4 groups in two separate buckets and let
 * the client concatenate them. So it is invented here, published in `/meta`
 * as `searchRankFormula`, and pinned by a test.
 *
 *     a prefix match on a name or title   1.0
 *     a substring match on one            0.6
 *     a full-text match in a post body    0.3 + 0.2 × ts_rank  (→ 0.3 … 0.5)
 *     … for a term under three letters    0.3, newest first
 *     a person (OSO-1427): their name by the tiers above, 0.7 for a later
 *       word of it, plus 0.1 × w / (1 + w) for the groups shared with them
 *       (→ 1.0 … 1.1, 0.7 … 0.8, 0.6 … 0.7; twelve places, not six)
 *
 * Read as a rule: WHAT A THING IS CALLED BEATS WHAT IT SAYS. Searching
 * "klima" should put the group called Klimagruppen above a post that mentions
 * the climate in passing, and the alternative — normalising `ts_rank` into the
 * same range as the name tiers — would be a number nobody can predict and a
 * test nobody can write.
 *
 * `numeric`, not `float`, and rounded to six places: the value is rendered as
 * TEXT into the cursor and parsed back as a keyset bound, and a float that
 * does not round-trip through text is a page boundary that lands between two
 * rows. Six places is far more resolution than three tiers plus `ts_rank` can
 * produce.
 */
export const SEARCH_RANK_FORMULA =
  "prefix match on a name or title 1.0, substring match 0.6, " +
  "full-text body match 0.3 + 0.2 * ts_rank; a person's name the same, a " +
  "later word of it 0.7, plus 0.1 * w / (1 + w) where w is the sum of " +
  "1 / member count over the groups shared with them; ties break by result " +
  "type (person, post, group, event), then newest post, then id. A comment asked " +
  "for with types=comments ranks and sorts as a post. A term of one or two " +
  "characters matches posts by the start of a word at a flat 0.3, newest " +
  "first, and lists names that only contain it once fewer than a page start " +
  "with it";

/**
 * THE SHORTEST TERM THAT GETS THE FULL, RANKED SEARCH (2026-10-19).
 *
 * Below this length a term is the start of a word being typed, and the two
 * expensive halves of the full search answer it badly: "a" matched 37k of the
 * 47k group names by substring, and `ts_rank` over every post with a word
 * starting with "a" is every post re-parsed. So a short term is searched the
 * way it can stop early:
 *
 *   - NAMES: those that start with it, cut at the page; those that merely
 *     contain it only when fewer than a page start with it — the contains
 *     scan is skipped by Postgres (a one-time filter) the moment the prefix
 *     arm filled up.
 *   - POSTS: words starting with it (`a:*`), at a flat 0.3, newest first —
 *     the same one pass over the viewer's own groups' posts as a full term,
 *     without the ranking.
 */
export const FULL_SEARCH_MIN_LENGTH = 3;

/**
 * A SAFETY NET, NOT A LIMIT ON A SEARCH (2026-10-21). A search runs until it
 * has its answer, and the reader sees "Søger…" meanwhile; this only stops one
 * that would hold a database connection for good. A search typed past is
 * dropped by the browser, but the server's query runs on, so without any
 * ceiling a slow database would collect them. `SET LOCAL`, so it ends with the
 * request's transaction and never reaches the pool's next user.
 */
const SEARCH_STATEMENT_TIMEOUT = "30s";

/**
 * How many of the viewer's newest posts a short term reads before it switches
 * to the word-index lookup — see the post arm in `searchRanked`.
 */
const SHORT_TERM_WALK = 500;

/** A short term's post rank: the full-text tier's floor, `ts_rank` left out. */
const SHORT_POST_RANK = 0.3;

/** The `sortAt` of a group or an event, which sort by id alone at equal rank. */
export const NO_SORT_AT = "-infinity";

/**
 * A PEOPLE SEARCH NEEDS TWO CHARACTERS (Niels, 2026-11-11). With one,
 * `types=users` and its cursor would page through everybody who has not
 * opted out, one letter at a time: the unscoped member directory that
 * `GET /users` refuses on purpose. Posts, groups and events still answer
 * from one.
 */
export const PEOPLE_SEARCH_MIN_LENGTH = 2;

/**
 * ONE TERM FINDS AT MOST THIS MANY PEOPLE, ACROSS ALL ITS PAGES (2026-12-22).
 * The cursor used to go on through everybody whose name contained the term, so
 * two letters at a time read out every findable name on Theta. A search for a
 * person is for one person: past twenty, the answer is more of the name.
 */
export const PEOPLE_SEARCH_MAX = 20;

/** The default `?types=`: people come only when a client asks for them (OSO-1427). */
export const SEARCH_TYPES = ["posts", "groups", "events"] as const;
/**
 * Every arm `?types=` may name. `comments` (OSO-1583) is asked for like
 * `users`: an installed app that predates the comment row draws an unknown
 * `resultType` as an event with no date, so it must never be sent one.
 */
export const REQUESTABLE_SEARCH_TYPES = [...SEARCH_TYPES, "users", "comments"] as const;
export type SearchType = (typeof REQUESTABLE_SEARCH_TYPES)[number];

export type SearchResultType = "post" | "group" | "event" | "user";

export interface SearchHitRow {
  /** A comment is a `post` here (it sorts as one); `rootPostId` tells them apart. */
  resultType: SearchResultType;
  id: number;
  /** The rank, as Postgres rendered the numeric. Goes into the cursor verbatim. */
  rank: string;
  /** A post's `created_at`, `-infinity` otherwise, as Postgres rendered it. Cursor only. */
  sortAt: string;
  /** `posts.title`, `groups.name` or `events.title`. Null only for a titleless post. */
  title: string | null;
  /** Post arm only — the excerpt fallback DS1 requires is built from this. */
  bodyHtml: string | null;
  groupId: number | null;
  groupName: string | null;
  /** Group arm only. */
  privacyLevel: "public_group" | "private_group" | "secret_group" | null;
  /** Event arm only. */
  startsAt: string | null;
  isPrivate: boolean | null;
  createdAt: string;
  /**
   * Post arm: the author, as the feed joins it (`users` LEFT JOIN). User arm:
   * the person themselves (OSO-1427).
   */
  authorId: number | null;
  authorName: string | null;
  authorAvatarUploadId: number | null;
  authorIsBot: boolean | null;
  authorNameVerified: boolean | null;
  isAnonymous: boolean;
  /** The post's group's cover, or the group's own. Null for an event. */
  coverImageId: number | null;
  /** Group arm only — `app_group_member_count`, computed for the page's rows. */
  memberCount: number | null;
  /** Comment arm only (OSO-1583): the post it sits under, and that post's body. */
  rootPostId: number | null;
  rootBodyHtml: string | null;
}

export interface SearchPage {
  rows: SearchHitRow[];
  hasMore: boolean;
  last: { unpinned: boolean; key: string; id: number } | null;
}

interface SearchOptions {
  /** One execution: shadow runs the corpus comparison, not the serving query. */
  mode: "legacy" | "corpus" | "shadow";
  /** Already trimmed. The caller answers an empty page for a term too short. */
  term: string;
  /** `toPrefixTsQuery(term)`, or null when the term has no lexemes. */
  tsQuery: string | null;
  types: readonly SearchType[];
  limit: number;
  /** `(rank, resultType, sortAt)` unpacked by the caller, plus the row id. */
  after: { rank: string; resultType: string; sortAt: string; id: number } | null;
  /**
   * The top N of EACH arm instead of one ranked top `limit` — the header
   * dropdown's preview, where one mixed list fills with whichever kind ranks
   * highest and hides the others. Each arm is cut to N inside its own query,
   * the page is not resumable (`after` must be null), and `limit` is unused.
   */
  perType?: number;
  /**
   * ONE GROUP'S POSTS AND EVENTS (OSO-1282, `?inGroup=`): the groups arm is
   * not queried, and the post and event arms keep every predicate they have
   * and add this one, so a scoped search is a SUBSET of the global one — a
   * group the viewer may not read answers an empty page, never a refusal
   * that would say it exists.
   */
  inGroup?: number;
  /** Aborts when the caller has gone: the query is cancelled in Postgres (`cancellable`). */
  signal?: AbortSignal;
}

/**
 * A SEARCH THAT DID NOT FINISH — the ceiling, or a cancel because its caller
 * left. SQLSTATE 57014 (`query_canceled`), found down the `cause` chain:
 * Drizzle wraps the driver's error (see `isPolicyRefusal`).
 */
export class SearchCancelledError extends Error {
  constructor(cause: unknown) {
    super("The search was cancelled", { cause });
  }
}

function isQueryCancelled(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e != null && depth < 5; depth += 1) {
    if (typeof e !== "object") return false;
    if ((e as { code?: unknown }).code === "57014") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * ONE ranked, cursor-paged result list across posts, groups and events.
 *
 * PEOPLE ARE AN ARM WHEN ASKED FOR (OSO-1427): `users` is not in the default
 * `SEARCH_TYPES`, so a client that predates the arm never meets one. See the
 * arm itself for who can be found and how a person ranks.
 *
 * EACH ARM CARRIES ITS OWN VISIBILITY PREDICATE, and they are not the same
 * rule: posts come only from the viewer's OWN groups (`inEffectiveMemberships`
 * — not every public group's posts; 2026-10-20, Thea: on a large site that
 * would be endless, and a reader looks for posts where they belong; signed
 * out, there are none), groups use `groupListed` (a private group is findable so it can be applied
 * to; a Skjult one is not — Q5, OSO-932), and events use `eventListed`. RLS is
 * underneath all three. An arm the caller did not ask for is not queried at
 * all rather than filtered afterwards.
 *
 * THE POST ARM'S `WHERE` REPEATS `posts_search_danish_idx`'s PARTIAL PREDICATE
 * EXACTLY (drizzle/0005) — and the feed's `(group_id, …)` indexes', which are
 * the same three terms plus `container_type` (drizzle/0011) and are what the
 * viewer's group list is looked up in. Drop one of `deleted_at IS NULL`,
 * `hidden_at IS NULL`, `parent_id IS NULL`, `container_type = 'group'` and the
 * planner cannot use the index and sequentially scans every post on the
 * platform.
 *
 * `publishedSql` IS A FIFTH TERM AFTER THOSE FOUR, NOT ONE OF THEM (OSO-490).
 * A post waiting on a transcode is findable by its AUTHOR and by nobody else —
 * search is a reader like any other — but the index's predicate is the four
 * above and it is drizzle/0005's to state, so this term is ANDed on top rather
 * than folded into them. A term that only narrows the row set never costs the
 * index; a term added INSIDE that list would.
 *
 * EVERY ARM IS CUT TO THE PAGE INSIDE ITSELF, with the cursor's position
 * applied inside it too. The page can hold at most `limit + 1` rows of any one
 * arm, so the cut changes no answer — and the union sorts a few pages' worth
 * of rows instead of every match.
 */
export async function searchRanked(
  ctx: DataContext,
  opts: SearchOptions,
): Promise<SearchPage> {
  const wanted = new Set(opts.types);
  const inGroup = opts.inGroup;
  if (inGroup != null) wanted.delete("groups");
  const corpus = opts.mode !== "legacy";
  const escaped = escapeLike(opts.term);
  const pattern = (value: string) => corpus ? sql`search_fold(${value})` : sql`${value}`;
  const prefix = pattern(`${escaped}%`);
  const contains = pattern(`%${escaped}%`);
  // One row per entity, even for events shared across groups. The app role
  // never reads the full array: scoped event membership is checked below.
  const document = (kind: string, id: SQL) => !corpus ? sql`` : sql`
    JOIN search_documents sd ON sd.kind=${kind} AND sd.source_id=${id} AND sd.version=1`;
  const full = opts.term.length >= FULL_SEARCH_MIN_LENGTH;
  // Keep the short-prefix walk. For longer terms drive live RLS probes from
  // the authorized IDs, not the other way round (especially expensive on events).
  const titleHits = corpus && full && Array.from(opts.term).length >= FULL_SEARCH_MIN_LENGTH;
  const titleSource = (kind: "user" | "group" | "event", table: SQL, alias: SQL) => titleHits ? sql`
    public.search_title_hits(${kind}, ${opts.term}, ${inGroup ?? null}::bigint) hit
    JOIN LATERAL (SELECT * FROM ${table} WHERE id=hit.source_id OFFSET 0) ${alias} ON true`
    : sql`${table} ${alias} ${document(kind, sql`${alias}.id`)}`;
  const viewer = ctx.viewer.id;
  const perType = opts.perType;
  const after = opts.after;
  if (perType != null && after) throw new Error("searchRanked: perType pages once, without a cursor");
  /** The most rows one arm can put on the page, plus the one that says there is more. */
  const cap = perType == null ? opts.limit + 1 : perType + 1;

  const timeout = opts.mode === "shadow" ? `${config().THETA_SEARCH_SHADOW_TIMEOUT_MS}ms` : SEARCH_STATEMENT_TIMEOUT;
  await ctx.tx.execute(sql`SELECT set_config('statement_timeout', ${timeout}, true)`);
  // `prefixQuery`'s Danish half is empty for a stop word, and Postgres says so
  // in a NOTICE on every such keystroke; the `simple` half answers it.
  await ctx.tx.execute(sql`SET LOCAL client_min_messages = warning`);
  if (corpus) await ctx.tx.execute(sql`SET LOCAL jit = off`);

  const ctes: SQL[] = [];
  const arms: SQL[] = [];
  /**
   * ONE ARM: EVERY MATCH, THEN THE PAGE CUT — NEVER A WALK IN THE PAGE'S ORDER.
   * `OFFSET 0` fences the match off from the `ORDER BY … LIMIT`, so the
   * planner finds the matches the way it would unordered (a scan of groups, of
   * events, of the viewer's groups' posts) and sorts those. Without it, an arm
   * whose rank is a constant orders by `id` or `created_at` alone, and Postgres
   * serves that by walking an index newest-first, one heap fetch per row,
   * hoping to stop at the page: cheap for "a", and for a rare "x" a walk
   * through every group — several times the scan it replaces.
   */
  const arm = (body: SQL): SQL =>
    sql`(SELECT * FROM (${body} OFFSET 0) matched
          ORDER BY search_rank DESC, sort_at DESC, id DESC LIMIT ${cap})`;

  // Constants as SQL text, not parameters, so a generic plan still sees them.
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- a number through toFixed(6), which yields only digits, a sign and a dot (or NaN/Infinity); the callers pass rank constants
  const rankSql = (rank: number) => sql.raw(`${rank.toFixed(6)}::numeric`);
  const noSortAt = sql.raw(`'${NO_SORT_AT}'::timestamptz`);

  /**
   * THE CURSOR'S POSITION, INSIDE ONE ARM. An arm whose rank is a constant
   * (every arm but the ranked post arm) settles the rank and type comparison
   * here, in TypeScript, so what reaches Postgres is `TRUE`, `FALSE` or a
   * comparison on the arm's own sort columns — one an index can serve.
   */
  const keyset = (
    resultType: SearchResultType,
    rank: number | SQL,
    sortAt: SQL | null,
    id: SQL,
  ): SQL => {
    if (!after) return sql`TRUE`;
    if (typeof rank !== "number") {
      return sql`(${rank}, ${resultType}::text, ${sortAt ?? noSortAt}, ${id})
                 < (${after.rank}::numeric, ${after.resultType}::text,
                    ${after.sortAt}::timestamptz, ${after.id}::bigint)`;
    }
    const afterRank = Number(after.rank);
    if (rank < afterRank || (rank === afterRank && resultType < after.resultType)) return sql`TRUE`;
    if (rank !== afterRank || resultType !== after.resultType) return sql`FALSE`;
    return sortAt == null
      ? sql`${id} < ${after.id}::bigint`
      : sql`(${sortAt}, ${id}) < (${after.sortAt}::timestamptz, ${after.id}::bigint)`;
  };

  /**
   * TWO SQL TRAPS THIS BLOCK IS WRITTEN AROUND, both found by a test.
   *
   * 1. `rank` IS AN ORDERED-SET AGGREGATE IN POSTGRES. A column called `rank`
   *    that the outer query cannot resolve — which happens the moment the
   *    FIRST arm of the union is one whose columns were not explicitly
   *    aliased — is parsed as the FUNCTION and fails with "WITHIN GROUP is
   *    required for ordered-set aggregate rank". The column is `search_rank`,
   *    and EVERY arm names EVERY column, so which arm happens to be first
   *    (the caller chooses, with `?types=`) cannot change the CTE's shape.
   *
   * 2. THE VISIBILITY PREDICATES ALIAS `groups AS g` INTERNALLY. An outer
   *    query that also calls its `groups` row `g` is SHADOWED by the
   *    subquery, and `groupListed(sql`g.id`, …)` becomes
   *    `WHERE g.id = g.id` — a predicate that is always true and filters
   *    nothing. The outer aliases here are therefore `gr` and `pg`, never `g`.
   *    RLS caught this one in the test that found it, which is exactly what
   *    RLS is for and exactly why it is not the only line of defence.
   */

  /**
   * POSTS, AND COMMENTS WHEN ASKED FOR (OSO-1583). A comment is a `posts` row
   * with a parent, matched and ranked exactly as a post is, and it SORTS AS A
   * POST (`result_type = 'post'`): the two share one id space, so the keyset
   * stays a total order, and a short term's flat rank lists posts and comments
   * together newest first instead of every post before any comment.
   * `root_id` is what makes the row a comment on the way out.
   *
   * A COMMENT IS FOUND WHERE ITS POST IS, AND WHERE THE THREAD SHOWS IT:
   *   - the post it sits under passes every term of the post arm's own
   *     `findable` (not deleted, not hidden, a group post, not an event's
   *     card, in one of the viewer's groups, published), so a comment can
   *     never be the way into a post the viewer would not find;
   *   - nothing between it and the post is hidden or unpublished: `threadPage`
   *     prunes the replies to a hidden comment (they quote it), so they are
   *     not found either. A DELETED comment in between is a tombstone that
   *     keeps its replies, there and here;
   *   - the comment itself is not deleted, hidden or unpublished.
   * The walk up reads `posts` as the viewer, so row-level security is under
   * it: a row it may not read ends the chain with no root, and no hit.
   *
   * NO INDEX OF ITS OWN, ON MEASUREMENT. The arm reads the viewer's groups'
   * comments through `posts_comment_marks_idx` (drizzle/0052: `(group_id,
   * hidden_at, deleted_at)`, partial on exactly `parent_id IS NOT NULL AND
   * container_type = 'group'`, both spelled below) and matches those, the way
   * the post arm reads `posts_group_feed_idx`. A word index over comments
   * like 0005's was built and probed at 900k comments and the planner never
   * chose it: the group list is an InitPlan it cannot size, so the group
   * index always looks cheaper. The cost is linear in the comments of the
   * viewer's own groups (about 16 µs each), not in the platform's.
   */
  const textArms = (comments: boolean) => {
    if (!opts.tsQuery || viewer == null) return;
    const tsRank = sql`round((0.3 + 0.2 * ts_rank(
               to_tsvector('danish', p.body_raw),
               ${prefixQuery(opts.tsQuery)}
             ))::numeric, 6)`;
    const query = corpus ? sql`(to_tsquery('danish',search_fold(${opts.tsQuery})) || to_tsquery('simple',search_fold(${opts.tsQuery})))`
      : prefixQuery(opts.tsQuery);
    // Only ranked corpus queries use the protected index probe. Keep the
    // short-prefix walk and all live source checks below, including RLS.
    const protectedHits = corpus && full;
    const rank = !full ? SHORT_POST_RANK : corpus ? sql`sd.score` : tsRank;
    const match = protectedHits ? sql`TRUE` : corpus ? sql`sd.words @@ ${query}` : sql`to_tsvector('danish', p.body_raw) @@ ${query}`;
    /** The rows this viewer may find, from the cursor on — every arm's base. */
    const findable = sql`p.deleted_at IS NULL
         AND p.hidden_at IS NULL
         AND ${comments ? sql`p.parent_id IS NOT NULL` : sql`p.parent_id IS NULL`}
         AND p.container_type = 'group'
         -- OSO-1209: an event's feed card; the event is its own result.
         AND ${comments ? sql`TRUE` : sql`p.event_id IS NULL`}
         AND ${inEffectiveMemberships(sql`p.group_id`, viewer)}
         AND ${inGroup == null ? sql`TRUE` : sql`p.group_id = ${inGroup}`}
         AND ${publishedSql("p", viewer)}
         AND ${keyset("post", rank, sql`p.created_at`, sql`p.id`)}`;
    /** A comment's way up: its root, and whether every row on the way is shown. */
    const thread = comments
      ? sql`CROSS JOIN LATERAL (
          WITH RECURSIVE up AS (
            SELECT r.id, r.parent_id, r.hidden_at, r.published_at, r.author_id
              FROM posts r WHERE r.id = p.parent_id
            UNION ALL
            SELECT r.id, r.parent_id, r.hidden_at, r.published_at, r.author_id
              FROM posts r JOIN up ON r.id = up.parent_id
          )
          SELECT max(up.id) FILTER (WHERE up.parent_id IS NULL) AS root_id,
                 bool_and(up.hidden_at IS NULL AND ${publishedSql("up", viewer)}) AS shown
            FROM up) thread
        JOIN posts rp ON rp.id = thread.root_id`
      : sql``;
    const threadFindable = comments
      ? sql`thread.shown
         AND rp.deleted_at IS NULL
         AND rp.hidden_at IS NULL
         AND rp.container_type = 'group'
         AND rp.event_id IS NULL
         AND ${inEffectiveMemberships(sql`rp.group_id`, viewer)}
         AND ${inGroup == null ? sql`TRUE` : sql`rp.group_id = ${inGroup}`}`
      : sql`TRUE`;
    const postArm = (where: SQL, gate: SQL = sql`TRUE`) => arm(sql`
      SELECT 'post'::text AS result_type,
             p.id::bigint AS id,
             ${typeof rank === "number" ? rankSql(rank) : rank} AS search_rank,
             p.created_at AS sort_at,
             p.title AS title,
             p.body_html AS body_html,
             pg.id::bigint AS group_id,
             pg.name AS group_name,
             NULL::text AS privacy_level,
             NULL::text AS starts_at,
             NULL::boolean AS is_private,
             p.created_at::text AS created_at,
             p.author_id::bigint AS author_id,
             au.name AS author_name,
             au.avatar_upload_id::bigint AS author_avatar_upload_id,
             au.is_bot AS author_is_bot,
             au.name_verified AS author_name_verified,
             p.is_anonymous AS is_anonymous,
             pg.cover_image_id::bigint AS cover_image_id,
             ${comments ? sql`rp.id::bigint` : sql`NULL::bigint`} AS root_id,
             ${comments ? sql`rp.body_html` : sql`NULL::text`} AS root_body_html
        FROM posts p
        ${thread}
        ${protectedHits
          ? sql`JOIN public.search_text_hits(${query}, ${opts.term}, ${inGroup ?? null}::bigint, ${comments}) sd ON sd.source_id = p.id`
          : document(comments ? "comment" : "post", sql`p.id`)}
        JOIN groups pg ON pg.id = ${comments ? sql`rp.group_id` : sql`p.group_id`}
        LEFT JOIN users au ON au.id = p.author_id
       WHERE ${gate}
         AND ${where}
         AND ${threadFindable}`);

    if (full) {
      // Ranked by `ts_rank`, so every match has to be found before the best
      // can be picked: the word-index lookup, then the page cut (see `arm`).
      arms.push(postArm(sql`${findable} AND ${match}`));
      return;
    }
    /**
     * A SHORT TERM WALKS NEWEST-FIRST, AND SWITCHES TO THE LOOKUP IF IT IS
     * RARE (2026-10-21). Ordered by date alone, so the newest page of
     * matches is all a page needs:
     *
     *   - THE WALK reads the viewer's newest `SHORT_TERM_WALK` posts and
     *     keeps those that match. "a" fills the page within a handful.
     *   - THE LOOKUP — the word index (`posts_search_danish_idx`), every
     *     match, then the page cut — runs only when the walk could not
     *     fill the page from a full window: a rare start like "x". It is
     *     a one-time filter, so Postgres never starts it otherwise.
     *
     * Exactly one of the two is answered, so no post is found twice. The
     * walk's page is the right one: every post newer than its last match
     * is inside the window it read. Comments walk a window of their own.
     */
    const window = sql.raw(comments ? "comment_window" : "post_window");
    const walk = sql.raw(comments ? "comment_walk" : "post_walk");
    ctes.push(sql`${window} AS MATERIALIZED (
      SELECT p.id FROM posts p
       WHERE ${findable}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT ${SHORT_TERM_WALK})`);
    ctes.push(sql`${walk} AS MATERIALIZED (${postArm(sql`p.id IN (SELECT id FROM ${window}) AND ${match}`)})`);
    const walkAnswers = sql`((SELECT count(*) FROM ${walk}) >= ${cap}
                             OR (SELECT count(*) FROM ${window}) < ${SHORT_TERM_WALK})`;
    arms.push(sql`(SELECT * FROM ${walk} WHERE ${walkAnswers})`);
    arms.push(postArm(sql`${findable} AND ${match}`, sql`NOT ${walkAnswers}`));
  };
  if (wanted.has("posts")) textArms(false);
  if (wanted.has("comments")) textArms(true);

  const groupArm = (rank: number | SQL, match: SQL, gate: SQL = sql`TRUE`): SQL => arm(sql`
      SELECT 'group'::text AS result_type,
             gr.id::bigint AS id,
             ${typeof rank === "number" ? rankSql(rank) : rank} AS search_rank,
             ${noSortAt} AS sort_at,
             gr.name AS title,
             NULL::text AS body_html,
             gr.id::bigint AS group_id,
             gr.name AS group_name,
             gr.privacy_level::text AS privacy_level,
             NULL::text AS starts_at,
             NULL::boolean AS is_private,
             gr.created_at::text AS created_at,
             NULL::bigint AS author_id,
             NULL::text AS author_name,
             NULL::bigint AS author_avatar_upload_id,
             NULL::boolean AS author_is_bot,
             NULL::boolean AS author_name_verified,
             false AS is_anonymous,
             gr.cover_image_id::bigint AS cover_image_id,
             NULL::bigint AS root_id,
             NULL::text AS root_body_html
        FROM ${titleSource("group", sql`groups`, sql`gr`)}
       WHERE ${gate}
         AND gr.deleted_at IS NULL
         AND ${match}
         AND ${groupListed(sql`gr.id`, viewer)}
         AND ${keyset("group", rank, null, sql`gr.id`)}`);

  /**
   * A SCOPED SEARCH'S EVENTS: linked to the group, AND the group's content is
   * the viewer's to read. `eventListed` alone would let a public event that
   * also hangs off a Skjult group answer `?inGroup=` that group — saying to a
   * stranger that the group exists and holds it.
   */
  const inGroupEvents = inGroup == null
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM event_groups ieg
                   WHERE ieg.event_id = e.id AND ieg.group_id = ${inGroup})
          AND ${groupVisible(sql`${inGroup}::bigint`, viewer)}`;

  /**
   * A CANCELLED EVENT IS STILL FINDABLE, a soft-deleted one is not. The
   * cancellation is a fact about an event people may have been going to and
   * still need to find; a deletion is the row not existing.
   */
  const eventArm = (rank: number | SQL, match: SQL, gate: SQL = sql`TRUE`): SQL => arm(sql`
      SELECT 'event'::text AS result_type,
             e.id::bigint AS id,
             ${typeof rank === "number" ? rankSql(rank) : rank} AS search_rank,
             ${noSortAt} AS sort_at,
             e.title AS title,
             NULL::text AS body_html,
             NULL::bigint AS group_id,
             NULL::text AS group_name,
             NULL::text AS privacy_level,
             e.starts_at::text AS starts_at,
             e.is_private AS is_private,
             e.created_at::text AS created_at,
             NULL::bigint AS author_id,
             NULL::text AS author_name,
             NULL::bigint AS author_avatar_upload_id,
             NULL::boolean AS author_is_bot,
             NULL::boolean AS author_name_verified,
             false AS is_anonymous,
             NULL::bigint AS cover_image_id,
             NULL::bigint AS root_id,
             NULL::text AS root_body_html
        FROM ${titleSource("event", sql`events`, sql`e`)}
       WHERE ${gate}
         AND e.deleted_at IS NULL
         AND ${match}
         -- OSO-1643: plus a groupless event its organizer shows on Theta.
         AND ${eventFindable(sql`e.id`, sql`e.is_private`, viewer, eventRowSql("e"))}
         AND ${inGroupEvents}
         AND ${keyset("event", rank, null, sql`e.id`)}`);

  /**
   * NAMES. From three letters one scan ranks both tiers with a `CASE`. Under
   * three, the prefix tier is its own arm, MATERIALIZED so it runs once, and
   * the contains tier runs only if that arm came back short of `cap`: the
   * count is an uncorrelated subquery, which Postgres evaluates first and
   * uses as a one-time filter, so a full prefix arm means the contains scan
   * is never executed.
   */
  const nameArms = (
    name: string,
    column: SQL,
    build: (rank: number | SQL, match: SQL, gate?: SQL) => SQL,
  ) => {
    if (corpus) {
      column = titleHits ? sql`search_fold(${column})` : sql`sd.title`;
      if (full) {
        arms.push(build(sql`CASE WHEN ${column}=search_fold(${opts.term}) THEN 1.1
          WHEN ${column} LIKE ${prefix} THEN 1.0 ELSE 0.6 END`, titleHits ? sql`TRUE` : sql`${column} LIKE ${contains}`));
        return;
      }
    }
    if (full) {
      arms.push(build(
        sql`round((CASE WHEN ${column} ILIKE ${prefix} THEN 1.0 ELSE 0.6 END)::numeric, 6)`,
        sql`${column} ILIKE ${contains}`,
      ));
      return;
    }
    // nosemgrep: theta-drizzle-sql-raw-dynamic -- `name` is a CTE name; the two callers pass "group" and "event"
    const starts = sql.raw(`${name}_starts`);
    ctes.push(sql`${starts} AS MATERIALIZED (${build(1.0, sql`${column} ILIKE ${prefix}`)})`);
    arms.push(sql`(SELECT * FROM ${starts})`);
    arms.push(build(
      0.6,
      sql`${column} ILIKE ${contains} AND ${column} NOT ILIKE ${prefix}`,
      sql`(SELECT count(*) FROM ${starts}) < ${cap}`,
    ));
  };

  if (wanted.has("groups")) nameArms("group", sql`gr.name`, groupArm);
  if (wanted.has("events")) nameArms("event", sql`e.title`, eventArm);

  /**
   * PEOPLE (OSO-1427), in the same ranking as everything else (Niels,
   * 2026-11-11: a separate block on top read as odd). Only when asked for,
   * never for an anonymous viewer, never inside `inGroup`, never for a term
   * without a word of `PEOPLE_SEARCH_MIN_LENGTH` letters, as folded (`peopleTermLongEnough`).
   *
   * WHO CAN BE FOUND: everybody who can be reached (DS13: not deleted,
   * deactivated or staged; not suspended; not a bot), EXCEPT somebody who
   * restricted "Hvem kan skrive til dig" (`who_can_message`, OSO-1341): they
   * are found only by their contacts and people they share a group with, at
   * both restricted levels (Kontakter R13: at Kun kontakter a group member
   * still finds them, to send Tilføj som kontakt). The
   * app-store review account stays inside its own groups here as everywhere
   * (`messagingVerdict`), as the one searched for and as the one searching. A
   * block, either way round, hides the person outright. Never the viewer.
   *
   * THE RANK IS THE NAME TIERS', PLUS THE SHARED GROUPS, PLUS YOUR CONTACTS.
   * The name gives the base on the groups' and events' scale, word by word
   * since OSO-2363 (`peopleNameTier`, each typed word the start of a word of
   * the name, Danish letters folded): 1.1 for the whole name, 1.0 when it
   * starts with what was typed, 0.8 when its first word starts with the first
   * typed word, 0.7 for any other word (a person's surname is as good a
   * handle as their first name). On top
   * comes 0.1 × w / (1 + w), where w = Σ 1/member_count over the groups the
   * two share (`sharesActiveGroupWith`'s rule: an active membership on both
   * seats in a group that is not deleted and the viewer may see). That is
   * under 0.1 for any w, so it orders people within their tier and never
   * lifts one into the next: somebody you share a small group with before
   * somebody you share a large one with, both before a stranger, all of
   * them next to the groups whose names match as well. Twelve places, so
   * two weights a page boundary falls between stay two keys.
   *
   * YOUR CONTACTS FIRST AMONG THE PEOPLE (Kontakter R15): one whole point on
   * top, which puts every contact above every other hit, as the web and the
   * app draw them (they show your matching contacts at once, before this
   * answers, at the top of the list). Your own relation, so it tells nobody
   * anything.
   *
   * NAME FIRST, WEIGHT AFTER (OSO-1480). The candidates are the reachable
   * people whose name matches the term, read once (MATERIALIZED) through the
   * trigram index on the folded name (drizzle/0236-0237), in the corpus mode too:
   * `search_documents.title` folds no ø, and the document is joined only to
   * say the person is findable. The shared-group weight is
   * then summed for THOSE people only, from their own memberships, rather than
   * over every active member of every group the viewer is in, each paying a
   * row-level-security check, before any name was looked at. The order is the
   * same: a person outside the candidates was never a hit.
   */
  if (wanted.has("users") && viewer != null && inGroup == null && peopleTermLongEnough(opts.term, PEOPLE_SEARCH_MIN_LENGTH)) {
    // MATERIALIZED, so each of the viewer's groups is counted ONCE. Inlined
    // into `people_peers`, `app_group_member_count` ran for every membership
    // row it joined, a count of the whole group each time: a viewer in a group
    // of 30,000 waited 28 s for "mette" (2,500 matches) at production's shape,
    // and "lisa" hit the 30 s ceiling. Materialized, 460 ms.
    ctes.push(sql`people_mine AS MATERIALIZED (
      SELECT m.group_id,
             1.0 / greatest(app_group_member_count(m.group_id), 1) AS weight
        FROM memberships m
        JOIN groups shared_g ON shared_g.id = m.group_id
       WHERE m.user_id = ${viewer}
         AND m.status = 'active'
         AND shared_g.deleted_at IS NULL
         -- Off: no shared groups, every weight 0, names alone (THETA_PEOPLE_YOU_KNOW).
         AND ${config().THETA_PEOPLE_YOU_KNOW ? sql`true` : sql`false`}
         AND ${groupVisible(sql`shared_g.id`, viewer)})`);
    ctes.push(sql`people_candidates AS MATERIALIZED (
      SELECT u.id
        FROM users u
        ${document("user", sql`u.id`)}
       WHERE ${peopleNameMatch(sql`u.name_fold`, opts.term)}
         AND u.id <> ${viewer}
         AND u.deleted_at IS NULL AND u.active AND NOT u.staged AND NOT u.is_bot AND NOT u.is_organisation
         AND (u.suspended_till IS NULL OR u.suspended_till < now()))`);
    ctes.push(sql`people_peers AS (
      SELECT p.user_id, sum(people_mine.weight) AS weight
        FROM memberships p
        JOIN people_mine ON people_mine.group_id = p.group_id
       WHERE p.status = 'active'
         AND p.user_id IN (SELECT pc.id FROM people_candidates pc)
       GROUP BY p.user_id)`);
    const weight = sql`coalesce(pp.weight, 0)`;
    const tier = peopleNameTier(sql`u.name_fold`, opts.term);
    const isContact = contactOfViewerSql(ctx, sql`u.id`);
    const rank = sql`round((CASE WHEN u.name_fold = (SELECT people_fold(${opts.term})) THEN 1.1
                                 WHEN ${tier} = 0 THEN 1.0
                                 WHEN ${tier} = 1 THEN 0.8
                                 ELSE 0.7 END
                            + 0.1 * ${weight} / (1 + ${weight})
                            + CASE WHEN ${isContact} THEN 1.0 ELSE 0 END)::numeric, 12)`;
    // The best `PEOPLE_SEARCH_MAX` first, THEN the cursor: the cap is on the
    // term, so no number of pages reaches past it.
    arms.push(arm(sql`
      SELECT * FROM (
      SELECT 'user'::text AS result_type,
             u.id::bigint AS id,
             ${rank} AS search_rank,
             ${noSortAt} AS sort_at,
             u.name AS title,
             NULL::text AS body_html,
             NULL::bigint AS group_id,
             NULL::text AS group_name,
             NULL::text AS privacy_level,
             NULL::text AS starts_at,
             NULL::boolean AS is_private,
             u.created_at::text AS created_at,
             u.id::bigint AS author_id,
             u.name AS author_name,
             u.avatar_upload_id::bigint AS author_avatar_upload_id,
             u.is_bot AS author_is_bot,
             u.name_verified AS author_name_verified,
             false AS is_anonymous,
             NULL::bigint AS cover_image_id,
             NULL::bigint AS root_id,
             NULL::text AS root_body_html
        FROM people_candidates pc
        JOIN users u ON u.id = pc.id
        LEFT JOIN people_peers pp ON pp.user_id = u.id
        LEFT JOIN user_profiles up ON up.user_id = u.id
       WHERE (
               pp.user_id IS NOT NULL
               OR ((coalesce(up.who_can_message, 'everyone') = 'everyone' OR ${isContact})
                   AND NOT u.review_account
                   AND NOT EXISTS (SELECT 1 FROM users me WHERE me.id = ${viewer} AND me.review_account))
             )
         AND NOT EXISTS (
               SELECT 1 FROM dm_blocks b
                WHERE (b.user_id = ${viewer} AND b.blocked_user_id = u.id)
                   OR (b.user_id = u.id AND b.blocked_user_id = ${viewer})
             )
       ORDER BY search_rank DESC, id DESC
       LIMIT ${PEOPLE_SEARCH_MAX}) people_found
       WHERE ${keyset("user", sql`people_found.search_rank`, null, sql`people_found.id`)}`));
  }

  if (arms.length === 0) return { rows: [], hasMore: false, last: null };

  const union = sql.join(arms, sql` UNION ALL `);

  // `limit + 1` is how `hasMore` is answered without a second COUNT (§1.3);
  // under `perType` every arm already brought at most N + 1.
  const fetch = perType == null ? opts.limit + 1 : cap * arms.length;

  const rows = await cancellable(ctx, opts.signal, () => ctx.tx.execute<{
    result_type: SearchResultType;
    id: string;
    search_rank: string;
    sort_key: string;
    title: string | null;
    body_html: string | null;
    group_id: string | null;
    group_name: string | null;
    privacy_level: SearchHitRow["privacyLevel"];
    starts_at: string | null;
    is_private: boolean | null;
    created_at: string;
    author_id: string | null;
    author_name: string | null;
    author_avatar_upload_id: string | null;
    author_is_bot: boolean | null;
    author_name_verified: boolean | null;
    is_anonymous: boolean;
    cover_image_id: string | null;
    root_id: string | null;
    root_body_html: string | null;
    member_count: number | null;
  }>(sql`
    WITH ${sql.join([...ctes, sql`hits AS (${union})`], sql`, `)},
         page AS (
           SELECT h.*
             FROM hits h
            ORDER BY h.search_rank DESC, h.result_type DESC, h.sort_at DESC, h.id DESC
            LIMIT ${fetch})
    -- The count runs for the page's groups only, after the cut: inside the
    -- union it would run for every name that matched.
    SELECT page.*,
           page.sort_at::text AS sort_key,
           CASE WHEN page.result_type = 'group'
                THEN app_group_member_count(page.id)::int END AS member_count
      FROM page
     ORDER BY page.search_rank DESC, page.result_type DESC, page.sort_at DESC, page.id DESC`)).catch((error: unknown) => {
    throw isQueryCancelled(error) ? new SearchCancelledError(error) : error;
  });

  let kept: (typeof rows)[number][];
  let hasMore: boolean;
  if (perType == null) {
    hasMore = rows.length >= fetch;
    kept = rows.slice(0, opts.limit);
  } else {
    const seen = new Map<string, number>();
    kept = rows.filter((row) => {
      const n = (seen.get(row.result_type) ?? 0) + 1;
      seen.set(row.result_type, n);
      return n <= perType;
    });
    hasMore = [...seen.values()].some((n) => n > perType);
  }
  const page = kept.map(
    (row): SearchHitRow => ({
      resultType: row.result_type,
      id: Number(row.id),
      rank: String(row.search_rank),
      sortAt: row.sort_key,
      title: row.title,
      bodyHtml: row.body_html,
      groupId: row.group_id == null ? null : Number(row.group_id),
      groupName: row.group_name,
      privacyLevel: row.privacy_level,
      startsAt: row.starts_at,
      isPrivate: row.is_private,
      createdAt: row.created_at,
      authorId: row.author_id == null ? null : Number(row.author_id),
      authorName: row.author_name,
      authorAvatarUploadId:
        row.author_avatar_upload_id == null ? null : Number(row.author_avatar_upload_id),
      authorIsBot: row.author_is_bot,
      authorNameVerified: row.author_name_verified,
      isAnonymous: row.is_anonymous,
      coverImageId: row.cover_image_id == null ? null : Number(row.cover_image_id),
      memberCount: row.member_count == null ? null : Number(row.member_count),
      rootPostId: row.root_id == null ? null : Number(row.root_id),
      rootBodyHtml: row.root_body_html,
    }),
  );

  const lastRow = page[page.length - 1];
  return {
    rows: page,
    hasMore,
    last:
      // A per-type page is not resumable: there is no one position to resume from.
      lastRow == null || perType != null
        ? null
        : {
            unpinned: true,
            key: packKey([lastRow.rank, lastRow.resultType, lastRow.sortAt]),
            id: lastRow.id,
          },
  };
}

/**
 * THE MATCHED PASSAGE OF EACH POST ON A SEARCH PAGE (OSO-499) — Danish
 * `ts_headline` over the post's plain text, the same `to_tsquery` the post arm
 * matched with, so the marked words are the ones that made it a hit.
 *
 * SEPARATE FROM `searchRanked`, AND ONLY FOR THE PAGE. `ts_headline` re-parses
 * the whole document and is the expensive half of full-text search; inside the
 * union it would run for every candidate row before the LIMIT. Here it runs for
 * the twenty that are shown. The text comes from the caller because it is the
 * RENDERED body flattened (`plainTextFromHtml`), not `body_raw`, whose
 * `@[42]` mentions and markdown would show through.
 */
export async function searchHeadlines(
  ctx: DataContext,
  tsQuery: string,
  docs: { id: number; text: string }[],
): Promise<Map<number, string>> {
  if (docs.length === 0) return new Map();
  const options =
    `StartSel=${HEADLINE_START}, StopSel=${HEADLINE_STOP}, ` +
    // ShortWord=0: by default the fragment drops words of three letters or
    // fewer at its ends ("Tak", "for", "vi"), which ate whole short posts.
    "MaxWords=25, MinWords=12, ShortWord=0, MaxFragments=1";
  const values = sql.join(
    docs.map((d) => sql`(${d.id}::bigint, ${d.text}::text)`),
    sql`, `,
  );
  const rows = await ctx.tx.execute<{ id: string; headline: string }>(sql`
    SELECT t.id, ts_headline('danish', t.body, ${prefixQuery(tsQuery)}, ${options}) AS headline
      FROM (VALUES ${values}) AS t(id, body)`);
  return new Map(rows.map((row) => [Number(row.id), row.headline]));
}

// Broadcasts, cursor-paged (D4 admits no exception for a small collection)

export interface BroadcastPage {
  rows: BroadcastRow[];
  hasMore: boolean;
  last: { unpinned: boolean; key: string; id: number } | null;
}

/**
 * Past broadcasts sent from one parent group, newest first.
 *
 * `created_at::text`, NOT the `Date` the row already carries: `timestamptz`
 * stores microseconds and a JavaScript `Date` holds milliseconds, so a keyset
 * bound minted from a `Date` silently drops every row that shares a
 * millisecond with the page boundary. `timestampKey` throws on a `Date` for
 * exactly this reason — see src/http/cursor.ts.
 */
export async function listBroadcastsPage(
  ctx: DataContext,
  parentGroupId: number,
  opts: { limit: number; after: { key: string; id: number } | null },
): Promise<BroadcastPage> {
  const fetch = opts.limit + 1;
  const after = opts.after
    ? sql` AND (b.created_at, b.id) < (${opts.after.key}::timestamptz, ${opts.after.id}::bigint)`
    : sql``;

  const rows = [
    ...(await ctx.tx.execute<BroadcastDetailRow & { created_at_text: string }>(sql`
      SELECT ${broadcastDetailColumns}, b.created_at::text AS created_at_text
        FROM broadcast_admin_details b
       WHERE b.parent_group_id = ${parentGroupId}${after}
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT ${fetch}`)),
  ];

  const hasMore = rows.length >= fetch;
  const page = rows.slice(0, opts.limit);
  const lastRow = page[page.length - 1];

  return {
    rows: page.map(toBroadcastRow),
    hasMore,
    last:
      lastRow == null
        ? null
        : {
            unpinned: true,
            key: timestampKey(lastRow.created_at_text),
            id: Number(lastRow.id),
          },
  };
}

// Feedback — the v1 submission, with attachments that are ROWS

/**
 * One feedback submission and its attachments, in one transaction.
 *
 * `voiceUrl` / `imageUrls` are written ALONGSIDE the references, not instead
 * of them: `src/routes/admin-feedback.ts` renders those two columns behind a
 * live screen until §4.1 Step 4 deletes `/theta/*`. The REFERENCE is the
 * record — it is what the `NO ACTION` foreign key protects from the orphan
 * reaper (DS5) — and the string is a bridge with a deletion date.
 */
export async function createFeedbackWithUploads(
  ctx: DataContext,
  input: {
    userId: number;
    message: string | null;
    voiceUploadId: number | null;
    clientInfo: string | null;
    voiceUrl: string | null;
    imageUploads: { uploadId: number; url: string }[];
  },
): Promise<{ id: number; createdAt: Date }> {
  const rows = await ctx.tx
    .insert(feedbacks)
    .values({
      userId: input.userId,
      message: input.message,
      voiceUploadId: input.voiceUploadId,
      clientInfo: input.clientInfo,
      voiceUrl: input.voiceUrl,
      imageUrls:
        input.imageUploads.length > 0
          ? input.imageUploads.map((u) => u.url)
          : null,
    })
    // The row's OWN `created_at`, not `new Date()` in the route: the receipt
    // must carry the timestamp the triage queue will order by, or a client
    // that renders "sendt kl. …" disagrees with the admin screen by a few
    // milliseconds and by a whole time zone if the two clocks ever differ.
    // `RETURNING` is legal here because `feedbacks_read` (drizzle/0019) admits
    // the author of the row.
    .returning({ id: feedbacks.id, createdAt: feedbacks.createdAt });

  const id = rows[0]?.id;
  if (id == null) throw new Error("feedback insert returned no row");

  if (input.imageUploads.length > 0) {
    await ctx.tx.insert(feedbackUploads).values(
      input.imageUploads.map((upload, position) => ({
        feedbackId: id,
        uploadId: upload.uploadId,
        position,
      })),
    );
  }

  return { id, createdAt: rows[0]!.createdAt };
}

// Feedback triage, cursor-paged (ruling O-20b — this half is ported for real)

export interface FeedbackV1Row {
  id: number;
  userId: number | null;
  userName: string | null;
  userAvatarUploadId: number | null;
  userNameVerified: boolean | null;
  userEmail: string | null;
  /** The submitter's UI language: the reply mail is written in it. */
  userLocale: Locale | null;
  message: string | null;
  voiceUploadId: number | null;
  voiceUrl: string | null;
  imageUrls: string[];
  imageUploadIds: number[];
  createdAt: Date;
  status: "open" | "solved" | "ignored";
  linearIssueIdentifier: string | null;
  linearIssueUrl: string | null;
  transcript: string | null;
  transcribedAt: Date | null;
  replySubject: string | null;
  replyBody: string | null;
  repliedAt: Date | null;
  repliedById: number | null;
  clientInfo: string | null;
  fixedAt: Date | null;
  fixReplyDismissedAt: Date | null;
  /** In the "Fikset – mangler svar" queue — `AWAITING_FIX_REPLY`. */
  awaitingFixReply: boolean;
}

/**
 * "FIXED, NOT YET TOLD" (drizzle/0132): the Linear sync saw the issue
 * completed and moved the row to `solved`, nobody has replied SINCE, and no
 * admin has said no reply is needed. Reopening a row takes it out (status).
 */
const AWAITING_FIX_REPLY = sql`(
  ${feedbacks.status} = 'solved'
  AND ${feedbacks.fixedAt} IS NOT NULL
  AND ${feedbacks.fixReplyDismissedAt} IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM feedback_replies r
     WHERE r.feedback_id = ${feedbacks.id}
       AND r.created_at >= ${feedbacks.fixedAt}
  )
)`;

/**
 * The columns the v1 representation is built from.
 *
 * NO `users.username` — O-21 removed it from the wire and O-22 dropped the
 * column (drizzle/0023). The author is `{id, name, avatarUploadId}`, which is
 * what `userSummary()` takes.
 *
 * The image ids come back as an aggregated array rather than a second query:
 * the alternative is one round trip per row, which is the N+1 the page-assembly
 * rule exists to prevent.
 */
const FEEDBACK_V1_COLUMNS = {
  id: feedbacks.id,
  userId: feedbacks.userId,
  userName: users.name,
  userAvatarUploadId: users.avatarUploadId,
  userNameVerified: users.nameVerified,
  userEmail: users.email,
  userLocale: users.locale,
  message: feedbacks.message,
  voiceUploadId: feedbacks.voiceUploadId,
  voiceUrl: feedbacks.voiceUrl,
  imageUrls: feedbacks.imageUrls,
  imageUploadIds: sql<
    number[] | null
  >`(SELECT array_agg(fu.upload_id ORDER BY fu.position, fu.upload_id)
       FROM feedback_uploads fu WHERE fu.feedback_id = ${feedbacks.id})`,
  createdAt: feedbacks.createdAt,
  createdAtText: sql<string>`${feedbacks.createdAt}::text`,
  status: feedbacks.status,
  linearIssueIdentifier: feedbacks.linearIssueIdentifier,
  linearIssueUrl: feedbacks.linearIssueUrl,
  transcript: feedbacks.transcript,
  transcribedAt: feedbacks.transcribedAt,
  replySubject: feedbacks.replySubject,
  replyBody: feedbacks.replyBody,
  repliedAt: feedbacks.repliedAt,
  repliedById: feedbacks.repliedById,
  clientInfo: feedbacks.clientInfo,
  fixedAt: feedbacks.fixedAt,
  fixReplyDismissedAt: feedbacks.fixReplyDismissedAt,
  awaitingFixReply: sql<boolean>`${AWAITING_FIX_REPLY}`,
} as const;

function shapeFeedbackV1(row: Record<string, unknown>): FeedbackV1Row {
  return {
    ...(row as unknown as FeedbackV1Row),
    imageUrls: (row["imageUrls"] as string[] | null) ?? [],
    imageUploadIds: ((row["imageUploadIds"] as number[] | null) ?? []).map(Number),
    awaitingFixReply: row["awaitingFixReply"] === true,
  };
}

/**
 * The free-text predicate: the submission's own words OR its author's name.
 *
 * LEFT-joined, and that is load-bearing — `feedbacks.user_id` is
 * `ON DELETE SET NULL`, so a submission outlives its author and must still
 * match on its own message. An inner join would silently hide exactly the rows
 * nobody is left to ask about.
 *
 * `username` is NOT one of the columns searched any more (O-22): a triaging
 * admin can only have seen a name.
 *
 * NO `ESCAPE` CLAUSE, DELIBERATELY. `escapeLike()` prefixes `%`, `_` and `\`
 * with a backslash, and a backslash is Postgres' DEFAULT `LIKE` escape
 * character — which is what this arm and `searchRanked` in this file have
 * always relied on. Writing the clause out was only ever a way to
 * get it wrong, and it was: `ESCAPE '\'` inside a TEMPLATE LITERAL is
 * `ESCAPE ''` (in a template literal `\'` is the escape sequence for `'`),
 * Postgres reads an empty escape string as "escaping DISABLED", and every term
 * containing `_`, `%` or `\` then matched the wrong rows — a search for
 * `linear_issue` answered 200 with an empty page for a row that says exactly
 * that. Do not put it back.
 */
function feedbackV1Search(query: string): SQL {
  const term = `%${escapeLike(query)}%`;
  return sql`(
    ${feedbacks.message} ILIKE ${term}
    OR ${feedbacks.transcript} ILIKE ${term}
    OR ${users.name} ILIKE ${term}
  )`;
}

export interface FeedbackV1Filter {
  status: "open" | "solved" | "ignored" | null;
  /** Only submissions with no Linear issue yet. */
  hasLinearIssue: boolean | null;
  query: string;
  /** Only the "Fikset – mangler svar" queue. */
  awaitingFixReply?: boolean;
}

export interface FeedbackV1Page {
  rows: FeedbackV1Row[];
  hasMore: boolean;
  last: { unpinned: boolean; key: string; id: number } | null;
}

/**
 * EVERY FILTER A FEEDBACK QUERY NARROWS BY, WRITTEN ONCE.
 *
 * The triage facets are only allowed to exist because they run the same
 * predicate as the list they face (see `feedbackStatusCounts`), and both used
 * to write that predicate out separately. Nothing enforced the correspondence:
 * a THIRD filter added to the list would silently not reach the counts, and
 * the tab numbers would lie without failing anything (OSO-483).
 *
 * `status` IS DELIBERATELY NOT HERE, and the argument type says so. The list
 * narrows by it; the facet count GROUPS by it and must not narrow — a facet
 * that applied its own status would answer "3 open" under the open tab and
 * "0 open" under the solved one. That is the one asymmetry between the two
 * callers, so it is the one condition either of them adds for itself.
 */
function feedbackConditions(filter: Omit<FeedbackV1Filter, "status">): SQL[] {
  const conditions: SQL[] = [];
  if (filter.hasLinearIssue === true) {
    conditions.push(sql`${feedbacks.linearIssueIdentifier} IS NOT NULL`);
  }
  if (filter.hasLinearIssue === false) {
    conditions.push(sql`${feedbacks.linearIssueIdentifier} IS NULL`);
  }
  if (filter.query) conditions.push(feedbackV1Search(filter.query));
  return conditions;
}

export async function listFeedbacksPage(
  ctx: DataContext,
  filter: FeedbackV1Filter,
  opts: { limit: number; after: { key: string; id: number } | null },
): Promise<FeedbackV1Page> {
  const conditions = feedbackConditions(filter);
  if (filter.status) conditions.push(eq(feedbacks.status, filter.status)!);
  if (filter.awaitingFixReply) conditions.push(AWAITING_FIX_REPLY);
  if (opts.after) {
    conditions.push(
      sql`(${feedbacks.createdAt}, ${feedbacks.id}) < (${opts.after.key}::timestamptz, ${opts.after.id}::bigint)`,
    );
  }

  const fetch = opts.limit + 1;
  const rows = await ctx.tx
    .select(FEEDBACK_V1_COLUMNS)
    .from(feedbacks)
    .leftJoin(users, eq(users.id, feedbacks.userId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(feedbacks.createdAt), desc(feedbacks.id))
    .limit(fetch);

  const hasMore = rows.length >= fetch;
  const page = rows.slice(0, opts.limit);
  const lastRow = page[page.length - 1];

  return {
    rows: page.map((row) => shapeFeedbackV1(row as Record<string, unknown>)),
    hasMore,
    last:
      lastRow == null
        ? null
        : {
            unpinned: true,
            key: timestampKey(lastRow.createdAtText),
            id: Number(lastRow.id),
          },
  };
}

/**
 * THE TRIAGE FACETS — one grouped read, not four counted lists (OSO-433)
 * `GET /admin/feedbacks/counts` is the aggregate beside the cursor-paged list,
 * and the whole reason it is allowed to exist is that it runs THE SAME
 * PREDICATE — `feedbackConditions`, the literal function `listFeedbacksPage`
 * calls, so a tab's number and the page behind it are answers to one question
 * by construction rather than by two authors agreeing.
 *
 * `status` cannot be passed at all: it is the field being faceted, and
 * narrowing by it would answer "3 open" under the open tab and "0 open" under
 * the solved one. Every other filter narrows, and gets here for free.
 *
 * ONE `GROUP BY`, so the four numbers come from one snapshot. Four `count(*)`
 * statements would be four snapshots and could not add up.
 */
export async function feedbackStatusCounts(
  ctx: DataContext,
  filter: Omit<FeedbackV1Filter, "status">,
): Promise<Record<"open" | "solved" | "ignored" | "awaitingFixReply", number>> {
  const conditions = feedbackConditions(filter);

  const rows = await ctx.tx
    .select({
      status: feedbacks.status,
      count: sql<number>`count(*)::int`,
      // The fifth number, from the same snapshot as the other four.
      awaiting: sql<number>`(count(*) FILTER (WHERE ${AWAITING_FIX_REPLY}))::int`,
    })
    .from(feedbacks)
    // The same LEFT JOIN the list uses, and for the same reason: the free-text
    // predicate reaches `users.name`, and a submission outlives its author.
    .leftJoin(users, eq(users.id, feedbacks.userId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .groupBy(feedbacks.status);

  const counts = { open: 0, solved: 0, ignored: 0, awaitingFixReply: 0 };
  for (const row of rows) {
    counts[row.status] = Number(row.count);
    counts.awaitingFixReply += Number(row.awaiting);
  }
  return counts;
}

export async function findFeedbackV1(
  ctx: DataContext,
  id: number,
): Promise<FeedbackV1Row | null> {
  const rows = await ctx.tx
    .select(FEEDBACK_V1_COLUMNS)
    .from(feedbacks)
    .leftJoin(users, eq(users.id, feedbacks.userId))
    .where(eq(feedbacks.id, id))
    .limit(1);

  const row = rows[0];
  return row ? shapeFeedbackV1(row as Record<string, unknown>) : null;
}

/**
 * THE SYNC'S CANDIDATE SET, ONE BATCH AT A TIME (v1)
 * The legacy route's version, deleted with it, read the WHOLE set and then
 * made one Linear round trip per candidate inside a single request. With 200
 * linked open rows that is 200 sequential HTTP calls behind one click, and
 * there is no way to resume the run that timed out.
 *
 * `POST /admin/feedbacks/sync-linear` is a COLLECTION action, so D4 applies to
 * it like every other collection: the caller gets a page, a `nextCursor`, and
 * the ability to walk the backlog in bounded requests. This is the query
 * behind that — the candidates AFTER a given id, ordered by id ascending, with
 * one extra row fetched so `hasMore` is honest rather than a second COUNT.
 *
 * ASCENDING, and by ID rather than by `created_at`. The set SHRINKS as the
 * sync works — a row that moves to `solved` stops being open and drops out —
 * so a descending or timestamp-keyed walk would have rows moving across the
 * cursor beneath it. `id` is immutable, so a page boundary means the same
 * thing on the second request as on the first. It is NOT monotonic since
 * OSO-883 (random ids): a feedback filed mid-walk may land behind the cursor
 * and wait for the next run, which a periodic sync can afford.
 */
export async function feedbacksAwaitingLinearSyncPage(
  ctx: DataContext,
  opts: { limit: number; afterId: number | null },
): Promise<{
  rows: { id: number; linearIssueIdentifier: string }[];
  hasMore: boolean;
}> {
  const conditions: SQL[] = [
    eq(feedbacks.status, "open")!,
    sql`${feedbacks.linearIssueIdentifier} IS NOT NULL`,
  ];
  if (opts.afterId != null) {
    conditions.push(sql`${feedbacks.id} > ${opts.afterId}::bigint`);
  }

  const fetch = opts.limit + 1;
  const rows = await ctx.tx
    .select({
      id: feedbacks.id,
      linearIssueIdentifier: feedbacks.linearIssueIdentifier,
    })
    .from(feedbacks)
    .where(and(...conditions))
    .orderBy(asc(feedbacks.id))
    .limit(fetch);

  const hasMore = rows.length >= fetch;
  return {
    rows: rows.slice(0, opts.limit).map((row) => ({
      id: Number(row.id),
      // Never null: the WHERE clause says so. Narrowed rather than asserted so
      // a future widening of that clause is a type error here.
      linearIssueIdentifier: row.linearIssueIdentifier ?? "",
    })),
    hasMore,
  };
}

// ---------------------------------------------------------------------------
// Group-bot tools — modules/llm-bot/tools/{search-group,scoreboard}.ts
// ---------------------------------------------------------------------------

export interface GroupPostHit {
  id: number;
  title: string | null;
  bodyHtml: string;
  createdAt: string;
}

/**
 * The bot's "search this group's feed" tool. `searchRanked`'s post arm,
 * narrowed to one group and with the tsvector predicate repeated VERBATIM
 * (`posts_search_danish_idx`'s partial index, drizzle/0005 — drop a clause
 * and this scans every post on the platform, same trap that function's own
 * header names). ROOT POSTS ONLY, same as that index: a reply is reachable
 * from its root's `replyCount`/thread, not a second arm here.
 *
 * `groupVisible` stays in the predicate even though the bot's own membership
 * already answers "may it see this group" — RLS is not the only line of
 * defence anywhere else in this file, and it costs nothing against one group.
 */
export async function searchGroupPosts(
  ctx: DataContext,
  input: { groupId: number; tsQuery: string; limit: number },
): Promise<GroupPostHit[]> {
  const rows = await ctx.tx
    .select({
      id: posts.id,
      title: posts.title,
      bodyHtml: posts.bodyHtml,
      createdAt: posts.createdAt,
    })
    .from(posts)
    .where(
      and(
        eq(posts.groupId, input.groupId),
        isNull(posts.deletedAt),
        isNull(posts.hiddenAt),
        isNull(posts.parentId),
        eq(posts.containerType, "group"),
        sql`to_tsvector('danish', ${posts.bodyRaw}) @@ to_tsquery('danish', ${input.tsQuery})`,
        groupVisible(posts.groupId, ctx.viewer.id),
      ),
    )
    .orderBy(desc(posts.bumpedAt))
    .limit(input.limit);

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    bodyHtml: row.bodyHtml,
    createdAt: row.createdAt.toISOString(),
  }));
}

export interface ScoreboardRow {
  userId: number;
  name: string | null;
  postCount: number;
  wordCount: number;
}

/**
 * Word count per author, one group, an arbitrary date range — the bot's
 * "who's been most active" tool. Posts AND replies: they are one table
 * (`container_type = 'group'`, root or not), unlike `searchGroupPosts`'s
 * root-only scope, because a scoreboard that ignored every comment would
 * undercount the group's most talkative repliers.
 *
 * Word count is `regexp_split_to_table` over stripped-of-tags `body_raw`,
 * not `body_html`: HTML would count `<p>`/`<img src=…>` as words the author
 * never typed.
 *
 * AN EMPTY BODY IS ZERO WORDS, which needs saying because the obvious
 * expression says one: `regexp_split_to_array('', '\s+')` is `{''}`, an array
 * of length 1, so every image-only and attachment-only post credited its
 * author with a word they did not write and `GREATEST(0, …)` could not rescue
 * it. Tested first, not assumed — the scoreboard is a number the bot reads out
 * to the group, and a member notices when it is wrong.
 *
 * ANONYMOUS POSTS ARE EXCLUDED ENTIRELY rather than counted under their
 * author's name. The bot reads this list out loud, and "Mette har skrevet
 * mest" over a total that includes three posts Mette chose to sign as Anonym
 * hands the group exactly the fact anonymity exists to withhold — the same
 * rule `contentRepo.replyChainForBot` applies to the reply context. Counting
 * them under an "Anonym" row instead would be no better: with one anonymous
 * author in a small group, a total is a fingerprint.
 */
export async function groupActivityScoreboard(
  ctx: DataContext,
  input: { groupId: number; from: Date; to: Date; limit: number },
): Promise<ScoreboardRow[]> {
  const rows = await ctx.tx.execute<{
    author_id: string | number;
    name: string | null;
    post_count: string | number;
    word_count: string | number;
  }>(sql`
    SELECT p.author_id,
           u.name,
           count(*) AS post_count,
           sum(
             CASE
               WHEN btrim(p.body_raw) = '' THEN 0
               ELSE array_length(regexp_split_to_array(btrim(p.body_raw), '\\s+'), 1)
             END
           ) AS word_count
      FROM posts p
      JOIN users u ON u.id = p.author_id
     WHERE p.group_id = ${input.groupId}
       AND p.container_type = 'group'
       AND p.deleted_at IS NULL
       AND p.hidden_at IS NULL
       AND p.author_id IS NOT NULL
       AND NOT p.is_anonymous
       AND p.published_at BETWEEN ${input.from.toISOString()} AND ${input.to.toISOString()}
       AND ${groupVisible(sql`p.group_id`, ctx.viewer.id)}
     GROUP BY p.author_id, u.name
     ORDER BY word_count DESC
     LIMIT ${input.limit}
  `);

  return rows.map((row) => ({
    userId: Number(row.author_id),
    name: row.name,
    postCount: Number(row.post_count),
    wordCount: Number(row.word_count),
  }));
}
