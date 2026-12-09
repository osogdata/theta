import { notificationsRepo, operatorDigestRepo } from "../../data/index.ts";
import { withLocale } from "../../lib/i18n.ts";
import { buildOperatorDigestEmail, sendEmailInTx } from "../mail/index.ts";
import { displayName } from "../users/display-name.ts";
import { feedbackAlertRecipient } from "../feedback/alert.ts";

/**
 * THE OPERATOR'S MORNING MAIL: `theta.operator-digest`, weekdays at 08:30 in
 * `THETA_LOCAL_TIME_ZONE`.
 *
 * Feedback (`POST /feedback`), requests for the verification meeting
 * (`POST /me/verification-request`) and reports of illegal content (OSO-1594,
 * since drizzle/0190) used to mail the operator one message each, as they
 * arrived. They are triaged once a day, so they are now told once a day:
 * everything since the last run, in one mail. Monday's covers the weekend. A
 * morning with nothing new sends nothing. Groups reported to the team
 * (OSO-1721, since drizzle/0197) and people reported from their profile
 * (OSO-1961, drizzle/0199) are counted here too, per reason.
 *
 * WHO RECEIVES IT is still `THETA_FEEDBACK_NOTIFY_TO`, and empty still means
 * nobody: the rows are stamped all the same, so configuring an address later
 * does not deliver a backlog of everything a dev box ever collected.
 *
 * The stamp and the mail are one transaction (see `data/operator-digest.ts`):
 * a run that fails sends nothing and stamps nothing, and pg-boss's retry, or
 * the next morning, picks the same rows up.
 */
export async function runOperatorDigestJob(): Promise<{
  feedback: number;
  verificationRequests: number;
  illegalReports: number;
  /** Reports, not reasons: the sum of the counts. */
  groupReports: number;
  /** Reports, not people, as `groupReports`. */
  userReports: number;
  sent: boolean;
}> {
  return notificationsRepo.withSystemData(async (ctx) => {
    const feedback = await operatorDigestRepo.takePendingFeedbackForJob(ctx);
    const requests = await operatorDigestRepo.takePendingVerificationRequestsForJob(ctx);
    const illegal = await operatorDigestRepo.takePendingIllegalReportsForJob(ctx);
    const groupReports = await operatorDigestRepo.takePendingGroupReportsForJob(ctx);
    const userReports = await operatorDigestRepo.takePendingUserReportsForJob(ctx);
    const to = feedbackAlertRecipient();
    const counts = {
      feedback: feedback.length,
      verificationRequests: requests.length,
      illegalReports: illegal.length,
      groupReports: groupReports.reduce((sum, r) => sum + r.count, 0),
      userReports: userReports.reduce((sum, r) => sum + r.count, 0),
    };
    if (to == null || Object.values(counts).every((n) => n === 0)) {
      return { ...counts, sent: false };
    }

    // An operator mail, to an address and not a member: always Danish.
    const mail = withLocale(null, () =>
      buildOperatorDigestEmail({
        to,
        feedback: feedback.map((f) => ({
          submitterName: f.name,
          submitterEmail: f.email,
          message: f.message,
          hasVoice: f.hasVoice,
          imageCount: f.imageCount,
        })),
        verificationRequests: requests.map((r) => ({
          requesterName: displayName({ id: r.userId, name: r.name }),
          requesterEmail: r.email,
          reason: r.reason,
        })),
        illegalReports: illegal,
        groupReports,
        userReports,
      }),
    );
    await sendEmailInTx(ctx, mail);
    return { ...counts, sent: true };
  });
}
