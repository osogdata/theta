import type { DataContext } from "../../data/context.ts";
import type { ContentReportRow } from "../../data/content-reports.ts";
import { contentReportsRepo, producersRepo, usersRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import notificationMessages from "../../messages/notifications.ts";
import { excerpt, NOTIFICATION_EXCERPT_LENGTH } from "../content/excerpt.ts";
import { buildContentRemovedEmail, sendEmailInTx, type MailLogger } from "../mail/index.ts";
import {
  notifyContentRemovedByTheta,
  notifyContentReportResolved,
  notifyGroupContentRemovedByTheta,
} from "../notifications/producers.ts";
import { displayName } from "../users/display-name.ts";
import { ANONYMOUS_DISPLAY_NAME } from "../../lib/anonymous.ts";

/**
 * THETA'S STAFF DECIDE A REPORT OF ILLEGAL CONTENT (OSO-1595).
 *
 * A post or comment reported to Theta (`POST /posts/{id}/reports`, OSO-1594)
 * is hidden, deleted or left as it is, from `/admin/reports`. The design,
 * decided with Niels on 2026-12-07:
 *
 *  · THE REMOVAL IS THETA'S. A hide sets `staff_hidden_at` beside `hidden_at`,
 *    so the author still reads it and the group's moderators do not, and only
 *    the staff undo it. The group's own pending flags on it are closed in the
 *    same statement (`app_staff_remove_post`, drizzle/0182).
 *  · A ROOT IS ITS THREAD. Hiding or deleting a post withdraws its comments
 *    through the thread rule, so the reports on those comments close with it.
 *    A comment is only itself.
 *  · EVERY PENDING REPORT IT COVERS CLOSES, and each reporter hears the outcome
 *    (never the note). A dismissal's note is told to nobody: it stays in the
 *    queue. Its `reply` is the words meant for the reporters, and goes to each.
 *  · THE AUTHOR IS TOLD FIRST, before the removal, so the excerpt is the text
 *    acted on: a bell row (the decision page reads it) and an email of its
 *    own, sent at once whatever their settings say. Never who reported.
 *  · THE GROUP'S ADMINS AND MODERATORS ARE TOLD that Theta acted in their
 *    group: the author's name, the category and the note, never the content.
 *
 * Every write past RLS goes through a SECURITY DEFINER function that checks
 * `app_is_staff()` (drizzle/0218); the routes are `STAFF`.
 */

export type StaffVerdict = "hidden" | "deleted";

const m = () => t(notificationMessages);

/** The report, or the 404 of a missing one. */
async function reportOr404(ctx: DataContext, reportId: number): Promise<ContentReportRow> {
  const report = await contentReportsRepo.findReport(ctx, reportId);
  if (!report) throw new Problem("notFound");
  return report;
}

/** Hide or delete the reported content, close what it covers, and tell everyone concerned. */
export async function removeReportedContent(
  ctx: DataContext,
  log: MailLogger | undefined,
  input: { reportId: number; action: StaffVerdict; note: string | null },
): Promise<void> {
  const report = await reportOr404(ctx, input.reportId);
  const state = (await contentReportsRepo.staffPostStates(ctx, [report.postId])).get(report.postId);
  // Gone with its group, deleted, or already Theta's: nothing left to decide.
  if (!state || state.deletedAt) {
    throw new Problem("conflict", { message: "Indholdet er allerede slettet." });
  }
  if (input.action === "hidden" && state.staffHiddenAt) {
    throw new Problem("conflict", { message: "Indholdet er allerede skjult af Theta." });
  }

  const isComment = report.kind === "comment";
  const categoryDa = withLocale("da", () => m().illegalCategory(report.category));

  // The author first, while the text is still the text that was acted on.
  if (state.authorId != null && state.authorId !== ctx.viewer.id) {
    const row = await notifyContentRemovedByTheta(ctx, {
      authorId: state.authorId,
      groupId: report.groupId,
      groupName: report.groupName || null,
      postId: report.postId,
      isComment,
      removal: input.action,
      category: report.category,
      note: input.note,
      bodyRaw: state.bodyRaw,
    });
    const author = await usersRepo.findUserById(ctx, state.authorId);
    if (author?.email) {
      const message = withLocale(author.locale, () =>
        buildContentRemovedEmail({
          to: author.email,
          isComment,
          removal: input.action,
          group: report.groupName || null,
          category: m().illegalCategory(report.category),
          note: input.note,
          excerpt: state.bodyRaw ? excerpt(state.bodyRaw, NOTIFICATION_EXCERPT_LENGTH) : null,
          decisionPath: row ? `/afgoerelser/${row.id}` : null,
        }),
      );
      await sendEmailInTx(ctx, message, log);
    }
  }

  // The group's admins and moderators, minus the author.
  const moderators = (await contentReportsRepo.staffGroupModeratorIds(ctx, report.groupId)).filter(
    (id) => id !== state.authorId && id !== ctx.viewer.id,
  );
  if (moderators.length > 0) {
    // An anonymous post's author is not named to the group (OSO-1663).
    const author =
      state.authorId == null || state.isAnonymous ? null : await producersRepo.actorRef(ctx, state.authorId);
    await notifyGroupContentRemovedByTheta(ctx, {
      recipientIds: moderators,
      groupId: report.groupId,
      groupName: report.groupName || null,
      authorName: state.isAnonymous ? ANONYMOUS_DISPLAY_NAME : author ? displayName(author) : null,
      isComment,
      removal: input.action,
      category: report.category,
      note: input.note,
    });
  }

  const changed = await contentReportsRepo.staffRemovePost(
    ctx,
    report.postId,
    input.action,
    `Skjult af Theta: ${categoryDa}`,
  );
  if (!changed) throw new Problem("conflict", { message: "Indholdet er allerede fjernet." });

  const closed = await contentReportsRepo.closePendingReports(
    ctx,
    isComment ? { postId: report.postId } : { rootPostId: report.postId },
    { status: "handled", outcome: input.action, note: input.note },
  );
  await tellReporters(ctx, closed, true);
}

/** Leave the content as it is and close the reports of it. */
export async function dismissReport(
  ctx: DataContext,
  input: { reportId: number; note: string | null; reply: string | null },
): Promise<void> {
  const report = await reportOr404(ctx, input.reportId);
  if (report.status !== "pending") throw new Problem("conflict", { message: "Anmeldelsen er allerede lukket." });
  const closed = await contentReportsRepo.closePendingReports(
    ctx,
    { postId: report.postId },
    { status: "dismissed", outcome: null, note: input.note, reply: input.reply },
  );
  await tellReporters(ctx, closed, false);
}

/** Undo Theta's hide. The reports stay closed and nobody is notified. */
export async function unhideReportedContent(ctx: DataContext, input: { reportId: number }): Promise<void> {
  const report = await reportOr404(ctx, input.reportId);
  if (!(await contentReportsRepo.staffUnhidePost(ctx, report.postId))) {
    throw new Problem("conflict", { message: "Indholdet er ikke skjult af Theta." });
  }
}

/** One notice per reporter, per closed report. An erased reporter is skipped. */
async function tellReporters(ctx: DataContext, closed: ContentReportRow[], removed: boolean): Promise<void> {
  for (const row of closed) {
    if (row.reportedById == null) continue;
    await notifyContentReportResolved(ctx, {
      userId: row.reportedById,
      groupId: row.groupId,
      groupName: row.groupName || null,
      isComment: row.kind === "comment",
      removed,
      reply: row.reply,
    });
  }
}
