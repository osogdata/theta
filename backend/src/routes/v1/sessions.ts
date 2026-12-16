import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { reportError } from "../../sentry.ts";
import {
  hashPassword,
  holdUntilFloor,
  verifyAgainstDummy,
  verifyPassword,
  type StoredPassword,
} from "../../auth/password.ts";
import { admitPasswordWork } from "../../auth/password-work.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import {
  adoptSession,
  bodyToken,
  endSession,
  startSession,
  type StartedSession,
} from "../../auth/session.ts";
import { hashToken } from "../../auth/tokens.ts";
import { authRepo, groupCreationRepo, sessionsRepo, signupRequestsRepo, usersRepo } from "../../data/index.ts";
import type { LoginCandidate, UserRecord } from "../../data/users.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  PUBLIC,
  VIEWER_SCOPED,
} from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { withLocale, t } from "../../lib/i18n.ts";
import { passwordResetUrl } from "../../modules/auth/links.ts";
import { mintEmailToken } from "../../modules/auth/tokens.ts";
import { buildPasswordResetEmail, mailedInTx } from "../../modules/mail/index.ts";
import {
  AuthenticatedSessionSchema,
  ChangePasswordBodySchema,
  LoginBodySchema,
  PasswordResetRedeemBodySchema,
  PasswordResetRequestBodySchema,
  SessionSchema,
  type Session,
} from "../../schemas/auth.ts";
import { buildMe, pendingMe } from "./session.ts";
import authMessages from "../../messages/auth.ts";
// A cycle (login-codes.ts imports `authenticatedSession` from here), safe
// because both sides only call each other inside handlers.
import { spendAccountCode, wrongAccountCode } from "./login-codes.ts";

/**
 * SESSIONS AND CREDENTIALS — spec §2.1 #3, #4, #5, #6, #9, and the two
 * session-list operations §2.1 designs and NEITHER surface has today.
 *
 * This file and `registrations.ts` are the whole authentication surface of
 * `/api/v1`. Until they landed, `/api/v1` had `GET /me` and nothing else:
 * §4.1 Step 4 deletes `/theta/*`, so as things stood nobody could log in, log
 * out, sign up, activate an account or reset a password after the cutover.
 *
 * D6, in this file, in full. One `sessions` row, two carriers. `POST /sessions`
 * sets the `_t` cookie AND returns the raw token in the body. The browser uses
 * the first, Expo uses the second, and both are the same row — which is what
 * makes `GET /sessions` a complete list and `DELETE /sessions/{id}` a real
 * revocation rather than a cookie-clearing gesture.
 *
 * NO CSRF TOKEN, AND NO EXEMPTION FROM ITS REPLACEMENT. `/theta/*` uses a
 * double-submit cookie; this surface uses `X-Theta-Client` plus an Origin
 * allowlist (`src/http/client-header.ts`), and every route here carries it.
 * The argument for exempting sign-in — "there is no session yet, so there is
 * nothing to forge" — is wrong twice over:
 *
 *   - LOGIN CSRF is a real attack. A cross-site form that signs the victim's
 *     browser into the ATTACKER's account turns everything the victim writes
 *     next into content in an account the attacker reads. The victim sees a
 *     working site and no error.
 *   - `POST /password-resets` sends mail to an address the CALLER names. A
 *     cross-site form on a popular page is then a mail flood from thousands of
 *     browsers at a third party's inbox, with our sending domain's reputation
 *     paying for it.
 *
 * A cross-site HTML form cannot set a custom header, and a cross-site
 * `fetch()` that sets one triggers a preflight this service refuses. That is
 * the defence, and it applies to a route with no session exactly as it applies
 * to one with a session.
 *
 * The two oracles this file is built around:
 *  1. `POST /sessions` answers ONE failure for "no such account" and for
 *     "wrong password" — and now spends the same TIME on both. The legacy
 *     handler got the status right and the timing wrong: with no candidate row
 *     it returned immediately, while a real account cost a full argon2id
 *     verification. See `verifyAgainstDummy` in src/auth/password.ts.
 *  2. `POST /password-resets` ALWAYS answers 202, whatever happens. `login`
 *     names an account or it does not, and a response that differed would be
 *     an account-enumeration oracle on a route needing no authentication at
 *     all.
 *
 * Why none of these creating POSTs takes an `Idempotency-Key`. D13 lists the
 * operations that require one — post, comment, message, conversation, event,
 * upload, invite, broadcast, flag, report, feedback — and none of these is on
 * it. That is not an oversight in D13: `once()` claims the key against
 * `(userId, key)` and every operation here except the password change runs with
 * NO VIEWER, so there is no principal to key a claim on. A key scoped to the
 * client address instead would let one caller behind a shared proxy replay
 * another's stored response, which for `POST /sessions` means replaying a
 * SESSION TOKEN.
 *
 * What replaces it is that each operation is idempotent or harmless on retry
 * by construction: a repeated sign-in mints a second session (both valid, both
 * revocable, and `GET /sessions` shows them); a repeated redemption or
 * activation finds a spent token and answers 410; a repeated registration
 * finds the invitation spent and answers the standard refusal; a repeated
 * identity verification re-stamps the same row. The one that would genuinely
 * benefit is `POST /registrations`, and it is protected instead by the
 * invitation being single-use.
 *
 * Password verification is argon2id, with legacy PBKDF2 rehashed in place.
 * Every migrated account carries a Discourse PBKDF2-HMAC-SHA256 credential
 * (100,965 of them, one algorithm). `storedPasswordOf` below picks the pair to
 * verify against, and a successful legacy sign-in rehashes to argon2id inside
 * the same request — the only moment the plaintext exists — and nulls the
 * legacy columns. Losing that path locks out every migrated account.
 */

