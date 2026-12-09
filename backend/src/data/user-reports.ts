import { and, asc, count, eq, gte, inArray, sql } from "drizzle-orm";
import { userReports, USER_REPORT_REASONS } from "../db/schema/index.ts";
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
import type { DataContext } from "./context.ts";

export { USER_REPORT_REASONS };

/**
 * A PERSON REPORTED TO THETA'S OWN TEAM from their profile (drizzle/0199),
 * built as a group report (`group-reports.ts`). The reporter files and the
 * site admins read and close; RLS keeps every row to those two, so nothing
 * here can hand one to the person reported or to a group's admins. The routes
 * still check the site admin first (`requireSiteAdmin`), for a 403 with a
 * message.
 *
 * ONE CASE PER PERSON. Dozens may report the same profile within hours; the
 * staff queue pages by case (`listCasesPage`), one card per person, and the
 * card's verdict closes the open reports it showed (`resolvePendingFor`), as
 * a group's moderation queue does per post (`moderation.ts`,
 * `reviewFlagIfPending`).
 */

export type UserReportReason = (typeof USER_REPORT_REASONS)[number];
export type UserReportStatus = "pending" | "handled" | "dismissed";

export interface UserReportRow {
  id: number;
  /** NULL once the account is erased: the report outlives it. */
  reportedUserId: number | null;
  /** NULL once the reporter's account is erased. */
  reportedById: number | null;
  reason: UserReportReason;
  body: string | null;
  status: UserReportStatus;
  handledById: number | null;
  handledAt: Date | null;
  note: string | null;
  createdAt: Date;
}

const columns = {
  id: userReports.id,
  reportedUserId: userReports.reportedUserId,
  reportedById: userReports.reportedById,
  reason: userReports.reason,
  body: userReports.body,
  status: userReports.status,
  handledById: userReports.handledById,
  handledAt: userReports.handledAt,
  note: userReports.note,
  createdAt: userReports.createdAt,
};

