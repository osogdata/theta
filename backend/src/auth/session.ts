import { truncateIp } from "./ip.ts";
import { summarizeUserAgent } from "./user-agent.ts";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.ts";
import { freezeLocale } from "../http/locale.ts";
import { Problem } from "../http/problems.ts";
import { withData, ANONYMOUS, type DataContext, type Viewer } from "../data/context.ts";
import { sessionsRepo, usersRepo } from "../data/index.ts";
import type { VerificationMethod } from "../data/identity-verification.ts";
import type { UserRecord } from "../data/users.ts";
import { hashToken, mintToken } from "./tokens.ts";
import {
  cachedSession,
  rememberSession,
  sessionCacheEpoch,
  sessionCacheTtlMs,
} from "./session-cache.ts";
import { sessionCacheLookups } from "../lib/metrics.ts";
import { t, type Locale } from "../lib/i18n.ts";
import type { Appearance } from "../lib/theme.ts";
import authMessages from "../messages/auth.ts";
import twoStepMessages from "../messages/two-step.ts";
import { STAFF_WINDOW_MS, twoStepLive } from "../modules/two-step/policy.ts";

/**
 * The session cookie — why it is called `_t`.
 *
 * `next-app/middleware.ts:...` gates every browser navigation on
 * `request.cookies.has("_t")` and redirects to /login when it is absent. That
 * is the ONLY thing the frontend knows about the cookie: it never reads,
 * parses or verifies the value. So the name is load-bearing and the format is
 * entirely ours.
 *
 * Keeping the name means the port needs no middleware change and no
 * flag-day — the same browser tab keeps working across the cutover, and a
 * rollback does not strand anyone on a login loop.
 *
 * The value is an opaque 32-byte random token (see tokens.ts). The database
 * stores only hashToken(token) — an HMAC under the key ring (src/auth/tokens.ts). Discourse's `_t` was a signed
 * Rails cookie; nothing depends on that, so we do not reproduce it.
 *
 * Attributes:
 *   HttpOnly  — no client script has any reason to read it.
 *   SameSite=Lax — the app is same-origin (Next.js proxies /theta/* itself),
 *                  and Lax still survives a top-level navigation from an
 *                  emailed link, which invites and activation both rely on.
 *   Secure    — on in production; off for plain-HTTP dev or the browser drops it.
 *   Path=/    — the frontend calls /theta/*, /session*, /uploads/* and more.
 */
export const SESSION_COOKIE = "_t";

/** `Appearance`: Udseende as the account keeps it (`lib/theme.ts`). */
export interface AuthUser extends Appearance {
  id: number;
  name: string | null;
  /** The stored halves `name` is generated from (OSO-430). */
  firstName: string | null;
  lastName: string | null;
  email: string;
  /** `users.admin`, MASKED: false while `staffLocked` (OSO-2223, D5). */
  admin: boolean;
  /** `users.moderator`, masked the same way. */
  moderator: boolean;
  avatarUploadId: number | null;
  /** The chosen UI language; `null` = never chosen (Danish). */
  locale: Locale | null;
  /**
   * Why a staff account's powers are off on this session, or null (D5):
   * `enrol` = the account has no two-step, `verify` = the session has not
   * passed it recently. `Me.staffLocked` publishes it.
   */
  staffLocked: StaffLock | null;
  /** An organisation's account (drizzle/0210): no DMs, only a group's admin. */
  isOrganisation: boolean;
}

export type StaffLock = "enrol" | "verify";

/** What the session lookup knows about two-step (OSO-2223). */
export interface TwoStepFacts {
  /** The account has a passkey or an authenticator app. */
  enrolled: boolean;
  /** When this session last passed one; null = never. */
  at: Date | null;
  /** Minted for the app (`sessions.app_session`): the staff gate's longer window. */
  app: boolean;
}

