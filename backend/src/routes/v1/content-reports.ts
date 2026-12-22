import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ContentReportRow } from "../../data/content-reports.ts";
import type { DataContext } from "../../data/context.ts";
import { contentRepo, contentReportsRepo, LockScope, lockActor, usersRepo } from "../../data/index.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute, STAFF } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { once, requestFingerprint, requireIdempotencyKey } from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import { ownImagesHtml } from "../../lib/own-images.ts";
import conversationMessages from "../../messages/conversations.ts";
import postMessages from "../../messages/posts.ts";
import { viewerForPost } from "../../modules/content/postViewer.ts";
import { requireReadableThread } from "../../modules/content/thread-access.ts";
import { refuseEventCard } from "../../modules/events/announcement.ts";
import { groupPath } from "../../modules/groups/path.ts";
import {
  AdminContentReportSchema,
  AdminReportedContentSchema,
  ContentReportReceiptSchema,
  CreateContentReportBodySchema,
  StaffDismissalBodySchema,
  StaffVerdictBodySchema,
  ReportedContentStateSchema,
  type AdminContentReport,
  type AdminReportedContent,
} from "../../schemas/content-reports.ts";
import { serializeAttachment } from "../../modules/content/serialize.ts";
import type { ReportedContentItem } from "../../data/content-reports.ts";
import { notifyStaffReport } from "../../modules/notifications/producers.ts";
import {
  dismissReport,
  removeReportedContent,
  unhideReportedContent,
} from "../../modules/moderation/staff-removal.ts";

/**
 * ULOVLIGT INDHOLD — OSO-1594 (grilled with Niels 24 Nov 2026, OSO-1587).
 *
 * The Anmeld form starts with one choice. "Bryder gruppens regler" is
 * `POST /posts/{id}/flags`, the group's own queue, unchanged. "Ulovligt
 * indhold" is this file: the report goes to THETA'S STAFF with one of six
 * categories, and the group's admins and moderators are told nothing. It is
 * stored in a table of its own (`content_reports`, drizzle/0155) that no
 * group queue, count or notification reads, and RLS admits only the reporter
 * and Theta's staff (`STAFF`: site admins and site moderators, drizzle/0218).
 *
 * The staff half here is read-only, the minimum for a report not to vanish:
 * the list on `/admin/reports`. Viewing the content, removing it, dismissing
 * and the notices are OSO-1595.
 *
 * A report is kept when what it is about is not: the group deleted (a hard
 * delete, its posts with it), the post gone, the reporter's account erased.
 * The row carries what it needs to still mean something (data/content-reports.ts).
 *
 * (An illegal DM report is `POST /conversations/{id}/reports` with a
 * `category`, and lands in the staff DM queue: ./conversations.ts.)
 */

/** A day's reports from one person. */
const REPORTS_PER_DAY = 20;

const PostIdParams = z.object({ id: z.coerce.number().int().positive() });
const ReportIdParams = z.object({ id: z.coerce.number().int().positive() });

const QueueQuery = z.strictObject({
  ...paginationFields,
  /** Starts on the open ones. */
  state: z.union([ReportedContentStateSchema, z.literal("all")]).default("open"),
});

