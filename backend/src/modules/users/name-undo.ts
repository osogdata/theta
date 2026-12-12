import { hashToken } from "../../auth/tokens.ts";
import { authRepo, usersRepo, type DataContext } from "../../data/index.ts";
import type { PreviousName } from "../../data/auth.ts";
import { withLocale } from "../../lib/i18n.ts";
import { nameUndoUrl } from "../auth/links.ts";
import { mintEmailToken } from "../auth/tokens.ts";
import { buildNameChangedEmail, sendEmailInTx, type MailLogger } from "../mail/index.ts";

/**
 * "FORTRYD" (drizzle/0200). A name change spends the account's one free
 * change (0201), so a prank from an open, signed-in browser would stick and
 * spend it. Every real change now mails the account a link that puts the
 * previous name back and gives the change back (`POST /name-changes/undo`);
 * there is no confirmation step before the change itself.
 *
 * Called in the change's own transaction, after the write: the token and the
 * mail commit with the change or not at all. Only the newest mail's link
 * works, and it undoes the latest change, so the earlier ones are spent here.
 */

/** How long the link works: 30 days, as the mail says. */
export const NAME_UNDO_TTL_MS = 30 * 86_400_000;

export async function mailNameUndo(
  ctx: DataContext,
  log: MailLogger | undefined,
  input: { userId: number; previous: PreviousName; turnedOff?: boolean },
): Promise<void> {
  const user = await usersRepo.findUserById(ctx, input.userId);
  if (!user) return;
  await authRepo.expireEmailTokens(ctx, user.id, "name_undo");
  const token = mintEmailToken();
  await authRepo.createEmailToken(ctx, {
    userId: user.id,
    email: user.email,
    tokenHash: hashToken(token),
    scope: "name_undo",
    expiresAt: new Date(Date.now() + NAME_UNDO_TTL_MS),
    firstName: input.previous.firstName,
    lastName: input.previous.lastName,
    prevNameChangesLeft: input.previous.nameChangesLeft,
  });
  const shown = (name: { firstName: string | null; lastName: string | null }) =>
    [name.firstName, name.lastName].map((half) => half?.trim()).filter(Boolean).join(" ");
  await sendEmailInTx(
    ctx,
    withLocale(user.locale, () =>
      buildNameChangedEmail({
        to: user.email,
        from: input.turnedOff ? null : shown(input.previous),
        name: shown(user),
        url: nameUndoUrl(token),
      }),
    ),
    log,
  );
}
