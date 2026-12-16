import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { groupReports, groups, memberships, users, GROUP_REPORT_REASONS } from "../db/schema/index.ts";
import type { Locale } from "../lib/i18n.ts";

export { GROUP_REPORT_REASONS };
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
import type { DataContext } from "./context.ts";

/**
 * GROUP REPORTS TO THETA'S OWN TEAM (OSO-1527, drizzle/0152).
 *
 * The reporter files and the site admins read and close; RLS keeps every row
 * to those two (the reporter's own, or `app_is_staff()`), so nothing
 * here can hand one to a group's admins. The routes still check the site
 * admin first (`requireSiteAdmin`), for a 403 with a message.
 */

export type GroupReportReason = (typeof GROUP_REPORT_REASONS)[number];
export type GroupReportStatus = "pending" | "handled" | "dismissed";

export interface GroupReportRow {
  id: number;
  groupId: number;
  /** NULL when the group is gone (soft-deleted) or out of the reader's sight. */
  groupName: string | null;
  reportedById: number;
  reason: GroupReportReason;
  body: string | null;
  status: GroupReportStatus;
  handledById: number | null;
  handledAt: Date | null;
  note: string | null;
  /** Sent to the reporter with a dismissal. */
  reply: string | null;
  createdAt: Date;
}

const columns = {
  id: groupReports.id,
  groupId: groupReports.groupId,
  groupName: groups.name,
  reportedById: groupReports.reportedById,
  reason: groupReports.reason,
  body: groupReports.body,
  status: groupReports.status,
  handledById: groupReports.handledById,
  handledAt: groupReports.handledAt,
  note: groupReports.note,
  reply: groupReports.reply,
  createdAt: groupReports.createdAt,
};

function select(ctx: DataContext) {
  return ctx.tx.select(columns).from(groupReports).leftJoin(groups, eq(groups.id, groupReports.groupId));
}