export async function contentReportRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/posts/:id/reports",
    // As a rule report and a DM report: open to an unverified account (OSO-1577).
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Anmeld et opslag eller en kommentar til Theta som ulovligt indhold.",
    description:
      "OSO-1594. Goes to Theta's staff (`GET /admin/content-reports`), who get " +
      "a notification saying only post or comment, " +
      "never to the group's admins or moderators, who are told nothing, and " +
      "the operator's next morning mail lists the category without the " +
      "content. Anybody signed " +
      "in who can READ the post or comment may file one, a member or not, a " +
      "moderator too; an unreadable one is the 404 of a missing one, and your " +
      "own is 403. `category: other` needs a `text` (422). One per person per " +
      "post or comment: a second is `409 conflict`. It is separate from " +
      "`POST /posts/{id}/flags`, so the same person may file both. Capped at " +
      "20 a day. Requires an `Idempotency-Key`, as a rule report: a retried " +
      "request gets the stored receipt, not the 409.",
    schema: { params: PostIdParams, body: CreateContentReportBodySchema },
    response: { data: ContentReportReceiptSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;
      const { category } = request.body;
      const text = (request.body.text ?? "").trim() || null;
      if (category === "other" && text == null) {
        throw new Problem("validationFailed", { message: t(postMessages).illegalOtherNeedsText });
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(ctx, { userId: user.id, key, requestHash, status: 201 }, async () => {
          /**
           * WHAT THE REPORTER CAN READ, and nothing else: the read's own
           * lookup (a public post too, as `GET /posts/{id}`) and the read's
           * own rule for a held or hidden thread. Checked before the
           * duplicate, so neither answer says whether an unreadable id exists.
           */
          const post = await contentRepo.findPostForWrite(ctx, postId, { allowPublic: true });
          if (!post || post.deletedAt) throw new Problem("notFound");
          const viewer = await viewerForPost(ctx, post, user.id);
          await requireReadableThread(ctx, post, viewer);
          // An event's card is not reported; the event is moderated as one (OSO-1209).
          refuseEventCard(post);
          if (post.authorId === user.id) {
            throw new Problem("forbidden", { message: t(postMessages).cannotReportOwn });
          }

          const duplicate = () => new Problem("conflict", { message: t(postMessages).alreadyReported });
          if (await contentReportsRepo.reportExists(ctx, postId, user.id)) throw duplicate();

          // Locked before the count, so two at once cannot both count under the cap (OSO-2216).
          await lockActor(ctx, LockScope.reports, user.id);
          const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
          if ((await contentReportsRepo.countCreatedSince(ctx, user.id, since)) >= REPORTS_PER_DAY) {
            throw new Problem("rateLimited", {
              message: t(conversationMessages).reportsPerDay(REPORTS_PER_DAY),
            });
          }

          const row = await contentReportsRepo.createReport(ctx, {
            postId,
            rootPostId: post.rootId,
            kind: post.parentId == null ? "post" : "comment",
            groupId: post.groupId,
            eventId: post.containerType === "event" ? post.containerId : null,
            userId: user.id,
            // Stored for an anonymous post too: it only keeps a report from its own subject's eyes.
            reportedUserId: post.authorId,
            category,
            body: text,
          });
          // The index refused it: a second request racing the first.
          if (!row) throw duplicate();
          await notifyStaffReport(ctx, {
            subject: row.kind,
            reporterId: user.id,
            reportedUserId: post.authorId,
          });

          return { id: row.id, status: row.status, createdAt: row.createdAt.toISOString() };
        }),
      );
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/content-reports",
    visibility: STAFF,
    tier: "internal",
    summary: "Thetas kø af opslag og kommentarer anmeldt som ulovligt indhold.",
    description:
      "Theta's staff, site moderators included (OSO-1594). One item per reported post or comment, " +
      "with every report on it newest first, filtered by `state` (`open` by " +
      "default: any report pending; else what closed the last one; `all`), " +
      "cursor-paged on `(lastReportedAt DESC, postId DESC)`. Each item has " +
      "its author, the copy of what was reported, the content's state now " +
      "and its pictures as they are now, signed (none once it is gone). A " +
      "report about the reader's own content is never listed to them. A " +
      "report stays listed after its group, its post or its reporter's " +
      "account is deleted.",
    schema: { querystring: QueueQuery },
    response: { collection: AdminReportedContentSchema },
    handler: async (request) => {
      const limit = limitOf(request.query);
      const state = request.query.state;
      const fingerprint = cursorFingerprint("staffReportedContent", state, request.viewer.id ?? 0);
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;

      const result = await request.data(async (ctx) => {
        const page = await contentReportsRepo.listReportedContentPage(ctx, { state, limit, after });
        return { page, items: await serializeItems(ctx, page.items) };
      });
      return okPage(
        result.items,
        pageInfo({ limit, hasMore: result.page.hasMore, fingerprint, last: result.page.last }),
      );
    },
  });

  /**
   * THE STAFF'S VERDICTS (OSO-1595, modules/moderation/staff-removal.ts).
   * `hide` and `delete` remove the content as Theta's, close every pending
   * report it covers (for a root, its whole thread), and tell the author (bell
   * and email), the group's admins and moderators, and each reporter.
   * `dismiss` closes the reports on that content and tells the reporters.
   * `unhide` undoes Theta's hide and tells nobody. Already in that state is a
   * `409`. Each answers with the report as the queue now shows it.
   */
  const verdicts = [
    { path: "hide", summary: "Skjul anmeldt indhold som Theta." },
    { path: "delete", summary: "Slet anmeldt indhold som Theta." },
    { path: "dismiss", summary: "Afvis en anmeldelse af ulovligt indhold." },
    { path: "unhide", summary: "Vis indhold, Theta har skjult, igen." },
  ] as const;
  for (const verdict of verdicts) {
    defineRoute(app, {
      method: "POST",
      url: `/admin/content-reports/:id/${verdict.path}`,
      visibility: STAFF,
      tier: "internal",
      summary: verdict.summary,
      description:
        "Theta's staff, site moderators included (OSO-1595). `hide`/`delete`: the content is removed " +
        "as Theta's (the group's moderators can neither read nor restore it), " +
        "every pending report it covers is closed (a root's covers its " +
        "thread), the group's own pending flags on it are closed, and the " +
        "author, the group's admins and moderators and each reporter are told. " +
        "On `hide`/`delete` the note goes to the author and the group, never to a reporter; on `dismiss` it stays in this queue. " +
        "`dismiss`: the reports of that content are closed and the reporters " +
        "told, with the optional `reply` (at most 300 characters). `unhide`: Theta's hide is undone, nobody is told. `409` when " +
        "the content is already in that state.",
      schema: { params: ReportIdParams, body: verdict.path === "dismiss" ? StaffDismissalBodySchema : StaffVerdictBodySchema },
      response: { data: AdminContentReportSchema },
      handler: async (request) => {
        const reportId = request.params.id;
        const note = (request.body?.note ?? "").trim() || null;
        const item = await request.data(async (ctx) => {
          if (verdict.path === "hide" || verdict.path === "delete") {
            await removeReportedContent(ctx, request.log, {
              reportId,
              action: verdict.path === "hide" ? "hidden" : "deleted",
              note,
            });
          } else if (verdict.path === "dismiss") {
            const { reply } = (request.body ?? {}) as z.infer<typeof StaffDismissalBodySchema>;
            await dismissReport(ctx, { reportId, note, reply: (reply ?? "").trim() || null });
          } else {
            await unhideReportedContent(ctx, { reportId });
          }
          const row = await contentReportsRepo.findReport(ctx, reportId);
          if (!row) throw new Problem("notFound");
          return (await serialize(ctx, [row]))[0]!;
        });
        return ok(item);
      },
    });
  }
}

