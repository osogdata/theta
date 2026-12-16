import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import { enqueue, enqueueInTx, QUEUES, type EnqueueOptions } from "../notifications/queue.ts";
import { deliverEmail, type ComposedEmail, type EmailKind } from "./transport.ts";

/**
 * THE OUTBOX: HOW A REQUEST HANDS OFF AN EMAIL
 *
 * `sendEmail()` composes nothing and delivers nothing. It puts an already
 * composed message on the queue and returns. `runMailJob()` — registered in
 * `notifications/jobs.ts` like every other handler — takes it off again and
 * calls `deliverEmail()`, the one chokepoint.
 *
 * WHY NOT SEND INLINE. The plugin used `deliver_later`
 * (`invites_controller.rb:56,81`): the SMTP round trip was never on the
 * request path, and it must not become one here. An SMTP timeout would
 * otherwise turn "invitation sent" into a 500 with the invitation already
 * created in the database — the worst of both outcomes.
 *
 * WHY THE MESSAGE IS COMPOSED BEFORE IT IS QUEUED. The job payload is then a
 * complete, readable message: an operator looking at a stuck job sees the mail
 * that would have gone out, and the handler needs no access to the group, the
 * user or the token that produced it. Tokens are the reason this matters —
 * re-deriving a reset link inside a retry would mean keeping a live token in
 * two places instead of one.
 *
 * THE HAND-OFF IS PART OF THE TRANSACTION THAT MAKES THE MAIL TRUE (OSO-1616).
 * A route whose write and mail belong together (the invitation and its link,
 * the token and the mail that carries it) calls `sendEmailInTx(ctx, …)`, or
 * wraps its composing in `mailedInTx`, INSIDE `request.data()`. The job is
 * then written by that transaction: rolled back, there is no mail about
 * something that never happened; committed, the job exists, and a process
 * that stops right after the commit has lost nothing. It used to be "compose
 * inside, enqueue after the commit", which left exactly that gap: the row
 * saved, the mail never queued, and a retry answered as if it had been.
 *
 * `sendEmail()`, on the queue's own connection, is for the rest:
 * - a mail with no write of its own to belong to (an operator alert, a job
 *   that mails after work outside any transaction);
 * - a mail that must not be able to fail the write (the receipt for a deleted
 *   account: the deletion stands whatever the queue does);
 * - several mails from one transaction to one person, whose order matters:
 *   jobs written in one transaction have no order among themselves.
 * Called from inside a transaction it is wrong both ways: visible before the
 * commit, and still there after a rollback.
 *
 * WHAT A QUEUE FAILURE NOW DOES: the statement fails, so the route's write
 * rolls back with it and the caller gets the error. Before, the same failure
 * was the same error with the row already committed. The mail queue uses no
 * singleton key and no debounce, so `enqueueInTx`'s rule about keyed sends
 * does not bind here. See `enqueueInTx` for the rest.
 *
 * THE KILL SWITCH IS NOT CHECKED HERE. It is checked in exactly one place,
 * `deliverEmail()`. Checking it twice is how the plugin ended up with
 * `theta_emails_enabled` and `theta_block_outgoing_emails` set to contradictory
 * values on stage.
 */

/**
 * THE KINDS A JOB MAY CARRY — AND WHY THIS LIST IS COMPILER-CHECKED
 * This enum used to be written out by hand and had drifted: `feedback_reply`
 * was a member of `EmailKind`, `buildFeedbackReplyEmail` produced it and the
 * admin reply route queued it — and then `runMailJob` threw a `ZodError` on
 * every one of them, so the ONE mail in the system a human is waiting for was
 * the one mail that never left. A silent drop, on the retry path, where
 * nothing surfaces it.
 *
 * The two assertions below make that drift a COMPILE error in both
 * directions: `satisfies` refuses a name that is not an `EmailKind`, and
 * `_EXHAUSTIVE` refuses an `EmailKind` that is missing from the list. Adding a
 * template without adding it here no longer type-checks.
 */
const MAIL_JOB_KINDS = [
  "invite",
  "invite_existing_user",
  "group_link_activation",
  "group_link_existing_user",
  "activation",
  "password_reset",
  "login_code",
  "email_change_code",
  "email_changed",
  "name_changed",
  "mitid_moved",
  "two_step_changed",
  "account_deleted",
  "data_export_ready",
  "notification",
  "digest",
  "feedback_reply",
  "feedback_received",
  "staff_dm_report",
  "illegal_content_report",
  "group_creation_confirm",
  "signup_code",
  "verification_request",
  "verification_announcement",
  "theta_verified",
  "verification_reply",
  "operator_digest",
  "content_removed",
] as const satisfies readonly EmailKind[];