/** Whether the viewer already has an OPEN report on this group. */
export async function hasOpenReport(ctx: DataContext, groupId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(groupReports)
    .where(
      and(
        eq(groupReports.groupId, groupId),
        eq(groupReports.reportedById, userId),
        eq(groupReports.status, "pending"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * File one. `null` when the one-open-per-person index refused it: a second
 * request racing the first, which the route answers as the duplicate it is.
 */
export async function createReport(
  ctx: DataContext,
  input: { groupId: number; userId: number; reason: GroupReportReason; body: string | null },
): Promise<number | null> {
  const rows = await ctx.tx
    .insert(groupReports)
    .values({ groupId: input.groupId, reportedById: input.userId, reason: input.reason, body: input.body })
    .onConflictDoNothing()
    .returning({ id: groupReports.id });
  return rows[0]?.id ?? null;
}

/** How many reports one person has filed since `since`, for the daily cap (OSO-2216). */
export async function countCreatedSince(ctx: DataContext, userId: number, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(groupReports)
    .where(and(eq(groupReports.reportedById, userId), gte(groupReports.createdAt, since)));
  return rows[0]?.n ?? 0;
}

export async function findReport(ctx: DataContext, reportId: number): Promise<GroupReportRow | null> {
  const rows = await select(ctx).where(eq(groupReports.id, reportId)).limit(1);
  return (rows[0] as GroupReportRow | undefined) ?? null;
}

export async function pendingCount(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(groupReports)
    .where(eq(groupReports.status, "pending"));
  return rows[0]?.n ?? 0;
}

/**
 * Close a PENDING report. `false` when it was not pending any more: two staff
 * closing it at once both read "pending", and only the first UPDATE matches,
 * so the second neither overwrites the first's verdict nor tells the reporter
 * twice.
 */
export async function resolveReport(
  ctx: DataContext,
  reportId: number,
  reviewerId: number,
  status: "handled" | "dismissed",
  note: string | null,
  reply: string | null,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(groupReports)
    .set({ status, handledById: reviewerId, handledAt: new Date(), note, reply })
    .where(and(eq(groupReports.id, reportId), eq(groupReports.status, "pending")))
    .returning({ id: groupReports.id });
  return rows.length > 0;
}

/** The staff queue, newest first, cursor-paged on `(createdAt DESC, id DESC)` as the DM queue. */
export async function listReportsPage(
  ctx: DataContext,
  status: GroupReportStatus | "all",
  opts: { limit: number; after: CursorPosition | null },
): Promise<{ rows: GroupReportRow[]; hasMore: boolean; last: CursorPosition | null }> {
  const conditions = [];
  if (status !== "all") conditions.push(eq(groupReports.status, status));
  if (opts.after) {
    conditions.push(
      sql`(
        ${groupReports.createdAt} < ${opts.after.key}::timestamptz
        OR (${groupReports.createdAt} = ${opts.after.key}::timestamptz
            AND ${groupReports.id} < ${opts.after.id})
      )`,
    );
  }
  const rows = await ctx.tx
    .select({ ...columns, sortKey: sql<string>`${groupReports.createdAt}::text`.as("sort_key") })
    .from(groupReports)
    .leftJoin(groups, eq(groups.id, groupReports.groupId))
    .where(and(...conditions))
    .orderBy(desc(groupReports.createdAt), desc(groupReports.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];
  return {
    rows: page.map(({ sortKey: _sortKey, ...rest }) => rest as GroupReportRow),
    hasMore,
    last: tail === undefined ? null : { unpinned: false, key: timestampKey(tail.sortKey), id: tail.id },
  };
}

/* Closing a group (OSO-1722, drizzle/0223) */

const idArray = (ids: readonly number[]) => sql`${`{${ids.map((id) => Math.trunc(id)).join(",")}}`}::bigint[]`;

export interface StaffGroupState {
  name: string;
  /** Set while the group is closed. */
  closedAt: Date | null;
  /** A sub-group closed with its parent: only reopening the parent brings it back. */
  parentClosed: boolean;
}

/**
 * Each reported group as the staff queue shows it, closed or not: a closed
 * group is outside `groups_select` for the staff too, so the queue's own join
 * names it `null`. Empty for anybody but a site admin (the function asks).
 */
export async function staffGroupStates(
  ctx: DataContext,
  groupIds: readonly number[],
): Promise<Map<number, StaffGroupState>> {
  if (groupIds.length === 0) return new Map();
  const rows = (await ctx.tx.execute(sql`
    SELECT group_id, name, closed_at, parent_closed FROM app_staff_group_states(${idArray(groupIds)})`)) as unknown as {
    group_id: number | string;
    name: string;
    closed_at: Date | string | null;
    parent_closed: boolean;
  }[];
  return new Map(
    [...rows].map((r) => [
      Number(r.group_id),
      { name: r.name, closedAt: r.closed_at == null ? null : new Date(r.closed_at), parentClosed: r.parent_closed },
    ]),
  );
}

/** Close the group and its live sub-groups. The ids closed, the group's own first; none when it was not open. */
export async function closeGroup(ctx: DataContext, groupId: number): Promise<number[]> {
  const rows = (await ctx.tx.execute(sql`SELECT app_close_group AS id FROM app_close_group(${groupId}::bigint)`)) as unknown as {
    id: number | string;
  }[];
  return [...rows].map((r) => Number(r.id));
}

export type ReopenOutcome = "reopened" | "none" | "open" | "parent_closed";

/** Reopen what closing the group took with it. */
export async function reopenGroup(ctx: DataContext, groupId: number): Promise<ReopenOutcome> {
  const rows = (await ctx.tx.execute(sql`SELECT app_reopen_group(${groupId}::bigint) AS outcome`)) as unknown as {
    outcome: ReopenOutcome;
  }[];
  return [...rows][0]?.outcome ?? "none";
}

/**
 * Every PENDING report of these groups, closed as handled by the reviewer
 * with the note. The reporters, for their bell rows.
 */
export async function resolvePendingForGroups(
  ctx: DataContext,
  groupIds: readonly number[],
  reviewerId: number,
  note: string,
): Promise<{ reportedById: number; groupId: number }[]> {
  if (groupIds.length === 0) return [];
  return ctx.tx
    .update(groupReports)
    .set({ status: "handled", handledById: reviewerId, handledAt: new Date(), note })
    .where(and(inArray(groupReports.groupId, [...groupIds]), eq(groupReports.status, "pending")))
    .returning({ reportedById: groupReports.reportedById, groupId: groupReports.groupId });
}

/**
 * The group's own admins (active rows), for the mail that it was closed.
 * Read before closing; the staff read memberships through
 * `app_can_see_memberships`' staff arm.
 */
export async function groupAdminContacts(
  ctx: DataContext,
  groupId: number,
): Promise<{ id: number; email: string; name: string | null; locale: Locale | null }[]> {
  return ctx.tx
    .select({ id: users.id, email: users.email, name: users.name, locale: users.locale })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.role, "admin"),
        eq(memberships.status, "active"),
        eq(users.active, true),
        eq(users.isBot, false),
        isNull(users.deletedAt),
      ),
    );
}
