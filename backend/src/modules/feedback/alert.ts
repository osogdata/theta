import { config } from "../../config.ts";

/**
 * WHERE OPERATOR MAIL GOES, or `null` for "nowhere".
 *
 * Nothing mails the operator the moment it happens: feedback, verification
 * requests and illegal-content reports wait for the weekday morning mail
 * (`notifications/operator-digest.ts`), the one reader of this.
 *
 * NOWHERE IS A SUPPORTED ANSWER, not a misconfiguration to warn about: a dev
 * box, a fork or a preview environment has no operator to tell, and an empty
 * `THETA_FEEDBACK_NOTIFY_TO` is how you say so.
 */
export function feedbackAlertRecipient(): string | null {
  const to = config().THETA_FEEDBACK_NOTIFY_TO.trim();
  return to === "" ? null : to;
}
