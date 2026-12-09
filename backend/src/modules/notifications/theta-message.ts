import type { DataContext } from "../../data/context.ts";
import { notifyBatch } from "./service.ts";
import { NOTIFICATION_TYPES } from "./types.ts";

/**
 * A MESSAGE FROM THETA (`thetaMessage`): one sentence from Theta's staff and a
 * path on Theta, to a list of people. Run from `tools/theta-message.ts`, on
 * the system context; there is no route.
 *
 * One `notifyBatch`, so a list of a few thousand is a handful of statements
 * and one push enqueue after the commit. No actor and no group: nobody is
 * named, and no group's mute applies. The `activity` switch does, as for a
 * connected app's message, and it is never mailed (`pushOnly`).
 */

export const THETA_MESSAGE_TEXT_MAX = 200;

export interface ThetaMessageInput {
  userIds: readonly number[];
  text: string;
  /** A path on Theta, e.g. `/grupper/367066345690148`. Never another site. */
  href: string;
}

/** Why the input cannot be sent, or null when it can. */
export function thetaMessageProblem(input: ThetaMessageInput): string | null {
  const text = input.text.trim();
  if (text === "") return "the text is empty";
  if (text.length > THETA_MESSAGE_TEXT_MAX) {
    return `the text is ${text.length} characters; at most ${THETA_MESSAGE_TEXT_MAX}`;
  }
  const href = input.href;
  if (!href.startsWith("/") || href.startsWith("//") || href.startsWith("/\\")) {
    return "the link must be a path on Theta, starting with a single /";
  }
  if (input.userIds.length === 0) return "there is nobody to send it to";
  return null;
}

/** Sends it. Returns how many notification rows were written. */
export async function sendThetaMessage(ctx: DataContext, input: ThetaMessageInput): Promise<number> {
  const problem = thetaMessageProblem(input);
  if (problem) throw new Error(`thetaMessage: ${problem}`);
  const text = input.text.trim();
  return notifyBatch(
    ctx,
    [...new Set(input.userIds)].map((userId) => ({
      userId,
      actorId: null,
      notificationType: NOTIFICATION_TYPES.thetaMessage,
      data: { text, href: input.href },
      pushOnly: true,
    })),
  );
}