/* constants */

/** Emailed tokens live for 48 hours — `SiteSetting.email_token_valid_hours`. */
const EMAIL_TOKEN_TTL_MS = 48 * 60 * 60 * 1000;

const SessionIdParams = z.object({
  id: z.coerce.number().int().positive(),
});

/* helpers */

/**
 * The stored credential, or `null` for an account that cannot sign in at all
 * (a staged invite placeholder, an imported row with no password).
 *
 * The two arms come straight from the `users_password_algorithm_shape` CHECK:
 * argon2id needs a hash, pbkdf2_sha256 needs a hash AND a salt AND an
 * iteration count. Reading three columns and trusting two of them is how a
 * half-migrated row silently verifies against a truncated key.
 */
function storedPasswordOf(user: LoginCandidate): StoredPassword | null {
  if (user.passwordAlgorithm === "argon2id" && user.passwordHash) {
    return { algorithm: "argon2id", hash: user.passwordHash };
  }
  if (
    user.passwordAlgorithm === "pbkdf2_sha256" &&
    user.passwordHash &&
    user.legacyPasswordSalt &&
    user.legacyPasswordIterations
  ) {
    return {
      algorithm: "pbkdf2_sha256",
      hash: user.passwordHash,
      salt: user.legacyPasswordSalt,
      iterations: user.legacyPasswordIterations,
    };
  }
  return null;
}

/**
 * MAY THE VIEWER REVOKE THIS SESSION? — D11's predicate, called by BOTH the
 * serializer below and, in spirit, by the revoke route.
 *
 * "In spirit" is precise and worth stating: the route does not call this
 * function, because a read-then-check loses the race against a concurrent
 * revoke and, more importantly, `sessions` has NO RLS policy (drizzle/0006
 * states the exemption — the row is the authentication, found before there is
 * a viewer to filter by). The enforcement is therefore the `user_id` predicate
 * inside `revokeSessionOwnedBy`'s single UPDATE: an invariant the capability
 * advertises, backed by a statement rather than by a check somebody remembered
 * to write. This function states the same rule for the serializer, and the
 * test asserts the two agree in both directions.
 */
function canRevokeSession(viewerId: number, session: { userId: number }): boolean {
  return session.userId === viewerId;
}

function serializeSession(
  row: {
    id: number;
    userId: number;
    createdAt: Date;
    lastSeenAt: Date | null;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
  },
  viewerId: number,
  currentSessionId: number | null,
): Session {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    isCurrent: row.id === currentSessionId,
    can: { revoke: canRevokeSession(viewerId, row) },
  };
}

