import { eq } from "drizzle-orm";
import { users, verifiedNames } from "../db/schema/index.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { setUserName } from "./auth.ts";
import type { DataContext } from "./context.ts";

/**
 * "NAVN BEKRÆFTET" (drizzle/0195). The person's legal name is kept only while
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

/** One space between words, none around: how a legal name is kept and compared. */
export function normaliseLegalName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** The words a shown name is picked from. A hyphenated name is one word. */
export function legalNameWords(legalName: string): string[] {
  const normal = normaliseLegalName(legalName);
  return normal === "" ? [] : normal.split(" ");
}

/** `first` any word but the last, `last` any word after it. */
export function isValidPick(words: string[], first: number, last: number): boolean {
  return Number.isInteger(first) && Number.isInteger(last) && first >= 0 && first < last && last < words.length;
}

/** The default pick: the first word and the last. `null` for a one-word name. */
export function defaultPick(words: string[]): { first: number; last: number } | null {
  return words.length >= 2 ? { first: 0, last: words.length - 1 } : null;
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
  input: { userId: number; legalName: string; source: VerifiedNameSource; setById: number | null; first: number; last: number },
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
    .set({ firstName: words[input.first]!, lastName: words[input.last]! })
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
  pick: { first: number; last: number },
  now: Date = new Date(),
): Promise<null | { changed: boolean } | { availableAt: Date }> {
  const current = await verifiedNameOf(ctx, userId);
  if (!current) return null;
  const words = legalNameWords(current.legalName);
  if (!isValidPick(words, pick.first, pick.last)) return null;
  const named = await setUserName(ctx, userId, { firstName: words[pick.first]!, lastName: words[pick.last]! }, now, {
    allowWhileVerified: true,
  });
  return "verifiedNameOn" in named ? { changed: false } : named;
}

/**
 * Turn it off: the legal name is deleted, the shown name stays as it is, and
 * the 30-day wait starts (it is the last step before free text). `false` when
 * it was not on.
 */
export async function turnOffVerifiedName(ctx: DataContext, userId: number, now: Date = new Date()): Promise<boolean> {
  const gone = await ctx.tx
    .delete(verifiedNames)
    .where(eq(verifiedNames.userId, userId))
    .returning({ userId: verifiedNames.userId });
  if (gone.length === 0) return false;
  await ctx.tx.update(users).set({ nameChangedAt: now }).where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
  return true;
}
