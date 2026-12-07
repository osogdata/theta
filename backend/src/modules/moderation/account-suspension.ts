import type { DataContext } from "../../data/context.ts";
import { accountSuspensionsRepo, usersRepo } from "../../data/index.ts";
import { BAN_TILL, type SuspensionKind } from "../../data/account-suspensions.ts";
import { Problem } from "../../http/problems.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import adminMessages from "../../messages/admin.ts";
import { formatSuspensionEnd } from "../groups/suspension.ts";
import { buildAccountSuspendedEmail, sendEmailInTx, type MailLogger } from "../mail/index.ts";

/**
 * SUSPEND OR BAN AN ACCOUNT FROM /admin (drizzle/0183), decided with Niels on
 * 2026-12-07:
 *
 *  · A SUSPENSION is for a number of days and ends by itself. A BAN is for
 *    good and blocks the person's MitID (and "Verificeret af Theta" CPR), so
 *    the same person cannot verify a new account.
 *  · Their content stays as it is; their groups are not told.
 *  · The person gets an email at once: suspended until when, or banned, and
 *    the reason. A reply reaches Theta's team (the default Reply-To).
 *  · They are signed out everywhere. A new suspension replaces the one in force.
 *  · Not yourself, and not another administrator.
 */

const DAY_MS = 86_400_000;

export async function suspendAccount(
  ctx: DataContext,
  log: MailLogger | undefined,
  input: { userId: number; kind: SuspensionKind; days: number | null; reason: string },
): Promise<void> {
  const actorId = ctx.viewer.id!;
  if (input.userId === actorId) throw new Problem("conflict", { message: t(adminMessages).suspendSelf });
  const user = await usersRepo.findUserById(ctx, input.userId);
  if (!user) throw new Problem("notFound");
  if (user.admin) throw new Problem("conflict", { message: t(adminMessages).suspendAdmin });

  const ban = input.kind === "ban";
  const till = ban ? BAN_TILL : new Date(Date.now() + (input.days ?? 0) * DAY_MS);
  await accountSuspensionsRepo.suspendAccount(ctx, {
    userId: user.id,
    kind: input.kind,
    till,
    reason: input.reason,
    byId: actorId,
  });

  if (user.email) {
    const message = withLocale(user.locale, () =>
      buildAccountSuspendedEmail({
        to: user.email,
        ban,
        until: ban ? null : formatSuspensionEnd(till),
        reason: input.reason,
      }),
    );
    await sendEmailInTx(ctx, message, log);
  }
}

/** Let the person sign in again. No email: they find out by signing in. */
export async function liftAccountSuspension(ctx: DataContext, userId: number): Promise<void> {
  const user = await usersRepo.findUserById(ctx, userId);
  if (!user) throw new Problem("notFound");
  if (!(await accountSuspensionsRepo.liftSuspension(ctx, userId, ctx.viewer.id!))) {
    throw new Problem("conflict", { message: t(adminMessages).suspendNothing });
  }
}
