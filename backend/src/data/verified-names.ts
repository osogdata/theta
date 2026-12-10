import { and, eq, isNull } from "drizzle-orm";
import { users, verifiedNames } from "../db/schema/index.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { confirmEmailToken, findSpendableEmailToken, setUserName, type PreviousName } from "./auth.ts";
import type { DataContext } from "./context.ts";
import { isValidPick, legalNameWords, namesOfPick, normaliseLegalName, pickOf } from "../modules/users/legal-name.ts";

/**
 * "NAVN BEKRÆFTET" (drizzle/0196). The person's legal name is kept only while
 * the confirmed name is on; their shown name is one of its words as the first
 * name and a LATER word as the last name, so a middle name may stand as the
 * last name and a second given name as the first. The rules of the 30-day
 * name wait (decision 2026-12-09): turning it on is free, re-picking counts,
 * turning it off counts.
 */

export type VerifiedNameSource = "mitid" | "theta";

export interface VerifiedName {
  legalName: string;
  source: VerifiedNameSource;
  confirmedAt: Date;
}

export async function verifiedNameOf(ctx: DataContext, userId: number): Promise<VerifiedName | null> {
  const [row] = await ctx.tx
    .select({ legalName: verifiedNames.legalName, source: verifiedNames.source, confirmedAt: verifiedNames.confirmedAt })
    .from(verifiedNames)
    .where(eq(verifiedNames.userId, userId))
    .limit(1);
  return row ? { ...row, source: row.source as VerifiedNameSource } : null;
}

/**
 * Turn it on (or replace the legal name it stands on) and show the picked
 * words. No wait stamped: a name checked against an ID is not the free-text
 * change the wait is for. The caller has checked `isValidPick`.
 */
export async function turnOnVerifiedName(
  ctx: DataContext,
  input: { userId: number; legalName: string; source: VerifiedNameSource; setById: number | null; keep: number[] },
  now: Date = new Date(),
): Promise<void> {
  const legalName = normaliseLegalName(input.legalName);
  const words = legalNameWords(legalName);
  await ctx.tx
    .insert(verifiedNames)
    .values({ userId: input.userId, legalName, source: input.source, setById: input.setById, confirmedAt: now })
    .onConflictDoUpdate({
      target: verifiedNames.userId,
      set: { legalName, source: input.source, setById: input.setById, confirmedAt: now },
    });
  await ctx.tx
    .update(users)
    .set(namesOfPick(words, input.keep))
    .where(eq(users.id, input.userId));
  forgetSessionsOf(ctx.tx, input.userId);
}

/**
 * Show other words of the same legal name. Through `setUserName`, so the
 * 30-day wait applies as to any name change. `null`: the confirmed name is
 * not on, or the pick is not valid for it.
 */
export async function repickVerifiedName(
  ctx: DataContext,
  userId: number,
  keep: number[],
  now: Date = new Date(),
): Promise<null | { changed: boolean; previous?: PreviousName } | { availableAt: Date }> {
  const current = await verifiedNameOf(ctx, userId);
  if (!current) return null;
  const words = legalNameWords(current.legalName);
  if (!isValidPick(words, keep)) return null;
  const named = await setUserName(ctx, userId, namesOfPick(words, keep), now, {
    allowWhileVerified: true,
  });
  return "verifiedNameOn" in named ? { changed: false } : named;
}

/**
 * Turn it off: the legal name is deleted, the shown name stays as it is, and
 * the 30-day wait starts (it is the last step before free text). Answers the
 * name and the wait as they were, for the change's undo; `null` when it was
 * not on.
 */
export async function turnOffVerifiedName(
  ctx: DataContext,
  userId: number,
  now: Date = new Date(),
): Promise<PreviousName | null> {
  const [before] = await ctx.tx
    .select({ firstName: users.firstName, lastName: users.lastName, nameChangedAt: users.nameChangedAt })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  const gone = await ctx.tx
    .delete(verifiedNames)
    .where(eq(verifiedNames.userId, userId))
    .returning({ userId: verifiedNames.userId });
  if (gone.length === 0 || !before) return null;
  await ctx.tx.update(users).set({ nameChangedAt: now }).where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
  return before;
}

/**
 * "FORTRYD" (drizzle/0197): spend a name change's undo link and put the name
 * and the wait back as they were before the change, so the change does not
 * count. `null`: the link is unknown, spent, expired, or its account gone.
 *
 * The legal name is not on the token (it is kept only while the confirmed
 * name is on), so the confirmed name is never turned back on here.
 * `verifiedNameOff`: the change undone was turning it off. That change left
 * the words as they were, so it is the one undo that finds them unchanged,
 * with the confirmed name still off; the page then says it can be turned on
 * again with MitID.
 *
 * While the confirmed name IS on (still on after a re-pick, or turned on
 * again since), only words of that legal name may be put back:
 * `{ notConfirmedWords }` otherwise, and the caller's refusal rolls the spend
 * back with it. Sessions are the caller's to revoke.
 */
export async function undoNameChange(
  ctx: DataContext,
  tokenHash: string,
): Promise<
  | null
  | { notConfirmedWords: true }
  | { userId: number; firstName: string | null; lastName: string | null; verifiedNameOff: boolean }
> {
  const token = await findSpendableEmailToken(ctx, tokenHash, "name_undo");
  if (!token || !(await confirmEmailToken(ctx, token.id))) return null;
  const [current] = await ctx.tx
    .select({ firstName: users.firstName, lastName: users.lastName, nameVerified: users.nameVerified })
    .from(users)
    .where(and(eq(users.id, token.userId), isNull(users.deletedAt)))
    .for("update");
  if (!current) return null;

  const previous = { firstName: token.firstName, lastName: token.lastName };
  if (current.nameVerified) {
    const legal = await verifiedNameOf(ctx, token.userId);
    if (legal && pickOf(legalNameWords(legal.legalName), previous) === null) return { notConfirmedWords: true };
  }
  const same = (a: string | null, b: string | null) => (a?.trim() || null) === (b?.trim() || null);
  const verifiedNameOff =
    !current.nameVerified && same(current.firstName, previous.firstName) && same(current.lastName, previous.lastName);

  await ctx.tx
    .update(users)
    .set({ ...previous, nameChangedAt: token.prevNameChangedAt })
    .where(eq(users.id, token.userId));
  forgetSessionsOf(ctx.tx, token.userId);
  return { userId: token.userId, ...previous, verifiedNameOff };
}
