import { randomInt } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { reportError } from "../../sentry.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { rereadAuthUser, startSession } from "../../auth/session.ts";
import { hashLoginCode, hashToken, loginCodeMatches } from "../../auth/tokens.ts";
import type { EmailTokenScope } from "../../data/auth.ts";
import type { DataContext } from "../../data/context.ts";
import { authRepo, usersRepo } from "../../data/index.ts";
import { AUTHENTICATED, defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import { mintEmailToken } from "../../modules/auth/tokens.ts";
import {
  buildAccountCodeEmail,
  buildEmailChangeCodeEmail,
  buildEmailChangedEmail,
  buildLoginCodeEmail,
  LOGIN_CODE_TTL_MINUTES,
  mailedInTx,
  sendEmailInTx,
} from "../../modules/mail/index.ts";
import {
  AuthenticatedSessionSchema,
  EmailChangeConfirmBodySchema,
  EmailChangeRequestBodySchema,
  LoginCodeRedeemBodySchema,
  LoginCodeRequestBodySchema,
  LoginLinkRedeemBodySchema,
  LoginLinkSessionSchema,
} from "../../schemas/auth.ts";
import { MeSchema } from "../../schemas/user.ts";
import { buildMe } from "./session.ts";
import { authenticatedSession, requireAccountProof } from "./sessions.ts";

/**
 * LOG IN WITH A CODE FROM AN EMAIL (OSO-866).
 *
 * Since OSO-1056 the DEFAULT way in, on the web and in the app, with the
 * password one step away. The mail carries a 6-digit CODE, typed into the
 * page or app that asked for it, on an `email_tokens` row of scope 'login'.
 * Until 2026-12-01 the same row also carried a link (`/adgang/<token>`,
 * redeemed by `POST /login-links/redeem`); the mail is code-only now, like
 * the sign-up mail, and that route is gone. The row still gets a token hash
 * — the column is NOT NULL UNIQUE — that is never sent anywhere.
 *
 * Built on `POST /password-resets`, and it keeps that route's rules: always
 * 202, so the answer never says whether an address has an account; no mail
 * to an account that never finished activation, because activation is what
 * proves the address; the header check (`X-Theta-Client`) on every route, for
 * the login-CSRF and mail-cannon reasons sessions.ts gives.
 *
 * WHAT IS NEW IS THAT SIX DIGITS CAN BE GUESSED, and a 256-bit token cannot.
 * Three limits stand in front of the code, and the middle one is the reason
 * this is safe at all:
 *
 *   1. per code: five wrong guesses spend it (`CODE_TRIES`);
 *   2. per account: ten wrong codes in 24 hours and the account takes no
 *      codes until the window rolls (`CODE_WRONG_PER_DAY`). Without it, five
 *      tries on each of the five mails an hour the request limit allows is 25
 *      guesses an hour — about 1.8% a month against one account. With it,
 *      about 0.4% a YEAR. The password still works, so the most an attacker
 *      can do with this is keep somebody off codes until the window rolls;
 *   3. per process: the `loginCodeRedeem` bucket, the fast front door.
 *
 * 1 and 2 are counted in Postgres, not the limiter's in-memory map, because
 * they have to hold across both replicas and across a restart.
 *
 * EVERY REFUSAL OF A CODE IS THE SAME 401: unknown address, no live code,
 * wrong code, capped account. A distinct "too many tries" would only appear
 * for addresses that have accounts, which is the enumeration oracle the 202
 * above exists to withhold. The one sentence says to ask for a new code,
 * which is what the person should do next in every one of those cases.
 */

/** Wrong guesses that spend one code. */
export const CODE_TRIES = 5;
/** Wrong codes per account per `CODE_WINDOW_MS` before codes are refused. */
export const CODE_WRONG_PER_DAY = 10;
export const CODE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A `redirect` worth storing: a same-site path, or null. The server's copy of
 * the web's `safeRedirect` (next-app/app/login/redirect.ts), and RESOLVED the
 * same way — the URL parser drops tabs and newlines and reads `\` as `/`, so
 * `/\host` and `/<tab>/host` are refused before parsing, and whatever parses
 * off our origin is too. Null, never a refusal. Written for the login mail's
 * link (gone 2026-12-01); now the `?next=` a resent activation link carries
 * (OSO-1237, `registrations.ts`).
 */
const REDIRECT_BASE = "https://theta.invalid";
export function landingPath(redirect: string | null | undefined): string | null {
  if (!redirect?.startsWith("/") || redirect.startsWith("//") || redirect.length > 2048) return null;
  if (/[\\\x00-\x1f\x7f]/.test(redirect)) return null;
  try {
    const url = new URL(redirect, REDIRECT_BASE);
    const path = url.pathname + url.search + url.hash;
    // `/.//host` resolves to `//host`: same origin here, another site in a browser.
    return url.origin === REDIRECT_BASE && !path.startsWith("//") ? path : null;
  } catch {
    return null;
  }
}

