import { config } from "../config.ts";
import { afterCommit } from "../db/after-commit.ts";
import type { VerificationMethod } from "../db/verified.ts";
import type { UserRecord } from "../data/users.ts";
import type { TwoStepFacts } from "./session.ts";

/**
 * SESSIONS THIS POD RESOLVED A MOMENT AGO, FOR THE NEXT GET.
 *
 * Every request resolves its token before its handler runs, and on a read
 * that was four statements (BEGIN, the viewer, the lookup, COMMIT) on the
 * primary, whatever the handler then did on the replica. A client polls
 * several reads a second, so most of those lookups answered the same
 * question the last one did. `resolveSession` (src/auth/session.ts) asks
 * here first, under these rules:
 *
 *   · GET and HEAD only. A write is always judged by the database, so
 *     signing out, revoking or losing verification takes effect for every
 *     write at once, on every pod.
 *   · A live session only. "No such session", expired and revoked are never
 *     stored, so a token that starts working (a sign-in on another pod) is
 *     never refused from here.
 *   · For THETA_SESSION_CACHE_TTL_MS (5 s by default; 0 turns this off), and
 *     never past the session's own `expires_at`.
 *   · Bounded: past MAX_ENTRIES the oldest entry goes.
 *   · Keyed by the token's HMAC (`hashToken`), which the lookup computes
 *     anyway, so the raw token is never held here.
 *   · `GET /me` never reads it (`freshSession` on the route), so a client
 *     sees its MitID verification at once, whichever pod took the callback.
 *
 * THE REVOCATION WINDOW. A write in this process that changes what an entry
 * holds calls `forgetSessionsOf` for the account (the list is at
 * `findSessionUser`, src/data/sessions.ts), and the entry is gone once that
 * write commits. ANOTHER POD does not hear of it: there a GET may still be
 * answered as the old session (signed in, the old name, not yet verified,
 * still staff) for up to the TTL. That is the accepted price; writes are not
 * affected, because they never read this.
 *
 * In-process on purpose: shared state (Redis, a table) would cost a round
 * trip per request, which is what this exists to save.
 */

/**
 * A ceiling, not the working size: entries past their time are dropped from
 * the old end on every store, so the map holds about the sessions this pod saw
 * in the last TTL.
 */
const MAX_ENTRIES = 50_000;
/** `forgotten` is only needed for lookups still in flight; past this it is cleared. */
const MAX_FORGOTTEN = 10_000;

export interface CachedSession {
  /** The account row as read: `resolveSession` derives `AuthUser` (the staff mask) from it per request. */
  user: UserRecord;
  sessionId: number;
  verification: VerificationMethod | null;
  twoStep: TwoStepFacts;
  /** `sessions.last_seen_at` / `users.last_seen_at` as ms (0 = never), for the touch throttles. */
  sessionSeenAt: number;
  userSeenAt: number;
  /** Not served at or after this: the TTL, or the session's expiry if sooner. */
  servedUntil: number;
}

const entries = new Map<string, CachedSession>();
const hashesByUser = new Map<number, Set<string>>();

/**
 * WHY A LOOKUP THAT STARTED BEFORE A WRITE MAY NOT STORE ITS RESULT. A GET
 * reads the row, a write commits and forgets the account, and then the GET
 * stores what it read: the entry would carry the old row for a full TTL. So
 * every forget takes a number from `epoch` and records it per account, and a
 * lookup stores only if nothing forgot its account since the lookup began.
 * `floor` stands in for the records `forgotten` dropped when it was cleared.
 */
let epoch = 0;
let floor = 0;
const forgotten = new Map<number, number>();

export function sessionCacheTtlMs(): number {
  return config().THETA_SESSION_CACHE_TTL_MS;
}

/** Take this before the lookup whose result `rememberSession` may store. */
export function sessionCacheEpoch(): number {
  return epoch;
}

export function cachedSession(tokenHash: string, now: number): CachedSession | null {
  const entry = entries.get(tokenHash);
  if (!entry) return null;
  if (now >= entry.servedUntil) {
    drop(tokenHash, entry.user.id);
    return null;
  }
  return entry;
}

/**
 * Store a session the database has just answered for. `since` is the
 * `sessionCacheEpoch()` taken before that lookup began.
 */
export function rememberSession(
  tokenHash: string,
  entry: Omit<CachedSession, "servedUntil">,
  expiresAt: Date,
  since: number,
  now: number,
): void {
  const ttl = sessionCacheTtlMs();
  if (ttl <= 0) return;
  const userId = entry.user.id;
  if (since < floor || (forgotten.get(userId) ?? -1) > since) return;
  const servedUntil = Math.min(now + ttl, expiresAt.getTime());
  if (servedUntil <= now) return;

  // Re-inserted, so it is the newest again for the eviction below.
  entries.delete(tokenHash);
  entries.set(tokenHash, { ...entry, servedUntil });
  let hashes = hashesByUser.get(userId);
  if (!hashes) hashesByUser.set(userId, (hashes = new Set()));
  hashes.add(tokenHash);

  // Oldest first, which is also soonest out of time (bar a session that
  // expires within its TTL, dropped when it is next asked for).
  for (const [hash, old] of entries) {
    if (old.servedUntil > now && entries.size <= MAX_ENTRIES) break;
    drop(hash, old.user.id);
  }
}

/**
 * The account's sessions changed, or what they resolve to did: drop every
 * entry of it once `tx` commits. Called by the writes listed at
 * `findSessionUser` (src/data/sessions.ts), inside their transaction.
 *
 * Also forgets them right away: a lookup that starts between now and the
 * commit still reads the old row, and must not store it either. A `tx`
 * opened outside `withViewer` (a savepoint, a test's own handle) gets only
 * that immediate forget, and the TTL bounds the rest.
 */
export function forgetSessionsOf(tx: object, userId: number): void {
  forgetNow(userId);
  afterCommit(tx, async () => forgetNow(userId));
}

function forgetNow(userId: number): void {
  epoch += 1;
  if (forgotten.size >= MAX_FORGOTTEN) {
    forgotten.clear();
    floor = epoch;
  }
  forgotten.set(userId, epoch);
  const hashes = hashesByUser.get(userId);
  if (!hashes) return;
  for (const hash of hashes) entries.delete(hash);
  hashesByUser.delete(userId);
}

function drop(tokenHash: string, userId: number): void {
  entries.delete(tokenHash);
  const hashes = hashesByUser.get(userId);
  if (!hashes) return;
  hashes.delete(tokenHash);
  if (hashes.size === 0) hashesByUser.delete(userId);
}

/** Tests only: start from an empty cache. */
export function clearSessionCache(): void {
  entries.clear();
  hashesByUser.clear();
  forgotten.clear();
  floor = epoch;
}
