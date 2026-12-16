import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import type { UserReportCaseRow } from "../../data/user-reports.ts";
import { LockScope, lockActor, userReportsRepo, usersRepo } from "../../data/index.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute, STAFF } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import userMessages from "../../messages/users.ts";
import { ResolveDmReportBodySchema } from "../../schemas/dms.ts";
import {
  AdminUserReportCaseSchema,
  CreateUserReportBodySchema,
  UserReportReceiptSchema,
  type AdminUserReportCase,
} from "../../schemas/user-reports.ts";

/**
 * ANMELD EN PERSON (Niels, 2026-12-09): from somebody's profile, to THETA'S
 * OWN TEAM only, never to a group's admins, and the person reported is never
 * told who reported them, or that anybody did. Built as a group report
 * (`group-reports.ts`, OSO-1527): the same four reasons, an optional text, one
 * open report per reporter per person, and the staff half on `/admin/reports`
 * for site admins only.
 *
 * Unlike a group report, ONE VERDICT CLOSES THE CASE: a profile can be
 * reported by dozens within hours, so the queue pages by person (one item per
 * person's open reports, or per verdict once closed), and the verdict closes
 * the person's open reports up to the one it names (`resolvePendingFor`). The
 * reporter gets no bell row when it is closed.
 */

/** A day's reports from one person, as a content report's cap. */
const REPORTS_PER_DAY = 20;

const IdParams = z.object({ id: z.coerce.number().int().positive() });

const QueueQuery = z.strictObject({
  status: z.enum(["pending", "handled", "dismissed", "all"]).optional(),
  ...paginationFields,
});

