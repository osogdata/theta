import { identityVerificationRepo, notificationsRepo } from "../../data/index.ts";
import { INTL_TAG, withLocale, type Locale } from "../../lib/i18n.ts";
import { reportError } from "../../sentry.ts";
import { verificationPolicy } from "../verification/policy.ts";
import { buildVerificationAnnouncementEmail, sendEmail } from "../mail/index.ts";

/**
 * THE ANNOUNCEMENT OF MANDATORY VERIFICATION (OSO-1577).
 *
 * ONE mail to everybody who is not verified: the date, how to verify, the
 * meeting for people without MitID, and a paragraph for group admins. An
 * admin sends it with a button (`POST /admin/verification/announcement`),
 * which claims the one send for the date and enqueues the job below; the job
 * writes one `theta.mail` job per person, each in that person's language.
 *
 * In this directory because it reads on the system connection (every
 * unverified person, whatever group they are in), which only a job may.
 *
 * `retryLimit: 0` where it is enqueued: a rerun would mail the people the
 * first run already reached. One person's mail failing to queue is reported
 * and does not stop the rest.
 */

/** "15. januar 2027", in the reader's language (Greenlandic dates are Danish, see `INTL_TAG`). */
export function announcementDate(requiredFrom: string, locale: Locale | null): string {
  return new Intl.DateTimeFormat(INTL_TAG[locale ?? "da"], {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${requiredFrom}T12:00:00Z`));
}

export async function runVerificationAnnouncementJob(
  data: Record<string, unknown>,
): Promise<{ queued: number }> {
  const requiredFrom = String(data.requiredFrom ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requiredFrom)) return { queued: 0 };
  const recipients = await notificationsRepo.withSystemData((ctx) =>
    identityVerificationRepo.listUnverifiedRecipientsForJob(ctx),
  );
  // Sent after the date (the rule binds already): the mail says so, not "fra".
  const policy = verificationPolicy();
  const passed = policy.enforced && policy.requiredFrom === requiredFrom;
  let queued = 0;
  for (const person of recipients) {
    try {
      await sendEmail(
        withLocale(person.locale, () =>
          buildVerificationAnnouncementEmail({
            to: person.email,
            date: announcementDate(requiredFrom, person.locale),
            passed,
          }),
        ),
      );
      queued += 1;
    } catch (error) {
      reportError(error, { where: "verification-announcement" });
    }
  }
  return { queued };
}
