import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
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
 * staff queue draws one card per person, and a verdict on any of their reports
 * closes all of the open ones (`resolvePendingFor`), as a group's moderation
 * queue does per post (`moderation.ts`, `reviewFlagIfPending`).
 */

export type UserReportReason = (typeof USER_REPORT_REASONS)[number];
export type UserReportStatus = "pending" | "handled" | "dismissed";

export interface UserReportRow {
  id: number;
  reportedUserId: number;
  reportedById: number;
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

/** The people with an open report: the queue's count, one per person as the queue shows them. */
export async function pendingCount(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(DISTINCT ${userReports.reportedUserId})::int` })
    .from(userReports)
    .where(eq(userReports.status, "pending"));
  return rows[0]?.n ?? 0;
}

/**
 * Close EVERY open report on the person `report` names, with one verdict.
 * `false` when `report` itself was not pending any more.
 *
 * The pending rows are read `FOR UPDATE` in id order before the write, so two
 * staff ruling on two reports of one person at once queue behind each other
 * instead of deadlocking; the second then finds its report closed, and the
 * route answers `409 conflict`.
 */
export async function resolvePendingFor(
  ctx: DataContext,
  report: { id: number; reportedUserId: number },
  reviewerId: number,
  status: "handled" | "dismissed",
  note: string | null,
): Promise<boolean> {
  const pending = await ctx.tx
    .select({ id: userReports.id })
    .from(userReports)
    .where(and(eq(userReports.reportedUserId, report.reportedUserId), eq(userReports.status, "pending")))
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

/**
 * The staff queue, newest first, cursor-paged on `(createdAt DESC, id DESC)`
 * as the group-report queue. One row per REPORT; the client folds a person's
 * reports into one card, as a group's moderation queue folds a post's.
 */
export async function listReportsPage(
  ctx: DataContext,
  status: UserReportStatus | "all",
  opts: { limit: number; after: CursorPosition | null },
): Promise<{ rows: UserReportRow[]; hasMore: boolean; last: CursorPosition | null }> {
  const conditions = [];
  if (status !== "all") conditions.push(eq(userReports.status, status));
  if (opts.after) {
    conditions.push(
      sql`(
        ${userReports.createdAt} < ${opts.after.key}::timestamptz
        OR (${userReports.createdAt} = ${opts.after.key}::timestamptz
            AND ${userReports.id} < ${opts.after.id})
      )`,
    );
  }
  const rows = await ctx.tx
    .select({ ...columns, sortKey: sql<string>`${userReports.createdAt}::text`.as("sort_key") })
    .from(userReports)
    .where(and(...conditions))
    .orderBy(desc(userReports.createdAt), desc(userReports.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];
  return {
    rows: page.map(({ sortKey: _sortKey, ...rest }) => rest as UserReportRow),
    hasMore,
    last: tail === undefined ? null : { unpinned: false, key: timestampKey(tail.sortKey), id: tail.id },
  };
}
