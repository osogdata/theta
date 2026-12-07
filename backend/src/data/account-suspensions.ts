import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { accountSuspensions, bannedIdentities, users } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";
import { revokeAllSessions } from "./sessions.ts";

/**
 * SUSPEND OR BAN AN ACCOUNT, FROM /admin (drizzle/0183).
 *
 * `users.suspended_till` is what shuts the account out: no session is minted or
 * resolved while it is in the future (`CAN_HOLD_A_SESSION`). These functions
 * set it together with the record in `account_suspensions`, sign the person out
 * everywhere, and for a ban copy their identity hashes to `banned_identities`
 * so that the same person cannot verify a new account.
 *
 * Staff only: both tables are under an `app_is_platform_admin()` policy, and
 * the routes check `requireSiteAdmin` first.
 */

/** A ban runs to here: past anything a person will live to see, and a plain date every client parses. */
export const BAN_TILL = new Date("9999-12-31T00:00:00Z");

export type SuspensionKind = "suspension" | "ban";

export type CurrentSuspension = {
  kind: SuspensionKind;
  till: Date;
  /** `null` for a suspension set by hand before the record existed. */
  reason: string | null;
  since: Date | null;
  createdById: number | null;
};

/** The live suspension or ban of an account, or `null` when it may sign in. */
export async function currentSuspension(ctx: DataContext, userId: number): Promise<CurrentSuspension | null> {
  const [user] = await ctx.tx
    .select({ till: users.suspendedTill })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const till = user?.till ?? null;
  if (till == null || till.getTime() <= Date.now()) return null;
  const [row] = await ctx.tx
    .select()
    .from(accountSuspensions)
    .where(and(eq(accountSuspensions.userId, userId), isNull(accountSuspensions.liftedAt)))
    .orderBy(desc(accountSuspensions.createdAt))
    .limit(1);
  if (!row) {
    return { kind: till.getTime() >= BAN_TILL.getTime() ? "ban" : "suspension", till, reason: null, since: null, createdById: null };
  }
  return { kind: row.kind, till, reason: row.reason, since: row.createdAt, createdById: row.createdById };
}

/**
 * Suspend for a while, or ban. A suspension or ban already in force is
 * replaced: it is marked lifted by the same person, and its blocked
 * identities go with it. Returns how many identities the ban blocked (0 for a
 * suspension, and for an account that never verified).
 */
export async function suspendAccount(
  ctx: DataContext,
  input: { userId: number; kind: SuspensionKind; till: Date; reason: string; byId: number },
): Promise<{ blockedIdentities: number }> {
  await liftRows(ctx, input.userId, input.byId);
  await ctx.tx.update(users).set({ suspendedTill: input.till }).where(eq(users.id, input.userId));
  const [row] = await ctx.tx
    .insert(accountSuspensions)
    .values({
      userId: input.userId,
      kind: input.kind,
      suspendedTill: input.till,
      reason: input.reason,
      createdById: input.byId,
    })
    .returning({ id: accountSuspensions.id });
  let blockedIdentities = 0;
  if (input.kind === "ban") {
    const result = await ctx.tx.execute<{ n: number }>(
      sql`SELECT app_ban_identities(${row!.id}::bigint, ${input.userId}::bigint) AS n`,
    );
    blockedIdentities = Number([...result][0]?.n ?? 0);
  }
  // Signed out everywhere at once; the session cache is told by `revokeAllSessions`.
  await revokeAllSessions(ctx, input.userId);
  return { blockedIdentities };
}

/** Let the person sign in again. False when nothing was in force. */
export async function liftSuspension(ctx: DataContext, userId: number, byId: number): Promise<boolean> {
  const cleared = await ctx.tx
    .update(users)
    .set({ suspendedTill: null })
    .where(and(eq(users.id, userId), gt(users.suspendedTill, sql`now()`)))
    .returning({ id: users.id });
  await liftRows(ctx, userId, byId);
  return cleared.length > 0;
}

/** Mark every unlifted record of the account lifted, and free the identities a ban blocked. */
async function liftRows(ctx: DataContext, userId: number, byId: number): Promise<void> {
  const lifted = await ctx.tx
    .update(accountSuspensions)
    .set({ liftedAt: new Date(), liftedById: byId })
    .where(and(eq(accountSuspensions.userId, userId), isNull(accountSuspensions.liftedAt)))
    .returning({ id: accountSuspensions.id });
  if (lifted.length > 0) {
    await ctx.tx.delete(bannedIdentities).where(inArray(bannedIdentities.suspensionId, lifted.map((r) => r.id)));
  }
}

/**
 * Is this identity banned? For the person verifying (MitID) or the admin
 * granting "Verificeret af Theta": `app_identity_banned` answers yes or no and
 * reads nothing else to them.
 */
export async function isIdentityBanned(ctx: DataContext, source: "mitid" | "theta", hash: string): Promise<boolean> {
  const result = await ctx.tx.execute<{ banned: boolean }>(
    sql`SELECT app_identity_banned(${source}, ${hash}) AS banned`,
  );
  return [...result][0]?.banned === true;
}
