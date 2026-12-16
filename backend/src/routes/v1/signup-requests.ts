import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { hashPassword, holdUntilFloor } from "../../auth/password.ts";
import { admitPasswordWork } from "../../auth/password-work.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { startSession } from "../../auth/session.ts";
import { hashLoginCode, hashToken, loginCodeMatches } from "../../auth/tokens.ts";
import { expandInviteToken, mintEmailToken } from "../../modules/auth/tokens.ts";
import { authRepo, personalInvitesRepo, signupRequestsRepo, usersRepo } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import type { SignupRequest } from "../../data/signup-requests.ts";
import { defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { config } from "../../config.ts";
import { t } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import { buildSignupCodeEmail, LOGIN_CODE_TTL_MINUTES, sendEmailInTx } from "../../modules/mail/index.ts";
import { activateOrHoldLinkJoins } from "../../modules/verification/held.ts";
import {
  AuthenticatedSessionSchema,
  SignupCodeBodySchema,
  SignupRequestBodySchema,
  SignupRequestKeySchema,
} from "../../schemas/auth.ts";
import { CODE_TRIES, CODE_WINDOW_MS, CODE_WRONG_PER_DAY, mintLoginCode } from "./login-codes.ts";
import { tellInviterOfActivation } from "./registrations.ts";
import { authenticatedSession } from "./sessions.ts";

/**
 * OPEN SIGN-UP (`/login/opret-konto` without an invitation, 2026-11-27).
 *
 * Fornavn, Efternavn, E-mail and Adgangskode, then a 6-digit code from the
 * mail typed back into the page. The flow is the launch page's
 * (`group-creation-requests.ts`), whose header holds the reasoning:
 *
 *   NO ACCOUNT IS MADE AT THE SUBMIT. A row holds the name, the address and
 *   the password's hash; the answer is the same empty 202, at the same floor,
 *   for every address, and the same mail goes out. Nothing says whether the
 *   address has an account.
 *
 *   THE CODE IS THE PROOF. It makes the account (active, with the form's
 *   password), activates a never-activated one (the open-link and event
 *   sign-ups make those without a password: it gets this one), or signs an
 *   existing active one in — WITHOUT touching its password. A stranger who
 *   fills in somebody else's address therefore gets nothing: the code goes to
 *   that inbox, and its owner's password is never the stranger's.
 *
 *   AND THE KEY PROVES IT IS THE SAME PERSON. The 202 hands the browser a
 *   random key (`request`), and the code is spent only with it. Without it,
 *   somebody who knew you were signing up could send the form again with your
 *   address and THEIR password: the newest mail's code — the one you would
 *   type — would have made your account with their password. With it, their
 *   request is dead in your page and yours is dead in theirs (a request from
 *   another key supersedes every earlier one): "Send igen" takes it back. The
 *   key is random, so the answer still tells nothing about the address.
 *
 *   THE SAME BROWSER KEEPS ITS EARLIER CODES (2026-12-08). People pressed
 *   "Send igen", their mail client threaded the mails, and they typed the
 *   first one's code, which the second had killed. So "Send igen" sends the
 *   key along (`request` in the body): while that key has a live request for
 *   the address, the new request gets the SAME key and only OTHER keys'
 *   requests are superseded, so every code this window was mailed works — at
 *   most the newest three per key. A key that is unknown, spent or superseded
 *   is ignored, and the request is a new one as before. The answer is the
 *   same 202 either way.
 *
 *   THE CODE HAS LOGIN CODES' RULES (OSO-866): hashed at rest, 15 minutes,
 *   five wrong guesses and the key's codes are spent, ten wrong a day per
 *   address and the address takes no more. The five are counted on the
 *   key's NEWEST request, so each "Send igen" starts them again: somebody who
 *   mistyped four times and asked for a new code has five tries at it, not
 *   one. That gives a guesser five more per mail, as a new request always
 *   did; the per-address cap of ten a day is what bounds the total, as
 *   before. With up to three live codes a guess matches one of three, so the
 *   odds per guess rise at most 3x (3 in a million), within the same daily
 *   cap. A match spends all of the key's requests and signs up with the
 *   NEWEST one's name and password: the form as last sent, whichever mail's
 *   code was typed. No account is looked at before the code matches.
 *
 *   A REFUSAL SAYS WHY, FROM THE KEY'S OWN REQUESTS. Still the one 401
 *   `invalidCredentials` (an installed app switches on it), with
 *   `fields: [{ path: "code", code }]`: `signupCodeWrong`,
 *   `signupCodeExpired` or `signupCodeTooManyTries` (the key's five, or the
 *   address's ten a day). None is read from accounts. A key with no request
 *   of its own (a stranger's guess) only ever hears `signupCodeExpired`.
 *
 *   NOT "SOMEBODY ELSE ASKED". A newer request from another key supersedes
 *   this key's, and the answer to that is `signupCodeExpired`, the same as a
 *   code that ran out. A distinct answer could be POLLED: an attacker with a
 *   key of their own, its tries spent, would hear the moment the owner of the
 *   address started signing up. For the same reason a key whose tries are
 *   spent (or an address at its daily cap) answers `signupCodeTooManyTries`
 *   from then on, whatever other keys do, and that answer costs nothing to
 *   ask. What is left to see is one's own LIVE code dying, and each look at
 *   that is a counted wrong guess.
 *
 * `POST /registrations` (an invitation's sign-up) is unchanged: the
 * invitation already proves the address, so it makes the account at once.
 */

/** How long a request is kept for the purge to find: the code lives 15 minutes, the row a day. */
const REQUEST_KEPT_MS = 24 * 60 * 60_000;

/**
 * THE PROOF IS IN: the account, made or activated or found, and a session for
 * it. `null` for an address whose account may not sign in (a deleted one
 * still holds its address): the caller answers that as a wrong code.
 */
async function signUp(
  ctx: DataContext,
  request: FastifyRequest,
  reply: FastifyReply,
  found: SignupRequest,
  personalLink: string | undefined,
) {
  const name = { firstName: found.firstName, lastName: found.lastName };
  let account = await authRepo.findUserByEmail(ctx, found.email);
  let firstActivation = false;
  if (!account) {
    // Begun from a friend's personal link: the new account is theirs to have
    // brought in, as the link's own sign-up records it (OSO-454).
    const via = personalLink
      ? await personalInvitesRepo.findLiveLinkByTokenHash(
          ctx,
          hashToken(expandInviteToken("personal-invite-link", personalLink)),
        )
      : null;
    const created = await authRepo.createUserIfEmailFree(ctx, {
      ...name,
      email: found.email,
      passwordHash: found.passwordHash,
      active: true,
      ...(via ? { invitedById: via.creatorId, inviteLinkId: via.linkId } : {}),
    });
    if (created) {
      await authRepo.ensureProfile(ctx, created.id);
      firstActivation = true;
    }
    account = await authRepo.findUserByEmail(ctx, found.email);
    if (!account) return null;
  } else if (!account.active) {
    // Made without a password by an open-link or event sign-up and never
    // activated: the code proves the inbox, so the form's password is theirs.
    firstActivation = await authRepo.activateUser(ctx, account.id);
    await authRepo.setPassword(ctx, account.id, found.passwordHash);
    await authRepo.ensureProfile(ctx, account.id);
    // What an earlier open-link sign-up of this address left waiting (held while unverified, OSO-1577).
    await activateOrHoldLinkJoins(ctx, account.id, { parents: false });
    if (firstActivation) await authRepo.setUserNameIfUnnamed(ctx, account.id, name);
  }
  // An ACTIVE account is only signed in: its password stays its own.

  const user = await usersRepo.findUserById(ctx, account.id);
  if (!user) return null;
  await usersRepo.touchLastSeen(ctx, user.id);
  // Throws, and rolls all of it back, for an account that may not hold a session.
  return { started: await startSession(ctx, reply, request, user.id), user, firstActivation };
}

/** Why a code was refused: `fields[0].code` of the 401 (see the header), and its sentence in authMessages. */
type Refusal = "signupCodeWrong" | "signupCodeExpired" | "signupCodeTooManyTries";

/** Live codes per key: "Send igen" keeps a window's earlier ones, this many at most. */
export const LIVE_CODES_PER_KEY = 3;

/**
 * SPEND THE KEY'S CODES, if `code` is one of them — `group-creation-requests.ts`'s
 * `spendCode`, over a key's up to three live requests. Answers the NEWEST
 * request (its name and password make the account), or why not; a wrong code
 * is COUNTED, so the caller must let the transaction commit on a refusal:
 * return, never throw.
 *
 * Every refusal but a wrong guess is decided from the key's own rows and the
 * address's daily count, neither of which another key's request changes (see
 * the header: no answer may tell that somebody else asked).
 */
async function spendCode(
  ctx: DataContext,
  email: string,
  code: string,
  request: string,
): Promise<{ found: SignupRequest } | { refused: Refusal }> {
  // Locked FIRST, newest first, so concurrent guesses queue on the rows.
  // Spent and superseded rows too: what this key was told must not change with them.
  const own = await signupRequestsRepo.lockKeyRequests(ctx, email, hashToken(request));
  const newest = own[0];
  if (!newest) return { refused: "signupCodeExpired" };
  const now = Date.now();
  const since = new Date(now - CODE_WINDOW_MS);
  const wrongToday = await signupRequestsRepo.wrongCodesSince(ctx, email, since);
  if (wrongToday >= CODE_WRONG_PER_DAY) return { refused: "signupCodeTooManyTries" };
  // The key's five, counted on its newest request: "Send igen" starts them again.
  if (newest.failedAttempts >= CODE_TRIES) return { refused: "signupCodeTooManyTries" };
  const usable = own.filter(
    (r) => !r.confirmedAt && r.codeHash && r.codeExpiresAt && r.codeExpiresAt.getTime() > now,
  );
  // Run out, spent, or superseded by another key: one answer for all three.
  if (usable.length === 0 || usable[0]!.id !== newest.id) return { refused: "signupCodeExpired" };
  // Spaces dropped: the mail sets the code with letter spacing.
  const typed = code.replace(/\s+/g, "");
  if (!usable.some((r) => loginCodeMatches(typed, r.codeHash!))) {
    await signupRequestsRepo.recordWrongCode(ctx, newest.id);
    if (newest.failedAttempts + 1 >= CODE_TRIES) {
      // Spent: none of the key's codes works any more.
      await signupRequestsRepo.voidCodes(ctx, usable.map((r) => r.id));
      return { refused: "signupCodeTooManyTries" };
    }
    return { refused: wrongToday + 1 >= CODE_WRONG_PER_DAY ? "signupCodeTooManyTries" : "signupCodeWrong" };
  }
  const spent = await signupRequestsRepo.spendRequestsById(ctx, usable.map((r) => r.id));
  // The newest of them: the form as last sent.
  const found = spent.sort((a, b) => b.id - a.id)[0];
  return found ? { found } : { refused: "signupCodeExpired" };
}

export async function signupRequestRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/signup-requests",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 202,
    summary: "Opret en konto uden invitation: send koden.",
    description:
      "Open sign-up (2026-11-27). Stores the name, the address and the " +
      "password's hash, and mails the address a 6-digit code for " +
      "`POST /signup-requests/redeem-code`. NO ACCOUNT IS CREATED HERE, and " +
      "the answer is 202 for EVERY address, at the same floor, with the same " +
      "mail: nothing says whether the address has an account. `data.request` " +
      "is a random key for this browser: the code is spent only with it. " +
      "Sending the form again stops the address's earlier codes — unless the " +
      "body's `request` is the key of a live request for the address (\"Send " +
      "igen\" from the same browser): then the answer is that same key, and " +
      "its earlier codes keep working, the newest three at most. Rate limited " +
      "per origin (60 an hour) and per address (5 an hour).",
    schema: { body: SignupRequestBodySchema },
    response: { data: SignupRequestKeySchema },
    handler: async (request) => {
      const { email, firstName, lastName, password, request: earlier } = request.body;
      // The operators' brake (THETA_OPEN_SIGNUP=0): the same refusal for every address.
      if (!config().THETA_OPEN_SIGNUP) throw new Problem("forbidden", { message: t(authMessages).signupsDisabled });
      // OSO-1616: refused before anything is charged or looked up.
      const work = admitPasswordWork(request);
      chargeAuthAttempt(request, "signupRequest", email);

      // The floor: every outcome, a failure included.
      const startedAt = process.hrtime.bigint();
      let key = "";
      try {
        // Hashed before the transaction, which it would otherwise hold open (OSO-1616).
        const passwordHash = await hashPassword(password, work);
        const code = mintLoginCode();
        key = await request.data(async (ctx) => {
          // One request per address at a time: two forms sent at once must not both
          // find the key live, or both miss it, and leave two keys standing.
          await signupRequestsRepo.lockAddress(ctx, email);
          // "Send igen" from the same browser: its key, and its earlier codes, stay (see the header).
          const kept =
            earlier !== undefined && (await signupRequestsRepo.hasLiveRequest(ctx, email, hashToken(earlier)))
              ? earlier
              : null;
          const sentKey = kept ?? mintEmailToken();
          const keyHash = hashToken(sentKey);
          await signupRequestsRepo.supersedeRequests(ctx, email, kept ? keyHash : undefined);
          await signupRequestsRepo.createRequest(ctx, {
            firstName,
            lastName,
            email,
            passwordHash,
            requestTokenHash: keyHash,
            codeHash: hashLoginCode(code),
            codeExpiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
            expiresAt: new Date(Date.now() + REQUEST_KEPT_MS),
          });
          if (kept) await signupRequestsRepo.supersedeBeyondNewest(ctx, email, keyHash, LIVE_CODES_PER_KEY);
          // With the request it confirms: both or neither.
          await sendEmailInTx(ctx, buildSignupCodeEmail({ to: email, code }), request.log);
          return sentKey;
        });
      } finally {
        await holdUntilFloor(startedAt, work);
      }
      return ok({ request: key });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/signup-requests/redeem-code",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Opret kontoen med koden fra mailen, og log ind.",
    description:
      "The open sign-up's code, typed back with the address it was sent to " +
      "and the `request` key the form's 202 gave this browser, checked " +
      "against that key's live requests (up to three: \"Send igen\" keeps the " +
      "earlier codes). A match spends all of them and uses the NEWEST one's " +
      "name and password. A new address gets " +
      "an ACTIVE account with them; a never-activated " +
      "one is activated and takes the password; an existing active one is " +
      "signed in and its password is left alone. Answers the session. EVERY " +
      "refusal is the same 401 `invalidCredentials`, with " +
      "`fields: [{path: \"code\", code}]` saying why: `signupCodeWrong`, " +
      "`signupCodeExpired` (run out, spent, superseded by another key's " +
      "request, or no request for the key) or `signupCodeTooManyTries`. Five " +
      "wrong guesses on the key's newest request spend all its codes (each " +
      "send starts the five again); ten in 24 hours refuse codes for the " +
      "address until the window rolls. The reasons come from the key's own " +
      "requests and the address's daily count: no account is looked at " +
      "before the code matches. " +
      "`personalLink`, the token of a personal invitation link the sign-up began " +
      "from, makes its creator the NEW account's inviter (and tells them); a dead " +
      "link is ignored.",
    schema: { body: SignupCodeBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      const { email, code, request: key } = request.body;
      const attempt = chargeAuthAttempt(request, "signupConfirm", email);

      const outcome = await request.data(async (ctx) => {
        // RETURNED, NOT THROWN: a wrong code's count has to commit.
        const spent = await spendCode(ctx, email, code, key);
        if ("refused" in spent) return spent;
        // An account that may not sign in reads as a spent code.
        return (await signUp(ctx, request, reply, spent.found, request.body.personalLink)) ?? { refused: "signupCodeExpired" as const };
      });

      if ("refused" in outcome) {
        const m = t(authMessages);
        // The top message is the one it always was ("forkert eller udløbet"): older clients show it.
        throw new Problem("invalidCredentials", {
          message: m.emailChangeCodeInvalid,
          fields: [{ path: "code", code: outcome.refused, message: m[outcome.refused] }],
        });
      }
      const minted = outcome;
      attempt.succeeded();

      const session = await authenticatedSession(request, minted.started, minted.user);
      if (minted.firstActivation) {
        await tellInviterOfActivation(request, minted.user.id);
        // OSO-1353: invitations sent to this address before it had an account.
        await request.data((ctx) => authRepo.claimEmailInvites(ctx, minted.user.id));
      }
      return ok(session);
    },
  });
}
