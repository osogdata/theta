import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { contentReports, groups, ILLEGAL_CONTENT_CATEGORIES } from "../db/schema/index.ts";
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
import type { AttachmentRow } from "./content.ts";
import type { DataContext } from "./context.ts";

export { ILLEGAL_CONTENT_CATEGORIES };

/**
 * POSTS AND COMMENTS REPORTED TO THETA AS ILLEGAL (OSO-1594, drizzle/0155).
 *
 * RLS keeps every row to its reporter and Theta's staff, so nothing here
 * can hand one to a group's admins or moderators. The queue reads neither
 * `posts` nor `groups`: a site admin holds no seat in a private group, and the
 * report outlives both (a deleted group takes its posts with it), so what it
 * is about comes off the report row.
 */

export type IllegalContentCategory = (typeof ILLEGAL_CONTENT_CATEGORIES)[number];

export interface ContentReportRow {
  id: number;
  postId: number;
  rootPostId: number;
  kind: "post" | "comment";
  groupId: number;
  groupName: string;
  eventId: number | null;
  /** NULL once the reporter's account is erased. */
  reportedById: number | null;
  category: IllegalContentCategory;
  body: string | null;
  status: "pending" | "handled" | "dismissed";
  createdAt: Date;
  /** The content's author; NULL once their account is erased. */
  reportedUserId: number | null;
  /** OSO-1595: what was reported, copied when it was filed. */
  snapshotTitle: string | null;
  snapshotBodyHtml: string | null;
  /** Which removal closed it; NULL while pending and when dismissed. */
  outcome: "hidden" | "deleted" | null;
  note: string | null;
  /** Sent to the reporter with a dismissal. */
  reply: string | null;
  handledAt: Date | null;
}

const columns = {
  id: contentReports.id,
  postId: contentReports.postId,
  rootPostId: contentReports.rootPostId,
  kind: contentReports.kind,
  groupId: contentReports.groupId,
  groupName: contentReports.groupName,
  eventId: contentReports.eventId,
  reportedById: contentReports.reportedById,
  category: contentReports.category,
  body: contentReports.body,
  status: contentReports.status,
  createdAt: contentReports.createdAt,
  reportedUserId: contentReports.reportedUserId,
  snapshotTitle: contentReports.snapshotTitle,
  snapshotBodyHtml: contentReports.snapshotBodyHtml,
  outcome: contentReports.outcome,
  note: contentReports.note,
  reply: contentReports.reply,
  handledAt: contentReports.handledAt,
};

/** Whether this person has already reported this post or comment as illegal. */
export async function reportExists(ctx: DataContext, postId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(contentReports)
    .where(and(eq(contentReports.postId, postId), eq(contentReports.reportedById, userId)))
    .limit(1);
  return rows.length > 0;
}

/** How many this person has filed since `since`, for the daily cap. */
export async function countCreatedSince(ctx: DataContext, userId: number, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(contentReports)
    .where(and(eq(contentReports.reportedById, userId), gte(contentReports.createdAt, since)));
  return rows[0]?.n ?? 0;
}

/**
 * File one. `null` when the one-per-person index refused it: a second request
 * racing the first, which the route answers as the duplicate it is.
 */
export async function createReport(
  ctx: DataContext,
  input: {
    postId: number;
    rootPostId: number;
    kind: "post" | "comment";
    groupId: number;
    eventId: number | null;
    userId: number;
    /** The content's author; NULL when their account is already gone. */
    reportedUserId: number | null;
    category: IllegalContentCategory;
    body: string | null;
  },
): Promise<ContentReportRow | null> {
  const { userId, ...rest } = input;
  const rows = await ctx.tx
    .insert(contentReports)
    .values({
      ...rest,
      reportedById: userId,
      // Written down now: the report must still say which group once it is gone.
      // OSO-1643: a groupless event's discussion is in no group the reporter
      // can see (the host group is hidden), so it says which event instead.
      groupName: sql<string>`COALESCE(
        (SELECT ${groups.name} FROM ${groups} WHERE ${groups.id} = ${input.groupId}),
        (SELECT crv.title FROM events crv WHERE crv.id = ${input.eventId} AND crv.groupless),
        '')`,
      // OSO-1595: the copy of what was reported, taken by the statement that
      // files it (as a flag's), so no later edit, delete or account erasure
      // takes the evidence with it. Read as the reporter, who can read it.
      snapshotTitle: sql<string | null>`(SELECT p.title FROM posts p WHERE p.id = ${input.postId})`,
      snapshotBodyHtml: sql<string | null>`(SELECT p.body_html FROM posts p WHERE p.id = ${input.postId})`,
    })
    .onConflictDoNothing()
    .returning(columns);
  return rows[0] ?? null;
}

