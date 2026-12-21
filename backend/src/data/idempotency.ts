import { sql } from "drizzle-orm";
import type { DataContext } from "./context.ts";

/**
 * The store behind `Idempotency-Key` (spec §1.8 / D13). Two statements: claim,
 * then record. Both run inside the CALLER'S transaction — see drizzle/0014 for
 * why that is the whole design and not an optimisation.
 */

/** A claim that already existed when we tried to take it. */
export interface StoredResponse {
  requestHash: string;
  /** NULL means the claim is held but the work never recorded an answer. */
  status: number | null;
  body: unknown;
  location: string | null;
}

/** A newline cannot occur in an HTTP Idempotency-Key. Keep server receipts
 * outside that namespace, even if somebody supplies a matching fingerprint. */
const MITID_PREFIX = "mitid\n";
export const mitidKey = (fingerprint: string) => MITID_PREFIX + fingerprint;

/** The verification sweep runs every ten minutes. Replay itself checks the
 * original state's age, not this physical retention cutoff (including skew). */
export async function purgeMitidReceipts(ctx: DataContext): Promise<void> {
  await ctx.tx.execute(sql`
    DELETE FROM idempotency_keys
    WHERE created_at < now() - interval '16 minutes'
      AND starts_with(key, ${MITID_PREFIX})`);
}

/** Kept in step with drizzle/0014's comment: §1.8 says 24 hours. */
const RETENTION = sql`interval '24 hours'`;

/**
 * Try to claim `(viewer, key)`.
 *
 * Returns `null` when the claim was taken (this request is the first), or the
 * row that already holds it. A claim older than the retention window is taken
 * OVER rather than reported, so an old key is reusable without a sweeper.
 *
 * `ON CONFLICT DO NOTHING` blocks on a concurrent uncommitted insert of the
 * same key and then reports the conflict, which is exactly the serialisation
 * two simultaneous taps need.
 */
export async function claim(
  ctx: DataContext,
  input: { userId: number; key: string; requestHash: string },
): Promise<StoredResponse | null> {
  const inserted = await ctx.tx.execute<{ ok: number }>(sql`
    INSERT INTO idempotency_keys (user_id, key, request_hash)
    VALUES (${input.userId}, ${input.key}, ${input.requestHash})
    ON CONFLICT (user_id, key) DO NOTHING
    RETURNING 1 AS ok
  `);
  if (inserted.length > 0) return null;

  const takeover = await ctx.tx.execute<{ ok: number }>(sql`
    UPDATE idempotency_keys
       SET request_hash = ${input.requestHash},
           status = NULL, body = NULL, location = NULL,
           created_at = now()
     WHERE user_id = ${input.userId}
       AND key = ${input.key}
       AND created_at < now() - ${RETENTION}
    RETURNING 1 AS ok
  `);
  if (takeover.length > 0) return null;

  const rows = await ctx.tx.execute<{
    request_hash: string;
    status: number | null;
    body: unknown;
    location: string | null;
  }>(sql`
    SELECT request_hash, status, body, location
      FROM idempotency_keys
     WHERE user_id = ${input.userId} AND key = ${input.key}
  `);

  const row = rows[0];
  // Reachable only if the row vanished between the two statements (the other
  // transaction rolled back after we saw its conflict). Treating that as "the
  // claim is ours" is right: nothing was created under it.
  if (!row) return null;

  return {
    requestHash: row.request_hash,
    status: row.status == null ? null : Number(row.status),
    body: row.body,
    location: row.location,
  };
}

/**
 * Drop a claim that never produced an answer.
 *
 * FOR THE TWO-PHASE FORM ONLY (`beginOnce` / `finishOnce` in
 * `src/http/idempotency.ts`). The one-transaction form needs nothing like
 * this: a failure rolls its claim back with the work. When the work is an
 * OUTBOUND CALL that must not run inside a transaction, the claim is already
 * committed by the time the call fails, and without this the caller's key
 * would be burned for the retention window — "Linear was down, so this button
 * is dead for 24 hours" — which is the opposite of what D13 is for.
 *
 * `status IS NULL` is the safety: a claim that HAS an answer is a real
 * replay and is never deleted, whatever a caller asks.
 */
export async function forget(
  ctx: DataContext,
  input: { userId: number; key: string },
): Promise<void> {
  await ctx.tx.execute(sql`
    DELETE FROM idempotency_keys
     WHERE user_id = ${input.userId}
       AND key = ${input.key}
       AND status IS NULL
  `);
}

/** Record the answer against a claim this transaction holds. */
export async function record(
  ctx: DataContext,
  input: {
    userId: number;
    key: string;
    status: number;
    body: unknown;
    location: string | null;
  },
): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE idempotency_keys
       SET status = ${input.status},
           body = ${JSON.stringify(input.body ?? null)}::jsonb,
           location = ${input.location}
     WHERE user_id = ${input.userId} AND key = ${input.key}
  `);
}

/**
 * Delete up to `limit` claims past the retention window. `claim` already
 * ignores them, so this changes no answer — it is for what the rows HOLD:
 * `body` is the created resource, so a post's text sat here after its author
 * deleted it (OSO-696). The nightly `runPurgeExpiredDataJob` drains this.
 */
export async function deleteExpiredForJob(ctx: DataContext, limit: number): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM idempotency_keys
     WHERE (user_id, key) IN (
       SELECT user_id, key FROM idempotency_keys
        WHERE created_at < now() - ${RETENTION}
        LIMIT ${limit})
       -- Again, outside the subquery: claim() revives a stale row in place
       -- (created_at = now()), and after waiting on that row's lock Postgres
       -- rechecks only THIS clause — without it, a claim recorded by a
       -- request racing the purge would be deleted and its retry would post
       -- twice (review of archive PR 394).
       AND created_at < now() - ${RETENTION}
    RETURNING 1`);
  return rows.length;
}