export async function userReportRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/users/:id/reports",
    // As a group report: open to an unverified account (OSO-1577).
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Anmeld en person til Thetas team.",
    description:
      "Goes to Theta's site admins (`GET /admin/user-reports`), never to a " +
      "group's admins, and the person reported is told nothing. Anybody " +
      "signed in, about anybody whose profile they can open (`GET /users/{id}`'s " +
      "404 otherwise). Yourself is `422`. One OPEN report per person reported: " +
      "a second while the first is pending is `409 conflict`; once it is " +
      "handled or dismissed they may report again. Capped at 20 a day " +
      "(`429`).",
    schema: { params: IdParams, body: CreateUserReportBodySchema },
    response: { data: UserReportReceiptSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const subjectId = request.params.id;
      const text = (request.body.text ?? "").trim() || null;

      return ok(
        await request.data(async (ctx) => {
          // The profile's own rule: a missing, erased or staged account is one 404 (D7).
          const subject = await usersRepo.findUserProfileById(ctx, subjectId);
          if (!subject || subject.staged) throw new Problem("notFound");
          if (subject.id === user.id) {
            throw new Problem("validationFailed", { message: t(userMessages).cannotReportSelf });
          }

          const duplicate = () => new Problem("conflict", { message: t(userMessages).userReportDuplicate });
          if (await userReportsRepo.hasOpenReport(ctx, subject.id, user.id)) throw duplicate();

          // Locked before the count, as every report cap (OSO-2216): two at once cannot both count under it.
          await lockActor(ctx, LockScope.reports, user.id);
          const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
          if ((await userReportsRepo.countCreatedSince(ctx, user.id, since)) >= REPORTS_PER_DAY) {
            throw new Problem("rateLimited", {
              message: t(conversationMessages).reportsPerDay(REPORTS_PER_DAY),
            });
          }

          const row = await userReportsRepo.createReport(ctx, {
            reportedUserId: subject.id,
            userId: user.id,
            reason: request.body.reason,
            body: text,
          });
          // The index refused it: a second request racing the first.
          if (!row) throw duplicate();
          return { id: row.id, status: row.status, createdAt: row.createdAt.toISOString() };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/user-reports",
    visibility: STAFF,
    tier: "internal",
    summary: "Thetas kø af anmeldte personer.",
    description:
      "Site admins only. One item per CASE: a person's open reports, or the " +
      "reports one verdict closed (kept together when the account is erased), " +
      "with the total `reportCount`, the counts per reason and the newest ten. `?status=` " +
      "defaults to `pending`; newest case first, cursor-paged on its newest " +
      "report.",
    schema: { querystring: QueueQuery },
    response: { collection: AdminUserReportCaseSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const status = request.query.status ?? "pending";
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("staffUserReports", status, request.viewer.id ?? 0);
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;

      const result = await request.data(async (ctx) => {
        const page = await userReportsRepo.listCasesPage(ctx, status, { limit, after });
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
    url: "/admin/user-reports/counts",
    visibility: STAFF,
    tier: "internal",
    summary: "Hvor mange anmeldte personer venter i Thetas kø.",
    description:
      "Site admins only. The number beside the queue in the admin menu, as " +
      "`/admin/group-reports/counts`. Counts PEOPLE with an open report, as " +
      "the queue shows them, not reports.",
    response: {
      data: z.object({ pending: z.number().int().nonnegative() }).meta({ id: "AdminUserReportCounts" }),
    },
    handler: async (request) => {
      requireSiteAdmin(request);
      return ok({ pending: await request.data((ctx) => userReportsRepo.pendingCount(ctx)) });
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/admin/user-reports/:id",
    visibility: STAFF,
    tier: "internal",
    summary: "Afslut anmeldelserne af en person: behandlet eller afvist.",
    description:
      "Site admins only. Name the case's newest report (its `id`): closes " +
      "every open report on that person up to it, also those the case does " +
      "not carry, with the same verdict and " +
      "note, and answers with the closed case. One filed since stays open, a " +
      "new case. `pending` is not accepted, a closed report is `409 conflict`, " +
      "and the note is capped at 500 characters. Nobody is notified.",
    schema: { params: IdParams, body: ResolveDmReportBodySchema },
    response: { data: AdminUserReportCaseSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      return ok(
        await request.data(async (ctx) => {
          const existing = await userReportsRepo.findReport(ctx, request.params.id);
          if (!existing) throw new Problem("notFound");
          const closed = () => new Problem("conflict", { message: t(conversationMessages).reportAlreadyResolved });
          if (existing.status !== "pending") throw closed();
          // Locked, then written: of two staff closing it at once, the second is the 409.
          const resolved = await userReportsRepo.resolvePendingFor(
            ctx,
            existing,
            user.id,
            request.body.status,
            (request.body.note ?? "").trim().slice(0, 500) || null,
          );
          if (!resolved) throw closed();
          const closedCase = await userReportsRepo.listCasesPage(ctx, "all", {
            limit: 1,
            after: null,
            of: { id: existing.id, reportedUserId: existing.reportedUserId },
          });
          const [item] = await serialize(ctx, closedCase.rows);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });
}

async function serialize(ctx: DataContext, rows: UserReportCaseRow[]): Promise<AdminUserReportCase[]> {
  const users = await usersRepo.userSummariesByIds(
    ctx,
    rows.flatMap((c) => [c.reportedUserId, c.handledById, ...c.reports.map((r) => r.reportedById)]).filter(
      (id): id is number => id != null,
    ),
  );
  const person = (id: number | null) => (id == null ? null : (users.get(id) ?? null));
  return rows.map((c) => ({
    id: c.leadId,
    reportedUserId: c.reportedUserId,
    reportedUser: person(c.reportedUserId),
    status: c.status,
    reportCount: c.reportCount,
    reasons: c.reasons,
    reports: c.reports.map((r) => ({
      id: r.id,
      reason: r.reason,
      text: r.body,
      createdAt: r.createdAt.toISOString(),
      reportedBy: person(r.reportedById),
    })),
    handledBy: person(c.handledById),
    handledAt: c.handledAt?.toISOString() ?? null,
    note: c.note,
    can: { resolve: c.status === "pending" },
  }));
}
