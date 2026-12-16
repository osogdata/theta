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
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import groupMessages from "../../messages/groups.ts";
import { canAdministerSite } from "../../modules/discovery/capabilities.ts";
import { mailGroupClosed } from "../../modules/moderation/group-closed-mail.ts";
import { forgetGroupLocationFacets } from "../../modules/groups/location-facet-cache.ts";
import { notifyGroupReportResolved } from "../../modules/notifications/producers.ts";
import {
  AdminGroupReportSchema,
  CloseReportedGroupBodySchema,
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
 * note on `/admin/reports`, and the reporter then gets a bell row.
 *
 * OSO-1722: from a report the team may also CLOSE the group (and reopen it):
 * gone for everybody, its members and admins included, and kept. What
 * "closed" is, and why every surface follows it, is drizzle/0223. Both are
 * keyed on the REPORT, as the queue's other write is: a closed group has no
 * ref anybody can resolve, the staff included.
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
        return { page, items: await serialize(ctx, page.rows, isSiteAdmin(request)) };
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
          const [item] = await serialize(ctx, [updated], isSiteAdmin(request));
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/group-reports/:id/close-group",
    visibility: STAFF,
    tier: "internal",
    summary: "Luk den anmeldte gruppe.",
    description:
      "Site admins only (OSO-1722). Closes the report's group and its " +
      "sub-groups: every reader but this queue answers as if they did not " +
      "exist (drizzle/0223); nothing is deleted. Every pending report of " +
      "them is closed as handled with the note, and each reporter gets the " +
      "usual bell row. The group's admins get a mail with the note; members " +
      "are told nothing. A group already closed is `409 conflict`.",
    schema: { params: IdParams, body: CloseReportedGroupBodySchema },
    response: { data: AdminGroupReportSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const note = request.body.note;

      return ok(
        await request.data(async (ctx) => {
          const existing = await groupReportsRepo.findReport(ctx, request.params.id);
          if (!existing) throw new Problem("notFound");
          const state = (await groupReportsRepo.staffGroupStates(ctx, [existing.groupId])).get(existing.groupId);
          if (!state) throw new Problem("notFound");
          const already = () => new Problem("conflict", { message: t(groupMessages).groupAlreadyClosed });
          if (state.closedAt) throw already();

          // Before closing: once closed, nothing names its admins any more.
          const admins = await groupReportsRepo.groupAdminContacts(ctx, existing.groupId);
          const closed = await groupReportsRepo.closeGroup(ctx, existing.groupId);
          // Of two staff closing it at once, the second finds it closed.
          if (closed.length === 0) throw already();
          forgetGroupLocationFacets();

          const resolved = await groupReportsRepo.resolvePendingForGroups(ctx, closed, user.id, note);
          const names = await groupReportsRepo.staffGroupStates(ctx, [...new Set(resolved.map((r) => r.groupId))]);
          for (const r of resolved) {
            await notifyGroupReportResolved(ctx, {
              userId: r.reportedById,
              groupId: r.groupId,
              groupName: names.get(r.groupId)?.name ?? null,
              // A closing is no dismissal: its note is for the group's admins, never the reporter.
              reply: null,
            });
          }
          await mailGroupClosed(ctx, request.log, {
            admins,
            groupName: state.name,
            note,
            withSubGroups: closed.length > 1,
          });

          const updated = await groupReportsRepo.findReport(ctx, existing.id);
          if (!updated) throw new Problem("internalError");
          const [item] = await serialize(ctx, [updated], isSiteAdmin(request));
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/group-reports/:id/reopen-group",
    visibility: STAFF,
    tier: "internal",
    summary: "Genåbn den anmeldte gruppe.",
    description:
      "Site admins only (OSO-1722). Undoes `close-group`: the group and the " +
      "sub-groups and events that were closed with it are back as they " +
      "were. Nobody is told. The reports stay closed. A group that is not " +
      "closed, or a sub-group whose parent is still closed, is `409 conflict`.",
    schema: { params: IdParams },
    response: { data: AdminGroupReportSchema },
    handler: async (request) => {
      requireSiteAdmin(request);

      return ok(
        await request.data(async (ctx) => {
          const existing = await groupReportsRepo.findReport(ctx, request.params.id);
          if (!existing) throw new Problem("notFound");
          const outcome = await groupReportsRepo.reopenGroup(ctx, existing.groupId);
          if (outcome === "none") throw new Problem("notFound");
          if (outcome === "open") throw new Problem("conflict", { message: t(groupMessages).groupNotClosed });
          if (outcome === "parent_closed") {
            throw new Problem("conflict", { message: t(groupMessages).groupParentClosed });
          }
          forgetGroupLocationFacets();

          const [item] = await serialize(ctx, [existing], true);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });
}

function isSiteAdmin(request: { optionalUser(): { admin: boolean; moderator: boolean } | null }): boolean {
  const user = request.optionalUser();
  return user != null && canAdministerSite(user);
}

/**
 * `siteAdmin`: closing and reopening a group stay a site admin's (OSO-1722); a
 * site moderator works the same queue (drizzle/0218) without those two.
 */
async function serialize(ctx: DataContext, rows: GroupReportRow[], siteAdmin: boolean): Promise<AdminGroupReport[]> {
  const users = await usersRepo.userSummariesByIds(
    ctx,
    rows.flatMap((r) => [r.reportedById, r.handledById].filter((id): id is number => id != null)),
  );
  const person = (id: number | null) => (id == null ? null : (users.get(id) ?? null));
  // Through the staff function: the queue's own join cannot name a closed group.
  const groups = await groupReportsRepo.staffGroupStates(ctx, [...new Set(rows.map((r) => r.groupId))]);
  return rows.map((row) => {
    const g = groups.get(row.groupId);
    return {
      id: row.id,
      group: g == null ? null : { id: row.groupId, slug: String(row.groupId), name: g.name },
      reason: row.reason,
      text: row.body,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      reportedBy: person(row.reportedById),
      handledBy: person(row.handledById),
      handledAt: row.handledAt?.toISOString() ?? null,
      note: row.note,
      reply: row.reply,
      groupClosedAt: g?.closedAt?.toISOString() ?? null,
      can: {
        resolve: row.status === "pending",
        closeGroup: siteAdmin && g != null && g.closedAt == null,
        reopenGroup: siteAdmin && g?.closedAt != null && !g.parentClosed,
      },
    };
  });
}
