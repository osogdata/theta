import { and, asc, desc, eq, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { type CursorPosition, timestampKey } from "../http/cursor.ts";
import {
  securityEvents,
  twoStepChallenges,
  twoStepFactors,
  twoStepFailures,
  twoStepRecoveryCodes,
} from "../db/schema/index.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import type { DataContext } from "./context.ts";

/**
 * TOTRINSBEKRÆFTELSE (OSO-2223): factors, recovery codes, the failure counter
 * and the security log. Every table here has RLS (drizzle/0200): a member's
 * own rows only, and the log readable by staff. The WHERE still names the
 * user, so a query reads as what it means.
 *
 * A write that adds or removes a factor changes what `findSessionUser`
 * answers (`twoStepEnrolled`), so it forgets the account's cached sessions.
 */

export type FactorKind = "passkey" | "totp";

export interface FactorRow {
  id: number;
  kind: FactorKind;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

const FACTOR_COLUMNS = {
  id: twoStepFactors.id,
  kind: sql<FactorKind>`${twoStepFactors.kind}`,
  name: twoStepFactors.name,
  createdAt: twoStepFactors.createdAt,
  lastUsedAt: twoStepFactors.lastUsedAt,
};

/** The account's factors, oldest first. No secret is selected. */
export async function listFactors(ctx: DataContext, userId: number): Promise<FactorRow[]> {
  return ctx.tx
    .select(FACTOR_COLUMNS)
    .from(twoStepFactors)
    .where(eq(twoStepFactors.userId, userId))
    .orderBy(asc(twoStepFactors.createdAt), asc(twoStepFactors.id));
}

/** The account's authenticator app, with its wrapped secret, or null. */
export async function findTotp(
  ctx: DataContext,
  userId: number,
): Promise<{ id: number; secretCiphertext: string; lastUsedStep: number | null } | null> {
  const rows = await ctx.tx
    .select({
      id: twoStepFactors.id,
      secretCiphertext: sql<string>`${twoStepFactors.secretCiphertext}`,
      lastUsedStep: twoStepFactors.lastUsedStep,
    })
    .from(twoStepFactors)
    .where(and(eq(twoStepFactors.userId, userId), eq(twoStepFactors.kind, "totp")))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Add the authenticator app. Null when the account already has one (the
 * partial unique index decides, so two confirms racing cannot both win).
 */
export async function insertTotp(
  ctx: DataContext,
  input: { userId: number; name: string; secretCiphertext: string; usedStep: number },
): Promise<FactorRow | null> {
  const rows = await ctx.tx
    .insert(twoStepFactors)
    .values({
      userId: input.userId,
      kind: "totp",
      name: input.name,
      secretCiphertext: input.secretCiphertext,
      lastUsedStep: input.usedStep,
      lastUsedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning(FACTOR_COLUMNS);
  forgetSessionsOf(ctx.tx, input.userId);
  return rows[0] ?? null;
}

/**
 * Spend `step` on the authenticator app: only if it is NEWER than the last
 * step accepted, in the one UPDATE, so the same code sent twice at once is
 * accepted once (replay, D2).
 */
export async function spendTotpStep(ctx: DataContext, factorId: number, step: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(twoStepFactors)
    .set({ lastUsedStep: step, lastUsedAt: new Date() })
    .where(
      and(
        eq(twoStepFactors.id, factorId),
        sql`(${twoStepFactors.lastUsedStep} IS NULL OR ${twoStepFactors.lastUsedStep} < ${step})`,
      ),
    )
    .returning({ id: twoStepFactors.id });
  return rows.length > 0;
}

export async function renameFactor(
  ctx: DataContext,
  userId: number,
  factorId: number,
  name: string,
): Promise<FactorRow | null> {
  const rows = await ctx.tx
    .update(twoStepFactors)
    .set({ name })
    .where(and(eq(twoStepFactors.id, factorId), eq(twoStepFactors.userId, userId)))
    .returning(FACTOR_COLUMNS);
  return rows[0] ?? null;
}

/** Remove one factor; answers it, or null when it is not the account's. */
export async function deleteFactor(
  ctx: DataContext,
  userId: number,
  factorId: number,
): Promise<FactorRow | null> {
  const rows = await ctx.tx
    .delete(twoStepFactors)
    .where(and(eq(twoStepFactors.id, factorId), eq(twoStepFactors.userId, userId)))
    .returning(FACTOR_COLUMNS);
  forgetSessionsOf(ctx.tx, userId);
  return rows[0] ?? null;
}

/** Two-step off: every factor and every recovery code. Answers how many factors went. */
export async function deleteAllFactors(ctx: DataContext, userId: number): Promise<number> {
  const rows = await ctx.tx
    .delete(twoStepFactors)
    .where(eq(twoStepFactors.userId, userId))
    .returning({ id: twoStepFactors.id });
  await ctx.tx.delete(twoStepRecoveryCodes).where(eq(twoStepRecoveryCodes.userId, userId));
  forgetSessionsOf(ctx.tx, userId);
  return rows.length;
}

/** The account's factors, counted (the delete above's "was it the last?"). */
export async function countFactors(ctx: DataContext, userId: number): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(twoStepFactors)
    .where(eq(twoStepFactors.userId, userId));
  return rows[0]?.n ?? 0;
}

/* passkeys (OSO-2224) */

export interface PasskeyRow {
  id: number;
  credentialId: Buffer;
  publicKey: Buffer;
  signCount: number | null;
  transports: string[] | null;
}

const PASSKEY_COLUMNS = {
  id: twoStepFactors.id,
  credentialId: sql<Buffer>`${twoStepFactors.credentialId}`,
  publicKey: sql<Buffer>`${twoStepFactors.publicKey}`,
  signCount: twoStepFactors.signCount,
  transports: twoStepFactors.transports,
};

/** The account's passkeys, with their keys (for the options and the check). */
export async function listPasskeys(ctx: DataContext, userId: number): Promise<PasskeyRow[]> {
  return ctx.tx
    .select(PASSKEY_COLUMNS)
    .from(twoStepFactors)
    .where(and(eq(twoStepFactors.userId, userId), eq(twoStepFactors.kind, "passkey")))
    .orderBy(asc(twoStepFactors.id));
}

/** One of the account's passkeys by its credential id, or null. */
export async function findPasskey(
  ctx: DataContext,
  userId: number,
  credentialId: Buffer,
): Promise<PasskeyRow | null> {
  const rows = await ctx.tx
    .select(PASSKEY_COLUMNS)
    .from(twoStepFactors)
    .where(
      and(
        eq(twoStepFactors.userId, userId),
        eq(twoStepFactors.kind, "passkey"),
        eq(twoStepFactors.credentialId, credentialId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** Add a passkey. Null when the credential is already registered (to anyone). */
export async function insertPasskey(
  ctx: DataContext,
  input: {
    userId: number;
    name: string;
    credentialId: Buffer;
    publicKey: Buffer;
    signCount: number;
    transports: string[];
  },
): Promise<FactorRow | null> {
  const rows = await ctx.tx
    .insert(twoStepFactors)
    .values({
      userId: input.userId,
      kind: "passkey",
      name: input.name,
      credentialId: input.credentialId,
      publicKey: input.publicKey,
      signCount: input.signCount,
      transports: input.transports,
      lastUsedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning(FACTOR_COLUMNS);
  forgetSessionsOf(ctx.tx, input.userId);
  return rows[0] ?? null;
}

/**
 * Record a use: the new counter, only if it is NEWER than the stored one (or
 * both are 0, a synced passkey's constant), in the one UPDATE, so two
 * assertions racing with the same counter are accepted once.
 */
export async function spendPasskey(ctx: DataContext, factorId: number, counter: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(twoStepFactors)
    .set({ signCount: counter, lastUsedAt: new Date() })
    .where(
      and(
        eq(twoStepFactors.id, factorId),
        sql`(coalesce(${twoStepFactors.signCount}, 0) < ${counter}::bigint
             OR (${counter}::bigint = 0 AND coalesce(${twoStepFactors.signCount}, 0) = 0))`,
      ),
    )
    .returning({ id: twoStepFactors.id });
  return rows.length > 0;
}

/* WebAuthn challenges: single use, 5 minutes (D8) */

export type ChallengePurpose = "register" | "register-proven" | "two-step" | "sign-in";

export async function insertChallenge(
  ctx: DataContext,
  input: {
    challenge: string;
    purpose: ChallengePurpose;
    userId: number | null;
    sessionId: number | null;
    expiresAt: Date;
  },
): Promise<void> {
  await ctx.tx.insert(twoStepChallenges).values(input);
}

/**
 * SPEND a challenge: delete the row with this value, purpose, account and
 * session, and answer whether it was there and still in date. Deleted either
 * way, so a challenge is tried once.
 */
export async function takeChallenge(
  ctx: DataContext,
  input: {
    challenge: string;
    purpose: ChallengePurpose | readonly ChallengePurpose[];
    userId: number | null;
    sessionId: number | null;
  },
  now: Date,
): Promise<boolean> {
  const purposes: ChallengePurpose[] = typeof input.purpose === "string" ? [input.purpose] : [...input.purpose];
  const rows = await ctx.tx
    .delete(twoStepChallenges)
    .where(
      and(
        eq(twoStepChallenges.challenge, input.challenge),
        inArray(twoStepChallenges.purpose, purposes),
        input.userId === null ? isNull(twoStepChallenges.userId) : eq(twoStepChallenges.userId, input.userId),
        input.sessionId === null
          ? isNull(twoStepChallenges.sessionId)
          : eq(twoStepChallenges.sessionId, input.sessionId),
      ),
    )
    .returning({ expiresAt: twoStepChallenges.expiresAt });
  const row = rows[0];
  return row !== undefined && row.expiresAt.getTime() > now.getTime();
}

/**
 * Expired sign-in challenges (no account), a few at a time: the anonymous
 * options call clears up after earlier ones as it adds its own, so the table
 * does not wait a whole night for the purge. The rows' policy lets anybody
 * see a row with no account.
 */
export async function deleteExpiredAnonymousChallenges(ctx: DataContext, now: Date, limit = 10): Promise<number> {
  const batch = ctx.tx
    .select({ id: twoStepChallenges.id })
    .from(twoStepChallenges)
    .where(and(isNull(twoStepChallenges.userId), lt(twoStepChallenges.expiresAt, now)))
    .limit(limit)
    // Concurrent options calls and the purge each take rows nobody else holds.
    .for("update", { skipLocked: true });
  const rows = await ctx.tx
    .delete(twoStepChallenges)
    .where(inArray(twoStepChallenges.id, batch))
    .returning({ id: twoStepChallenges.id });
  return rows.length;
}

/** The purge job: challenges past their five minutes, never answered. */
export async function deleteExpiredChallengesForJob(ctx: DataContext, now: Date, limit: number): Promise<number> {
  const batch = ctx.tx
    .select({ id: twoStepChallenges.id })
    .from(twoStepChallenges)
    .where(lt(twoStepChallenges.expiresAt, now))
    .limit(limit)
    .for("update", { skipLocked: true });
  const rows = await ctx.tx
    .delete(twoStepChallenges)
    .where(inArray(twoStepChallenges.id, batch))
    .returning({ id: twoStepChallenges.id });
  return rows.length;
}

/**
 * A SITE ADMIN TAKES SOMEBODY'S TWO-STEP AWAY (D7.3): every factor and
 * recovery code, through the definer `app_admin_reset_two_step`
 * (drizzle/0201), which refuses anyone but a site admin with unmasked staff
 * powers: the rows' own policy lets only their account delete them.
 * Answers how many factors went.
 */
export async function adminResetTwoStep(ctx: DataContext, userId: number): Promise<number> {
  const rows = await ctx.tx.execute<{ n: number }>(
    sql`SELECT app_admin_reset_two_step(${userId}::bigint) AS n`,
  );
  forgetSessionsOf(ctx.tx, userId);
  return Number((rows as unknown as { n: number }[])[0]?.n ?? 0);
}

/* recovery codes */

/** Regenerate: the old ten go, the new ten come, in one transaction. */
export async function replaceRecoveryCodes(
  ctx: DataContext,
  userId: number,
  hashes: readonly string[],
): Promise<void> {
  await ctx.tx.delete(twoStepRecoveryCodes).where(eq(twoStepRecoveryCodes.userId, userId));
  await ctx.tx.insert(twoStepRecoveryCodes).values(hashes.map((codeHash) => ({ userId, codeHash })));
}

/**
 * Spend the code whose stored form is one of `hashes` (one per ring key),
 * in one UPDATE: a code used twice at once is spent once.
 */
export async function spendRecoveryCode(
  ctx: DataContext,
  userId: number,
  hashes: readonly string[],
): Promise<boolean> {
  if (hashes.length === 0) return false;
  const rows = await ctx.tx
    .update(twoStepRecoveryCodes)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(twoStepRecoveryCodes.userId, userId),
        isNull(twoStepRecoveryCodes.usedAt),
        inArray(twoStepRecoveryCodes.codeHash, [...hashes]),
      ),
    )
    .returning({ id: twoStepRecoveryCodes.id });
  return rows.length > 0;
}

export async function recoveryCodesLeft(ctx: DataContext, userId: number): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(twoStepRecoveryCodes)
    .where(and(eq(twoStepRecoveryCodes.userId, userId), isNull(twoStepRecoveryCodes.usedAt)));
  return rows[0]?.n ?? 0;
}

/* the failure counter (D8) */

/**
 * LOCK the account's counter row, creating it first, and answer the failures
 * inside the window that is open at `now` (0 when it has run out). Concurrent
 * guesses queue on the row, so each reads the count the one before it left,
 * as `lockLiveLoginCode` does for login codes.
 */
export async function lockFailures(ctx: DataContext, userId: number, now: Date, windowMs: number): Promise<number> {
  await ctx.tx
    .insert(twoStepFailures)
    .values({ userId, windowStartedAt: now, failures: 0 })
    .onConflictDoNothing();
  const rows = await ctx.tx
    .select({ windowStartedAt: twoStepFailures.windowStartedAt, failures: twoStepFailures.failures })
    .from(twoStepFailures)
    .where(eq(twoStepFailures.userId, userId))
    .for("update");
  const row = rows[0];
  if (!row || now.getTime() - row.windowStartedAt.getTime() >= windowMs) return 0;
  return row.failures;
}

/** The count in the window open at `now`, read without the lock: the early refusal before any key is opened. */
export async function failuresNow(ctx: DataContext, userId: number, now: Date, windowMs: number): Promise<number> {
  const rows = await ctx.tx
    .select({ windowStartedAt: twoStepFailures.windowStartedAt, failures: twoStepFailures.failures })
    .from(twoStepFailures)
    .where(eq(twoStepFailures.userId, userId));
  const row = rows[0];
  if (!row || now.getTime() - row.windowStartedAt.getTime() >= windowMs) return 0;
  return row.failures;
}

/** Count one wrong code; a window that has run out starts again with it. Answers the count. */
export async function recordFailure(ctx: DataContext, userId: number, now: Date, windowMs: number): Promise<number> {
  // ISO strings: a raw `Date` in a `sql` fragment is not bound by postgres.js.
  const stale = new Date(now.getTime() - windowMs).toISOString();
  const at = now.toISOString();
  const rows = await ctx.tx
    .update(twoStepFailures)
    .set({
      failures: sql`CASE WHEN ${twoStepFailures.windowStartedAt} <= ${stale}::timestamptz THEN 1
                         ELSE ${twoStepFailures.failures} + 1 END`,
      windowStartedAt: sql`CASE WHEN ${twoStepFailures.windowStartedAt} <= ${stale}::timestamptz THEN ${at}::timestamptz
                                ELSE ${twoStepFailures.windowStartedAt} END`,
    })
    .where(eq(twoStepFailures.userId, userId))
    .returning({ failures: twoStepFailures.failures });
  return rows[0]?.failures ?? 0;
}

/* the security log (D10) */

export type SecurityEventKind =
  | "two_step_enabled"
  | "two_step_disabled"
  | "factor_added"
  | "factor_removed"
  | "recovery_codes_regenerated"
  | "recovery_code_used"
  | "two_step_failure_cap_hit"
  | "user_suspended"
  | "user_unsuspended"
  | "user_deleted"
  | "theta_verification_granted"
  | "theta_verification_revoked"
  | "review_account_set"
  | "two_step_reset_mitid"
  | "two_step_reset_by_admin"
  | "two_step_reset_by_owner"
  | "organisation_owner_changed";

export interface SecurityEventRow {
  id: number;
  userId: number | null;
  actorId: number | null;
  kind: string;
  detail: Record<string, unknown>;
  createdAt: Date;
}

export async function insertSecurityEvent(
  ctx: DataContext,
  input: {
    userId: number;
    actorId: number;
    sessionId: number | null;
    kind: SecurityEventKind;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await ctx.tx.insert(securityEvents).values({
    userId: input.userId,
    actorId: input.actorId,
    sessionId: input.sessionId,
    kind: input.kind,
    // The account's id, kept should the account itself be deleted (user_id goes NULL).
    detail: { userId: input.userId, ...input.detail },
  });
}

/**
 * One account's log, newest first, keyset-paged like `listSessionsPage`
 * (the sort key as text, at the column's precision). Site admins only: RLS
 * shows the rows to staff alone.
 */
export async function listSecurityEventsPage(
  ctx: DataContext,
  opts: { userId: number; limit: number; after: CursorPosition | null },
): Promise<{ rows: SecurityEventRow[]; hasMore: boolean; last: { unpinned: boolean; key: string; id: number } | null }> {
  const conditions: SQL[] = [eq(securityEvents.userId, opts.userId)];
  if (opts.after) {
    conditions.push(
      sql`(${securityEvents.createdAt}, ${securityEvents.id}) < (${opts.after.key}::timestamptz, ${opts.after.id}::bigint)`,
    );
  }
  const rows = await ctx.tx
    .select({
      id: securityEvents.id,
      userId: securityEvents.userId,
      actorId: securityEvents.actorId,
      kind: securityEvents.kind,
      detail: securityEvents.detail,
      createdAt: securityEvents.createdAt,
      createdAtKey: sql<string>`${securityEvents.createdAt}::text`,
    })
    .from(securityEvents)
    .where(and(...conditions))
    .orderBy(desc(securityEvents.createdAt), desc(securityEvents.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const lastRow = page.at(-1);
  return {
    rows: page.map(({ createdAtKey: _key, ...row }) => ({
      ...row,
      detail: (row.detail ?? {}) as Record<string, unknown>,
    })),
    hasMore: rows.length > opts.limit,
    last: lastRow ? { unpinned: true, key: timestampKey(lastRow.createdAtKey), id: lastRow.id } : null,
  };
}

/** The purge job: events older than `cutoff`, up to `limit` at a time. */
export async function deleteOldSecurityEventsForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: securityEvents.id })
    .from(securityEvents)
    .where(lt(securityEvents.createdAt, cutoff))
    .limit(limit);
  const rows = await ctx.tx
    .delete(securityEvents)
    .where(inArray(securityEvents.id, batch))
    .returning({ id: securityEvents.id });
  return rows.length;
}
