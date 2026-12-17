import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import type { ReportRow } from "../../data/dms.ts";
import { dmsRepo, usersRepo } from "../../data/index.ts";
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
import { serializeDmReport } from "../../modules/dms/serialize.ts";
import {
  AdminDmReportSchema,
  DmReportSchema,
  ResolveDmReportBodySchema,
  type AdminDmReport,
} from "../../schemas/dms.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";

/**
 * THE GROUP'S SPAM QUEUE — spec §2.10 #104 / #105
 *
 * A DM spam report is DM data that a group's admins happen to read, which is
 * why it lives with the DM domain and not with groups.
 *
 * THERE IS NO PATH FROM HERE TO A MESSAGE, and that is the design (§2.10 #104).
 * The handler never touches `messages`: everything it serves comes out of
 * `dm_reports.messages_snapshot`, a FROZEN copy of the reported user's own
 * messages taken at report time (sealed at rest under the conversation's key,
 * opened for the moderators through `app_dm_report_keys` — DM encryption).
 * The privacy guarantee is therefore STRUCTURAL rather than a policy a later
 * refactor could widen — there is no join to remove, no id to follow and no
 * flag to flip.
 *
 * `reported_user_id IS DISTINCT FROM viewer` IS LOAD-BEARING. A report may only be filed
 * into a group the reporter and the reported user SHARE, so the reported user
 * very often holds the exact role that reads this queue — and would otherwise
 * see the reporter's identity and free-text reason, and be able to dismiss
 * their own case before another admin saw it. It is applied in the repository,
 * on both the list and the single lookup.
 *
 * The visibility declaration, and the one case it loses. §2.10 gives these two
 * `gadmin`, and the natural declaration is `group:content`. It cannot be used,
 * and the reason is a real disagreement between the spec and the code rather
 * than a detail:
 *
 *   `contentRuleAllows` (modules/groups/access.ts) DELIBERATELY HAS NO STAFF
 *   ARM — §6.1 ruling 3, no ambient superuser — so a site admin who was never
 *   added to a private group is 404'd by the guard. But
 *   `dmsRepo.reportGroupGate` grants platform staff EXPLICITLY, and states
 *   why: "a report is filed into a PRIVATE group by two of its members, and
 *   platform staff — who are not members — are exactly who has to be able to
 *   read it when the group's own admins are the problem."
 *
 * Under `group:content` that arm would be unreachable: the guard refuses
 * before `reportGroupGate` is ever consulted, and the one role that exists to
 * handle a captured group could not.
 *
 * THIS IS THE ONE GROUP-SCOPED SURFACE PLATFORM STAFF STILL REACHES. OSO-517
 * removed the staff arm from `canModerate`/`canAdminister` — a site admin is
 * an ordinary user in a group they hold no role in — and it deliberately
 * stops here: there is no site-level queue these reports flow into (`/admin/*`
 * is stats and feedback), so removing the arm would leave a captured group's
 * DM reports with nobody able to read them. The group's admin panel no longer
 * offers the page to staff; the page itself admits a site admin by URL.
 *
 * SO: `group:exists` ON THE ROUTE, `canModerateGroup` IN THE HANDLER. The
 * page rule admits every live group, and `canModerateGroup` — which encodes
 * the full rule including the staff arm and the inherited parent admin —
 * decides everything else. So a PRIVATE or SKJULT group's queue IS readable by
 * platform staff who are not members. That is the behaviour the current
 * system has and the reason `reportGroupGate` was written. (A secret group's
 * queue used to be refused to them at the guard; OSO-932 opened its shell by
 * link, and with it this.)
 *
 * A DENIED READ IS A 404 (D7) and a denied WRITE is a 403 (§1.5) — the
 * moderation check runs BEFORE the report is looked up on both, so neither is
 * an oracle for which report ids exist.
 */

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const ReportParams = RefParams.extend({
  id: z.coerce.number().int().positive(),
});

const StaffReportParams = z.object({
  id: z.coerce.number().int().positive(),
});

const QueueQuery = z.strictObject({
  status: z.enum(["pending", "handled", "dismissed", "all"]).optional(),
  ...paginationFields,
});

