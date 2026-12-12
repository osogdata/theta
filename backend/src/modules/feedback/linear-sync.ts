import type { DataContext } from "../../data/context.ts";
import { discoveryRepo, usersRepo } from "../../data/index.ts";
import { t, withLocale, type Locale } from "../../lib/i18n.ts";
import adminMessages from "../../messages/admin.ts";
import { danishDateTime } from "./issue.ts";
import type { LinearClient } from "./linear.ts";

/**
 * FEEDBACK ⇄ LINEAR, AFTER THE ISSUE EXISTS (drizzle/0132)
 *
 * Two directions, both best-effort and both outside any transaction:
 *
 *   - OUT: every reply an admin sends becomes a comment on the row's issue.
 *     `pushRepliesToLinear` posts whatever is not posted yet, so a reply sent
 *     before the issue existed is carried over by the create or the link that
 *     gives the row one. A failure leaves the reply unposted and the NEXT push
 *     — another reply, a link — tries again.
 *   - IN: `syncLinearStates` reads each open row's issue and applies the
 *     terminal states: completed → solved AND `fixed_at` (which opens
 *     "Fikset – mangler svar"), canceled → ignored. Run by the admin's button
 *     and every hour by `theta.feedback-linear-sync`. Issues are read in
 *     batches (`issueStates`): one request per issue every 15 minutes ran
 *     into Linear's rate limit in 2026-12.
 *
 * `runData` is how a caller opens a transaction: `request.data` in a route
 * (the admin's RLS viewer), `withSystemData` in the job.
 */

export type RunData = <T>(fn: (ctx: DataContext) => Promise<T>) => Promise<T>;

interface Logger {
  error(obj: Record<string, unknown>, msg: string): void;
}

/** One reply as a Linear comment. Danish: it is read by us, not the member. */
export function replyCommentBody(input: {
  recipient: string;
  admin: string;
  at: Date;
  subject: string;
  body: string;
}): string {
  return [
    `**Svar sendt til ${input.recipient}** af ${input.admin} · ${danishDateTime(input.at)}`,
    "",
    `**Emne:** ${input.subject}`,
    "",
    input.body,
  ].join("\n");
}

/**
 * Post this row's not-yet-posted replies to its Linear issue, oldest first.
 * Never throws; answers how many were posted.
 */
export async function pushRepliesToLinear(input: {
  feedbackId: number;
  runData: RunData;
  client: LinearClient;
  log: Logger;
}): Promise<number> {
  const { feedbackId, runData, client, log } = input;
  if (!client.configured) return 0;

  try {
    const loaded = await runData(async (ctx) => {
      const row = await discoveryRepo.findFeedbackV1(ctx, feedbackId);
      if (!row?.linearIssueIdentifier) return null;
      const replies = ((await discoveryRepo.feedbackRepliesFor(ctx, [feedbackId])).get(feedbackId) ?? [])
        .filter((reply) => reply.linearCommentId == null);
      if (replies.length === 0) return null;
      const admins = await usersRepo.userSummariesByIds(
        ctx,
        replies.map((reply) => reply.repliedById).filter((id): id is number => id != null),
      );
      return { row, replies, admins };
    });
    if (!loaded) return 0;

    // `commentCreate` wants the issue's UUID; the row stores its identifier.
    const issue = await client.findIssue(loaded.row.linearIssueIdentifier!);
    if (!issue) {
      log.error(
        { feedbackId, identifier: loaded.row.linearIssueIdentifier },
        "feedback reply not posted: Linear has no such issue",
      );
      return 0;
    }

    const recipient =
      loaded.row.userName?.trim() ||
      (loaded.row.userId != null ? `bruger ${loaded.row.userId}` : "afsenderen");
    let posted = 0;
    for (const reply of loaded.replies) {
      const commentId = await client.createComment({
        issueId: issue.id,
        body: replyCommentBody({
          recipient,
          admin:
            (reply.repliedById != null && loaded.admins.get(reply.repliedById)?.name) || "Theta",
          at: reply.createdAt,
          subject: reply.subject,
          body: reply.body,
        }),
      });
      const recorded = await runData((ctx) =>
        discoveryRepo.recordFeedbackReplyComment(ctx, reply.id, commentId),
      );
      if (!recorded) {
        log.error(
          { feedbackId, replyId: reply.id, commentId },
          "feedback reply posted twice to Linear — delete the duplicate comment",
        );
      }
      posted += 1;
    }
    return posted;
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err), feedbackId },
      "feedback replies could not be posted to Linear; the next push retries",
    );
    return 0;
  }
}