/**
 * THE ANSWER TO AN OPERATION THAT JUST SIGNED SOMEBODY IN
 *
 * Shared by sign-in, a redeemed password reset and an activation, because all
 * three end the same way and a third copy of "mint the session, then build
 * `Me`" is a third place for the two to disagree about which user was signed
 * in.
 *
 * IT RUNS AFTER THE WRITE TRANSACTION, AND THAT IS THE WHOLE POINT. The
 * session is minted inside the caller's transaction — which is pinned to the
 * ANONYMOUS RLS viewer, because on these three routes the request arrived with
 * no credential — while `Me` is a VIEWER-DEPENDENT document. Built in that
 * transaction it came back with a hard-zero notification badge and a hard-zero
 * DM badge for every user on every login: `notifications_select` is
 * `USING (user_id = app_current_user_id())` with no `IS NULL` escape, and
 * `dmsRepo.unreadSummary` early-returns zeros with no viewer. The single
 * reason for embedding `Me` in the 201 at all — "so the first screen needs no
 * second call" — was defeated by the embedded document being a document nobody
 * has.
 *
 * `adoptSession` attaches the new principal to the request, so the
 * `request.data()` below opens a transaction pinned to the user who was just
 * signed in — and so does anything a handler does after calling this.
 */
export async function authenticatedSession(
  request: FastifyRequest,
  started: StartedSession,
  user: UserRecord,
): Promise<z.infer<typeof AuthenticatedSessionSchema>> {
  const authUser = adoptSession(request, started, user);
  return {
    sessionId: started.sessionId,
    ...bodyToken(request, started),
    expiresAt: started.expiresAt.toISOString(),
    twoStepRequired: started.twoStepRequired,
    // A pending session has proved one factor: it gets who it is, not what
    // the account holds (OSO-2223). Nothing is read as it.
    user: started.twoStepRequired
      ? pendingMe(authUser)
      : await request.data((ctx) => buildMe(ctx, authUser)),
  };
}

/* routes */