/**
 * THE STAFF GATE (D5), in the one derivation of who a request is. From
 * `THETA_TWO_STEP_FROM` on, a staff account's flags count only on a session
 * that passed two-step within 7 days (a web session) or 30 days (one minted
 * for the app, whatever carrier sends it); otherwise it is resolved as a member, so every route guard,
 * `requireSiteAdmin`, `canAdministerSite`, `Viewer.isStaff` and, through
 * `withViewer`, RLS's `app_is_staff()` fail closed together.
 */
export function staffLockOf(
  user: { admin: boolean; moderator: boolean },
  twoStep: TwoStepFacts,
  now: number = Date.now(),
): StaffLock | null {
  if (!(user.admin || user.moderator) || !twoStepLive(now)) return null;
  if (!twoStep.enrolled) return "enrol";
  if (twoStep.at === null || now - twoStep.at.getTime() > STAFF_WINDOW_MS[twoStep.app ? "app" : "web"]) {
    return "verify";
  }
  return null;
}

function toAuthUser(user: UserRecord, twoStep: TwoStepFacts): AuthUser {
  const staffLocked = staffLockOf(user, twoStep);
  return {
    id: user.id,
    name: user.name,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    admin: staffLocked === null && user.admin,
    moderator: staffLocked === null && user.moderator,
    avatarUploadId: user.avatarUploadId,
    locale: user.locale,
    theme: user.theme,
    textSize: user.textSize,
    boldText: user.boldText,
    highContrast: user.highContrast,
    staffLocked,
    isOrganisation: user.isOrganisation,
  };
}

function cookieOptions(): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: string;
  domain?: string;
} {
  const cfg = config();
  const base = {
    httpOnly: true as const,
    sameSite: "lax" as const,
    secure: cfg.cookieSecure,
    path: "/",
  };
  return cfg.COOKIE_DOMAIN ? { ...base, domain: cfg.COOKIE_DOMAIN } : base;
}

/**
 * ONE `sessions` ROW, TWO CARRIERS — spec D6 / §1.6.
 *
 * The web app is authenticated by the `_t` cookie; the Expo binary sends the
 * same token back as `Authorization: Bearer`. They are not two systems: there
 * is one row, one `expires_at`, one `revoked_at`, and `DELETE /sessions/{id}`
 * revokes either of them, which is what makes "log out my old phone" a
 * question with an answer.
 *
 * That is why this returns the raw token instead of only setting the cookie:
 * `POST /api/v1/sessions` puts it in the response body for the client that
 * has no cookie jar, and only for that one: `bodyToken` below leaves it out
 * when the request has an `Origin` (OSO-1616). The cookie is set regardless — a browser that ignores
 * the body is still signed in, and a native client that ignores the cookie
 * still holds the token.
 */
export interface StartedSession {
  /** The raw secret. Exists in memory and on the wire, never in a row. */
  token: string;
  expiresAt: Date;
  sessionId: number;
  /**
   * The account has two-step, so this new session is PENDING (OSO-2223): it
   * may call only the two-step routes until it passes a factor.
   */
  twoStepRequired: boolean;
  /** The account has two-step (pending or not). */
  twoStepEnrolled: boolean;
  /** The stamp the new session carries: inherited, a passkey sign-in's (now), or null. */
  twoStepAt: Date | null;
  /** Minted for the app: the token goes out in the body (`bodyToken`). */
  appSession: boolean;
}

/**
 * THE BODY'S COPY OF THE TOKEN, FOR THE CLIENT THAT HAS NO COOKIE JAR — AND
 * NOBODY ELSE (OSO-1616). The cookie is `HttpOnly` so that no script can read
 * the session; the same credential in the JSON handed it to any script that
 * could read the response.
 *
 * A request that carries `Origin` came from a browser, which sends it on every
 * POST and does not let a page set or remove it; the Expo binary's native
 * fetch sends none. Present in any form counts, the opaque `null` too. It is
 * the deciding signal rather than `X-Theta-Client`, which any script can
 * write. Lying about it only loses: a client that adds one gets no token.
 *
 * A STOPGAP: it ends when the app signs in by cookie and `token` leaves the
 * contract altogether.
 */
