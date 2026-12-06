import type { DataContext } from "../../data/context.ts";
import { afterCommit } from "../../db/after-commit.ts";
import { withLocale, type Locale } from "../../lib/i18n.ts";
import { buildGroupClosedEmail, sendEmails, type MailLogger } from "../mail/index.ts";

/**
 * A CLOSED GROUP'S ADMINS ARE TOLD BY MAIL (OSO-1722), each in their own
 * language, with the staff's note and "reply if this is a mistake". Members
 * are told nothing. Queued after the commit, as the illegal-content alert
 * (`illegal-report-alert.ts`): a close that rolls back announces nothing, and
 * a mail that cannot be queued does not undo the close.
 */
export async function mailGroupClosed(
  ctx: DataContext,
  log: MailLogger,
  input: { admins: { email: string; locale: Locale | null }[]; groupName: string; note: string; withSubGroups: boolean },
): Promise<void> {
  if (input.admins.length === 0) return;
  const mails = input.admins.map((a) =>
    withLocale(a.locale, () => buildGroupClosedEmail({ to: a.email, groupName: input.groupName, note: input.note, withSubGroups: input.withSubGroups })),
  );
  const send = () => sendEmails(mails, log);
  if (!afterCommit(ctx.tx, send)) await send();
}