/** Six digits, leading zeros kept — `randomInt` is uniform over the range. */
export function mintLoginCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * SPEND THE ACCOUNT'S LIVE CODE OF `scope`, if `code` is it: the one check
 * behind every code (login, email change, account deletion), with limits 1
 * and 2 from the header. Answers the spent row, or null for no live code, a
 * capped account or a wrong code — and a wrong code is COUNTED, so the caller
 * must let the transaction commit on null: return, never throw.
 */
export async function spendAccountCode(
  ctx: DataContext,
  userId: number,
  scope: EmailTokenScope,
  code: string,
): Promise<{ id: number; email: string } | null> {
  // Locked FIRST, so concurrent guesses queue on the row and each reads the
  // count the previous one left — see `lockLiveLoginCode`.
  const live = await authRepo.lockLiveLoginCode(ctx, userId, scope);
  if (!live?.codeHash) return null;
  const since = new Date(Date.now() - CODE_WINDOW_MS);
  if ((await authRepo.wrongLoginCodesSince(ctx, userId, since, scope)) >= CODE_WRONG_PER_DAY) {
    return null;
  }
  // Spaces dropped: the mail sets the code with letter spacing, and a copy
  // can carry them.
  if (!loginCodeMatches(code.replace(/\s+/g, ""), live.codeHash)) {
    await authRepo.recordWrongLoginCode(ctx, live.id, CODE_TRIES);
    return null;
  }
  await authRepo.confirmEmailToken(ctx, live.id);
  return live;
}

/**
 * A refused code to a signed-in member, as a field failure: `422`, not the
 * 401 a login code gets, because a 401 would sign the caller out.
 */
export function wrongAccountCode(field: string): Problem {
  const message = t(authMessages).emailChangeCodeInvalid;
  return new Problem("validationFailed", {
    message,
    fields: [{ path: field, code: "validationFailed", message }],
  });
}

