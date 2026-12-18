import type { DataContext } from "../../data/context.ts";
import type { StaffDeleteOutcome } from "../../data/groups.ts";
import { contentReportsRepo, groupReportsRepo, groupsRepo, usersRepo } from "../../data/index.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import staffGroupMessages from "../../messages/staff-groups.ts";
import { buildGroupDeletedEmail, sendEmailInTx, type MailLogger } from "../mail/index.ts";
import { notifyBatch } from "../notifications/service.ts";
import { THETA_MESSAGE_TEXT_MAX } from "../notifications/theta-message.ts";
import { NOTIFICATION_TYPES } from "../notifications/types.ts";

/**
 * THETA'S STAFF DELETE A GROUP (drizzle/0220). Decided with Niels on
 * 2026-12-17: the same hard delete a group's own admin makes, refused while
 * the group has sub-groups, with a reason that is logged
 * (`staff_group_deletions`) and told to the group's admins and moderators.
 *
 * WHOEVER HAS A PENDING REPORT ABOUT THE GROUP is told too (a bell row,
 * not the reason): the cascade takes their report with the group, and the
 * deletion log keeps a copy of it (`staff_group_deletions.reports`).
 *
 * THEY ARE TOLD FIRST, in the same transaction, while the group still has a
 * name and members to read: a bell row and an email each, in their own
 * language. The bell is a `thetaMessage` (no group on the row), so it is not
 * taken by the cascade; the email carries the whole reason. If the delete is
 * refused the transaction rolls back and nobody hears anything.
 */

/** Where the bell row leads: the group is gone, so their own groups. */
const AFTER_DELETE_PATH = "/grupper/mine";

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export async function deleteGroupAsTheta(
  ctx: DataContext,
  log: MailLogger | undefined,
  input: { groupId: number; groupName: string; reason: string },
): Promise<StaffDeleteOutcome> {
  if (await groupsRepo.hasSubGroups(ctx, input.groupId)) return "has_sub_groups";

  const recipientIds = (await contentReportsRepo.staffGroupModeratorIds(ctx, input.groupId)).filter(
    (id) => id !== ctx.viewer.id,
  );
  const recipients = (await Promise.all(recipientIds.map((id) => usersRepo.findUserById(ctx, id)))).filter(
    (u) => u != null,
  );

  const told = new Set(recipients.map((u) => u.id));
  const reporters = (
    await Promise.all(
      (await groupReportsRepo.pendingReporterIds(ctx, input.groupId))
        .filter((id) => id !== ctx.viewer.id && !told.has(id))
        .map((id) => usersRepo.findUserById(ctx, id)),
    )
  ).filter((u) => u != null);

  await notifyBatch(ctx, [
    ...recipients.map((user) => ({
      userId: user.id,
      actorId: null,
      notificationType: NOTIFICATION_TYPES.thetaMessage,
      data: {
        text: withLocale(user.locale, () =>
          clip(t(staffGroupMessages).bell(input.groupName, input.reason), THETA_MESSAGE_TEXT_MAX),
        ),
        href: AFTER_DELETE_PATH,
      },
      pushOnly: true,
    })),
    ...reporters.map((user) => ({
      userId: user.id,
      actorId: null,
      notificationType: NOTIFICATION_TYPES.thetaMessage,
      data: {
        text: withLocale(user.locale, () =>
          clip(t(staffGroupMessages).reporterBell(input.groupName), THETA_MESSAGE_TEXT_MAX),
        ),
        href: AFTER_DELETE_PATH,
      },
      pushOnly: true,
    })),
  ]);
  for (const user of recipients) {
    if (!user.email) continue;
    const message = withLocale(user.locale, () =>
      buildGroupDeletedEmail({ to: user.email, group: input.groupName, reason: input.reason }),
    );
    await sendEmailInTx(ctx, message, log);
  }

  return groupsRepo.staffDeleteGroup(ctx, input.groupId, input.reason);
}