type _EXHAUSTIVE =
  Exclude<EmailKind, (typeof MAIL_JOB_KINDS)[number]> extends never
    ? true
    : ["mail kind missing from MAIL_JOB_KINDS", Exclude<EmailKind, (typeof MAIL_JOB_KINDS)[number]>];
const _EXHAUSTIVE_CHECK: _EXHAUSTIVE = true;
void _EXHAUSTIVE_CHECK;

/** What travels through the queue. Structurally a `ComposedEmail`. */
const mailJobSchema = z.object({
  kind: z.enum(MAIL_JOB_KINDS),
  to: z.string().min(1),
  subject: z.string(),
  text: z.string(),
  html: z.string(),
  replyTo: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

/**
 * MAIL A PERSON IS WAITING FOR, WITH THE FORM STILL OPEN — sent first.
 *
 * Every transactional mail rides the one `theta.mail` queue. A fan-out (a
 * batch of invitations, a mail to a whole group) puts hundreds of jobs on it,
 * and at ~0.7 s per Resend send a login code queued behind 500 of them waited
 * about six minutes. pg-boss fetches by `priority desc, created_on`, so these
 * kinds jump the queue and are still first-in-first-out among themselves.
 *
 * Only codes and links somebody is sitting in front of: an invitation's
 * recipient is not waiting for it, and a digest can wait for anything.
 */
export const URGENT_MAIL_KINDS: ReadonlySet<EmailKind> = new Set<EmailKind>([
  "login_code",
  "activation",
  "group_link_activation",
  "group_link_existing_user",
  "password_reset",
  "email_change_code",
  "group_creation_confirm",
  "signup_code",
]);

/** Any positive number beats the default 0; there is one tier, so one value. */
export const URGENT_MAIL_PRIORITY = 10;

export interface MailLogger {
  info(obj: unknown, msg: string): void;
}

/**
 * Queue one message.
 *
 * Logged by KIND and RECIPIENT only. Invitation, activation and reset links
 * all carry a live bearer token, and a reset link in a log file is a reset
 * link an operator — or anyone who can read the logs — can use.
 */
export async function sendEmail(
  message: ComposedEmail,
  log?: MailLogger,
): Promise<void> {
  await enqueue(QUEUES.mail, { ...message }, mailOptions(message));
  log?.info({ kind: message.kind, to: message.to }, "email queued");
}

function mailOptions(message: ComposedEmail): EnqueueOptions | undefined {
  return URGENT_MAIL_KINDS.has(message.kind) ? { priority: URGENT_MAIL_PRIORITY } : undefined;
}

/**
 * Queue one message as part of `ctx`'s transaction: the same job `sendEmail`
 * queues, written by the transaction itself. See this file's header.
 */
export async function sendEmailInTx(
  ctx: DataContext,
  message: ComposedEmail,
  log?: MailLogger,
): Promise<void> {
  await enqueueInTx(ctx, QUEUES.mail, { ...message }, mailOptions(message));
  // Not "queued": nothing is until the transaction commits.
  log?.info({ kind: message.kind, to: message.to }, "email handed to the transaction");
}

/**
 * Run `compose` and queue what it returns, in `ctx`'s transaction. For a
 * handler whose transaction body ends by returning the mail (or null for
 * none): the body stays as it is and only the hand-off moves inside.
 */
export async function mailedInTx<T extends ComposedEmail | null>(
  ctx: DataContext,
  log: MailLogger | undefined,
  compose: () => Promise<T>,
): Promise<T> {
  const message = await compose();
  if (message) await sendEmailInTx(ctx, message, log);
  return message;
}

/** Queue several. One job each: one bad address must not lose the others. */
export async function sendEmails(
  messages: ComposedEmail[],
  log?: MailLogger,
): Promise<void> {
  for (const message of messages) await sendEmail(message, log);
}

/**
 * The `theta.mail` job handler. Returns whether the transport was given the
 * message — false means the kill switch is off, which is not a failure and
 * must not be retried.
 */
export async function runMailJob(data: Record<string, unknown>): Promise<boolean> {
  const { replyTo, headers, ...rest } = mailJobSchema.parse(data);
  // Rebuilt rather than spread: under `exactOptionalPropertyTypes` an absent
  // Reply-To and one explicitly set to `undefined` are different types, and
  // only the absent one falls through to the configured default.
  const message: ComposedEmail = {
    ...rest,
    ...(replyTo != null ? { replyTo } : {}),
    ...(headers != null ? { headers } : {}),
  };
  return deliverEmail(message);
}
