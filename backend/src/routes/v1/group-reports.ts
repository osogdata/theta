import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import type { GroupReportRow } from "../../data/group-reports.ts";
import { groupReportsRepo, LockScope, lockActor, usersRepo } from "../../data/index.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import { defineRoute, groupExists, STAFF } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import groupMessages from "../../messages/groups.ts";
import { notifyGroupReportResolved } from "../../modules/notifications/producers.ts";
import {
  AdminGroupReportSchema,
  CreateGroupReportBodySchema,
  GroupReportReceiptSchema,
  ResolveGroupReportBodySchema,
  type AdminGroupReport,
} from "../../schemas/group-reports.ts";

/**
 * ANMELD GRUPPE — OSO-1527 (grilled with Niels 17 Nov 2026).
 *
 * A group is reported to THETA'S OWN TEAM, never to its admins: they are the
 * ones a report about the group is often about. Anybody signed in who can open
 * the group's page may file one (`group:exists`, the page rule), member or
 * not. One open report per person per group; once the team has closed it, the
 * same person may report again. The team marks it handled or dismissed with a
 * note on `/admin/reports`, and the reporter then gets a bell row. Acting on
 * the group itself happens by hand, outside the queue, for now.
 *
 * The staff half is the DM staff queue's (`dm-reports.ts`, OSO-1341): site
 * admins and site moderators (`STAFF`), `pending` not accepted on PATCH, and a
 * closed report stays closed (409).
 */

/**
 * A day's group reports from one person (OSO-2216), on a rolling 24 hours as
 * the post and DM reports. Ten, as a DM report: a group is reported far less
 * often than a post, and one open report per group already stops repeats.
 */
const REPORTS_PER_DAY = 10;

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const IdParams = z.object({ id: z.coerce.number().int().positive() });

const QueueQuery = z.strictObject({
  status: z.enum(["pending", "handled", "dismissed", "all"]).optional(),
  ...paginationFields,
});