export function bodyToken(request: FastifyRequest, started: StartedSession): { token?: string } {
  return isAppSession(request) ? { token: started.token } : {};
}

/** The client that gets the body's token: the app's session (`sessions.app_session`). */
function isAppSession(request: FastifyRequest): boolean {
  return request.headers.origin === undefined;
}

/**
 * Mint a session, persist its hash and set the cookie. Called by
 * `POST /session`, `POST /api/v1/sessions`, and by anything else that signs a
 * user in (signup with `active: true`, invite acceptance, an activation link,
 * a redeemed password reset).
 *
 * `twoStepPassed`: the credential that signed in WAS the second factor (a
 * passkey, OSO-2224, D3), so the session starts stamped, not pending.
 */
export async function startSession(
  ctx: DataContext,
  reply: FastifyReply,
  request: FastifyRequest,
  userId: number,
  opts: { carryTwoStep?: boolean; twoStepPassed?: true } = {},
): Promise<StartedSession> {
  const cfg = config();
  const token = mintToken();
  const expiresAt = new Date(Date.now() + cfg.SESSION_TTL_DAYS * 86_400_000);

  /**
   * THE STAMP CARRIED OVER, ONLY WHERE A CALLER ASKS (`carryTwoStep`,
   * OSO-2223): the redeems that act (`/group-creation-requests/redeem*`,
   * `/event-signups/redeem`) are repeated on the full session once it has
   * passed the second factor, and asking again there would loop. Every other
   * sign-in (password, login code, reset, activation, signup confirm) never
   * carries it: signing in is where the second factor is asked.
   *
   * Only from a full session of the SAME account and of the same kind (web or
   * app, `sessions.app_session`), so a copy never stretches the staff window
   * from the web's 7 days to the app's 30.
   */
  const appSession = isAppSession(request);
  const current = request.authSession;
  const inherited =
    opts.carryTwoStep === true &&
    current &&
    request.authUser?.id === userId &&
    current.twoStep.at !== null &&
    current.twoStep.app === appSession
      ? current.twoStep.at
      : null;
  const stamp = opts.twoStepPassed ? new Date() : inherited;

  const sessionId = await sessionsRepo.createSession(ctx, {
    userId,
    tokenHash: hashToken(token),
    expiresAt,
    appSession,
    twoStepAt: stamp,
    userAgent: summarizeUserAgent(request.headers["user-agent"]),
    /**
     * THE ADDRESS THE TRUST BOUNDARY YIELDS, AND WHAT THAT IS WORTH.
     *
     * `GET /api/v1/sessions` shows this to the account's owner as the place a
     * session was created from, and the only decision it supports — "I do not
     * recognise that, revoke it" — is only as good as the value. In this
     * deployment the value is CLAIMED, not observed: Caddy appends the address
     * it saw and Next.js forwards the chain unchanged, so `request.ip` is an
     * `X-Forwarded-For` entry that our edge wrote *provided nothing else can
     * hand this service a request* (`src/auth/trust-proxy.ts`,
     * `addressProvenance`). While Next is publicly bound, an attacker holding
     * a stolen password can therefore pick what this column says — including
     * the owner's own home address, which is the one value that would stop the
     * owner revoking the session.
     *
     * IT IS STILL RECORDED, DELIBERATELY. The alternative is `null` for every
     * honest session — the value is header-derived for all of them, so the
     * code cannot keep the true ones and drop the forged ones — which would
     * delete the screen's only content in exchange for a residual that the ops
     * change (bind Next to loopback, or firewall it) closes completely. The
     * rate limiter, which cannot be repaired that way, does not rely on the
     * property: see the shared ceiling in src/auth/rate-limit.ts.
     *
     * STORED TRUNCATED (/24, /48) since the new-cluster move — `auth/ip.ts`.
     * The "my logins" list only needs the rough area; the full address never
     * reaches the table. The user agent is cut to "Browser / OS" likewise.
     */
    ipAddress: truncateIp(request.ip),
  });

  /**
   * THE ACCOUNT MAY NOT HOLD A SESSION — soft-deleted, or suspended right now.
   * `createSession`'s INSERT carries the same predicate `findSessionUser`
   * authenticates by (see `CAN_HOLD_A_SESSION` in src/data/sessions.ts), so a
   * zero-row insert IS the refusal, and no path can mint a credential that the
   * very next request would refuse.
   *
   * It is a `401 invalidCredentials` with a different sentence — the same shape
   * the not-yet-activated branch uses, and for the same reason. Every
   * caller reaching this point has already proved something: the correct
   * password, a mailed reset token, a mailed activation token. So the sentence
   * can say what is wrong, which is the whole difference between "log in again"
   * and a silent redirect loop — while the CODE stays the one every failed
   * sign-in answers, so nothing about it is an oracle for who is suspended.
   *
   * Thrown, not returned: this runs inside the caller's transaction, so the
   * throw also rolls back a redeemed reset or an activation that was about to
   * hand a suspended account a session. Nothing is spent, and the link still
   * works once the suspension lifts.
   */
  if (sessionId == null) {
    throw new Problem("invalidCredentials", {
      message: t(authMessages).accountCannotSignIn,
    });
  }

  /**
   * A TWO-STEP ACCOUNT GETS A PENDING SESSION (OSO-2223, D4), from every
   * caller alike: the row's `two_step_at` is NULL, so the auth plugin lets it
   * call nothing but the two-step routes. No caller has to know.
   *
   * An installed app too old to show the two-step screen (D13) gets no
   * session at all: a refusal it can show, thrown here so the caller's
   * transaction rolls back and nothing (a reset link, a code) is spent.
   */
  const twoStepEnrolled = await sessionsRepo.hasTwoStep(ctx, userId);
  const twoStepRequired = twoStepEnrolled && stamp === null;
  // A passkey sign-in is a new sign-in too: an app that old is refused it.
  if (twoStepEnrolled && inherited === null && isAppWithoutTwoStep(request)) {
    throw new Problem("appUpdateRequired", { message: t(twoStepMessages).appUpdateRequired });
  }

  reply.setCookie(SESSION_COOKIE, token, {
    ...cookieOptions(),
    expires: expiresAt,
  });

  return { token, expiresAt, sessionId, twoStepRequired, twoStepEnrolled, twoStepAt: stamp, appSession };
}