export async function loginCodesRoutes(app: FastifyInstance): Promise<void> {
  /* ask for a code */

  defineRoute(app, {
    method: "POST",
    url: "/login-codes",
    unverified: "allowed",
    // A pending session (OSO-2223) may sign in again, as nobody.
    twoStepPending: "anonymous",
    visibility: PUBLIC,
    status: 202,
    summary: "Send en login-kode på mail.",
    description:
      "ALWAYS 202, WHATEVER HAPPENS — the same rule as `POST /password-resets`, " +
      "for the same reason. An active account gets one mail with a 6-digit " +
      "code, good for 15 minutes; asking again expires the previous one. Rate " +
      "limited per origin AND per address (D19). `redirect` and `client` are " +
      "accepted and ignored: they shaped the mail's link, which the mail no " +
      "longer carries (2026-12-01), and an installed app still sends `client`.",
    schema: { body: LoginCodeRequestBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      const { email } = request.body;
      chargeAuthAttempt(request, "loginCode", email);

      // Composed and queued in the transaction that stores the token, and a
      // failure only a known address can reach is still 202 — see
      // `POST /password-resets`.
      let known = false;
      await request.data((ctx) => mailedInTx(ctx, request.log, async () => {
        const candidate = await usersRepo.findLoginCandidate(ctx, email);
        // A suspended account could not redeem the code (createSession
        // refuses it), so it is not sent one. Still 202, like any address.
        if (!candidate || !candidate.active || usersRepo.isSuspended(candidate)) return null;
        known = true;

        // The mail on top of the inbox is the one that works.
        await authRepo.expireEmailTokens(ctx, candidate.id, "login");

        const code = mintLoginCode();
        await authRepo.createEmailToken(ctx, {
          userId: candidate.id,
          email: candidate.email,
          // NOT NULL UNIQUE, and this code has no link: minted, never sent.
          tokenHash: hashToken(mintEmailToken()),
          codeHash: hashLoginCode(code),
          scope: "login",
          expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
        });

        return withLocale(candidate.locale, () => buildLoginCodeEmail({ to: candidate.email, code }));
      })).catch((err: unknown) => {
        if (!known) throw err;
        request.log.error({ err }, "login code: the request could not be stored or queued");
        reportError(err, { requestId: request.id, where: "POST /login-codes" });
      });
      return ok(null);
    },
  });

  /* redeem the code */

  defineRoute(app, {
    method: "POST",
    url: "/login-codes/redeem",
    unverified: "allowed",
    twoStepPending: "anonymous",
    visibility: PUBLIC,
    summary: "Log ind med koden fra mailen.",
    description:
      "Answers a signed-in session, exactly as `POST /sessions` does: the " +
      "`_t` cookie for the web and the `token` in the body for the app. Other " +
      "sessions are left alone. EVERY refusal — unknown address, no live " +
      "code, wrong code, too many wrong codes today — is the same 401 " +
      "`invalidCredentials`. Five wrong guesses spend a code; ten in 24 " +
      "hours refuse codes for the account until the window rolls.",
    schema: { body: LoginCodeRedeemBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      const { email, code } = request.body;
      const attempt = chargeAuthAttempt(request, "loginCodeRedeem", email);

      const minted = await request.data(async (ctx) => {
        const candidate = await usersRepo.findLoginCandidate(ctx, email);
        if (!candidate || !candidate.active) return null;

        // RETURNED, NOT THROWN: a wrong code's count has to commit, and a
        // throw would roll it back along with everything else.
        if (!(await spendAccountCode(ctx, candidate.id, "login", code))) return null;

        await usersRepo.touchLastSeen(ctx, candidate.id);
        // Throws — and rolls back the spend — for an account that may not
        // hold a session (suspended, deleted), as a password sign-in does.
        return { started: await startSession(ctx, reply, request, candidate.id), user: candidate };
      });

      if (!minted) {
        throw new Problem("invalidCredentials", {
          message: t(authMessages).loginCodeInvalid,
        });
      }
      attempt.succeeded();
      return ok(await authenticatedSession(request, minted.started, minted.user));
    },
  });

  /*
   * THE RETIRED LOGIN LINK (OSO-1056, gone 2026-12-01). The mail carries only
   * the code now, so no link token is ever minted. The route stays, always
   * `410`, for apps installed before then: they still claim `/adgang` links
   * and redeem them here, and a 410 is what makes them say "the link has
   * expired or been used" rather than "something went wrong". No token is
   * looked up, so it tells nobody anything. Delete it once those apps are gone.
   */
  defineRoute(app, {
    method: "POST",
    url: "/login-links/redeem",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Udgået: login-links findes ikke længere.",
    description:
      "Login mails carry only the code since 2026-12-01. Always `410`, for " +
      "apps installed before then that still redeem a mail's link here.",
    schema: { body: LoginLinkRedeemBodySchema },
    response: { data: LoginLinkSessionSchema },
    handler: async () => {
      throw new Problem("gone", { message: t(authMessages).loginLinkInvalid });
    },
  });

  /*
   * CHANGE MY ADDRESS (OSO-902). The same code on the same table, scope
   * 'email_change', with the same three limits: it is still six digits.
   *
   * WHETHER THE NEW ADDRESS IS TAKEN IS ONLY SAID TO SOMEBODY WHO HOLDS IT.
   * Asking always mails a code to the new address and answers 202; the `409`
   * comes from the confirm, which needs that code. So the answer cannot be
   * used to probe which addresses have accounts — only the address's owner
   * learns it, and they could already ask for a login code there.
   *
   * THE CURRENT OWNER IS ASKED FIRST (OSO-1081). The code to the new address
   * proves only the new address, so signed in plus that code let any session
   * move the account to its own mailbox and then sign in as it from there.
   * The ask now takes the account proof `requireAccountProof` takes: the
   * password, or for an account without one a code from its CURRENT mailbox
   * (`POST /me/account-code`), spent here. Somebody who has lost both the
   * password and the old mailbox goes through an admin.
   * Sessions survive; outstanding login and reset mails to the old address
   * are spent, and the old address is told.
   */

  defineRoute(app, {
    method: "POST",
    url: "/me/email-change",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 202,
    summary: "Send en kode til en ny e-mailadresse.",
    description:
      "Requires proof of the CURRENT owner (OSO-1081): `currentPassword`, or " +
      "for an account with no password `emailCode` from " +
      "`POST /me/account-code`, spent here; a missing or wrong one is a " +
      "field-level `422`. Then mails a 6-digit code to the NEW address, good " +
      "for 15 minutes; asking again expires the previous one. Nothing changes until " +
      "`POST /me/email-change/confirm`. ALWAYS 202 for a valid address, taken " +
      "or not — the taken answer is the confirm's, so only the address's " +
      "holder sees it.",
    schema: { body: EmailChangeRequestBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const { email } = request.body;
      chargeAuthAttempt(request, "emailChange", email.toLowerCase());
      // Worded for this screen: an app from before OSO-1081 sends no proof,
      // and shows this sentence as it is.
      const proof = await requireAccountProof(request, viewer, request.body, {
        password: t(authMessages).emailChangeNeedsPassword,
        code: t(authMessages).emailChangeNeedsCode,
      });

      const code = mintLoginCode();
      const asked = await request.data(async (ctx) => {
        // Returned, not thrown, so a wrong code's count commits.
        if (proof !== null && !(await spendAccountCode(ctx, viewer.id, "account_proof", proof))) {
          return false;
        }
        await authRepo.expireEmailTokens(ctx, viewer.id, "email_change");
        await authRepo.createEmailToken(ctx, {
          userId: viewer.id,
          email,
          // The column is NOT NULL UNIQUE; this change has no link, so the
          // token is minted for the row and never sent anywhere.
          tokenHash: hashToken(mintEmailToken()),
          codeHash: hashLoginCode(code),
          scope: "email_change",
          expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
        });
        await sendEmailInTx(ctx, buildEmailChangeCodeEmail({ to: email, code }), request.log);
        return true;
      });
      if (!asked) throw wrongAccountCode("emailCode");
      return ok(null);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/email-change/confirm",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Skift e-mailadresse med koden fra mailen.",
    description:
      "Answers the updated `Me`. A wrong, expired or spent code — or the " +
      "eleventh wrong code in 24 hours — is a field-level `422` on `code`, not " +
      "a 401, which would sign the caller out. An address another account " +
      "holds is `409 conflict`, naming no account. Sessions survive; the old " +
      "address is told.",
    schema: { body: EmailChangeConfirmBodySchema },
    response: { data: MeSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const attempt = chargeAuthAttempt(request, "emailChangeConfirm", String(viewer.id));

      const done = await request.data(async (ctx) => {
        // Returned, not thrown, so the count commits — see the login redeem.
        const live = await spendAccountCode(ctx, viewer.id, "email_change", request.body.code);
        if (!live) return null;

        // A taken address throws, and the throw rolls the spend back with it.
        if (!(await authRepo.setUserEmail(ctx, viewer.id, live.email))) {
          throw new Problem("conflict", { message: t(authMessages).emailTaken });
        }
        // Mailed to the old address, and that address is no longer the
        // account's: every scope, a `signup` link too (OSO-1616). This
        // change's own code was spent above.
        await authRepo.expireAllEmailTokens(ctx, viewer.id);

        const fresh = await usersRepo.findUserById(ctx, viewer.id);
        if (!fresh) throw new Problem("internalError");
        const me = await buildMe(ctx, rereadAuthUser(viewer, fresh));
        await sendEmailInTx(
          ctx,
          withLocale(fresh.locale, () => buildEmailChangedEmail({ to: viewer.email })),
          request.log,
        );
        return { me };
      });

      if (!done) throw wrongAccountCode("code");
      attempt.succeeded();
      return ok(done.me);
    },
  });

  /*
   * PROOF OF THE OWNER FOR AN ACCOUNT THAT HAS NO PASSWORD (OSO-1081). An
   * event sign-up makes an active account with no password, so the acts a
   * stolen cookie must not take (choosing a first password, `DELETE /me`,
   * `POST /me/email-change`) cannot ask for one. They ask for this instead: a
   * code mailed to the account's CURRENT address, on the same table with the
   * same three limits, scope 'account_proof', and spent by the one act it
   * confirms. The mailbox is the credential such an account signs in with, so
   * it is the proof a stolen cookie does not carry.
   */

  defineRoute(app, {
    method: "POST",
    url: "/me/account-code",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 202,
    summary: "Send en kode til min egen e-mail, der bekræfter, at det er mig.",
    description:
      "For an account with NO password (`Me.hasPassword` false): mails a " +
      "6-digit code to the account's own address, good for 15 minutes. It is " +
      "`emailCode` for ONE of `POST /me/password`, `DELETE /me` and " +
      "`POST /me/email-change`, and that act spends it; asking again expires " +
      "the previous one. An account with a password is `409 conflict`: it " +
      "confirms with the password.",
    response: { data: z.null() },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      chargeAuthAttempt(request, "accountCode", String(viewer.id));

      const code = mintLoginCode();
      const minted = await request.data(async (ctx) => {
        if (await authRepo.hasPassword(ctx, viewer.id)) return false;
        await authRepo.expireEmailTokens(ctx, viewer.id, "account_proof");
        await authRepo.createEmailToken(ctx, {
          userId: viewer.id,
          email: viewer.email,
          // NOT NULL UNIQUE, and this code has no link: minted, never sent.
          tokenHash: hashToken(mintEmailToken()),
          codeHash: hashLoginCode(code),
          scope: "account_proof",
          expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
        });
        await sendEmailInTx(
          ctx,
          withLocale(viewer.locale, () => buildAccountCodeEmail({ to: viewer.email, code })),
          request.log,
        );
        return true;
      });
      if (!minted) throw new Problem("conflict", { message: t(authMessages).confirmWithPassword });
      return ok(null);
    },
  });
}