/**
 * The most issues one call reads one at a time, for the identifiers the
 * batched read did not find (per page of candidates: the job's 1000 rows, the
 * admin button's 100). Picked at random each time, so deleted issues cannot
 * hold the slots for good; the rest are skipped and tried next time.
 */
export const SINGLE_LOOKUPS_PER_PASS = 25;

/**
 * Apply Linear's terminal states to these open rows. Each issue is read ONCE
 * however many rows share it. Answers the rows it moved and how many issues
 * could not be read.
 */
export async function syncLinearStates(input: {
  candidates: readonly { id: number; linearIssueIdentifier: string }[];
  runData: RunData;
  client: LinearClient;
}): Promise<{ moved: { id: number; status: "solved" | "ignored" }[]; skipped: number; renamed: [string, string][] }> {
  // `undefined` = the issue could not be read.
  const states = new Map<string, string | null | undefined>();
  const identifiers = [...new Set(input.candidates.map((c) => c.linearIssueIdentifier))];
  const batch = await input.client.issueStates(identifiers);
  // `null`: Linear could not be asked (rate limit, outage). Every issue is a
  // skip this time; asking it once per issue instead is what got the
  // 15-minute job rate-limited in the first place.
  // [old, new]: issues Linear now names otherwise, written back to their rows.
  const renamed: [string, string][] = [];
  if (batch) {
    for (const identifier of identifiers) if (batch.has(identifier)) states.set(identifier, batch.get(identifier));
    // Not found by team and number: moved to another team (which the
    // one-issue lookup still resolves) or deleted. Bounded, so a pile of such
    // rows cannot turn a pass back into one request per issue; shuffled, so
    // the same deleted ones are not first in line every time.
    const missing = identifiers.filter((identifier) => !batch.has(identifier));
    for (let i = missing.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [missing[i], missing[j]] = [missing[j]!, missing[i]!];
    }
    for (const identifier of missing.slice(0, SINGLE_LOOKUPS_PER_PASS)) {
      const issue = await input.client.issueState(identifier);
      // `issueState` swallows its own errors and answers null: one deleted
      // issue is a skip, not the end of the run.
      states.set(identifier, issue ? issue.stateType : undefined);
      if (issue && issue.identifier !== identifier) renamed.push([identifier, issue.identifier]);
    }
  }

  // Counted in ROWS, like the caller's "checked".
  let skipped = 0;
  const moved: { id: number; status: "solved" | "ignored" }[] = [];
  for (const candidate of input.candidates) {
    const state = states.get(candidate.linearIssueIdentifier);
    if (state === undefined) skipped += 1;
    else if (state === "completed") moved.push({ id: candidate.id, status: "solved" });
    else if (state === "canceled") moved.push({ id: candidate.id, status: "ignored" });
  }

  if (moved.length > 0 || renamed.length > 0) {
    await input.runData(async (ctx) => {
      for (const [from, to] of renamed) await discoveryRepo.renameFeedbackLinearIssue(ctx, from, to);
      for (const row of moved) {
        if (row.status === "solved") await discoveryRepo.markFeedbackFixed(ctx, row.id);
        else await discoveryRepo.setFeedbackStatus(ctx, row.id, "ignored");
      }
    });
  }
  return { moved, skipped, renamed };
}

/** The "it's fixed" reply to start from, in the RECIPIENT's language. */
export function fixReplyDraft(locale: Locale | null): { subject: string; body: string } {
  return withLocale(locale, () => {
    const m = t(adminMessages);
    return { subject: m.fixReplySubject, body: m.fixReplyBody };
  });
}

