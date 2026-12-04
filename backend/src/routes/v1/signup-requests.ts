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
 *   request is dead in your page and yours is dead in theirs (only the newest
 *   is live): "Send igen" takes it back. The key is random, so the answer
 *   still tells nothing about the address.
 *
 *   THE CODE HAS LOGIN CODES' RULES (OSO-866): hashed at rest, 15 minutes,
 *   only the address's newest request takes one, five wrong guesses spend it,
 *   ten wrong a day per address and the address takes no more, and every
 *   refusal is the same 401. No account is looked at before the code matches.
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

/**
 * SPEND THE ADDRESS'S CODE, if `code` is it — `group-creation-requests.ts`'s
 * `spendCode`. Answers the spent request, or null for no live code, a capped
 * address or a wrong code; a wrong code is COUNTED, so the caller must let the
 * transaction commit on null: return, never throw.
 */
async function spendCode(ctx: DataContext, email: string, code: string, request: string): Promise<SignupRequest | null> {
  // Locked FIRST, so concurrent guesses queue on the row.
  const live = await signupRequestsRepo.lockRequest(ctx, email, hashToken(request));
  if (!live?.codeHash || !live.codeExpiresAt || live.codeExpiresAt.getTime() <= Date.now()) return null;
  const since = new Date(Date.now() - CODE_WINDOW_MS);
  if ((await signupRequestsRepo.wrongCodesSince(ctx, email, since)) >= CODE_WRONG_PER_DAY) return null;
  // Spaces dropped: the mail sets the code with letter spacing.
  if (!loginCodeMatches(code.replace(/\s+/g, ""), live.codeHash)) {
    await signupRequestsRepo.recordWrongCode(ctx, live.id, CODE_TRIES);
    return null;
  }
  return signupRequestsRepo.spendRequestById(ctx, live.id);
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
      "Sending it again makes the address's earlier codes stop " +
      "working. Rate limited per origin (60 an hour) and per address (5 an hour).",
    schema: { body: SignupRequestBodySchema },
    response: { data: SignupRequestKeySchema },
    handler: async (request) => {
      const { email, firstName, lastName, password } = request.body;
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
        key = mintEmailToken();
        await request.data(async (ctx) => {
          await signupRequestsRepo.supersedeRequests(ctx, email);
          await signupRequestsRepo.createRequest(ctx, {
            firstName,
            lastName,
            email,
            passwordHash,
            requestTokenHash: hashToken(key),
            codeHash: hashLoginCode(code),
            codeExpiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
            expiresAt: new Date(Date.now() + REQUEST_KEPT_MS),
          });
          // With the request it confirms: both or neither.
          await sendEmailInTx(ctx, buildSignupCodeEmail({ to: email, code }), request.log);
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
      "against that request, which must be the address's newest. A new address gets " +
      "an ACTIVE account with the form's name and password; a never-activated " +
      "one is activated and takes the password; an existing active one is " +
      "signed in and its password is left alone. Answers the session. EVERY " +
      "refusal is the same 401 `invalidCredentials`: no request, an expired " +
      "or spent code, a wrong code, too many wrong codes today. Five wrong " +
      "guesses spend a code; ten in 24 hours refuse codes for the address " +
      "until the window rolls. No account is looked at before the code matches. " +
      "`personalLink`, the token of a personal invitation link the sign-up began " +
      "from, makes its creator the NEW account's inviter (and tells them); a dead " +
      "link is ignored.",
    schema: { body: SignupCodeBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      const { email, code, request: key } = request.body;
      const attempt = chargeAuthAttempt(request, "signupConfirm", email);

      const minted = await request.data(async (ctx) => {
        // RETURNED, NOT THROWN: a wrong code's count has to commit.
        const found = await spendCode(ctx, email, code, key);
        return found && signUp(ctx, request, reply, found, request.body.personalLink);
      });

      // The code invalid text the e-mail change uses: "forkert eller udløbet. Bed om en ny kode."
      if (!minted) throw new Problem("invalidCredentials", { message: t(authMessages).emailChangeCodeInvalid });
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
