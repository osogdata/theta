import { withData } from "../../data/context.ts";
import { usersRepo } from "../../data/index.ts";
import { withLocale } from "../../lib/i18n.ts";
import {
  buildThetaVerifiedEmail,
  sendEmail,
  type MailLogger,
} from "../mail/index.ts";

/**
 * Tell the person an admin's grant has landed, and what it set in motion
 * (`completed`: what `completeHeld` just ran for them). In their language.
 * A service mail; the kill switch still applies (`deliverEmail`). Never
 * throws: the grant is committed and stands whatever happens to the mail.
 */
export async function notifyThetaVerified(
  userId: number,
  completed: {
    joins: { group: { name: string }; status: "active" | "pending" }[];
    createdGroups: { name: string }[];
  },
  log?: MailLogger & { error(obj: unknown, msg: string): void },
): Promise<boolean> {
  try {
    const user = await withData({ id: userId, isStaff: false }, (ctx) => usersRepo.findUserById(ctx, userId));
    if (!user) return false;
    const namesOf = (status: "active" | "pending") =>
      completed.joins.filter((j) => j.status === status).map((j) => j.group.name);
    await sendEmail(
      withLocale(user.locale, () =>
        buildThetaVerifiedEmail({
          to: user.email,
          joined: namesOf("active"),
          requested: namesOf("pending"),
          created: completed.createdGroups.map((g) => g.name),
        }),
      ),
      log,
    );
    return true;
  } catch (error) {
    log?.error({ err: error }, "theta verified mail could not be queued");
    return false;
  }
}