/** Where an item in the staff queue stands: open, or what closed it. */
export type ReportedContentState = "open" | "hidden" | "deleted" | "dismissed";
export const REPORTED_CONTENT_STATES = ["open", "hidden", "deleted", "dismissed"] as const;

export interface ReportedContentItem {
  postId: number;
  lastReportedAt: Date;
  state: ReportedContentState;
  /** Every report on it, newest first. */
  reports: ContentReportRow[];
}

/**
 * THE STAFF QUEUE, ONE ITEM PER REPORTED POST OR COMMENT, newest report first,
 * cursor-paged on `(lastReportedAt DESC, postId DESC)`.
 *
 * An item is `open` while any report on it is pending. Otherwise it takes the
 * report closed last: `hidden` or `deleted` by its outcome, `dismissed` when
 * that was dismissed. A report closed by hand with no outcome counts as
 * `deleted`: those were closed after the group's admin deleted the content.
 * `all` lists every item.
 *
 * NEVER A REPORT ABOUT ITS READER: a site admin's own post may be the one
 * reported, and they would otherwise read who reported it. (`IS DISTINCT
 * FROM`: an erased author is NULL, and that report is listed.)
 */
export async function listReportedContentPage(
  ctx: DataContext,
  opts: { state: ReportedContentState | "all"; limit: number; after: CursorPosition | null },
): Promise<{ items: ReportedContentItem[]; hasMore: boolean; last: CursorPosition | null }> {
  const mine = sql`${contentReports.reportedUserId} IS DISTINCT FROM ${ctx.viewer.id}`;
  const stateFilter = opts.state === "all" ? sql`TRUE` : sql`state = ${opts.state}`;
  const cursor = opts.after
    ? sql`(last_at < ${opts.after.key}::timestamptz OR (last_at = ${opts.after.key}::timestamptz AND post_id < ${opts.after.id}))`
    : sql`TRUE`;
  const heads = (await ctx.tx.execute(sql`
    WITH items AS (
      SELECT ${contentReports.postId} AS post_id,
             max(${contentReports.createdAt}) AS last_at,
             CASE WHEN bool_or(${contentReports.status} = 'pending') THEN 'open'
                  ELSE (array_agg(
                          CASE WHEN ${contentReports.status} = 'dismissed' THEN 'dismissed'
                               ELSE COALESCE(${contentReports.outcome}, 'deleted') END
                          ORDER BY ${contentReports.handledAt} DESC NULLS LAST, ${contentReports.id} DESC))[1]
             END AS state
        FROM ${contentReports}
       WHERE ${mine}
       GROUP BY ${contentReports.postId}
    )
    SELECT post_id, last_at, last_at::text AS sort_key, state
      FROM items
     WHERE ${stateFilter} AND ${cursor}
     ORDER BY last_at DESC, post_id DESC
     LIMIT ${opts.limit + 1}`)) as unknown as {
    post_id: number | string;
    last_at: Date | string;
    sort_key: string;
    state: ReportedContentState;
  }[];

  const hasMore = heads.length > opts.limit;
  const page = [...heads].slice(0, opts.limit);
  const postIds = page.map((h) => Number(h.post_id));
  const rows =
    postIds.length === 0
      ? []
      : await ctx.tx
          .select(columns)
          .from(contentReports)
          .where(and(inArray(contentReports.postId, postIds), mine))
          .orderBy(desc(contentReports.createdAt), desc(contentReports.id));
  const byPost = new Map<number, ContentReportRow[]>();
  for (const row of rows) {
    const list = byPost.get(row.postId) ?? [];
    list.push(row);
    byPost.set(row.postId, list);
  }
  const tail = page[page.length - 1];
  return {
    items: page.map((h) => ({
      postId: Number(h.post_id),
      lastReportedAt: new Date(h.last_at),
      state: h.state,
      reports: byPost.get(Number(h.post_id)) ?? [],
    })),
    hasMore,
    last: tail === undefined ? null : { unpinned: false, key: timestampKey(tail.sort_key), id: Number(tail.post_id) },
  };
}

