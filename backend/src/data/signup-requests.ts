import { and, desc, eq, gt, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { signupRequests, users } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * OPEN SIGN-UP'S PENDING REQUESTS (`/login/opret-konto` without an
 * invitation). No RLS on the table (drizzle/0163): the anonymous form writes
 * a row and the anonymous redeem spends it, by address and code. The rules
 * are `group-creation.ts`'s, which are login codes' (OSO-866).
 */

export type SignupRequest = typeof signupRequests.$inferSelect;
type NewSignupRequest = Omit<typeof signupRequests.$inferInsert, "id" | "createdAt" | "confirmedAt" | "failedAttempts">;

export async function createRequest(ctx: DataContext, row: NewSignupRequest): Promise<void> {
  await ctx.tx.insert(signupRequests).values(row);
}

/**
 * A NEW REQUEST FROM THE SAME ADDRESS ("Send igen", or the form filled in
 * again): the earlier ones stop working. `keep`: the key's hash of a request
 * sent again FROM THE SAME BROWSER (it sent its key along) — that key's live
 * requests stay, so the code in an earlier mail still works in that window
 * (`supersedeBeyondNewest` caps how many). Everybody else's stop, so a
 * stranger's request never stays live beside the owner's. Marked, not deleted
 * (`confirmed_at` is "spent or superseded"), so their wrong guesses still
 * count against the address.
 */
export async function supersedeRequests(ctx: DataContext, email: string, keep?: string): Promise<void> {
  await ctx.tx
    .update(signupRequests)
    .set({ codeHash: null, confirmedAt: new Date() })
    .where(
      and(
        eq(signupRequests.email, email),
        isNull(signupRequests.confirmedAt),
        keep === undefined ? undefined : ne(signupRequests.requestTokenHash, keep),
      ),
    );
}

/** Unconfirmed and unexpired. */
const live = () => and(isNull(signupRequests.confirmedAt), gt(signupRequests.expiresAt, sql`now()`));

/** Whether the address has a live request made with this key (its hash): "Send igen" from the same browser. */
export async function hasLiveRequest(ctx: DataContext, email: string, requestTokenHash: string): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: signupRequests.id })
    .from(signupRequests)
    .where(and(eq(signupRequests.email, email), eq(signupRequests.requestTokenHash, requestTokenHash), live()))
    .limit(1);
  return rows.length > 0;
}

/**
 * At most `keep` live requests per key: the key's older ones beyond its newest
 * `keep` are superseded. Each live one is a code a guess is checked against,
 * so this bounds how much one key's guess can hit.
 */
export async function supersedeBeyondNewest(
  ctx: DataContext,
  email: string,
  requestTokenHash: string,
  keep: number,
): Promise<void> {
  const mine = and(eq(signupRequests.email, email), eq(signupRequests.requestTokenHash, requestTokenHash), live());
  const newest = ctx.tx
    .select({ id: signupRequests.id })
    .from(signupRequests)
    .where(mine)
    .orderBy(desc(signupRequests.id))
    .limit(keep);
  await ctx.tx
    .update(signupRequests)
    .set({ codeHash: null, confirmedAt: new Date() })
    .where(and(mine, notInArray(signupRequests.id, newest)));
}

/**
 * EVERY request this browser made for the address (its key's hash) that is
 * still kept — live, spent or superseded — NEWEST FIRST and LOCKED for the
 * rest of the transaction. The live ones are what a typed code is checked
 * against; the rest are there so the answer is read from the key's own rows
 * alone, and does not change when another key's request supersedes them
 * (routes/v1/signup-requests.ts). Concurrent guesses queue on the rows, so
 * "five wrong guesses spend them" is a cap (`lockLiveLoginCode`'s reason).
 */
export async function lockKeyRequests(
  ctx: DataContext,
  email: string,
  requestTokenHash: string,
): Promise<SignupRequest[]> {
  return ctx.tx
    .select()
    .from(signupRequests)
    .where(
      and(
        eq(signupRequests.email, email),
        eq(signupRequests.requestTokenHash, requestTokenHash),
        gt(signupRequests.expiresAt, sql`now()`),
      ),
    )
    .orderBy(desc(signupRequests.id))
    .for("update");
}

/**
 * ONE NEW REQUEST PER ADDRESS AT A TIME, until the transaction ends. Without
 * it two forms sent at once for the same address could each read "no live
 * request with my key" and supersede only what was there before either
 * insert, leaving both keys live. A transaction-scoped advisory lock on the
 * address's hash: no row to lock exists yet, and it is released at commit.
 */
export async function lockAddress(ctx: DataContext, email: string): Promise<void> {
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`signup:${email}`}))`);
}

/** Wrong codes typed for the address since `since`, over all its requests: the per-address cap. */
export async function wrongCodesSince(ctx: DataContext, email: string, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`coalesce(sum(${signupRequests.failedAttempts}), 0)::int` })
    .from(signupRequests)
    .where(and(eq(signupRequests.email, email), gt(signupRequests.createdAt, since)));
  return rows[0]?.n ?? 0;
}

/** Count one wrong code against the request (the caller holds its lock). */
export async function recordWrongCode(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx
    .update(signupRequests)
    .set({ failedAttempts: sql`${signupRequests.failedAttempts} + 1` })
    .where(eq(signupRequests.id, id));
}

/**
 * The key's wrong-guess budget is spent: every one of these codes stops
 * working. The requests stay unconfirmed, so the refusal can say why
 * (`tooManyTries`), and "Send igen" with the key still keeps it.
 */
export async function voidCodes(ctx: DataContext, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await ctx.tx.update(signupRequests).set({ codeHash: null }).where(inArray(signupRequests.id, ids));
}

/** Spend requests a code matched (all of one key's). The rows are locked, so this cannot lose a race. */
export async function spendRequestsById(ctx: DataContext, ids: number[]): Promise<SignupRequest[]> {
  if (ids.length === 0) return [];
  return ctx.tx
    .update(signupRequests)
    .set({ confirmedAt: new Date(), codeHash: null })
    .where(and(inArray(signupRequests.id, ids), live()))
    .returning();
}

/**
 * Spend every request still out at the ACCOUNT's address: what a password
 * reset and a password change do (OSO-1616, as `group-creation.ts`). For an
 * existing account a request's code is a sign-in, so a password reset must
 * end it as it ends every other one.
 */
export async function expireRequestsOfUser(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx
    .update(signupRequests)
    .set({ confirmedAt: new Date(), codeHash: null })
    .where(
      and(
        isNull(signupRequests.confirmedAt),
        sql`${signupRequests.email} = (SELECT lower(${users.email}) FROM ${users} WHERE ${users.id} = ${userId})`,
      ),
    );
}

/** The nightly purge: every request past `expires_at`, spent or not. Its password hash goes with it. */
export async function deleteExpiredForJob(ctx: DataContext, now: Date, limit: number): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM signup_requests WHERE id IN (
      SELECT id FROM signup_requests WHERE expires_at < ${now.toISOString()}::timestamptz LIMIT ${limit})
    RETURNING id`);
  return (rows as unknown as unknown[]).length;
}