/**
 * THE APP ANNOUNCES TWO-STEP SUPPORT WITH ITS CLIENT VERSION (D13):
 * `X-Theta-Client: theta-mobile/2` or later. An app that sends
 * `theta-mobile/1` was built before two-step and cannot show its screen.
 * Anything that is not the app (the web, a script) is not judged here.
 */
const MOBILE_CLIENT = /^theta-mobile\/(\d+)/;
const FIRST_TWO_STEP_APP = 2;

export function isAppWithoutTwoStep(request: FastifyRequest): boolean {
  const raw = request.headers["x-theta-client"];
  const match = MOBILE_CLIENT.exec((Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "");
  return match !== null && Number(match[1]) < FIRST_TWO_STEP_APP;
}

/**
 * Revoke the session this request is authenticated by, and clear the cookie.
 *
 * It revokes whichever CARRIER the request actually used (`carrierToken`
 * below), not "the cookie": an Expo client signing out sends a bearer token
 * and no cookie at all, and a logout that only ever looked at
 * `request.cookies` would answer 204 while leaving that session live.
 * Clearing the cookie unconditionally is harmless — there is nothing to clear
 * when there was none.
 */
export async function endSession(
  ctx: DataContext,
  reply: FastifyReply,
  request: FastifyRequest,
): Promise<void> {
  const token = carrierToken(request);
  if (token) await sessionsRepo.revokeSession(ctx, hashToken(token));
  reply.clearCookie(SESSION_COOKIE, cookieOptions());
}

/**
 * Which carrier authenticates this request, and why only one of them does.
 *
 * `Authorization: Bearer <token>`, WHEN PRESENT, IS THE ONLY CARRIER
 * CONSIDERED. A request that carries the header is never authenticated by its
 * cookie — not even when the header turns out to be a garbage token, in which
 * case the request is simply anonymous.
 *
 * That precedence is not tidiness; it is what makes D6's CSRF story sound.
 * `src/http/client-header.ts` EXEMPTS bearer requests from the
 * `X-Theta-Client` requirement, on the grounds that a cross-site HTML form
 * cannot set an `Authorization` header and a cross-site `fetch()` that sets
 * one triggers a preflight this service refuses. If the cookie could still
 * authenticate a request carrying `Authorization: Bearer whatever`, then an
 * attacker who could get a browser to send that header — precisely the case
 * the exemption assumes is impossible, but assumed once rather than twice —
 * would have found a way to make an authenticated mutation with no client
 * header at all. Reading exactly one carrier per request closes that by
 * construction: the exemption and the credential are the same fact.
 *
 * `Bearer` is matched case-insensitively (RFC 7235 says the scheme is), and a
 * `Basic` or otherwise unknown scheme is NOT treated as a bearer attempt — it
 * falls through to the cookie, because a proxy adding `Authorization: Basic`
 * in front of the service must not sign every browser out.
 */
const BEARER = /^bearer[ \t]+(.+)$/i;

export function bearerToken(request: FastifyRequest): string | null {
  const raw = request.headers.authorization;
  const header = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!header) return null;
  const match = BEARER.exec(header);
  if (!match) return null;
  const token = match[1]?.trim() ?? "";
  return token === "" ? null : token;
}

