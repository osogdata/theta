import { and, desc, eq, gt, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { sessions, users } from "../db/schema/index.ts";
import { type CursorPosition, timestampKey } from "../http/cursor.ts";
import type { DataContext } from "./context.ts";
import type { VerificationMethod } from "../db/verified.ts";
import { txSql } from "../db/tx-sql.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import type { UserRecord } from "./users.ts";

/**
 * Sessions. See src/data/README.md for why this file applies no visibility
 * predicate: the token hash IS the authentication, so filtering it by an
 * already-authenticated viewer would be circular.
 */

export interface NewSession {
  userId: number;
  tokenHash: string;
  expiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
  /** The app's session: its token goes out in the body (OSO-2223, staff window). */
  appSession: boolean;
  /**
   * Inherited from the full session of the same account this request came
   * with (OSO-2223): signing in again there needs no second factor again.
   */
  twoStepAt: Date | null;
}

/**
 * WHO MAY HOLD A SESSION — ONE EXPRESSION, TWO STATEMENTS
 *
 * A soft-deleted or currently-suspended account MUST NOT authenticate, and
 * `findSessionUser` below has always said so. What it could not say is that
 * the same rule applies when a session is MINTED — and it did not: sign-in
 * looked the account up with `findLoginCandidate`, which filters `deleted_at`
 * only, so a suspended member got `201`, a live token, the `_t` cookie and the
 * whole `Me` document, and then `GET /me` answered `{"data": null}` because
 * THIS predicate refused the very row that 201 had just created.
 *
 * That is a capability that lies in the D11 sense — a 201 on `POST /sessions`
 * asserts an authenticated session — and in the browser it is worse than an
 * error: `next-app/middleware.ts` gates navigation on the presence of the `_t`
 * cookie alone, so the member is waved into an app where every call comes back
 * anonymous, bounced to `/login`, and loops with no error text anywhere.
 *
 * So the predicate is written here, and the INSERT that creates a session is
 * built from it. The SELECT that resolves one, `findSessionUser`, spells it a
 * second time since it became a raw postgres.js statement (see there), and
 * `test/find-session-user.test.ts` is what keeps the two from drifting into
 * "similar". The INSERT is a `SELECT ... WHERE`, not a read the caller checks
 * first, so the rule is enforced by the statement rather than by a branch
 * somebody remembered to write (§0.2: an invariant a capability advertises
 * needs a constraint, not a read-then-insert).
 *
 * `active` is deliberately NOT part of it. An account that has not activated
 * yet is refused by the sign-in handler with its own sentence, and the
 * activation route has to be able to mint a session for exactly such an
 * account in the same transaction that activates it.
 *
 * NOTE ON THE RENDERED SQL: `${users.deletedAt}` renders as
 * `"users"."deleted_at"`, so every statement built from this fragment must
 * refer to the table as `users` — unaliased. `createSession` does.
 */
export const CAN_HOLD_A_SESSION = sql`${users.deletedAt} IS NULL
  AND (${users.suspendedTill} IS NULL OR ${users.suspendedTill} < now())`;

/**
 * Mint a session row — or answer `null` when the account may not hold one.
 *
 * `null` is not an error condition to be logged and swallowed: it is the
 * refusal, and `startSession` (src/auth/session.ts) turns it into the one
 * `401` every path that signs somebody in answers. There is no path that
 * creates a `sessions` row without passing through this WHERE.
 */
export async function createSession(
  ctx: DataContext,
  input: NewSession,
): Promise<number | null> {
  const rows = await ctx.tx.execute<{ id: string | number }>(sql`
    INSERT INTO sessions
      (user_id, token_hash, expires_at, user_agent, ip_address, last_seen_at,
       app_session, two_step_at)
    SELECT ${input.userId}::bigint,
           ${input.tokenHash}::text,
           ${input.expiresAt.toISOString()}::timestamptz,
           ${input.userAgent}::text,
           ${input.ipAddress}::text,
           now(),
           ${input.appSession}::boolean,
           ${input.twoStepAt?.toISOString() ?? null}::timestamptz
      FROM users
     WHERE ${users.id} = ${input.userId}::bigint
       AND ${CAN_HOLD_A_SESSION}
    RETURNING id`);

  const id = (rows as unknown as { id: string | number }[])[0]?.id;
  return id == null ? null : Number(id);
}

/** What `findSessionUser` answers for a live session. */
export interface SessionUser {
  sessionId: number;
  /** Drives the throttle in front of `touchSession` — see `resolveSession`. */
  sessionLastSeenAt: Date | null;
  /** When the session stops authenticating: the session cache serves it no longer. */
  sessionExpiresAt: Date;
  /**
   * `users.last_seen_at` — the ACCOUNT's activity, not this device's. Drives
   * the second, shorter throttle in `resolveSession`. Selected here so the
   * read path can decide whether to stamp it without a second query.
   */
  userLastSeenAt: Date | null;
  /**
   * How the account is verified, or null (OSO-1577). Selected here so the
   * write gate in `defineRoute` costs no query of its own.
   */
  verification: VerificationMethod | null;
  /**
   * OSO-2223: when this session last passed a second factor, and whether the
   * account has one (`app_has_two_step`, a definer: this runs as the
   * anonymous viewer, whom the factors' policy shows nothing). Pending =
   * `twoStepEnrolled && twoStepAt === null`.
   */
  twoStepAt: Date | null;
  twoStepEnrolled: boolean;
  /** `sessions.app_session`: the staff gate's window (OSO-2223). */
  appSession: boolean;
  user: UserRecord;
}

/** The row as postgres.js hands it over: `int8` and `timestamptz` as text (src/db/tx-sql.ts). */
interface SessionUserRow {
  sessionId: string | number;
  sessionLastSeenAt: string | Date | null;
  sessionExpiresAt: string | Date;
  userLastSeenAt: string | Date | null;
  verification: VerificationMethod | null;
  twoStepAt: string | Date | null;
  twoStepEnrolled: boolean;
  appSession: boolean;
  id: string | number;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string;
  active: boolean;
  admin: boolean;
  moderator: boolean;
  avatarUploadId: string | number | null;
  suspendedTill: string | Date | null;
  locale: UserRecord["locale"];
  theme: UserRecord["theme"];
  textSize: UserRecord["textSize"];
  boldText: boolean | null;
  highContrast: boolean | null;
  isOrganisation: boolean;
}

/** As drizzle's `timestamp({ withTimezone: true, mode: "date" })` maps it. */
function toDate(value: string | Date): Date;
function toDate(value: string | Date | null): Date | null;
function toDate(value: string | Date | null): Date | null {
  return value == null ? null : new Date(value);
}

/**
 * Resolve a cookie to its owner, or null. Rejects revoked, expired,
 * soft-deleted and currently-suspended accounts in one predicate so no caller
 * has to remember the list.
 *
 * RAW postgres.js, NOT DRIZZLE'S BUILDER, because every request runs it:
 * building the 19-column select and mapping its row cost four to five times
 * the Node CPU of the same statement as a tagged template (425 µs against
 * 98 µs per call in the 2026-12-03 perf review, same transaction). It runs on the drizzle
 * transaction's own connection (`txSql`), so the RLS viewer and the
 * transaction are the ones it always had, and it is a prepared statement on
 * every connection that prepares (`prepare` in src/db/client.ts).
 *
 * THE PRICE IS TWO EXPRESSIONS SPELLED A SECOND TIME: `CAN_HOLD_A_SESSION`
 * above and `verificationMethodOf` (src/db/verified.ts) cannot be interpolated
 * into a postgres.js template. `test/find-session-user.test.ts` holds this
 * statement to the drizzle query it replaced, case by case (expired, revoked,
 * deleted, suspended, each verification method); change one of the three and
 * change the others with it.
 *
 * WHAT IT SELECTS IS WHAT THE SESSION CACHE HOLDS (src/auth/session-cache.ts).
 * It keeps the session, `AuthUser` (so not `active` or `suspended_till`) and
 * `verification`. A write to any of those, or to what `verification` reads,
 * calls `forgetSessionsOf` for the account, or a GET on this pod can be answered
 * with the old value for up to THETA_SESSION_CACHE_TTL_MS. Today they are:
 * the revokes in this file; `setUserName`, `setUserNameIfUnnamed`,
 * `setUserLocale`, `setUserAppearance`, `setUserEmail`,
 * `setMitidVerification` (auth.ts); `releaseMitid` and `grantNameChange`
 * (support-actions.ts); `setReviewAccount` and `deleteAccount` (users.ts); `setAvatar`
 * (uploads.ts); `insertGrant` and `revokeGrant` (identity-verification.ts);
 * the bot renames in bots.ts and interop.ts; `stampTwoStep` and
 * `clearOtherTwoStep` here and the factor writes in two-step.ts (OSO-2223).
 * Nothing in the service writes
 * `admin`, `moderator`, `suspended_till` or `is_bot` after the row exists;
 * whoever changes those by hand waits out the TTL. The last-seen stamps are
 * the cache's own business (`resolveSession`).
 */
export async function findSessionUser(
  ctx: DataContext,
  tokenHash: string,
): Promise<SessionUser | null> {
  const pg = txSql(ctx.tx);
  const rows = await pg<SessionUserRow[]>`
    SELECT s.id AS "sessionId",
           s.last_seen_at AS "sessionLastSeenAt",
           s.expires_at AS "sessionExpiresAt",
           users.last_seen_at AS "userLastSeenAt",
           (CASE
              WHEN EXISTS (SELECT 1 FROM user_profiles vp
                            WHERE vp.user_id = users.id AND vp.verified_at IS NOT NULL) THEN 'mitid'
              WHEN EXISTS (SELECT 1 FROM theta_verifications tv
                            WHERE tv.user_id = users.id AND tv.revoked_at IS NULL) THEN 'theta'
              WHEN (SELECT vu.is_bot OR vu.review_account FROM users vu WHERE vu.id = users.id) THEN 'bot'
              WHEN app_organisation_verified(users.id) THEN 'bot'
              WHEN app_organisation_vouched(users.id) THEN 'organisation'
              ELSE NULL END) AS "verification",
           s.two_step_at AS "twoStepAt",
           app_has_two_step(users.id) AS "twoStepEnrolled",
           s.app_session AS "appSession",
           users.id AS "id",
           users.name AS "name",
           users.first_name AS "firstName",
           users.last_name AS "lastName",
           users.email AS "email",
           users.active AS "active",
           users.admin AS "admin",
           users.moderator AS "moderator",
           users.avatar_upload_id AS "avatarUploadId",
           users.suspended_till AS "suspendedTill",
           users.locale AS "locale",
           users.theme AS "theme",
           users.text_size AS "textSize",
           users.bold_text AS "boldText",
           users.high_contrast AS "highContrast",
           users.is_organisation AS "isOrganisation"
      FROM sessions s
      JOIN users ON users.id = s.user_id
     WHERE s.token_hash = ${tokenHash}
       AND s.revoked_at IS NULL
       AND s.expires_at > ${new Date().toISOString()}::timestamptz
       AND users.deleted_at IS NULL
       AND (users.suspended_till IS NULL OR users.suspended_till < now())
     LIMIT 1`;

  const row = rows[0];
  if (!row) return null;
  return {
    sessionId: Number(row.sessionId),
    sessionLastSeenAt: toDate(row.sessionLastSeenAt),
    sessionExpiresAt: toDate(row.sessionExpiresAt),
    userLastSeenAt: toDate(row.userLastSeenAt),
    verification: row.verification,
    twoStepAt: toDate(row.twoStepAt),
    twoStepEnrolled: row.twoStepEnrolled,
    appSession: row.appSession,
    user: {
      id: Number(row.id),
      name: row.name,
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      active: row.active,
      admin: row.admin,
      moderator: row.moderator,
      avatarUploadId: row.avatarUploadId == null ? null : Number(row.avatarUploadId),
      suspendedTill: toDate(row.suspendedTill),
      locale: row.locale,
      theme: row.theme,
      textSize: row.textSize,
      boldText: row.boldText,
      highContrast: row.highContrast,
      isOrganisation: row.isOrganisation,
    },
  };
}

export async function revokeSession(
  ctx: DataContext,
  tokenHash: string,
): Promise<void> {
  const rows = await ctx.tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .returning({ userId: sessions.userId });
  for (const { userId } of rows) forgetSessionsOf(ctx.tx, userId);
}

/** Sign out everywhere. Used by a password change and by account deletion. */
export async function revokeAllSessions(
  ctx: DataContext,
  userId: number,
): Promise<void> {
  await ctx.tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  forgetSessionsOf(ctx.tx, userId);
}

// /api/v1 — the session as a RESOURCE (spec §2.1)

/**
 * `sessions` HAS NO RLS POLICY, SO EVERY QUERY BELOW CARRIES `user_id` ITSELF
 * drizzle/0006 states the exemption and its reason: the row IS the
 * authentication, found by a token hash before there is a viewer to filter by,
 * so an `app.user_id` policy on it is circular.
 *
 * The consequence is the thing to hold on to: the database will NOT catch a
 * missing ownership predicate here the way it catches one on `posts`. Every
 * function in this section therefore takes `userId` and puts it in the WHERE —
 * not in the caller, and not after the read. `revokeSessionOwnedBy` is the
 * sharp end: "revoke the row if it is mine" is ONE statement whose zero-row
 * result is the 404, rather than a SELECT the route then checks, which is the
 * shape that loses a race against a concurrent revoke.
 */

export interface SessionRow {
  id: number;
  /**
   * The owner. Selected even though the WHERE already pins it, because the
   * route's `can.revoke` predicate is written against a ROW and a predicate
   * fed its own input is a predicate that cannot fail. If this filter is ever
   * dropped, `can.revoke` goes false and the test notices.
   */
  userId: number;
  createdAt: Date;
  /** Sort key at the column's own precision — see `listSessionsPage`. */
  createdAtKey: string;
  lastSeenAt: Date | null;
  expiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
}

export interface SessionsPage {
  rows: SessionRow[];
  hasMore: boolean;
  last: { unpinned: boolean; key: string; id: number } | null;
}

/**
 * The viewer's own LIVE sessions, newest first.
 *
 * "Live" is the same predicate `findSessionUser` authenticates with — not
 * revoked, not expired — because a list that shows a session which can no
 * longer be used, next to a Revoke button, is a list that lies about what is
 * signed in.
 */
export async function listSessionsPage(
  ctx: DataContext,
  opts: { userId: number; limit: number; after: CursorPosition | null },
): Promise<SessionsPage> {
  const conditions: SQL[] = [
    eq(sessions.userId, opts.userId)!,
    isNull(sessions.revokedAt)!,
    gt(sessions.expiresAt, new Date())!,
  ];
  if (opts.after) {
    // DESC on both columns, so the keyset is `<`; one row-value comparison.
    conditions.push(
      sql`(${sessions.createdAt}, ${sessions.id}) < (${opts.after.key}::timestamptz, ${opts.after.id}::bigint)`,
    );
  }

  const fetch = opts.limit + 1;
  const rows = await ctx.tx
    .select({
      id: sessions.id,
      userId: sessions.userId,
      createdAt: sessions.createdAt,
      /**
       * THE SORT KEY, AS TEXT, AT THE COLUMN'S PRECISION.
       *
       * `created_at` is `timestamptz` (microseconds) and Drizzle hands back a
       * JS `Date` (milliseconds). A keyset bound rendered from that `Date`
       * truncates, and two sessions minted in the same millisecond — which is
       * exactly what a phone and a laptop signing in from one script do —
       * would land on a page boundary that skips one of them. `timestampKey`
       * in src/http/cursor.ts throws if a `Date` is ever handed to it, which
       * is what keeps this honest.
       */
      createdAtKey: sql<string>`${sessions.createdAt}::text`,
      lastSeenAt: sessions.lastSeenAt,
      expiresAt: sessions.expiresAt,
      userAgent: sessions.userAgent,
      ipAddress: sessions.ipAddress,
    })
    .from(sessions)
    .where(and(...conditions))
    .orderBy(desc(sessions.createdAt), desc(sessions.id))
    .limit(fetch);

  const hasMore = rows.length >= fetch;
  const page = rows.slice(0, opts.limit);
  const lastRow = page[page.length - 1];

  return {
    rows: page,
    hasMore,
    last:
      lastRow == null
        ? null
        : { unpinned: true, key: timestampKey(lastRow.createdAtKey), id: lastRow.id },
  };
}

/**
 * Revoke ONE session, if it belongs to `userId`. Returns false when it does
 * not exist or is somebody else's — two cases the route answers identically
 * with a 404 (D7: a denied read is byte-identical to a missing one, and an id
 * space of `bigserial` sessions is walkable).
 *
 * IDEMPOTENT BY CONSTRUCTION. `revoked_at` is NOT in the WHERE and the SET is
 * a `coalesce`, so revoking an already-revoked session is a second 204 with
 * the original timestamp intact, rather than a 404 that would tell a retrying
 * phone its session id had become somebody else's.
 */
export async function revokeSessionOwnedBy(
  ctx: DataContext,
  userId: number,
  sessionId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(sessions)
    .set({ revokedAt: sql`coalesce(${sessions.revokedAt}, now())` })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .returning({ id: sessions.id });
  forgetSessionsOf(ctx.tx, userId);
  return rows.length > 0;
}

/**
 * Sign out everywhere EXCEPT here.
 *
 * `POST /me/password` uses it: a password change is what somebody does when
 * they think their account is compromised, so leaving the attacker's session
 * alive makes the change theatre — but signing the person out of the tab they
 * just typed their new password into is the reason nobody does it.
 * `revokeAllSessions` remains the right call for a RESET, where the caller
 * holds an emailed token and not a session.
 */
export async function revokeOtherSessions(
  ctx: DataContext,
  userId: number,
  keepSessionId: number,
): Promise<void> {
  await ctx.tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        ne(sessions.id, keepSessionId),
        isNull(sessions.revokedAt),
      ),
    );
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * THE SESSION PASSED A SECOND FACTOR (OSO-2223): sign-in, step-up or
 * enrolment. `user_id` in the WHERE for the reason the section header gives.
 */
