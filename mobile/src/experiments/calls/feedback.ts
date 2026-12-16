import type { EndedCall } from "../../../modules/theta-calls";

/**
 * "Hvordan var opkaldet?" after a call (calls telemetry, 1.0.14): which ended call to ask about,
 * and the body of `POST /calls/:id/feedback`. Pure: `useCallFeedback.ts` is the hook, and
 * `scripts/check-calls.cjs` tests these.
 */
export type CallRating = "good" | "bad";
export type CallFeedbackReason = "audio" | "video" | "dropped" | "other";
export const FEEDBACK_REASONS: readonly CallFeedbackReason[] = ["audio", "video", "dropped", "other"];
export type CallFeedbackBody = { rating: CallRating; reasons: CallFeedbackReason[]; comment: string | null };

/** A call shorter than this is a wrong number or a test, not one to ask about. */
export const FEEDBACK_MIN_SECONDS = 10;
/** The server's limit on the comment. */
export const FEEDBACK_COMMENT_MAX = 1000;

type EndedCallSource = { takeEndedCall?: () => EndedCall | null } | null | undefined;

/**
 * The ended call to ask about now, or null. `takeEndedCall` forgets the call it hands out, so each
 * call is offered once; `seen` keeps that true within this run even if the native side answered
 * twice. Missing on the web and on builds from before 1.0.14 (the module is optional), so asked
 * only when it is a function.
 */
export function nextFeedbackCall(mod: EndedCallSource, seen: Set<number>): EndedCall | null {
  if (typeof mod?.takeEndedCall !== "function") return null;
  let e: EndedCall | null;
  try {
    e = mod.takeEndedCall();
  } catch {
    return null;
  }
  if (!e || typeof e.callId !== "number" || seen.has(e.callId)) return null;
  seen.add(e.callId);
  return e.seconds >= FEEDBACK_MIN_SECONDS ? e : null;
}

/** "Godt" sends no reasons; "Dårligt" its ticked ones, each once, in the sheet's order. An empty comment is null. */
export function feedbackBody(rating: CallRating, reasons: Iterable<CallFeedbackReason> = [], comment = ""): CallFeedbackBody {
  if (rating === "good") return { rating, reasons: [], comment: null };
  const ticked = new Set(reasons);
  const text = comment.trim().slice(0, FEEDBACK_COMMENT_MAX).trim();
  return { rating, reasons: FEEDBACK_REASONS.filter((r) => ticked.has(r)), comment: text || null };
}