export async function sessionsRoutes(app: FastifyInstance): Promise<void> {
  /* #3 sign in */

  defineRoute(app, {
    method: "POST",
    url: "/sessions",
    unverified: "allowed",
    // A pending session (OSO-2223) may sign in again, as nobody: the new
    // session replaces its cookie.
    twoStepPending: "anonymous",
    /**
     * PUBLIC: anonymous may call it, and the answer does not depend on who is
     * asking — the credential in the body decides everything. Not
     * `viewerScoped`: an already-signed-in caller gets a NEW session, not a
     * viewer-shaped one.
     */
    visibility: PUBLIC,
    status: 201,
    summary: "Log ind.",
    description:
      "Creates one `sessions` row with TWO carriers (D6): the `_t` cookie for " +
      "the web app and the `token` in the body for Expo. Both refer to the " +
      "same row, so `DELETE /sessions/{id}` revokes either. The body's " +
      "`token` is LEFT OUT when the request carries `Origin`, here and on " +
      "every other route that answers a session: a browser has the cookie, " +
      "and a credential in JSON is one a script can read. Answers the full " +
      "`Me` document so the first screen needs no second call. A wrong " +
      "password and an unknown address get the SAME 401 `invalidCredentials` " +
      "and the same amount of work — the miss path runs a real argon2id " +
      "verification against a dummy hash so the response time does not " +
      "enumerate accounts. Rate limited per origin AND per submitted login " +
      "(D19).",
    schema: { body: LoginBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      const { login, password } = request.body;
      /**
       * The age every REFUSAL from this handler is released at — see
       * `holdUntilFloor` in src/auth/password.ts. Taken before anything else
       * happens, so the floor covers the lookup and the verification together
       * rather than only the part somebody remembered to measure.
       */
      const startedAt = process.hrtime.bigint();

      // OSO-1616: no room for the verification is refused HERE, before the
      // lookup, so the refusal is the same whether the address exists. And
      // before the attempt is charged: a busy server is not a wrong password.
      const work = admitPasswordWork(request);

      /**
       * D19. Charged BEFORE the lookup, so a refusal costs an attacker one
       * map hit and costs the database nothing. The subject is the SUBMITTED
       * string — never a resolved account — because a limiter that only
       * counts real accounts is itself an enumeration oracle.
       */
      const attempt = chargeAuthAttempt(request, "signIn", login);

      /**
       * THREE TRANSACTIONS, ON PURPOSE. Verifying a legacy password is 600,000
       * rounds of PBKDF2 — roughly a third of a second — and holding a
       * Postgres transaction open across it would pin a connection per
       * in-flight login attempt, which is exactly the shape of a cheap denial
       * of service. So: read, then verify with no transaction held, then
       * write.
       */
      const candidate = await request.data((ctx) =>
        usersRepo.findLoginCandidate(ctx, login),
      );

      const stored = candidate && storedPasswordOf(candidate);
      if (!candidate || !stored) {
        // Same answer AND the same work for "no such account" and "wrong
        // password". The `await` is the whole point; deleting it restores the
        // timing oracle.
        await verifyAgainstDummy(password, work);
        // …and the same AGE, which the work alone cannot buy: a migrated
        // PBKDF2 account costs 82 ms against argon2id's 47-57 ms, and at
        // cutover that is every account there is.
        await holdUntilFloor(startedAt, work);
        throw new Problem("invalidCredentials");
      }

      const { ok: verified, needsRehash } = await verifyPassword(stored, password, work);
      if (!verified) {
        await holdUntilFloor(startedAt, work);
        throw new Problem("invalidCredentials");
      }
      /**
       * NOT ACTIVATED IS THE SAME REFUSAL, deliberately. The password was
       * right, so this branch is only reachable by the account holder — but a
       * DIFFERENT message for "correct password, inactive account" would
       * confirm a valid credential to whoever is holding it, which is the one
       * thing a brute-forcer wants to hear. The sentence is a hint for the
       * person who owns the account, not a different code.
       */
      if (!candidate.active) {
        throw new Problem("invalidCredentials", {
          message: t(authMessages).accountNotActivated,
        });
      }

      // The plaintext exists exactly here and nowhere else, so this is the
      // only moment a legacy PBKDF2 credential can become argon2id.
      // On the request's own place (OSO-1616), so the limiter cannot refuse
      // the upgrade of a sign-in it already let in.
      const rehashed = needsRehash ? await hashPassword(password, work) : null;

      /**
       * THE WRITES, IN ONE TRANSACTION. `startSession` refuses — and rolls the
       * rest of this back — when the account may not hold a session at all
       * (soft-deleted, or suspended right now); see `CAN_HOLD_A_SESSION` in
       * src/data/sessions.ts. That refusal sits HERE, after `verifyPassword`,
       * rather than in `findLoginCandidate`'s WHERE, for two reasons: a
       * lookup filter would make a suspended account answer exactly like a
       * wrong password, which is the silent loop this is fixing, and the same
       * function is what `POST /password-resets` and `POST /me/password` use
       * for entirely different questions.
       */
      const started = await request.data(async (ctx) => {
        if (rehashed) await usersRepo.upgradePasswordHash(ctx, candidate.id, rehashed);
        await usersRepo.touchLastSeen(ctx, candidate.id);
        return startSession(ctx, reply, request, candidate.id);
      });

      // Clears the per-account failure counter: somebody who mistyped twice
      // and then got it right is not carrying a bucket around.
      attempt.succeeded();

      const session = await authenticatedSession(request, started, candidate);

      // §1.5: a 201 names the resource it created, and the address is real —
      // `DELETE /api/v1/sessions/{id}` revokes exactly this row.
      void reply.header("Location", `/api/v1/sessions/${session.sessionId}`);
      return ok(session);
    },
  });

  /* #4 sign out */

  defineRoute(app, {
    method: "DELETE",
    url: "/sessions/current",
    unverified: "allowed",
    /**
     * VIEWER-SCOPED, NOT AUTHENTICATED, and §2.1 says so explicitly: "204
     * (always, even with no session)".
     *
     * A logout that answers 401 to a caller whose session has already expired
     * is a logout button that fails exactly when it is most needed, and the
     * client has nothing useful to do with the error — it wanted to be signed
     * out, and it is. The `X-Theta-Client` requirement still applies: this is
     * a mutation, and a cross-site forced logout is a real (if petty)
     * nuisance.
     */
    visibility: VIEWER_SCOPED,
    // A pending session (OSO-2223) may always sign out.
    twoStepPending: "allowed",
    summary: "Log ud.",
    description:
      "Revokes the `sessions` row this request is authenticated by — whichever " +
      "carrier it arrived on — and clears the cookie. Always 204, even with " +
      "no session at all: a client that wanted to be signed out is signed out.",
    response: { noContent: true },
    handler: async (request, reply) => {
      await request.data((ctx) => endSession(ctx, reply, request));
    },
  });

  /* the session list */

  defineRoute(app, {
    method: "GET",
    url: "/sessions",
    visibility: AUTHENTICATED,
    summary: "Mine aktive logins.",
    description:
      "Designed by §2.1 and present on NEITHER surface before this slice: a " +
      "user who cannot see or revoke their own sessions has no answer to a " +
      "stolen cookie except a password reset. Live sessions only — the same " +
      "predicate `resolveSession` authenticates with — so a listed row is one " +
      "that can actually be used. NO TOKEN AND NO HASH IN THE PAYLOAD. " +
      "Cursor-paged (D4), `createdAt DESC, id DESC`.",
    schema: { querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: SessionSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const currentSessionId = request.authSession?.id ?? null;

      const limit = limitOf(request.query);
      // One sort, one filter set, one viewer — nothing to vary, but the
      // fingerprint is not optional (§1.3) and a cursor from another
      // collection must not page this one.
      const fingerprint = cursorFingerprint("sessions");
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data((ctx) =>
        sessionsRepo.listSessionsPage(ctx, { userId: viewer.id, limit, after }),
      );

      return okPage(
        page.rows.map((row) => serializeSession(row, viewer.id, currentSessionId)),
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* sign out everywhere else (OSO-2223, D11) */

  defineRoute(app, {
    method: "DELETE",
    url: "/sessions",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Log ud alle andre steder.",
    description:
      "`?scope=others` (required): revokes every session of the account but " +
      "the one this request is authenticated by, which stays signed in. 204. " +
      "Not open to a pending session: one factor must not be enough to sign " +
      "the owner out everywhere.",
    schema: { querystring: z.strictObject({ scope: z.literal("others") }) },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.optionalUser();
      const current = request.authSession?.id;
      if (!viewer || current === undefined) throw new Problem("unauthenticated");
      await request.data((ctx) => sessionsRepo.revokeOtherSessions(ctx, viewer.id, current));
    },
  });

  /* revoke ONE session */

  defineRoute(app, {
    method: "DELETE",
    url: "/sessions/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Log en enkelt enhed ud.",
    description:
      "A session that is not yours is a `404`, byte-identical to one that " +
      "does not exist (D7) — session ids are `bigserial` and walkable, so a " +
      "403 would be an oracle for how many sessions the site has and which " +
      "ids are live. IDEMPOTENT: revoking an already-revoked session is a " +
      "second 204, not a 404, because a retrying phone must not be told its " +
      "own session id has become somebody else's.",
    schema: { params: SessionIdParams },
    response: { noContent: true },
    handler: async (request, reply) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const targetId = request.params.id;

      const revoked = await request.data((ctx) =>
        /**
         * ONE STATEMENT: `UPDATE … WHERE id = $1 AND user_id = $viewer`.
         *
         * Not a SELECT the handler then checks. `sessions` has no RLS policy
         * to catch a forgotten predicate, and a read-then-write also loses the
         * race against a concurrent revoke. The zero-row result IS the 404.
         */
        sessionsRepo.revokeSessionOwnedBy(ctx, viewer.id, targetId),
      );
      if (!revoked) throw new Problem("notFound");

      /**
       * Revoking the session you are holding is simply a logout, so the cookie
       * goes with it — otherwise the browser keeps presenting a credential
       * that now resolves to nobody, and every subsequent request is a 401
       * with a cookie the user cannot see to delete.
       */
      if (request.authSession?.id === targetId) {
        await request.data((ctx) => endSession(ctx, reply, request));
      }
    },
  });

  /* #5 request a reset mail */

  defineRoute(app, {
    method: "POST",
    url: "/password-resets",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 202,
    summary: "Bed om et link til at nulstille adgangskoden.",
    description:
      "ALWAYS 202, WHATEVER HAPPENS. `login` names an account or it does " +
      "not, and a response that differed would be an account-enumeration " +
      "oracle on a route that needs no authentication at all. The frontend " +
      "shows 'if the account exists, we have sent a link', which is the " +
      "truth. Rate limited per origin AND per address (D19) — uncapped, this " +
      "is a mail cannon pointed at somebody else's inbox.",
    schema: { body: PasswordResetRequestBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      const { login } = request.body;
      chargeAuthAttempt(request, "passwordReset", login);

      /**
       * COMPOSED AND QUEUED IN THE TRANSACTION THAT STORES THE TOKEN
       * (`mailedInTx`): no link for a token that was never stored, and no
       * stored token whose mail was never queued.
       *
       * A FAILURE ONLY A KNOWN ADDRESS CAN REACH IS STILL 202. The token and
       * the queue are written for an account and for nobody else, so a queue
       * that is down would otherwise answer 500 for an account and 202 for
       * none. It is logged and reported instead. A failure before that (the
       * lookup, the database itself) fails every address alike, tells nobody
       * anything, and stays the error it is.
       */
      let known = false;
      await request.data((ctx) => mailedInTx(ctx, request.log, async () => {
        const candidate = await usersRepo.findLoginCandidate(ctx, login);
        /**
         * An INACTIVE account gets no reset mail, and that is the legacy
         * behaviour kept deliberately: activation is what proves the address,
         * and a reset link sent to an unproven address is a way to take over
         * an account somebody else's email was used to create.
         */
        if (!candidate || !candidate.active) return null;
        // Nor does a SUSPENDED one: it could not sign in with the new
        // password (createSession refuses it). Still 202, like any address.
        if (usersRepo.isSuspended(candidate)) return null;
        known = true;

        // Only the newest link works: asking again spends the earlier ones.
        await authRepo.expireEmailTokens(ctx, candidate.id, "password_reset");
        const token = mintEmailToken();
        await authRepo.createEmailToken(ctx, {
          userId: candidate.id,
          email: candidate.email,
          tokenHash: hashToken(token),
          scope: "password_reset",
          expiresAt: new Date(Date.now() + EMAIL_TOKEN_TTL_MS),
        });

        return withLocale(candidate.locale, () =>
          buildPasswordResetEmail({
            to: candidate.email,
            url: passwordResetUrl(token),
          }),
        );
      })).catch((err: unknown) => {
        if (!known) throw err;
        request.log.error({ err }, "password reset: the request could not be stored or queued");
        reportError(err, { requestId: request.id, where: "POST /password-resets" });
      });

      /**
       * The status, the body and the headers are identical on both paths.
       *
       * WHAT IS NOT EQUALISED, stated rather than glossed: the known-account
       * path does one INSERT and one queue write that the unknown path does
       * not, so the two differ by a fraction of a millisecond of server work.
       * That residual is recorded in `unfinished` rather than papered over
       * with a `setTimeout`, which would be a constant-time claim resting on a
       * scheduler that is not one. Equalising it properly means doing the work
       * after the response, which cannot go through `request.data()`.
       */
      return ok(null);
    },
  });

  /* #6 redeem a reset token */

  defineRoute(app, {
    method: "POST",
    url: "/password-resets/redeem",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Vælg en ny adgangskode med et nulstillingslink.",
    description:
      "The token travels in the BODY, not the path (§2.1) — a token in a URL " +
      "is a token in every access log, proxy cache and `Referer` between the " +
      "browser and here. Answers a signed-in session, so the client lands on " +
      "the feed rather than on a login wall. EVERY OTHER SESSION IS REVOKED: " +
      "a reset is what somebody does when they think they are compromised, " +
      "and leaving the attacker's session alive makes it theatre. Every link " +
      "and code mailed to the account before the reset stops working too " +
      "(login, activation, email change, event sign-up, group creation). An " +
      "unknown, spent or expired token is the SAME `410` — telling them " +
      "apart would say which guesses were once real.",
    schema: { body: PasswordResetRedeemBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      const { token, password } = request.body;
      const work = admitPasswordWork(request);
      chargeAuthAttempt(request, "passwordResetRedeem", token);

      const tokenHash = hashToken(token);
      const invalid = () => new Problem("gone", { message: t(authMessages).resetLinkInvalid });

      /**
       * LOOKED UP BEFORE ANYTHING IS HASHED (OSO-1616): argon2id for a token
       * that cannot be spent is CPU handed to whoever sends guesses. The
       * refusal is the one the write below gives, and it says nothing the
       * status did not already say: a token either works or is this `410`.
       * A read of its own, so the hashing still holds no connection; the
       * write looks the token up again and spends it atomically, because it
       * can be spent or run out between the two.
       */
      const spendable = await request.data((ctx) =>
        authRepo.findSpendableEmailToken(ctx, tokenHash, "password_reset"),
      );
      if (!spendable) throw invalid();

      // Hashing argon2 OUTSIDE the transaction, for the reason sign-in
      // explains: it is deliberately expensive and must not pin a connection.
      const hash = await hashPassword(password, work);

      const minted = await request.data(async (ctx) => {
        const found = await authRepo.findSpendableEmailToken(
          ctx,
          tokenHash,
          "password_reset",
        );
        if (!found) return null;
        // `confirmed_at IS NULL` is in this UPDATE's own WHERE, so two
        // concurrent redemptions race on the row and exactly one wins.
        if (!(await authRepo.confirmEmailToken(ctx, found.id))) return null;

        await authRepo.setPassword(ctx, found.userId, hash);
        /**
         * Confirming the address is also proof of ownership, so an account
         * that never finished activation is activated by a completed reset.
         */
        await authRepo.activateUser(ctx, found.userId);
        await authRepo.claimEmailInvites(ctx, found.userId);
        // Every mailed credential, not only the reset links (OSO-1616).
        await authRepo.expireAllEmailTokens(ctx, found.userId);
        await groupCreationRepo.expireRequestsOfUser(ctx, found.userId);
        await signupRequestsRepo.expireRequestsOfUser(ctx, found.userId);
        /**
         * ORDER IS LOAD-BEARING: revoke everything, THEN mint the new
         * session. The other way round signs the caller straight back out.
         */
        await sessionsRepo.revokeAllSessions(ctx, found.userId);

        /**
         * ID-ADDRESSED, not by the token's `email` column. `email_tokens.email`
         * is the address the token was SENT to — for an email-change token
         * that is deliberately the NEW address, and resolving a user from it
         * would sign in whoever happens to hold that address today. The
         * foreign key is the account.
         */
        const user = await usersRepo.findUserById(ctx, found.userId);
        // Cannot miss unless the account was soft-deleted between the reads.
        if (!user) return null;
        // Throws (and rolls all of the above back) for an account that may not
        // hold a session — so a suspended member's reset link is not spent on
        // a credential that authenticates nothing.
        return { started: await startSession(ctx, reply, request, user.id), user };
      });

      if (!minted) throw invalid();
      return ok(await authenticatedSession(request, minted.started, minted.user));
    },
  });

  /* #9 change mine */

  defineRoute(app, {
    method: "POST",
    url: "/me/password",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Skift min adgangskode.",
    description:
      "Requires the CURRENT password: without it a stolen cookie becomes a " +
      "stolen account in one request, surviving the owner revoking every " +
      "session. A wrong current password is a field-level `422`, NOT a 401 — " +
      "a 401 here would tell a client its session had died and log the user " +
      "out for a typo. Every OTHER session is revoked; this one survives, so " +
      "the tab that just changed the password stays signed in. Every link " +
      "and code mailed to the account before the change stops working " +
      "(login, reset, activation, email change, event sign-up, group " +
      "creation). An account " +
      "with NO password (`Me.hasPassword` false, OSO-1081) chooses its first " +
      "one with `emailCode` in place of `currentPassword`: the code " +
      "`POST /me/account-code` mailed to its own address, spent by this " +
      "write. A wrong, spent or expired code is a `422` on `emailCode`; an " +
      "account with a password that sends a code gets the `422` on " +
      "`currentPassword`.",
    schema: { body: ChangePasswordBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const { newPassword } = request.body;
      const code = await requireAccountProof(request, viewer, request.body);

      // The place the proof above reserved, or one now for a proof by code.
      const hash = await hashPassword(newPassword, admitPasswordWork(request));
      const keepSessionId = request.authSession?.id ?? null;

      const chosen = await request.data(async (ctx) => {
        // Spent with the write it authorises. RETURNED, NOT THROWN: a wrong
        // code's count has to commit.
        if (code !== null && !(await spendAccountCode(ctx, viewer.id, "account_proof", code))) {
          return false;
        }
        // `setPassword` drops the legacy PBKDF2 columns in the SAME write, so
        // a changed account can never take the old verification path again.
        await authRepo.setPassword(ctx, viewer.id, hash);
        // Outstanding reset links, login codes and the rest are outstanding
        // credentials (OSO-1616).
        await authRepo.expireAllEmailTokens(ctx, viewer.id);
        await groupCreationRepo.expireRequestsOfUser(ctx, viewer.id);
        await signupRequestsRepo.expireRequestsOfUser(ctx, viewer.id);
        if (keepSessionId == null) {
          await sessionsRepo.revokeAllSessions(ctx, viewer.id);
        } else {
          await sessionsRepo.revokeOtherSessions(ctx, viewer.id, keepSessionId);
        }
        return true;
      });
      if (!chosen) throw wrongAccountCode("emailCode");
    },
  });
}

/**
 * PROVE THE PERSON AT THE KEYBOARD HOLDS THE ACCOUNT, not just a cookie for it.
 * `POST /me/password`, `DELETE /me` (OSO-692) and `POST /me/email-change`
 * (OSO-1081) all gate on it, and share the `passwordChange` rate-limit bucket
 * by construction: several doors to the same guess.
 *
 * TWO KINDS OF PROOF, and the account decides which:
 *   - an account WITH a password proves it with `currentPassword`, verified
 *     here. A code is no way round it: such an account gets the password's
 *     `422` whatever else it sent.
 *   - an account with NO password (OSO-1081: an event sign-up's, signed into
 *     by mailed links and codes) proves it holds its own mailbox with
 *     `emailCode`, the code `POST /me/account-code` mailed to its CURRENT
 *     address. The code is RETURNED, not checked: the caller spends it with
 *     `spendAccountCode` inside the transaction of the act it authorises, so
 *     one code buys one act and a refused act does not spend it.
 *
 * Answers the code to spend, or null when a password was verified. A missing
 * proof is a field-level `422` saying what to send; `missing` lets a route
 * word that for its own screen (an older app that sends nothing shows it).
 *
 * Hashing happens outside any transaction, for the reason sign-in gives.
 */
export async function requireAccountProof(
  request: FastifyRequest,
  viewer: { id: number; email: string },
  proof: { currentPassword?: string | undefined; emailCode?: string | undefined },
  missing: { password?: string; code?: string } = {},
): Promise<string | null> {
  const { currentPassword, emailCode } = proof;

  if (currentPassword === undefined) {
    if (await request.data((ctx) => authRepo.hasPassword(ctx, viewer.id))) {
      throw fieldFailure("currentPassword", emailCode === undefined && missing.password
        ? missing.password
        : t(authMessages).wrongCurrentPassword);
    }
    if (emailCode === undefined) {
      throw fieldFailure("emailCode", missing.code ?? t(authMessages).accountCodeMissing);
    }
    return emailCode;
  }

  /**
   * ONLY A PASSWORD IS CHARGED HERE, and a right one is refunded. A code has
   * its own wrong-code count and daily cap (`spendAccountCode`), and the three
   * acts share this bucket: counting every attempt, successes too, let a few
   * mistyped new addresses lock a person out of changing their password or
   * deleting for fifteen minutes.
   */
  const work = admitPasswordWork(request);
  const attempt = chargeAuthAttempt(request, "passwordChange", String(viewer.id));
  const candidate = await request.data((ctx) =>
    usersRepo.findLoginCandidate(ctx, viewer.email),
  );
  const stored = candidate && storedPasswordOf(candidate);
  if (!candidate || !stored) {
    // An account with no password at all cannot prove the current one.
    await verifyAgainstDummy(currentPassword, work);
    throw wrongCurrentPassword();
  }

  const { ok: verified } = await verifyPassword(stored, currentPassword, work);
  if (!verified) throw wrongCurrentPassword();
  attempt.succeeded();
  return null;
}

/**
 * A wrong `currentPassword`, as a field failure.
 *
 * `422 validationFailed` and not `401 invalidCredentials`: the CALLER IS
 * AUTHENTICATED — the session is fine, one field of the body is not — and a
 * 401 on this surface means "your session is gone", which is what every client
 * reacts to by dropping its credentials. Telling a user their session expired
 * because they mistyped a password is a bug report nobody can reproduce.
 *
 * It is NOT an oracle: reaching this route at all requires a live session for
 * the account, so the only fact it discloses is one the caller already had.
 */
function wrongCurrentPassword(): Problem {
  return fieldFailure("currentPassword", t(authMessages).wrongCurrentPassword);
}

function fieldFailure(path: string, message: string): Problem {
  return new Problem("validationFailed", {
    message,
    fields: [{ path, code: "validationFailed", message }],
  });
}