export async function stampTwoStep(
  ctx: DataContext,
  userId: number,
  sessionId: number,
): Promise<void> {
  await ctx.tx
    .update(sessions)
    .set({ twoStepAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * Two-step was just turned on: every OTHER session of the account is pending
 * from now (D4, Q11), including one that passed a factor while the account
 * had two-step before. Not signed out.
 */
export async function clearOtherTwoStep(
  ctx: DataContext,
  userId: number,
  keepSessionId: number,
): Promise<void> {
  await ctx.tx
    .update(sessions)
    .set({ twoStepAt: null })
    .where(and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId)));
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * Since when this session counts as having proved the account, for the
 * two-step setup's "Er det dig?": its sign-in (`created_at`) or its last
 * accepted setup proof (`setup_proven_at`), whichever is later. Null for a
 * session that is not the account's.
 */
export async function setupProvenSince(ctx: DataContext, userId: number, sessionId: number): Promise<Date | null> {
  const rows = await ctx.tx
    .select({ signedIn: sessions.createdAt, proven: sessions.setupProvenAt })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
  const row = rows[0];
  if (!row) return null;
  return row.proven && row.proven > row.signedIn ? row.proven : row.signedIn;
}

/** The account's proof was ACCEPTED on a setup route, on this session (and only then). */
export async function markSetupProven(ctx: DataContext, userId: number, sessionId: number): Promise<void> {
  await ctx.tx
    .update(sessions)
    .set({ setupProvenAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
}

/** Does the account have an active factor? The definer, so any viewer may ask (`startSession`). */
export async function hasTwoStep(ctx: DataContext, userId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ on: boolean }>(
    sql`SELECT app_has_two_step(${userId}::bigint) AS on`,
  );
  return (rows as unknown as { on: boolean }[])[0]?.on === true;
}

/**
 * Stamp `last_seen_at` on the session this request authenticated with.
 *
 * THROTTLED BY THE CALLER, not here: `resolveSession` only calls this when the
 * stored value is older than `SESSION_TOUCH_INTERVAL_MS`, so the read path
 * stays a read on all but one request in fifteen minutes per session. Without
 * it `GET /sessions` renders "last seen" as the moment of sign-in forever,
 * which makes "log out my old phone" a question the list cannot answer.
 */
export async function touchSession(
  ctx: DataContext,
  sessionId: number,
): Promise<void> {
  await ctx.tx
    .update(sessions)
    .set({ lastSeenAt: new Date() })
    .where(eq(sessions.id, sessionId));
}

/**
 * Delete up to `limit` sessions that ENDED before `cutoff` — revoked (a
 * logout, a password change) or expired. Returns how many went, so the job
 * can loop until a short batch says there is nothing left.
 *
 * A live session is `revoked_at IS NULL AND expires_at > now()`, so with a
 * cutoff in the past neither arm can match one. See `runPurgeExpiredDataJob`.
 */
export async function deleteEndedSessionsForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(or(lt(sessions.revokedAt, cutoff), lt(sessions.expiresAt, cutoff)))
    .limit(limit);
  const rows = await ctx.tx
    .delete(sessions)
    .where(inArray(sessions.id, batch))
    .returning({ id: sessions.id });
  return rows.length;
}