/** Whether the viewer already has an OPEN report on this person. */
export async function hasOpenReport(ctx: DataContext, reportedUserId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(userReports)
    .where(
      and(
        eq(userReports.reportedUserId, reportedUserId),
        eq(userReports.reportedById, userId),
        eq(userReports.status, "pending"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** How many reports this person filed since `since`: the daily cap. */
export async function countCreatedSince(ctx: DataContext, userId: number, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: count() })
    .from(userReports)
    .where(and(eq(userReports.reportedById, userId), gte(userReports.createdAt, since)));
  return rows[0]?.n ?? 0;
}

/**
 * File one. `null` when the one-open-per-person index refused it: a second
 * request racing the first, which the route answers as the duplicate it is.
 */
export async function createReport(
  ctx: DataContext,
  input: { reportedUserId: number; userId: number; reason: UserReportReason; body: string | null },
): Promise<{ id: number; status: UserReportStatus; createdAt: Date } | null> {
  const rows = await ctx.tx
    .insert(userReports)
    .values({
      reportedUserId: input.reportedUserId,
      reportedById: input.userId,
      reason: input.reason,
      body: input.body,
    })
    .onConflictDoNothing()
    .returning({ id: userReports.id, status: userReports.status, createdAt: userReports.createdAt });
  return rows[0] ?? null;
}

export async function findReport(ctx: DataContext, reportId: number): Promise<UserReportRow | null> {
  const rows = await ctx.tx.select(columns).from(userReports).where(eq(userReports.id, reportId)).limit(1);
  return (rows[0] as UserReportRow | undefined) ?? null;
}

/** The people with an open report: the queue's count, one per card as the queue shows them. */
export async function pendingCount(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(DISTINCT coalesce(${userReports.reportedUserId}, -${userReports.id}))::int` })
    .from(userReports)
    .where(eq(userReports.status, "pending"));
  return rows[0]?.n ?? 0;
}

/**
 * Close the open reports on the person `report` names, UP TO `report`, with
 * one verdict. `report` is the newest the staff member saw (the card's
 * lead): one filed since, while they read and typed, may be about something
 * new, so it stays open and makes a new card. `false` when `report` itself
 * was not pending any more.
 *
 * The pending rows are read `FOR UPDATE` in id order before the write, so two
 * staff ruling on two reports of one person at once queue behind each other
 * instead of deadlocking; the second then finds its report closed, and the
 * route answers `409 conflict`. An erased person's report (`reported_user_id`
 * NULL) is a case of its own.
 *
 * Compared against the lead's own row in SQL, not a JS `Date`: that is
 * millisecond precision, and `created_at` is microseconds.
 */
export async function resolvePendingFor(
  ctx: DataContext,
  report: { id: number; reportedUserId: number | null },
  reviewerId: number,
  status: "handled" | "dismissed",
  note: string | null,
): Promise<boolean> {
  const pending = await ctx.tx
    .select({ id: userReports.id })
    .from(userReports)
    .where(
      and(
        report.reportedUserId == null
          ? eq(userReports.id, report.id)
          : eq(userReports.reportedUserId, report.reportedUserId),
        eq(userReports.status, "pending"),
        sql`(${userReports.createdAt}, ${userReports.id}) <= (SELECT l.created_at, l.id FROM user_reports l WHERE l.id = ${report.id})`,
      ),
    )
    .orderBy(asc(userReports.id))
    .for("update");
  const ids = pending.map((r) => r.id);
  if (!ids.includes(report.id)) return false;
  await ctx.tx
    .update(userReports)
    .set({ status, handledById: reviewerId, handledAt: new Date(), note })
    .where(inArray(userReports.id, ids));
  return true;
}

/** How many of a case's reports its card carries; `reportCount` is the whole. */
export const CASE_REPORTS = 10;

export interface UserReportCaseRow {
  /** The case's newest report: the one a verdict names. */
  leadId: number;
  reportedUserId: number | null;
  status: UserReportStatus;
  handledById: number | null;
  handledAt: Date | null;
  note: string | null;
  reportCount: number;
  /** The newest `CASE_REPORTS`, newest first. */
  reports: UserReportRow[];
}

/**
 * THE STAFF QUEUE, ONE CASE PER ITEM: a person's open reports are one case,
 * and a person's closed reports are one case per verdict (the verdict writes
 * one `handled_at` on every report it closes). An erased person's report
 * (`reported_user_id` NULL) is a case of its own. Newest case first, by its
 * newest report, keyset-paged on `(newest created_at, lead id)`; a person
 * reported by dozens is one item, so the page still holds twenty people.
 *
 * `of` narrows it to the case holding that report (the verdict's answer).
 *
 * Each page groups the tab's reports: the open tab is read through
 * `(status, created_at)`, and a card's reports through
 * `(reported_user_id, created_at)`.
 */
export async function listCasesPage(
  ctx: DataContext,
  status: UserReportStatus | "all",
  opts: { limit: number; after: CursorPosition | null; of?: number },
): Promise<{ rows: UserReportCaseRow[]; hasMore: boolean; last: CursorPosition | null }> {
  const where = [sql`TRUE`];
  if (status !== "all") where.push(sql`status = ${status}`);
  if (opts.of != null) {
    where.push(sql`EXISTS (
      SELECT 1 FROM user_reports o
       WHERE o.id = ${opts.of}
         AND o.status = user_reports.status
         AND coalesce(o.reported_user_id, -o.id) = coalesce(user_reports.reported_user_id, -user_reports.id)
         AND o.handled_at IS NOT DISTINCT FROM user_reports.handled_at)`);
  }
  const after = opts.after
    ? sql`WHERE (newest_at, lead_id) < (${opts.after.key}::timestamptz, ${opts.after.id})`
    : sql``;
  const cases = (await ctx.tx.execute(sql`
    WITH cases AS (
      SELECT status, handled_at,
             max(reported_user_id) AS reported_user_id,
             count(*)::int AS report_count,
             max(created_at) AS newest_at,
             (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS lead_id,
             (array_agg(handled_by_id ORDER BY created_at DESC, id DESC))[1] AS handled_by_id,
             (array_agg(note ORDER BY created_at DESC, id DESC))[1] AS note
        FROM user_reports
       WHERE ${sql.join(where, sql` AND `)}
       GROUP BY status, coalesce(reported_user_id, -id), handled_at
    )
    SELECT *, newest_at::text AS sort_key FROM cases ${after}
     ORDER BY newest_at DESC, lead_id DESC
     LIMIT ${opts.limit + 1}`)) as unknown as {
    status: UserReportStatus;
    handled_at: string | Date | null;
    reported_user_id: string | number | null;
    report_count: number;
    lead_id: string | number;
    handled_by_id: string | number | null;
    note: string | null;
    sort_key: string;
  }[];
  const list = [...cases];
  const hasMore = list.length > opts.limit;
  const page = hasMore ? list.slice(0, opts.limit) : list;

  const leadIds = page.map((c) => Number(c.lead_id));
  const reports = leadIds.length === 0 ? [] : ((await ctx.tx.execute(sql`
    SELECT l.id AS lead_id, r.id, r.reported_user_id, r.reported_by_id, r.reason, r.body, r.status,
           r.handled_by_id, r.handled_at, r.note, r.created_at
      FROM user_reports l
      CROSS JOIN LATERAL (
        SELECT * FROM user_reports r
         WHERE r.status = l.status
           AND r.handled_at IS NOT DISTINCT FROM l.handled_at
           -- The person's reports; for an erased person, the lead alone.
           AND (r.reported_user_id = l.reported_user_id OR r.id = l.id)
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT ${CASE_REPORTS}
      ) r
     WHERE l.id IN ${sql`(${sql.join(leadIds.map((id) => sql`${id}`), sql`, `)})`}`)) as unknown as {
    lead_id: string | number;
    id: string | number;
    reported_user_id: string | number | null;
    reported_by_id: string | number | null;
    reason: UserReportReason;
    body: string | null;
    status: UserReportStatus;
    handled_by_id: string | number | null;
    handled_at: string | Date | null;
    note: string | null;
    created_at: string | Date;
  }[]);
  const num = (v: string | number | null) => (v == null ? null : Number(v));
  const date = (v: string | Date | null) => (v == null ? null : new Date(v));
  const byLead = new Map<number, UserReportRow[]>();
  for (const r of reports) {
    const lead = Number(r.lead_id);
    const list = byLead.get(lead) ?? [];
    list.push({
      id: Number(r.id),
      reportedUserId: num(r.reported_user_id),
      reportedById: num(r.reported_by_id),
      reason: r.reason,
      body: r.body,
      status: r.status,
      handledById: num(r.handled_by_id),
      handledAt: date(r.handled_at),
      note: r.note,
      createdAt: new Date(r.created_at),
    });
    byLead.set(lead, list);
  }
  const tail = page[page.length - 1];
  return {
    rows: page.map((c) => ({
      leadId: Number(c.lead_id),
      reportedUserId: num(c.reported_user_id),
      status: c.status,
      handledById: num(c.handled_by_id),
      handledAt: date(c.handled_at),
      note: c.note,
      reportCount: Number(c.report_count),
      reports: byLead.get(Number(c.lead_id)) ?? [],
    })),
    hasMore,
    last: tail === undefined ? null : { unpinned: false, key: timestampKey(tail.sort_key), id: Number(tail.lead_id) },
  };
}