export async function dmReportRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/dm-reports",
    visibility: groupExists,
    summary: "Gruppens kø af anmeldte beskeder.",
    description:
      "The FROZEN snapshot only — there is no path from here to a message " +
      "(§2.10 #104), and the handler never touches the `messages` table. " +
      "Cursor-paged on `(createdAt DESC, id DESC)`; `?status=` defaults to " +
      "`pending`. `meta.pending_total` IS DELETED: §1.3 forbids a total on a " +
      "collection and the count already has a home on " +
      "`Group.pendingCounts.spamReports`, computed with the same " +
      "`reportedUserId <> viewer` rule. A report ABOUT the viewer is never " +
      "listed to them, however senior they are in the group.",
    schema: { params: RefParams, querystring: QueueQuery },
    response: { collection: DmReportSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const status = request.query.status ?? "pending";
      const limit = limitOf(request.query);

      const fingerprint = cursorFingerprint(
        "dmReports",
        access.groupId,
        status,
        request.viewer.id ?? 0,
      );
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        // A DENIED READ IS A 404, byte-identical to a group with no queue at
        // all (D7). Checked before anything is looked up.
        if (!(await dmsRepo.canModerateGroup(ctx, access.groupId))) {
          throw new Problem("notFound");
        }
        const page = await dmsRepo.listReportsPage(ctx, access.groupId, status, {
          limit,
          after,
        });
        const users = await dmsRepo.loadReportUsers(ctx, page.rows);
        return {
          page,
          items: page.rows.map((row) =>
            serializeDmReport(row, users, { resolve: row.status === "pending" }),
          ),
        };
      });

      return okPage(
        result.items,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
      );
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/groups/:ref/dm-reports/:id",
    visibility: groupExists,
    summary: "Afslut en anmeldelse: behandlet eller afvist.",
    description:
      "PATCH replaces PUT. `pending` IS NOT AN ACCEPTED VALUE (§2.10 #105): " +
      "there is deliberately no way back and no destructive verb, because a " +
      "group admin cannot hide or delete a private message — that would erase " +
      "the victim's own copy of the evidence. Sanctioning the account goes " +
      "through the membership routes. The note is capped at 500 characters. " +
      "A denied WRITE is a 403, not a 404 (§1.5): the caller can already see " +
      "the group. The moderation check runs before the report is looked up, " +
      "so the 403 is not an oracle for which report ids exist. A report that " +
      "is ALREADY handled or dismissed is `409 conflict` — `can.resolve` says " +
      "false for it, and a second PATCH would otherwise overwrite who closed " +
      "the case, when, and their note.",
    schema: { params: ReportParams, body: ResolveDmReportBodySchema },
    response: { data: DmReportSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const reportId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          if (!(await dmsRepo.canModerateGroup(ctx, access.groupId))) {
            throw new Problem("forbidden", {
              message: t(conversationMessages).onlyAdminsHandleReports,
            });
          }
          const existing = await dmsRepo.findReport(ctx, access.groupId, reportId);
          if (!existing) throw new Problem("notFound");

          /**
           * A CLOSED CASE STAYS CLOSED — the C21 direction of D11.
           *
           * The same handler publishes `can: { resolve: status === "pending" }`,
           * so accepting a PATCH on a handled or dismissed report is a
           * capability that says false for an operation the route performs.
           * It is not only a lie: `resolveReport` is an unconditional UPDATE of
           * status/handledById/handledAt/note, so the second call silently
           * rewrites WHO closed the case, WHEN, and what they wrote — and
           * `handled -> dismissed` is exactly the "way back" §2.10 #105 says
           * does not exist.
           *
           * `409 conflict` rather than 422: the body is well-formed and the
           * refusal is about the CURRENT STATE of the report, which is the
           * existing vocabulary's own definition of that code (the duplicate
           * report on `POST …/reports` is the same 409 for the same reason).
           */
          if (existing.status !== "pending") {
            throw new Problem("conflict", { message: t(conversationMessages).reportAlreadyResolved });
          }

          await dmsRepo.resolveReport(
            ctx,
            reportId,
            user.id,
            request.body.status,
            (request.body.note ?? "").trim().slice(0, 500) || null,
          );

          // Read back through the SAME lookup the list uses, so "what a report
          // looks like" has one definition.
          const updated = await dmsRepo.findReport(ctx, access.groupId, reportId);
          if (!updated) throw new Problem("internalError");
          const users = await dmsRepo.loadReportUsers(ctx, [updated]);
          return serializeDmReport(updated, users, {
            resolve: updated.status === "pending",
          });
        }),
      );
    },
  });

  /* ------------------------------------------ Theta's staff queue (OSO-1341) */

  /**
   * THE STAFF QUEUE: reports filed where the reporter and the reported person
   * share no group (`group_id` NULL), so no group's admins may read them. The
   * same frozen snapshot, the same `reported_user_id <> viewer` rule and the
   * same closed-stays-closed PATCH as a group's queue, one repository call
   * each, so the two cannot drift. Theta's staff (`STAFF`: site admins and site
   * moderators, drizzle/0218): a 403 for anybody else, before anything is read.
   */
  defineRoute(app, {
    method: "GET",
    url: "/admin/dm-reports",
    visibility: STAFF,
    tier: "internal",
    summary: "Thetas kø af anmeldte beskeder fra folk uden fælles gruppe.",
    description:
      "Theta's staff, site moderators included (OSO-1341). Reports filed where the two share no " +
      "group, and every report filed as illegal content (`category`, " +
      "OSO-1594). The FROZEN snapshot only, as on `GET /groups/{ref}/dm-reports`; " +
      "`?status=` defaults to `pending`. Each carries " +
      "`reportedUserStrangersRevoked`, the state of the switch " +
      "`PUT /admin/users/{id}/dm-strangers-revoked` flips.",
    schema: { querystring: QueueQuery },
    response: { collection: AdminDmReportSchema },
    handler: async (request) => {
      const status = request.query.status ?? "pending";
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("staffDmReports", status, request.viewer.id ?? 0);
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;

      const result = await request.data(async (ctx) => {
        const page = await dmsRepo.listReportsPage(ctx, null, status, { limit, after });
        return { page, items: await serializeStaffReports(ctx, page.rows) };
      });
      return okPage(
        result.items,
        pageInfo({ limit, hasMore: result.page.hasMore, fingerprint, last: result.page.last }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/dm-reports/counts",
    visibility: STAFF,
    tier: "internal",
    summary: "Hvor mange anmeldelser venter i Thetas kø.",
    description:
      "Theta's staff, site moderators included (OSO-1341). The number beside the queue in the " +
      "admin menu: a resource of its own, as `/admin/feedbacks/counts` is, " +
      "because §1.3 forbids a total on a collection.",
    response: { data: z.object({ pending: z.number().int().nonnegative() }).meta({ id: "AdminDmReportCounts" }) },
    handler: async (request) => {
      return ok({ pending: await request.data((ctx) => dmsRepo.staffPendingReportCount(ctx)) });
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/admin/dm-reports/:id",
    visibility: STAFF,
    tier: "internal",
    summary: "Afslut en anmeldelse i Thetas kø: behandlet eller afvist.",
    description:
      "Theta's staff, site moderators included (OSO-1341). The group queue's PATCH for the staff " +
      "queue: `pending` is not accepted, a closed report is `409 conflict`, " +
      "and an id that is not in this queue is 404.",
    schema: { params: StaffReportParams, body: ResolveDmReportBodySchema },
    response: { data: AdminDmReportSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const reportId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          const existing = await dmsRepo.findReport(ctx, null, reportId);
          if (!existing) throw new Problem("notFound");
          if (existing.status !== "pending") {
            throw new Problem("conflict", { message: t(conversationMessages).reportAlreadyResolved });
          }
          await dmsRepo.resolveReport(
            ctx,
            reportId,
            user.id,
            request.body.status,
            (request.body.note ?? "").trim().slice(0, 500) || null,
          );
          const updated = await dmsRepo.findReport(ctx, null, reportId);
          if (!updated) throw new Problem("internalError");
          const [item] = await serializeStaffReports(ctx, [updated]);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });
}

/** The staff queue's reports: a group queue's, plus the switch's state and an illegal report's category. */
async function serializeStaffReports(ctx: DataContext, rows: ReportRow[]): Promise<AdminDmReport[]> {
  const [users, revoked] = await Promise.all([
    dmsRepo.loadReportUsers(ctx, rows),
    // A deleted account (OSO-1614) has no switch.
    usersRepo.dmStrangersRevokedAmong(ctx, rows.flatMap((r) => r.reportedUserId ?? [])),
  ]);
  return rows.map((row) => ({
    ...serializeDmReport(row, users, { resolve: row.status === "pending" }),
    reportedUserStrangersRevoked: row.reportedUserId != null && revoked.has(row.reportedUserId),
    category: row.category,
  }));
}