/* The staff's verdicts (OSO-1595, drizzle/0182) */

/** One report, for the staff routes. Never one about the reader's own content. */
export async function findReport(ctx: DataContext, id: number): Promise<ContentReportRow | null> {
  const rows = await ctx.tx
    .select(columns)
    .from(contentReports)
    .where(and(eq(contentReports.id, id), sql`${contentReports.reportedUserId} IS DISTINCT FROM ${ctx.viewer.id}`))
    .limit(1);
  return rows[0] ?? null;
}

export interface StaffPostState {
  authorId: number | null;
  parentId: number | null;
  groupId: number;
  title: string | null;
  bodyRaw: string;
  hiddenAt: Date | null;
  staffHiddenAt: Date | null;
  deletedAt: Date | null;
  /** Posted anonymously: the author is never named to the group (OSO-1663). */
  isAnonymous: boolean;
}

const idArray = (ids: readonly number[]) => sql`${`{${ids.map((id) => Math.trunc(id)).join(",")}}`}::bigint[]`;
const dateOf = (v: Date | string | null): Date | null => (v == null ? null : new Date(v));

/**
 * The reported posts as they are now, read past RLS for a site admin (a seat
 * in the group is not needed: `app_staff_post_states`). Empty for anybody
 * else. A post missing from the map is gone (its group was deleted).
 */
export async function staffPostStates(
  ctx: DataContext,
  postIds: readonly number[],
): Promise<Map<number, StaffPostState>> {
  if (postIds.length === 0) return new Map();
  const rows = (await ctx.tx.execute(sql`
    SELECT post_id, author_id, parent_id, group_id, title, body_raw, hidden_at, staff_hidden_at, deleted_at, is_anonymous
      FROM app_staff_post_states(${idArray(postIds)})`)) as unknown as {
    post_id: number | string;
    author_id: number | string | null;
    parent_id: number | string | null;
    group_id: number | string;
    title: string | null;
    body_raw: string;
    hidden_at: Date | string | null;
    staff_hidden_at: Date | string | null;
    deleted_at: Date | string | null;
    is_anonymous: boolean;
  }[];
  return new Map(
    [...rows].map((r) => [
      Number(r.post_id),
      {
        authorId: r.author_id == null ? null : Number(r.author_id),
        parentId: r.parent_id == null ? null : Number(r.parent_id),
        groupId: Number(r.group_id),
        title: r.title,
        bodyRaw: r.body_raw,
        hiddenAt: dateOf(r.hidden_at),
        staffHiddenAt: dateOf(r.staff_hidden_at),
        deletedAt: dateOf(r.deleted_at),
        isAnonymous: r.is_anonymous === true,
      },
    ]),
  );
}

/**
 * The reported posts' attachments as they are now, ready ones only, read past
 * RLS for a site admin (`app_staff_post_attachments`, drizzle/0183). Empty for
 * anybody else, and for a post that is gone. Nothing of them is copied.
 */
export async function staffAttachmentsFor(
  ctx: DataContext,
  postIds: readonly number[],
): Promise<Map<number, AttachmentRow[]>> {
  const byPost = new Map<number, AttachmentRow[]>();
  if (postIds.length === 0) return byPost;
  const rows = (await ctx.tx.execute(sql`
    SELECT id, post_id, upload_id, position, kind, status, host, url, filename, extension, content_type,
           filesize, width, height, duration_seconds, waveform, unplayable, alt_text
      FROM app_staff_post_attachments(${idArray(postIds)})`)) as unknown as {
    id: number | string;
    post_id: number | string;
    upload_id: number | string;
    position: number;
    kind: AttachmentRow["kind"];
    status: AttachmentRow["status"];
    host: AttachmentRow["host"];
    url: string;
    filename: string;
    extension: string | null;
    content_type: string | null;
    filesize: number | string;
    width: number | null;
    height: number | null;
    duration_seconds: number | null;
    waveform: number[] | null;
    unplayable: boolean;
    alt_text: string | null;
  }[];
  for (const r of rows) {
    const postId = Number(r.post_id);
    const list = byPost.get(postId) ?? [];
    list.push({
      id: Number(r.id),
      postId,
      uploadId: Number(r.upload_id),
      position: r.position,
      kind: r.kind,
      status: r.status,
      host: r.host,
      url: r.url,
      filename: r.filename,
      extension: r.extension,
      contentType: r.content_type,
      filesize: Number(r.filesize),
      width: r.width,
      height: r.height,
      durationSeconds: r.duration_seconds,
      waveform: r.waveform,
      unplayable: r.unplayable === true,
      altText: r.alt_text,
    });
    byPost.set(postId, list);
  }
  return byPost;
}

