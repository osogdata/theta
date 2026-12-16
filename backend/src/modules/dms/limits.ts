import type { DataContext } from "../../data/context.ts";
import { dmsRepo, LockScope, lockActor } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";

/**
 * PER-ACTION RATE LIMITS — quirk D6, spec D19
 *
 * D19 IS A CUTOVER BLOCKER, not a nicety, and this file is this domain's half
 * of it. The old system had exactly two abuse controls that ever stopped
 * conversation-minting spam — 30 conversations a day and 10 reports a day —
 * and the port replaced them with NOTHING until this file. §2.10 marks #86
 * and #97 "Rate limited (D19)".
 *
 * WHY NOT THE SHARED LIMITER. `src/http/rate-limit.ts` says it in its own
 * header: it is a blanket ceiling on request VOLUME, keyed on the viewer, and
 * "a ceiling low enough to stop conversation spam would break scrolling a
 * feed". These are domain rules about two specific writes and belong next to
 * those writes.
 *
 * WHY A COUNT AND NOT A COUNTER. There is no new table, no store and no
 * process state: both caps are a `count(*)` over a column that is already
 * indexed and already carries `created_at`. That also makes them correct
 * behind two web processes, where the shared limiter's in-memory store grants
 * each process the full allowance.
 *
 * THE WINDOW IS ROLLING, not a calendar day. "30 a day" enforced per calendar
 * day hands an abuser 60 in the ten minutes around midnight; a 24-hour window
 * has no such seam and needs no timezone to be defined in.
 *
 * THE REFUSAL IS HONEST. `Retry-After` is computed from the OLDEST request
 * still inside the window — the moment the caller actually regains an
 * allowance — rather than being a constant. `Problem` puts the seconds in the
 * header and in `error.retryAfter` (§1.1).
 *
 * THIS IS THE TEMPLATE FOR LATER DOMAINS. The shape to copy is: a cap, a
 * window, a count, an oldest-row read for the retry hint, and a refusal that
 * names the action in Danish. Keep it domain-local — a shared "limits.ts"
 * would be a shared-file conflict on every batch.
 */

/** Quirk D6. Both numbers are the plugin's, unchanged. */
export const CONVERSATIONS_PER_DAY = 30;
export const REPORTS_PER_DAY = 10;

const WINDOW_MS = 24 * 60 * 60 * 1000;

function secondsUntilFree(oldest: Date | null, now: number): number {
  if (!oldest) return Math.ceil(WINDOW_MS / 1000);
  const freeAt = oldest.getTime() + WINDOW_MS;
  return Math.max(1, Math.ceil((freeAt - now) / 1000));
}

/**
 * 30 NEW CONVERSATIONS PER ROLLING DAY.
 *
 * Counted on `conversations.created_by_id`, so being ADDED to conversations
 * costs nothing and only starting them does — which is the act the cap exists
 * to bound. Replying is not counted at all: the abuse this stops is minting
 * threads to reach people, not writing in threads that already exist.
 */
export async function enforceConversationLimit(
  ctx: DataContext,
  creatorId: number,
): Promise<void> {
  const now = Date.now();
  const since = new Date(now - WINDOW_MS);

  const used = await dmsRepo.countConversationsCreatedSince(ctx, creatorId, since);
  if (used < CONVERSATIONS_PER_DAY) return;

  const oldest = await dmsRepo.oldestConversationCreatedSince(ctx, creatorId, since);
  throw new Problem("rateLimited", {
    message: t(conversationMessages).conversationsPerDay(CONVERSATIONS_PER_DAY),
    retryAfter: secondsUntilFree(oldest, now),
  });
}

/**
 * 10 REPORTS PER ROLLING DAY.
 *
 * The conversation is part of the report's dedupe key and OPENING a
 * conversation is free, so "new thread -> report" is a loop the duplicate
 * check cannot see. This cap is what closes it. (The evidence-free refusal in
 * the route closes the same loop from the other end; both are kept, because
 * each one alone leaves a variant open.)
 */
export async function enforceReportLimit(
  ctx: DataContext,
  reporterId: number,
): Promise<void> {
  // Locked before the count, so two at once cannot both count under the cap (OSO-2216).
  await lockActor(ctx, LockScope.reports, reporterId);
  const now = Date.now();
  const since = new Date(now - WINDOW_MS);

  const used = await dmsRepo.countReportsCreatedSince(ctx, reporterId, since);
  if (used < REPORTS_PER_DAY) return;

  const oldest = await dmsRepo.oldestReportCreatedSince(ctx, reporterId, since);
  throw new Problem("rateLimited", {
    message: t(conversationMessages).reportsPerDay(REPORTS_PER_DAY),
    retryAfter: secondsUntilFree(oldest, now),
  });
}