/** The one credential this request is to be judged by, if it has one. */
function carrierToken(request: FastifyRequest): string | null {
  const bearer = bearerToken(request);
  if (bearer !== null) return bearer;
  return request.cookies[SESSION_COOKIE] ?? null;
}

/** Which of the two carriers a resolved session arrived on. */
export type SessionCarrier = "cookie" | "bearer";

export interface ResolvedSession {
  user: AuthUser;
  /** The `sessions.id` row this request is authenticated by. */
  sessionId: number;
  carrier: SessionCarrier;
  /** How the account is verified, or null (OSO-1577): what the write gate reads. */
  verification: VerificationMethod | null;
  twoStep: TwoStepFacts;
}

/** D4: the account has two-step and this session has not passed it. */
export function isPending(twoStep: TwoStepFacts): boolean {
  return twoStep.enrolled && twoStep.at === null;
}

/**
 * How stale `last_seen_at` may get before a read pays for a write.
 *
 * Fifteen minutes, because the only consumer is the "last seen" column of
 * `GET /sessions` — a human deciding whether a listed device is still theirs.
 * Stamping it on every request would turn every authenticated GET in the
 * service into a write transaction to make that column a few minutes fresher.
 */
const SESSION_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * How stale `users.last_seen_at` may get. A MINUTE, not fifteen, because this
 * column is not cosmetic: the daily digest asks "what happened since they
 * last looked" and starts its window at `max(last_seen_at, last_digest_at,
 * now - 24h)`. (The push path used to read it too, to skip a push for
 * somebody seen in the last two minutes; since OSO-842 the device decides.)
 *
 * Stamped here at all, because it used to be written in exactly one place —
 * `POST /sessions`, i.e. typing a password. Sessions last weeks, so a member
 * who stays signed in and reads the app every day never updated it: the digest
 * window collapsed to "everything in the last 24 hours" and mailed people the
 * posts they had just read, and the push suppression (gone since OSO-842) never fired once. On
 * stage that was 30 of 100,955 accounts carrying a value at all.
 *
 * The cost is one UPDATE per active member per minute — not per request.
 */
const USER_TOUCH_INTERVAL_MS = 60 * 1000;

/**
 * Resolve the request's carrier to a user, or null. Runs once per request, in
 * its own short transaction as the ANONYMOUS viewer — it must not run as the
 * user it is in the middle of identifying.
 *
 * A GET or HEAD may be answered from the session cache instead
 * (src/auth/session-cache.ts, where the rules are), unless its route declares
 * `freshSession` (`GET /me`). A hit still stamps a last-seen that is due: it
 * goes to the database like a miss, so the throttles below hold either way.
 */
export async function resolveSession(
  request: FastifyRequest,
): Promise<ResolvedSession | null> {
  const token = carrierToken(request);
  if (!token) return null;
  const carrier: SessionCarrier =
    bearerToken(request) === null ? "cookie" : "bearer";
  const tokenHash = hashToken(token);
  const serviceWorker = isServiceWorker(request);

  const cacheable =
    (request.method === "GET" || request.method === "HEAD") && sessionCacheTtlMs() > 0;
  if (cacheable && request.routeOptions.config?.thetaFreshSession !== true) {
    const now = Date.now();
    const hit = cachedSession(tokenHash, now);
    if (hit) {
      const due = touchDue(hit.sessionSeenAt, hit.userSeenAt, now, serviceWorker);
      if (!due.session && !due.user) {
        sessionCacheLookups.inc({ outcome: "hit" });
        return {
          user: toAuthUser(hit.user, hit.twoStep),
          sessionId: hit.sessionId,
          carrier,
          verification: hit.verification,
          twoStep: hit.twoStep,
        };
      }
    }
    sessionCacheLookups.inc({ outcome: "miss" });
  }

  const since = sessionCacheEpoch();
  const resolved = await withData(ANONYMOUS, async (ctx) => {
    const found = await sessionsRepo.findSessionUser(ctx, tokenHash);
    if (!found) return null;

    const now = Date.now();
    const due = touchDue(
      found.sessionLastSeenAt?.getTime() ?? 0,
      found.userLastSeenAt?.getTime() ?? 0,
      now,
      serviceWorker,
    );
    if (due.session) await sessionsRepo.touchSession(ctx, found.sessionId);
    if (due.user) await usersRepo.touchLastSeen(ctx, found.user.id);
    return { found, due, now };
  });
  if (!resolved) return null;

  const { found, due, now } = resolved;
  const twoStep: TwoStepFacts = {
    enrolled: found.twoStepEnrolled,
    at: found.twoStepAt,
    app: found.appSession,
  };
  const user = toAuthUser(found.user, twoStep);
  // A pending session is never stored: its pass may land on another pod, and a
  // cached "pending" would send the member back to the two-step step for the TTL.
  if (cacheable && !isPending(twoStep)) {
    rememberSession(
      tokenHash,
      {
        user: found.user,
        sessionId: found.sessionId,
        verification: found.verification,
        twoStep,
        sessionSeenAt: due.session ? now : (found.sessionLastSeenAt?.getTime() ?? 0),
        userSeenAt: due.user ? now : (found.userLastSeenAt?.getTime() ?? 0),
      },
      found.sessionExpiresAt,
      since,
      Date.now(),
    );
  }
  return { user, sessionId: found.sessionId, carrier, verification: found.verification, twoStep };
}

/**
 * Which last-seen stamps this request owes, from the stored times (ms, 0 =
 * never, which stamps on the next request).
 *
 * Two throttles on two columns for two consumers: see
 * `SESSION_TOUCH_INTERVAL_MS` and `USER_TOUCH_INTERVAL_MS`.
 *
 * NOT FOR THE SERVICE WORKER, the account's stamp. It reads `/me` to draw the
 * app badge every time a push ARRIVES (next-app/public/sw.js#updateBadge),
 * with nobody at the screen, and the email job drops whatever the member has
 * been seen since, so counting that read would cancel the email for every push.
 */
function touchDue(
  sessionSeen: number,
  userSeen: number,
  now: number,
  serviceWorker: boolean,
): { session: boolean; user: boolean } {
  return {
    session: now - sessionSeen >= SESSION_TOUCH_INTERVAL_MS,
    user: now - userSeen >= USER_TOUCH_INTERVAL_MS && !serviceWorker,
  };
}

/** `X-Theta-Client: theta-web-sw/…` — see the stamp in `resolveSession`. */
function isServiceWorker(request: FastifyRequest): boolean {
  const client = request.headers["x-theta-client"];
  return typeof client === "string" && client.startsWith("theta-web-sw/");
}

export { toAuthUser };

/**
 * The request's principal with its account row read again after a write
 * (`PATCH /me`, an email change): the new name and address, the SAME staff
 * verdict, which is the session's and not the row's.
 */
export function rereadAuthUser(principal: AuthUser, row: UserRecord): AuthUser {
  return {
    ...toAuthUser(row, { enrolled: false, at: null, app: false }),
    admin: principal.admin,
    moderator: principal.moderator,
    staffLocked: principal.staffLocked,
  };
}

/**
 * THE RLS VIEWER A PRINCIPAL IS.
 *
 * One derivation, in one place: `src/auth/plugin.ts`'s `request.viewer` getter
 * reads it, and so does `adoptSession` below. Two spellings of "is this person
 * staff" is how the answer to "what rows does the database return" comes to
 * depend on which one a handler happened to hit.
 */
export function viewerOf(user: AuthUser): Viewer {
  return {
    id: user.id,
    isStaff: user.admin || user.moderator,
    // Only here: RLS reads the mask for this viewer and for no other (rls.ts).
    ...(user.staffLocked !== null ? { staffMasked: true } : {}),
  };
}

/**
 * The request is authenticated from here on.
 *
 * `request.viewer` derives from `request.authUser`, and on `POST /sessions`,
 * `POST /password-resets/redeem` and `POST /registrations/activate` that is
 * `null` — the caller is in the ACT of signing in, so the session hook found
 * no carrier when the request arrived. Every `request.data()` in those
 * handlers therefore ran as the ANONYMOUS RLS viewer, and anything
 * viewer-dependent they read came back empty rather than wrong-looking: the
 * `Me` document embedded in the answer carried a hard-zero notification badge
 * and a hard-zero DM badge for every user on every login, because
 * `notifications_select` filtered every row out (`user_id =
 * app_current_user_id()`, no `IS NULL` escape) and `unreadSummary`
 * early-returns zeros with no viewer.
 *
 * Calling this once the session row exists attaches the new principal to the
 * request, so THIS `request.data()` and every later one runs as the user who
 * was just signed in — which is what the anonymous transaction cannot be made
 * to do, since `app.user_id` is pinned as the transaction's first statement.
 *
 * IT MUST BE CALLED AFTER THE WRITE TRANSACTION COMMITS, not inside it: an
 * already-open transaction keeps the viewer it was opened with, whatever the
 * request says afterwards.
 *
 * No guard is re-evaluated by this: visibility, the `X-Theta-Client` check and
 * the rate limiter all ran in `onRequest`, long before a handler could call it.
 */
export function adoptSession(
  request: FastifyRequest,
  started: StartedSession,
  user: UserRecord,
): AuthUser {
  // A session minted a moment ago has passed no second factor, unless it
  // took the stamp of the full session it was minted from (`startSession`).
  const twoStep: TwoStepFacts = {
    enrolled: started.twoStepEnrolled,
    at: started.twoStepAt,
    app: started.appSession,
  };
  const authUser = toAuthUser(user, twoStep);
  freezeLocale(request);
  request.authUser = authUser;
  /**
   * The row this response hands out. `carrier` is recorded as the COOKIE
   * because that is the carrier this response sets unconditionally (D6: the
   * body token is the same row, for the client with no cookie jar) — the
   * request itself arrived carrying no credential at all.
   */
  request.authSession = { id: started.sessionId, carrier: "cookie", twoStep };
  return authUser;
}