/** Hide or delete as Theta. `false` when it was already removed by Theta or deleted. */
export async function staffRemovePost(
  ctx: DataContext,
  postId: number,
  action: "hidden" | "deleted",
  reason: string,
): Promise<boolean> {
  const rows = (await ctx.tx.execute(
    sql`SELECT app_staff_remove_post(${postId}::bigint, ${action}, ${reason}) AS changed`,
  )) as unknown as { changed: boolean }[];
  return [...rows][0]?.changed === true;
}

/** Undo Theta's hide. `false` when there was none to undo. */
export async function staffUnhidePost(ctx: DataContext, postId: number): Promise<boolean> {
  const rows = (await ctx.tx.execute(sql`SELECT app_staff_unhide_post(${postId}::bigint) AS changed`)) as unknown as {
    changed: boolean;
  }[];
  return [...rows][0]?.changed === true;
}

/** The group's admins and moderators, parent-group admins included, read past RLS for a site admin. */
export async function staffGroupModeratorIds(ctx: DataContext, groupId: number): Promise<number[]> {
  const rows = (await ctx.tx.execute(
    sql`SELECT app_staff_group_moderator_ids AS id FROM app_staff_group_moderator_ids(${groupId}::bigint)`,
  )) as unknown as { id: number | string }[];
  return [...rows].map((r) => Number(r.id));
}

/**
 * Close every PENDING report the verdict covers, and return them (their
 * reporters are told). `scope.rootPostId`: a root and every comment in its
 * thread, which the thread rule withdraws with it; `scope.postId`: that one.
 */
export async function closePendingReports(
  ctx: DataContext,
  scope: { postId: number } | { rootPostId: number },
  verdict: { status: "handled" | "dismissed"; outcome: "hidden" | "deleted" | null; note: string | null; reply?: string | null },
): Promise<ContentReportRow[]> {
  const where =
    "rootPostId" in scope
      ? eq(contentReports.rootPostId, scope.rootPostId)
      : eq(contentReports.postId, scope.postId);
  return ctx.tx
    .update(contentReports)
    .set({
      status: verdict.status,
      outcome: verdict.outcome,
      note: verdict.note,
      reply: verdict.reply ?? null,
      handledById: ctx.viewer.id,
      handledAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(where, eq(contentReports.status, "pending")))
    .returning(columns);
}

/**
 * Empty the copy of what was reported (`snapshot_title`, `snapshot_body_html`,
 * OSO-1595) `REPORT_COPY_RETENTION_DAYS` after the report was closed, or after
 * it was filed when nothing closed it, as `moderation_flags` and `dm_reports`
 * do: the privacy policy promises 90 days. The report itself stays.
 */
export async function clearClosedSnapshotsForJob(ctx: DataContext, cutoff: Date, limit: number): Promise<number> {
  const batch = ctx.tx
    .select({ id: contentReports.id })
    .from(contentReports)
    .where(
      and(
        or(
          lt(contentReports.handledAt, cutoff),
          and(isNull(contentReports.handledAt), lt(contentReports.createdAt, cutoff)),
        ),
        or(isNotNull(contentReports.snapshotBodyHtml), isNotNull(contentReports.snapshotTitle)),
      ),
    )
    .limit(limit);
  const rows = await ctx.tx
    .update(contentReports)
    .set({ snapshotTitle: null, snapshotBodyHtml: null })
    .where(inArray(contentReports.id, batch))
    .returning({ id: contentReports.id });
  return rows.length;
}