/** The content's own page: its thread's, with the comment named when it is one. */
function permalinkOf(row: ContentReportRow): string {
  const page =
    row.eventId != null
      ? `/begivenheder/${row.eventId}/opslag/${row.rootPostId}`
      : groupPath(row.groupId, `/opslag/${row.rootPostId}`);
  return row.kind === "post" ? page : `${page}#kommentar-${row.postId}`;
}

/** The people and the posts' states a set of reports needs. */
async function lookups(ctx: DataContext, rows: ContentReportRow[]) {
  const users = await usersRepo.userSummariesByIds(
    ctx,
    rows
      .flatMap((r) => [r.reportedById, r.reportedUserId])
      .filter((id): id is number => id != null),
  );
  const states = await contentReportsRepo.staffPostStates(ctx, [...new Set(rows.map((r) => r.postId))]);
  const contentState = (postId: number): AdminContentReport["contentState"] => {
    const s = states.get(postId);
    if (!s) return "gone";
    if (s.deletedAt) return "deleted";
    if (s.staffHiddenAt) return "staffHidden";
    if (s.hiddenAt) return "hidden";
    return "visible";
  };
  // An anonymous post's author is never served, to the staff either (OSO-1663),
  // nor when the post is gone and that cannot be told.
  const author = (row: ContentReportRow) =>
    row.reportedUserId == null || states.get(row.postId)?.isAnonymous !== false
      ? null
      : (users.get(row.reportedUserId) ?? null);
  const reporter = (row: ContentReportRow) =>
    row.reportedById == null ? null : (users.get(row.reportedById) ?? null);
  const snapshot = (row: ContentReportRow) =>
    row.snapshotBodyHtml == null ? null : { title: row.snapshotTitle, bodyHtml: ownImagesHtml(row.snapshotBodyHtml) };
  return { contentState, author, reporter, snapshot };
}

function entryOf(row: ContentReportRow, reporter: (row: ContentReportRow) => AdminContentReport["reportedBy"]) {
  return {
    id: row.id,
    category: row.category,
    text: row.body,
    createdAt: row.createdAt.toISOString(),
    reportedBy: reporter(row),
    status: row.status,
    outcome: row.outcome,
    note: row.note,
    reply: row.reply,
    handledAt: row.handledAt ? row.handledAt.toISOString() : null,
  };
}

async function serialize(ctx: DataContext, rows: ContentReportRow[]): Promise<AdminContentReport[]> {
  const { contentState, author, reporter, snapshot } = await lookups(ctx, rows);
  return rows.map((row) => ({
    ...entryOf(row, reporter),
    kind: row.kind,
    postId: row.postId,
    permalink: permalinkOf(row),
    group: { id: row.groupId, name: row.groupName },
    contentState: contentState(row.postId),
    snapshot: snapshot(row),
    author: author(row),
  }));
}

/**
 * The queue's items. The pictures are always signed: a staff reader is never
 * the anonymous public, and a private group's file must not go out unsigned.
 */
async function serializeItems(ctx: DataContext, items: ReportedContentItem[]): Promise<AdminReportedContent[]> {
  const rows = items.flatMap((item) => item.reports);
  const { contentState, author, reporter, snapshot } = await lookups(ctx, rows);
  const attachments = await contentReportsRepo.staffAttachmentsFor(ctx, items.map((item) => item.postId));
  return items.flatMap((item) => {
    const newest = item.reports[0];
    if (!newest) return [];
    const copy = item.reports.find((r) => r.snapshotBodyHtml != null) ?? newest;
    return [
      {
        postId: item.postId,
        kind: newest.kind,
        permalink: permalinkOf(newest),
        group: { id: newest.groupId, name: newest.groupName },
        author: author(newest),
        contentState: contentState(item.postId),
        snapshot: snapshot(copy),
        attachments: (attachments.get(item.postId) ?? []).map((a) => serializeAttachment(a, false)),
        state: item.state,
        lastReportedAt: item.lastReportedAt.toISOString(),
        reports: item.reports.map((r) => entryOf(r, reporter)),
      },
    ];
  });
}