export async function groupReportRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/reports",
    // OSO-1577: reporting stays open to an unverified account, as a post and a conversation.
    unverified: "allowed",
    visibility: groupExists,
    status: 201,
    summary: "Anmeld en gruppe til Thetas team.",
    description:
      "OSO-1527. Goes to Theta's site admins (`GET /admin/group-reports`), " +
      "never to the group's admins, who are told nothing. Anybody signed in " +
      "who can open the group's page. One OPEN report per person per group: " +
      "a second while the first is pending is `409 conflict`; once it is " +
      "handled or dismissed they may report again. Capped at 10 a day " +
      "(`429 rateLimited`).",
    schema: { params: RefParams, body: CreateGroupReportBodySchema },
    response: { data: GroupReportReceiptSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const text = (request.body.text ?? "").trim() || null;

      return ok(
        await request.data(async (ctx) => {
          const duplicate = () =>
            new Problem("conflict", { message: t(groupMessages).groupReportDuplicate });
          if (await groupReportsRepo.hasOpenReport(ctx, access.groupId, user.id)) throw duplicate();
          // Locked before the count, so two at once cannot both count under the cap.
          await lockActor(ctx, LockScope.reports, user.id);
          const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
          if ((await groupReportsRepo.countCreatedSince(ctx, user.id, since)) >= REPORTS_PER_DAY) {
            throw new Problem("rateLimited", {
              message: t(conversationMessages).reportsPerDay(REPORTS_PER_DAY),
            });
          }
          const id = await groupReportsRepo.createReport(ctx, {
            groupId: access.groupId,
            userId: user.id,
            reason: request.body.reason,
            body: text,
          });
          if (id == null) throw duplicate();
          const row = await groupReportsRepo.findReport(ctx, id);
          if (!row) throw new Problem("internalError");
          return { id: row.id, status: row.status, createdAt: row.createdAt.toISOString() };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/group-reports",
    visibility: STAFF,
    tier: "internal",
    summary: "Thetas kø af anmeldte grupper.",
    description:
      "Theta's staff, site moderators included (OSO-1527). `?status=` defaults to `pending`; " +
      "cursor-paged on `(createdAt DESC, id DESC)`.",
    schema: { querystring: QueueQuery },
    response: { collection: AdminGroupReportSchema },
    handler: async (request) => {
      const status = request.query.status ?? "pending";
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("staffGroupReports", status, request.viewer.id ?? 0);
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;

      const result = await request.data(async (ctx) => {
        const page = await groupReportsRepo.listReportsPage(ctx, status, { limit, after });
        return { page, items: await serialize(ctx, page.rows) };
      });
      return okPage(
        result.items,
        pageInfo({ limit, hasMore: result.page.hasMore, fingerprint, last: result.page.last }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/group-reports/counts",
    visibility: STAFF,
    tier: "internal",
    summary: "Hvor mange anmeldte grupper venter i Thetas kø.",
    description:
      "Theta's staff, site moderators included (OSO-1527). The number beside the queue in the admin " +
      "menu, as `/admin/dm-reports/counts`.",
    response: {
      data: z.object({ pending: z.number().int().nonnegative() }).meta({ id: "AdminGroupReportCounts" }),
    },
    handler: async (request) => {
      return ok({ pending: await request.data((ctx) => groupReportsRepo.pendingCount(ctx)) });
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/admin/group-reports/:id",
    visibility: STAFF,
    tier: "internal",
    summary: "Afslut en anmeldelse af en gruppe: behandlet eller afvist.",
    description:
      "Theta's staff, site moderators included (OSO-1527). `pending` is not accepted, a closed " +
      "report is `409 conflict`, and the note is capped at 500 characters. " +
      "The reporter gets a bell row saying the team has looked at it; not " +
      "which verdict, not who, not the note. A dismissal may carry a `reply` " +
      "(at most 300 characters), which is sent in that row.",
    schema: { params: IdParams, body: ResolveGroupReportBodySchema },
    response: { data: AdminGroupReportSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      return ok(
        await request.data(async (ctx) => {
          const existing = await groupReportsRepo.findReport(ctx, request.params.id);
          if (!existing) throw new Problem("notFound");
          const closed = () => new Problem("conflict", { message: t(conversationMessages).reportAlreadyResolved });
          if (existing.status !== "pending") throw closed();
          const reply = (request.body.reply ?? "").trim() || null;
          // Conditional on still pending: of two staff closing it at once, the second is the 409.
          const resolved = await groupReportsRepo.resolveReport(
            ctx,
            existing.id,
            user.id,
            request.body.status,
            (request.body.note ?? "").trim().slice(0, 500) || null,
            reply,
          );
          if (!resolved) throw closed();
          await notifyGroupReportResolved(ctx, {
            userId: existing.reportedById,
            groupId: existing.groupId,
            groupName: existing.groupName,
            reply,
          });
          const updated = await groupReportsRepo.findReport(ctx, existing.id);
          if (!updated) throw new Problem("internalError");
          const [item] = await serialize(ctx, [updated]);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });
}

async function serialize(ctx: DataContext, rows: GroupReportRow[]): Promise<AdminGroupReport[]> {
  const admins = await groupReportsRepo.adminsOfGroups(
    ctx,
    rows.filter((r) => r.groupName != null).map((r) => r.groupId),
  );
  const users = await usersRepo.userSummariesByIds(ctx, [
    ...rows.flatMap((r) => [r.reportedById, r.handledById].filter((id): id is number => id != null)),
    ...admins.map((a) => a.userId),
  ]);
  const person = (id: number | null) => (id == null ? null : (users.get(id) ?? null));
  const adminsOf = (row: GroupReportRow) =>
    row.groupName == null
      ? []
      : admins.flatMap(({ groupId, userId }) => {
          const user = groupId === row.groupId ? users.get(userId) : undefined;
          return user ? [user] : [];
        });
  return rows.map((row) => ({
    id: row.id,
    group: row.groupName == null ? null : { id: row.groupId, slug: String(row.groupId), name: row.groupName },
    reason: row.reason,
    text: row.body,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    reportedBy: person(row.reportedById),
    handledBy: person(row.handledById),
    handledAt: row.handledAt?.toISOString() ?? null,
    note: row.note,
    reply: row.reply,
    can: { resolve: row.status === "pending" },
    admins: adminsOf(row),
  }));
}
