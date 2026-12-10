import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashPassword } from "../../auth/password.ts";
import { admitPasswordWork } from "../../auth/password-work.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { bodyToken, startSession } from "../../auth/session.ts";
import { hashToken } from "../../auth/tokens.ts";
import { expandInviteToken } from "../../modules/auth/tokens.ts";
import { ANONYMOUS, authRepo, bannedIdentitiesRepo, cooldownsRepo, identityVerificationRepo, verifiedNamesRepo, personalInvitesRepo, sessionsRepo, usersRepo, withData, type DataContext } from "../../data/index.ts";
import { activateOrHoldLinkJoins } from "../../modules/verification/held.ts";
import {
  completeHeld,
  completeHeldConversationJoins,
  type CompletedHeld,
} from "./verification-completion.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { notifyInviteeJoined } from "../../modules/notifications/producers.ts";
import { AUTHENTICATED, defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { requireMitidConfig } from "../../modules/auth/env.ts";
import { fetchJwks, verifyIdToken } from "../../modules/auth/jwt.ts";
import {
  appAuthorizeUrl,
  appSwitchPlatform,
  checkAppState,
  deriveAppSecret,
  exchangeAppCode,
  MITID_RESUME_PATH,
  newAppState,
} from "../../modules/auth/mitid-app-flow.ts";
import { buildGroupLinkActivationEmail, buildMitidMovedEmail, mailedInTx, sendEmail, type ComposedEmail } from "../../modules/mail/index.ts";
import { maskEmail, openTakeover, sealTakeover } from "../../modules/auth/mitid-takeover.ts";
import { openVerifiedName, sealVerifiedName } from "../../modules/auth/verified-name-token.ts";
import { isAdultByBirthdate } from "../../modules/auth/age.ts";
import { appUrl } from "../../modules/mail/templates.ts";
import { userSummary } from "../../modules/users/serialize.ts";
import {
  ActivationBodySchema,
  ActivationLinkBodySchema,
  ActivationResendBodySchema,
  ActivationStatusSchema,
  AuthenticatedSessionSchema,
  IdentityVerificationBodySchema,
  VerifyIdentityBodySchema,
  VerifyIdentityAppFlowCompleteBodySchema,
  IdentityVerificationSchema,
  LoginLinkRedeemBodySchema,
  MitidAppFlowCompleteBodySchema,
  MitidTakeoverBodySchema,
  MitidAppFlowSchema,
  RegistrationBodySchema,
  RegistrationSchema,
} from "../../schemas/auth.ts";
import { NameUndoneSchema, VerifiedNameOfferSchema, VerifiedNamePickBodySchema, VerifiedNameSchema } from "../../schemas/verified-names.ts";
import { mailNameUndo } from "../../modules/users/name-undo.ts";
import { reportError } from "../../sentry.ts";
import { resendActivation } from "./invite-links.ts";
import { landingPath } from "./login-codes.ts";
import { authenticatedSession } from "./sessions.ts";
import { announceAfterSignup, joinParentChain } from "../../modules/groups/parent-chain.ts";
import { currentLocale, formatWhen, t, withLocale } from "../../lib/i18n.ts";
import userMessages from "../../messages/users.ts";
import authMessages from "../../messages/auth.ts";
import { isValidPick, legalNameWords, normaliseLegalName } from "../../modules/users/legal-name.ts";

type MitidConfig = ReturnType<typeof requireMitidConfig>;

/**
 * THE MITID BINDING HAS COMMITTED (OSO-1577): the request for a meeting is
 * moot, and what was kept while the person was unverified (joins, a
 * launch-page group) is run now, as them. Neither can fail the verification.
 */
async function afterVerified(request: FastifyRequest, userId: number): Promise<CompletedHeld> {
  try {
    await request.data((ctx) => identityVerificationRepo.closeOpenRequest(ctx, userId, "verified", null));
  } catch (err) {
    request.log.error({ err }, "could not close the verification request");
  }
  return completeHeld(userId, request.log);
}

/**
 * THE INVITER HEARS ABOUT IT AT ACTIVATION, AND NOT AT THE SIGNUP FORM
 * (OSO-454): activation is the first moment the address is proven. Call it
 * AFTER the activation committed and under the newcomer's own session —
 * `notifications_insert` needs a viewer, and the activating transaction had
 * none — so a notification that fails cannot cost anybody their account. It is
 * logged, not thrown: the person is signed in either way. Only for the call
 * that flipped the account (`activateUser` answering true), so a second
 * activation link does not tell the inviter twice. Also an event sign-up's
 * activation (OSO-785, `event-signups.ts`).
 */
export async function tellInviterOfActivation(request: FastifyRequest, userId: number): Promise<void> {
  try {
    await request.data(async (ctx) => {
      const invitation = await personalInvitesRepo.invitationOf(ctx, userId);
      // Skip only an explicit false: null (no personal link) and true both still tell.
      if (
        invitation?.invitedById != null &&
        (await personalInvitesRepo.ownInviteLinkNotifies(ctx, userId)) !== false
      ) {
        await notifyInviteeJoined(ctx, { inviterId: invitation.invitedById, newcomerId: userId });
      }
    });
  } catch (err) {
    request.log.warn({ err }, "invitee_joined notification failed");
  }
}

/**
 * REGISTRATION, ACTIVATION AND IDENTITY — spec §2.1 #7, #8, #11
 *
 * The operations that create or bind an ACCOUNT, as opposed to the sessions
 * and credentials in `sessions.ts`. `POST /me/identity-verification` and its
 * DELETE are here rather than there because MitID binds a real-world identity
 * to the account — it is the same question signup answers, asked again with
 * the state's answer attached — while `/me/password` is about a credential.
 *
 * THIS ROUTE IS THE INVITATION'S SIGN-UP. Since 2026-11-27 anybody can also
 * sign up without one, through `POST /signup-requests` (signup-requests.ts:
 * a code from the mail, then the account). What follows is about this route.
 *
 * Registration is invite-only, and that is the observed production state. Not a
 * decision made here (quirk A2). `SiteSetting.allow_new_registrations` reads
 * FALSE on the live instance and `signup_controller.rb:56` refuses signup
 * without an invite whenever it is; the frontend renders "Kun via invitation"
 * when there is no `?invite=` token and never submits the form.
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
 * Signup must not reveal whether an address is already registered. This is the
 * whole shape of the handler, so it is written out once here.
 *
 * TO AN ANONYMOUS CALLER WITH NO INVITATION — which is every caller who is not
 * the addressee of a live invitation — the answer is ONE refusal, with one
 * code, one sentence and one cost, for all of:
 *
 *     no `inviteToken`  ·  an unknown token  ·  a spent token
 *     a token issued for a DIFFERENT address  ·  an address that exists
 *     an address that does not exist
 *
 * The single lever that makes the COST equal is that the password is hashed
 * BEFORE any of those branches is evaluated. argon2id is ~100 ms and every
 * other step here is under a millisecond, so a handler that refused early
 * would answer "registration is closed" two orders of magnitude faster than it
 * answers a real signup — and, worse, faster for a bad token than for a good
 * token against a taken address. Hashing first flattens all of it.
 *
 * THE ONE PLACE THAT STILL DISTINGUISHES, and why it is not an oracle: a
 * caller holding a LIVE, UNSPENT invitation issued to EXACTLY the address they
 * are registering, for an address that already has an account, gets a `409`
 * saying so. Reaching that branch requires possessing a token minted for that
 * address — which means either receiving the invitation email at it, or being
 * the group admin who sent it. The alternative — folding it into the generic
 * refusal — tells a person who genuinely already has an account that
 * "registration is closed", which is the sentence that generates the support
 * ticket.
 *
 * AND IT IS NARROWED TO INVITATIONS THAT NAME NO ACCOUNT — OSO-441. The
 * argument above used to end "…so the 409 discloses nothing new to the admin,
 * who typed the address". That stopped being true when
 * `POST /groups/{ref}/invites` grew a `userId` arm: an admin can now invite
 * somebody they picked out of a NAME search, without ever learning their
 * address — `Invite.email` and `PublicInvite.email` are `null` for exactly
 * that row — and then mint the invitation's link for themselves. `403` for a
 * wrong guess against `409` for a right one would hand that address straight
 * back. So `invite.userId != null` takes the generic refusal instead, which
 * costs no honest caller anything: an invitation that names an account is
 * redeemed at `/invitationer/{token}`, never at the signup form.
 */

/** Emailed tokens live for 48 hours — `SiteSetting.email_token_valid_hours`. */
/** The one refusal every closed-registration path answers with. */
function refuseSignup(): Problem {
  return new Problem("forbidden", { message: t(authMessages).signupsDisabled });
}

export async function registrationRoutes(app: FastifyInstance): Promise<void> {
  /* #7 signup */

  defineRoute(app, {
    method: "POST",
    url: "/registrations",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 201,
    summary: "Opret en konto med en invitation.",
    description:
      "Invite-only, which is the observed production state (quirk A2). Every " +
      "refusal — no token, unknown token, spent token, a token for another " +
      "address — is the SAME 403 with the same sentence, and the password is " +
      "hashed before any of them is evaluated so they take the same time. " +
      "The account is created ACTIVE and signed in immediately: the only way " +
      "to reach this endpoint is with an invitation an admin sent to that " +
      "exact address, so the address is already proven and a confirmation " +
      "email would confirm nothing. THE INVITE IS APPLIED IN THE SAME " +
      "TRANSACTION as the account (quirk A4: the plugin wrapped it in " +
      "`rescue StandardError` and logged a warning, so a failure produced an " +
      "account that had accepted an invitation into a group it was not a " +
      "member of, and told the user everything went fine).",
    schema: { body: RegistrationBodySchema },
    response: { data: RegistrationSchema },
    handler: async (request, reply) => {
      const body = request.body;
      const email = body.email.trim();
      const firstName = body.firstName.trim();
      const lastName = body.lastName.trim();
      // For the summary in the response only — the row's `name` is GENERATED
      // from the two halves and will render exactly this.
      const name = `${firstName} ${lastName}`;

      // OSO-1616: refused before anything is charged or looked up.
      const work = admitPasswordWork(request);
      chargeAuthAttempt(request, "registration", email);

      /**
       * HASHED FIRST, UNCONDITIONALLY — including on the path that is about to
       * refuse. See the file header: this is the single lever that makes every
       * refusal cost the same as a success, and moving it below the branches
       * restores a timing oracle on whether an address is registered.
       */
      const hash = await hashPassword(body.password, work);

      const created = await request.data(async (ctx) => {
        if (!body.inviteToken) throw refuseSignup();

        const invite = await authRepo.findPendingInviteByTokenHash(
          ctx,
          hashToken(expandInviteToken("invite-token", body.inviteToken)),
        );
        /**
         * A token for somebody else's address is not an invitation for THIS
         * signup, and neither is a spent one. Both are the generic refusal:
         * distinguishing them would let a token holder test addresses.
         */
        if (!invite || invite.email.trim().toLowerCase() !== email.toLowerCase()) {
          throw refuseSignup();
        }

        if (await authRepo.findUserByEmail(ctx, email)) {
          /**
           * AND ONLY FOR AN INVITATION THAT NAMES NO ACCOUNT — OSO-441.
           *
           * See the file header for why this ONE branch is allowed to be
           * specific, and to whom it can possibly be visible. That argument
           * rests on the token's holder being either the addressee or the
           * admin WHO TYPED THE ADDRESS, and `POST /groups/{ref}/invites`
           * with a `userId` broke the second half of it: an admin can mint an
           * invitation for somebody they only picked out of a NAME search and
           * then mint its link, so `403 vs 409` would let them CONFIRM a
           * guessed address — the exact disclosure `Invite.email` and
           * `PublicInvite.email` are redacted to prevent.
           *
           * An invitation carrying a `user_id` is never legitimately redeemed
           * HERE anyway: that account already exists and its holder is sent to
           * `/invitationer/{token}` to accept, not to the signup form. So the
           * specific answer is kept exactly where it still buys what the
           * header claims — an address invitation whose addressee has since
           * signed up elsewhere — and folded into the generic refusal
           * everywhere else.
           */
          if (invite.userId != null) throw refuseSignup();
          throw new Problem("conflict", {
            message: t(authMessages).emailTaken,
          });
        }

        const user = await authRepo.createUser(ctx, {
          firstName,
          lastName,
          email,
          passwordHash: hash,
          active: true,
        });
        await authRepo.ensureProfile(ctx, user.id);

        /**
         * OSO-1577: with verification mandatory, a brand-new account is not
         * verified, so the invitation is not taken up here. It is KEPT (the
         * account is made and signed in all the same) and accepted, parents
         * and all, once the person is verified: `acceptInvite`, run by
         * `verification-completion.ts`.
         */
        const held = await isHeldBack(ctx, user.id);
        if (held) {
          await identityVerificationRepo.holdJoin(ctx, {
            userId: user.id,
            groupId: invite.groupId,
            kind: "invite",
            tokenHash: hashToken(expandInviteToken("invite-token", body.inviteToken)),
          });
        }
        // OSO-1495 (D9 revised): the parents a members-only sub-group requires
        // first, root first. Announced after commit: this transaction has no
        // viewer to notify under.
        const alsoJoined = held
          ? []
          : await joinParentChain(ctx, {
              groupId: invite.groupId,
              userId: user.id,
              invitedById: invite.invitedById,
              announce: false,
            });
        if (!held) {
          await authRepo.createMembership(ctx, {
            userId: user.id,
            groupId: invite.groupId,
            status: "active",
            role: "member",
            joinedAt: new Date(),
          });
          await authRepo.setInviteAccepted(ctx, invite.id, user.id);
        }

        const started = await startSession(ctx, reply, request, user.id);
        return {
          // A brand-new signup: never a bot (bots have no signup flow), no confirmed name yet.
          user: userSummary({ id: user.id, name, avatarUploadId: null, isBot: false, nameVerified: false }),
          session: {
            sessionId: started.sessionId,
            ...bodyToken(request, started),
            expiresAt: started.expiresAt.toISOString(),
          },
          /**
           * Always false today — an invited address is proven, so the account
           * is created active. The field is in the contract so that turning
           * activation on later is a policy change in this handler rather than
           * a breaking change to the response type.
           */
          requiresActivation: false,
          parentJoins: alsoJoined.map((p) => ({ parentGroupId: p.id, subGroupId: invite.groupId, userId: user.id })),
        };
      });

      await announceAfterSignup(request.log, created.parentJoins);
      const { parentJoins: _announced, ...signedUp } = created;
      void reply.header("Location", `/api/v1/users/${created.user.id}`);
      return ok(signedUp);
    },
  });

  /* #8 activation */

  defineRoute(app, {
    method: "POST",
    url: "/registrations/activate",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Aktivér en konto med et aktiveringslink.",
    description:
      "Confirms a `signup`-scoped email token, activates the account and " +
      "signs it in — the activation page redirects straight to the feed and " +
      "would land on a login wall otherwise. The token is in the BODY, not " +
      "the path (§2.1). An unknown, spent or expired token is the same " +
      "`410`. The token is minted by the open-link signup (OSO-409) and by " +
      "its resend; an invited account is created active and gets none. " +
      "`password` is REQUIRED for an account " +
      "that has none — the open-link signup (OSO-409) creates one that way on " +
      "purpose — and IGNORED for one that does; the check happens BEFORE the " +
      "token is spent, so a refusal does not burn the link.",
    schema: { body: ActivationBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      const body = request.body;
      const { token } = body;
      chargeAuthAttempt(request, "activation", token);
      const tokenHash = hashToken(token);

      /**
       * HASHED BEFORE THE WRITE TRANSACTION, NOT INSIDE IT (OSO-1616): argon2id
       * is slow on purpose, and inside it held a connection and the token's
       * row lock for as long as it ran. Only when it will be used: a read
       * first, of the same two facts the write decides on. The write looks
       * both up again, because the token can be spent and the account can get
       * a password while this hashes.
       *
       * No place is reserved at the door: most activations hash nothing, and
       * whether this one does is no secret from whoever holds its link. The
       * hash is bounded by the limiter itself, and a refusal there is before
       * the token is spent.
       */
      let firstPasswordHash: string | null = null;
      if (body.password !== undefined) {
        const needed = await request.data(async (ctx) => {
          const found = await authRepo.findSpendableEmailToken(ctx, tokenHash, "signup");
          return found != null && found.eventId == null && !(await authRepo.hasPassword(ctx, found.userId));
        });
        if (needed) firstPasswordHash = await hashPassword(body.password);
      }

      const minted = await request.data(async (ctx) => {
        const found = await authRepo.findSpendableEmailToken(
          ctx,
          tokenHash,
          "signup",
        );
        // An event sign-up's token (OSO-785) is `POST /event-signups/redeem`'s:
        // spent here, the sign-up it carries would be lost.
        if (!found || found.eventId != null) return null;

        /**
         * THE ACCOUNT WITH NO CREDENTIAL YET — an open-link signup (OSO-409),
         * whose public form deliberately takes no password because the person
         * filling it in is not the person the address belongs to. Whoever
         * opened THIS mail is, so this is where the password is set.
         *
         * CHECKED BEFORE THE TOKEN IS SPENT. `confirmEmailToken` is
         * single-use, so refusing after it would burn the one link the person
         * has and strand the account for good — which is the failure this
         * whole branch exists to prevent.
         */
        const needsPassword = !(await authRepo.hasPassword(ctx, found.userId));
        if (needsPassword && body.password === undefined) {
          throw new Problem("validationFailed", {
            message: t(authMessages).choosePasswordToActivate,
            fields: [
              {
                path: "password",
                code: "validationFailed",
                message: t(authMessages).choosePassword,
              },
            ],
          });
        }

        // Single-use: the `confirmed_at IS NULL` is inside this UPDATE.
        if (!(await authRepo.confirmEmailToken(ctx, found.id))) return null;

        /**
         * ONLY when there was none. A password sent for an account that
         * already has one is ignored rather than honoured: this route proves
         * an ADDRESS, and letting it overwrite a live credential would make
         * an activation link a password-reset link with none of that flow's
         * guards.
         */
        if (needsPassword) {
          // `??`: the read above saw no password to set and this one does.
          // Nothing known takes a password away, so that is not expected;
          // if it happens, the hash is made here as it used to be.
          await authRepo.setPassword(
            ctx,
            found.userId,
            firstPasswordHash ?? (await hashPassword(body.password!)),
          );
        }

        // True for the one call that flipped it: a second signup token (the
        // resend) spent on an active account must not tell the inviter twice,
        // concurrently or not.
        const firstActivation = await authRepo.activateUser(ctx, found.userId);
        await authRepo.ensureProfile(ctx, found.userId);
        // OSO-1353: this mail proved the address, so its e-mail invitations are theirs.
        await authRepo.claimEmailInvites(ctx, found.userId);
        /**
         * THE OTHER HALF OF AN OPEN-LINK SIGNUP (OSO-409). That flow creates
         * the account inactive and its membership `invited`, because a link
         * anybody may hold proves no address — so this mail is the proof, and
         * this is the line that makes the person a member. Scoped to the links
         * they actually followed, never to every `invited` row they hold: an
         * unanswered EMAIL invitation into some other group must not be
         * accepted on their behalf by an activation click.
         */
        // OSO-1495: first the parents a members-only sub-group's link requires.
        // OSO-1577: kept as held joins instead, while the person is unverified.
        const parentJoins = await activateOrHoldLinkJoins(ctx, found.userId, { parents: true });
        // The name a resent open-link signup carried, for an account left
        // nameless by an unfinished event sign-up (OSO-785) — never a rename.
        if (found.firstName != null && found.lastName != null) {
          await authRepo.setUserNameIfUnnamed(ctx, found.userId, {
            firstName: found.firstName,
            lastName: found.lastName,
          });
        }

        const user = await usersRepo.findUserById(ctx, found.userId);
        if (!user) return null;

        /**
         * Throws — and rolls the activation back with it — for an account that
         * may not hold a session (see `CAN_HOLD_A_SESSION`, src/data/sessions.ts).
         * A suspended account must not be handed a token that authenticates
         * nothing, and the link stays unspent for when the suspension lifts.
         */
        return {
          started: await startSession(ctx, reply, request, user.id),
          user,
          firstActivation,
          parentJoins: parentJoins.map((j) => ({ ...j, userId: found.userId })),
        };
      });

      if (!minted) {
        throw new Problem("gone", {
          message: t(authMessages).activationLinkInvalid,
        });
      }
      /**
       * BUILT OUTSIDE THE TRANSACTION ABOVE, UNDER THE NEWLY AUTHENTICATED
       * VIEWER. Inside it, `Me` was assembled by the anonymous RLS viewer this
       * request arrived as, and every badge in it was a hard zero. See
       * `authenticatedSession` in ./sessions.ts.
       */
      const session = await authenticatedSession(request, minted.started, minted.user);

      if (minted.firstActivation) await tellInviterOfActivation(request, minted.user.id);
      await announceAfterSignup(request.log, minted.parentJoins);
      /**
       * OSO-1713: an account made through a group conversation's invite link
       * kept that join from the signup form on. Held back, it waits for the
       * verification (`completeHeld`); otherwise the proven address was all
       * that was missing, and it runs now. It never fails the activation,
       * which has committed: a row left behind is the sweep's.
       */
      try {
        if (!(await request.data((ctx) => isHeldBack(ctx, minted.user.id)))) {
          await completeHeldConversationJoins(minted.user.id, request.log);
        }
      } catch (err) {
        reportError(err, { requestId: request.id, where: "activation-held-conversation-joins" });
      }

      return ok(session);
    },
  });

  /**
   * THE EXPIRED ACTIVATION LINK — OSO-1237.
   *
   * The page used to find out only on submit, with a `410` that sent the
   * person back to a signup form they may no longer have, and the account sat
   * stranded: inactive, so sign-in refuses it and a password reset
   * deliberately sends it nothing. These two let the page ask first, and let
   * the link itself mail a fresh one.
   *
   * NEITHER IS AN ORACLE, for the reason `signUpThroughLink`'s dead-link `404`
   * is not: the caller asks about a token they hold — a 64-hex secret mailed
   * to one inbox — not about anybody's address. Every link the activation
   * route itself would refuse to know — unknown, malformed, another scope's,
   * an event sign-up's, a deleted account's — is the same `410` as there.
   */

  defineRoute(app, {
    method: "POST",
    url: "/registrations/activation-status",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Se om et aktiveringslink kan bruges.",
    description:
      "OSO-1237. `usable`, `expired` (unused, out of time, the account still " +
      "inactive: `activation-resend` can send a new one) or `spent` (the " +
      "account is active or the link was used: sign in). READ-ONLY — a mail " +
      "scanner that opens the page must not burn the link — which is why it " +
      "is a POST with the token in the body rather than a GET with it in the " +
      "path (§2.1). Every link `POST /registrations/activate` would not know " +
      "is the same `410` as there.",
    schema: { body: ActivationLinkBodySchema },
    response: { data: ActivationStatusSchema },
    handler: async (request) => {
      const link = await request.data((ctx) =>
        authRepo.findSignupLink(ctx, hashToken(request.body.token)),
      );
      // An event sign-up's link (OSO-785) is `/tilmelding`'s, with its own "Send igen".
      if (!link || link.eventId != null) {
        throw new Problem("gone", { message: t(authMessages).activationLinkInvalid });
      }
      const status = link.accountActive || link.spent ? "spent" : link.expired ? "expired" : "usable";
      return ok({ status });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/registrations/activation-resend",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 202,
    summary: "Send et nyt aktiveringslink.",
    description:
      "OSO-1237. For an unused `signup` link (expired or not) whose account is " +
      "still inactive: a new 48-hour link, carrying the old one's name, mailed " +
      "to THE ADDRESS THE OLD ONE WAS SENT TO — the body takes no address, so " +
      "this cannot be pointed at an inbox. The account's other live links are " +
      "expired first, as an event's \"Send igen\" does: the newest mail is the " +
      "one that works, so pressing it again does not pile up live links. " +
      "`410` for every other link, the status route's and the activation " +
      "route's one answer. Rate limited per origin and per link. `next`, a " +
      "same-site path, rides on the new link as the old one's `?next=` did; " +
      "anything else is dropped.",
    schema: { body: ActivationResendBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      const { token } = request.body;
      chargeAuthAttempt(request, "activationResend", token);
      // The old link's landing (a Messenger claim page, OSO-1016), which only its URL held.
      const next = landingPath(request.body.next);

      // Queued in the transaction that mints the new token: both or neither.
      const outgoing = await request.data((ctx) => mailedInTx(ctx, request.log, async () => {
        const link = await authRepo.findSignupLink(ctx, hashToken(token));
        if (!link || link.eventId != null || link.spent || link.accountActive) return null;

        await authRepo.expireSignupLinks(ctx, link.userId);
        const name =
          link.firstName != null && link.lastName != null
            ? { firstName: link.firstName, lastName: link.lastName }
            : undefined;
        // "Worded for no link at all", as `signUpThroughLink`'s own resend: what
        // the activation joins was recorded by the original signup.
        return resendActivation(
          ctx,
          link.userId,
          link.email,
          link.locale ?? currentLocale(),
          (url) =>
            buildGroupLinkActivationEmail({
              to: link.email,
              url: next ? `${url}?next=${encodeURIComponent(next)}` : url,
            }),
          name,
        );
      }));
      if (!outgoing) {
        throw new Problem("gone", { message: t(authMessages).activationLinkInvalid });
      }
      return ok(null);
    },
  });

  /* #11 MitID identity */

  defineRoute(app, {
    method: "POST",
    url: "/me/identity-verification",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Bekræft din identitet med MitID.",
    description:
      "Verifies an RS256 id token against the broker's JWKS " +
      "(src/modules/auth/jwt.ts: `alg` comes from OUR list and never from the " +
      "token, the issuer is exact, the audience must contain our client id). " +
      "THE CPR IS NEVER STORED — what is stored is HMAC-SHA256(secret, sub), " +
      "so the uniqueness constraint that stops one identity backing two " +
      "accounts works without the service ever holding the identifier. " +
      "An identity already bound to SOMEBODY ELSE is `409 cprAlreadyBound`; " +
      "re-verifying an identity already bound to YOU succeeds, because a " +
      "phone retrying a request it never saw the answer to must not be told " +
      "it failed. D5 killed the machine-code error body the legacy endpoint " +
      "had (quirk A5) — every endpoint has codes now. With `withName` " +
      "(\"Verificér med navn\"), the same token's `name` comes back as " +
      "`nameOffer` for `PUT /me/verified-name`, so one MitID does both; " +
      "nothing of it is stored here.",
    schema: { body: VerifyIdentityBodySchema },
    response: { data: IdentityVerificationSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");

      // 422 `integrationNotConfigured`, reported — never a silent 501. OSO-567;
      // see `requireMitidConfig`.
      const cfg = requireMitidConfig(request.id);

      const { verifiedAt, nameOffer } = await verifyAndBind(request, viewer.id, cfg, request.body.idToken, {
        withName: request.body.withName === true,
      });
      return ok({ verifiedAt, completed: await afterVerified(request, viewer.id), nameOffer });
    },
  });

  /* #11b MitID in the app — OSO-846, see src/modules/auth/mitid-app-flow.ts */

  defineRoute(app, {
    method: "POST",
    url: "/me/identity-verification/app-flow",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Start MitID-verificering fra appen.",
    description:
      "MitID refuses embedded WebViews, so the app opens `authorizeUrl` in " +
      "the platform's auth session and hands the returned code and `state` " +
      "to `/app-flow/complete`. The redirect URI is the website's own " +
      "`/verificer`, which passes a callback whose state starts `app.` on " +
      "to `theta://verificer`. The PKCE verifier and the nonce are derived " +
      "from the state, the caller's id and a server secret, so nothing is " +
      "stored and nothing secret travels through the device.",
    response: { data: MitidAppFlowSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const cfg = requireMitidConfig(request.id);

      const state = newAppState();
      const platform = appSwitchPlatform(request.headers["user-agent"]);
      const derive = (kind: "verifier" | "nonce") =>
        deriveAppSecret(cfg.cprHmacSecret, kind, viewer.id, state);
      const authorizeUrl = appAuthorizeUrl({
        domain: cfg.domain,
        clientId: cfg.clientId,
        redirectUri: appUrl("/verificer"),
        state,
        nonce: derive("nonce"),
        verifier: derive("verifier"),
        // iOS only: on Android the resume link brings Theta to the front, and
        // expo-web-browser then closes the Custom Tab before Idura has sent the
        // code back (see `appSwitchPlatform`). The resume path is an app link the
        // app already owns (mobile/app.json); older apps just show that screen.
        appSwitch: platform === "ios" ? { platform, resumeUrl: appUrl(MITID_RESUME_PATH) } : null,
      });
      return ok({ authorizeUrl, state });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/identity-verification/app-flow/complete",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Afslut MitID-verificering fra appen.",
    description:
      "Exchanges the code at the broker with the verifier derived for THIS " +
      "caller (a code from another member's flow is refused there), then " +
      "verifies and binds the id token exactly as " +
      "`POST /me/identity-verification` does, plus the nonce. A malformed, " +
      "expired (15 minutes) or future state, a refused exchange, an invalid " +
      "token and a wrong nonce are all `422 validationFailed`; an identity " +
      "bound to somebody else is `409 cprAlreadyBound`.",
    schema: { body: VerifyIdentityAppFlowCompleteBodySchema },
    response: { data: IdentityVerificationSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const cfg = requireMitidConfig(request.id);
      const attempt = chargeAuthAttempt(request, "mitidAppFlow", String(viewer.id));
      const { idToken, nonce } = await appFlowIdToken(request, cfg, viewer.id, request.body);
      const { verifiedAt, nameOffer } = await verifyAndBind(request, viewer.id, cfg, idToken, {
        nonce,
        withName: request.body.withName === true,
      });
      attempt.succeeded();
      return ok({ verifiedAt, completed: await afterVerified(request, viewer.id), nameOffer });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/identity-verification",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern din MitID-verificering.",
    description:
      "Clears `verified_at`, the CPR HMAC and the MitID uuid on the CALLER'S " +
      "OWN profile, which releases the identity so it can be verified again " +
      "— here or on another account. There is no admin variant (OSO-566): " +
      "one account may only ever unbind itself. Idempotent — an account that " +
      "was never verified gets the same 204, because 'this identity is not " +
      "bound to me' is the state the caller asked for either way.",
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");

      /**
       * NO `requireMitidConfig` HERE, and that is the point of the operation.
       * OSO-567 makes POST answer `422 integrationNotConfigured` when IDURA_*
       * is absent — which is exactly the situation this endpoint was asked
       * for: MitID was down in production after the cutover and nobody could
       * reset themselves to retry. Removing a binding needs no broker; it is
       * three columns on a row the caller owns.
       */
      await request.data((ctx) => authRepo.clearMitidVerification(ctx, viewer.id));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/identity-verification/takeover",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Flyt din MitID-verificering til denne konto.",
    description:
      "OSO-1606. Redeems the `takeover.token` a `409 cprAlreadyBound` from " +
      "the two MitID routes carried: the caller proved, minutes ago, that " +
      "they hold the MitID that verifies another account. That account " +
      "loses its verification and is mailed about it; the caller's is " +
      "verified, exactly as `POST /me/identity-verification` leaves it. A " +
      "token that is not ours, is another account's or is older than ten " +
      "minutes is `422 validationFailed`. `409 cprAlreadyBound`, with no " +
      "offer, when the identity has moved to a third account since, or the " +
      "account that holds it is suspended.",
    schema: { body: MitidTakeoverBodySchema },
    response: { data: IdentityVerificationSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const cfg = requireMitidConfig(request.id);
      const attempt = chargeAuthAttempt(request, "mitidAppFlow", String(viewer.id));

      const claim = openTakeover(cfg.cprHmacSecret, request.body.token);
      if (!claim || claim.userId !== viewer.id) {
        throw new Problem("validationFailed", { message: t(authMessages).mitidFlowExpired });
      }

      /**
       * WITH NO VIEWER, because one of the two rows is somebody else's: the
       * `user_profiles_update` policy lets an account write only its own.
       * The token is what authorises it, and both writes are one transaction,
       * so the identity is never on two accounts or on none.
       */
      const moved = await withData(ANONYMOUS, async (ctx) => {
        await refuseBannedIdentity(ctx, claim.cprHash);
        // The offer was made before a move elsewhere could have started the wait.
        await refuseMitidMoveCooldown(ctx, claim.cprHash, viewer.id);
        const owner = await authRepo.findUserIdByCprHash(ctx, claim.cprHash);
        let notice: ComposedEmail | null = null;
        if (owner != null && owner !== viewer.id) {
          const holder = await authRepo.findMitidHolder(ctx, owner);
          // Suspended or deleted since the offer: not movable, as no offer would be made now.
          if (owner !== claim.ownerId || !holder?.movable) throw new Problem("cprAlreadyBound");
          await authRepo.clearMitidVerification(ctx, owner);
          notice = withLocale(holder.locale, () => buildMitidMovedEmail({ to: holder.email }));
        }
        try {
          // Already here (a retry) or released since: the same upsert, and nothing to take.
          const verifiedAt = await authRepo.setMitidVerification(ctx, viewer.id, { cprHash: claim.cprHash });
          return { verifiedAt, notice };
        } catch (error) {
          if (error instanceof authRepo.CprAlreadyBoundError) throw new Problem("cprAlreadyBound");
          if (error instanceof authRepo.MitidMoveCooldownError) throw mitidMoveCooldownProblem();
          throw error;
        }
      });
      attempt.succeeded();
      // After the move committed, and never its undoing: the mail is a notice.
      if (moved.notice) {
        try {
          await sendEmail(moved.notice, request.log);
        } catch (err) {
          reportError(err, { requestId: request.id, where: "mitid-moved-mail" });
        }
      }
      return ok({
        verifiedAt: moved.verifiedAt.toISOString(),
        completed: await afterVerified(request, viewer.id),
        nameOffer: nameOfferFor(cfg, viewer.id, claim.legalName ?? null),
      });
    },
  });

  /* #11c "Navn bekræftet" (drizzle/0196): MitID's legal name, picked from */

  defineRoute(app, {
    method: "POST",
    url: "/me/verified-name/mitid",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Hent dit navn fra MitID til Bekræftet navn.",
    description:
      "Verifies the id token as `POST /me/identity-verification` does, and " +
      "requires that it is the identity THIS account is verified with. " +
      "Answers the words of MitID's `name` and a sealed ten-minute token " +
      "carrying it for `PUT /me/verified-name`. Nothing is stored here.",
    schema: { body: IdentityVerificationBodySchema },
    response: { data: VerifiedNameOfferSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const cfg = requireMitidConfig(request.id);
      return ok(await verifiedNameOffer(request, viewer.id, cfg, request.body.idToken));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/verified-name/app-flow/complete",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Hent dit navn fra MitID til Bekræftet navn, fra appen.",
    description:
      "The app's variant of `POST /me/verified-name/mitid`: the flow is " +
      "started by `POST /me/identity-verification/app-flow`, and the code " +
      "and state come back here instead of to its `/complete`.",
    schema: { body: MitidAppFlowCompleteBodySchema },
    response: { data: VerifiedNameOfferSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const cfg = requireMitidConfig(request.id);
      const attempt = chargeAuthAttempt(request, "mitidAppFlow", String(viewer.id));
      const { idToken, nonce } = await appFlowIdToken(request, cfg, viewer.id, request.body);
      const offer = await verifiedNameOffer(request, viewer.id, cfg, idToken, nonce);
      attempt.succeeded();
      return ok(offer);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/me/verified-name",
    visibility: AUTHENTICATED,
    summary: "Slå Bekræftet navn til, eller vis andre dele af dit navn.",
    description:
      "With `token` (from an offer): turns the confirmed name on, or puts a " +
      "newer legal name under it, and shows the picked words; no 30-day wait " +
      "is started. Without: shows other words of the legal name already on, " +
      "which is a name change like any other (`409 conflict` inside the " +
      "wait; the account is mailed a link that undoes it, " +
      "`POST /name-changes/undo`). `keep` lists the words shown, at least two, in the name's " +
      "order; the last is the last name.",
    schema: { body: VerifiedNamePickBodySchema },
    response: { data: VerifiedNameSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const { token, keep } = request.body;
      const result = await request.data(async (ctx) => {
        if (token !== undefined) {
          const cfg = requireMitidConfig(request.id);
          const claim = openVerifiedName(cfg.cprHmacSecret, token);
          if (!claim || claim.userId !== viewer.id) {
            throw new Problem("validationFailed", { message: t(userMessages).verifiedNameExpired, expected: true });
          }
          const words = legalNameWords(claim.legalName);
          if (!isValidPick(words, keep)) {
            throw new Problem("validationFailed", { message: t(userMessages).verifiedNameBadPick });
          }
          await verifiedNamesRepo.turnOnVerifiedName(ctx, {
            userId: viewer.id,
            legalName: claim.legalName,
            source: "mitid",
            setById: null,
            keep,
          });
        } else {
          const picked = await verifiedNamesRepo.repickVerifiedName(ctx, viewer.id, keep);
          if (picked === null) {
            const on = await verifiedNamesRepo.verifiedNameOf(ctx, viewer.id);
            throw new Problem("validationFailed", {
              message: on ? t(userMessages).verifiedNameBadPick : t(userMessages).verifiedNameNotOn,
            });
          }
          if ("availableAt" in picked) {
            throw new Problem("conflict", {
              message: t(userMessages).nameChangeCooldown(formatWhen(picked.availableAt)),
              expected: true,
            });
          }
          if (picked.previous) {
            await mailNameUndo(ctx, request.log, { userId: viewer.id, previous: picked.previous });
          }
        }
        return verifiedNamesRepo.verifiedNameOf(ctx, viewer.id);
      });
      if (!result) throw new Problem("internalError");
      return ok({ legalName: result.legalName, source: result.source });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/verified-name",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå Bekræftet navn fra.",
    description:
      "Deletes the legal name; the shown name stays as it is and becomes " +
      "free text again, after the 30-day name wait this starts. The account " +
      "is mailed a link that undoes it (`POST /name-changes/undo`). " +
      "Idempotent: turning off what is off changes and mails nothing.",
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      await request.data(async (ctx) => {
        const previous = await verifiedNamesRepo.turnOffVerifiedName(ctx, viewer.id);
        if (previous) await mailNameUndo(ctx, request.log, { userId: viewer.id, previous, turnedOff: true });
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/name-changes/undo",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Fortryd et navneskift med linket fra mailen.",
    description:
      "Spends the link a name change mails the account (drizzle/0197) and " +
      "puts the name back as it was before the change, with the 30-day name " +
      "wait as it was too, so the change does not count. EVERY SESSION OF " +
      "THE ACCOUNT IS SIGNED OUT: whoever made the change at an open browser " +
      "is likely still signed in there, and the person pressing may not be " +
      "signed in at all. Undoing a turned-off confirmed name puts the words " +
      "and the wait back but not the confirmed name (`verifiedNameOff`): its " +
      "legal name is not kept while it is off. While the confirmed name is " +
      "on, only words of it can be put back: another name is `409 conflict`. " +
      "The token is in the BODY and the page " +
      "sends it only on a press, so a mail scanner opening the link spends " +
      "nothing. Only the newest name change's link works; an unknown, spent " +
      "or expired one is the same `410`.",
    schema: { body: LoginLinkRedeemBodySchema },
    response: { data: NameUndoneSchema },
    handler: async (request) => {
      const { token } = request.body;
      const attempt = chargeAuthAttempt(request, "nameUndo", token);
      const undone = await request.data(async (ctx) => {
        const result = await verifiedNamesRepo.undoNameChange(ctx, hashToken(token));
        if (!result) return null;
        if ("notConfirmedWords" in result) {
          // Thrown, so the spend rolls back with it.
          throw new Problem("conflict", { message: t(userMessages).nameUndoNotConfirmedWords, expected: true });
        }
        await sessionsRepo.revokeAllSessions(ctx, result.userId);
        return result;
      });
      if (!undone) throw new Problem("gone", { message: t(userMessages).nameUndoGone });
      attempt.succeeded();
      return ok({ firstName: undone.firstName, lastName: undone.lastName, verifiedNameOff: undone.verifiedNameOff });
    },
  });
}

/**
 * A MitID identity Theta's staff suspended or deleted (`banned_identities`,
 * drizzle/0187) binds to no account while the ban lasts: not a new one, not
 * by a takeover. Asked before the holder is, so the refusal is the same
 * whoever holds it, and it says nothing about why.
 */
async function refuseBannedIdentity(ctx: DataContext, cprHash: string): Promise<void> {
  if (await bannedIdentitiesRepo.isIdentityBanned(ctx, "mitid", cprHash)) {
    throw new Problem("forbidden", { message: t(authMessages).identityBanned });
  }
}

/**
 * A MitID moves to another account at most once in 30 days (drizzle/0193),
 * by the takeover or by unbinding and verifying elsewhere alike. Binding it
 * again to the account that holds it is never a move.
 */
async function refuseMitidMoveCooldown(ctx: DataContext, cprHash: string, userId: number): Promise<void> {
  const availableAt = await cooldownsRepo.mitidMoveAvailableAt(ctx, cprHash, userId);
  if (availableAt) throw mitidMoveCooldownProblem(availableAt);
}

/**
 * The 409 for a MitID moved too recently. With no `availableAt` it is the
 * trigger's refusal of a move that committed a moment ago: the transaction is
 * aborted and cannot be asked, and 30 days from now is right to the minute.
 */
function mitidMoveCooldownProblem(
  availableAt: Date = new Date(Date.now() + cooldownsRepo.MITID_MOVE_COOLDOWN_DAYS * 86_400_000),
): Problem {
  return new Problem("conflict", {
    message: t(authMessages).mitidMoveCooldown(formatWhen(availableAt)),
    expected: true,
  });
}

/**
 * Verify a MitID id token and bind its identity to `viewerId`; resolves to
 * the new `verifiedAt`. Shared by `POST /me/identity-verification` (the
 * website, whose SDK exchanged the code in the browser) and
 * `POST /me/identity-verification/app-flow/complete` (the app, whose code we
 * exchanged) — the one place a token becomes a binding. `nonce` is checked
 * when the caller knows which one it asked for, which only the app flow does.
 */
async function verifyAndBind(
  request: FastifyRequest,
  viewerId: number,
  cfg: MitidConfig,
  idToken: string,
  opts: { nonce?: string; withName: boolean },
): Promise<{ verifiedAt: string; nameOffer: { token: string; words: string[] } | null }> {
  const { cprHash, claims } = await verifyMitidToken(request, cfg, idToken, opts.nonce);
  /**
   * "Verificér med navn": the name is read from this same token and sealed
   * for the pick, so no second MitID. A missing or one-word name does not
   * undo the verification; the person is verified, with no offer.
   */
  const legalName = opts.withName ? usableLegalName(request, claims) : null;
  const verifiedAt = await bindMitid(request, viewerId, cfg, cprHash, legalName);
  return { verifiedAt, nameOffer: nameOfferFor(cfg, viewerId, legalName) };
}

/** MitID's `name`, normalised, when it has at least two words; otherwise `null` (a missing one reported). */
function usableLegalName(request: FastifyRequest, claims: Record<string, unknown>): string | null {
  const legalName = typeof claims.name === "string" ? normaliseLegalName(claims.name) : "";
  if (legalName === "") {
    // Which claims came, never their values: how a missing `name` is debugged.
    reportError(new Error(`MitID token without a name (claims: ${Object.keys(claims).sort().join(",")})`), {
      requestId: request.id,
      where: "mitid-name",
    });
    return null;
  }
  return legalNameWords(legalName).length >= 2 ? legalName : null;
}

function nameOfferFor(
  cfg: MitidConfig,
  viewerId: number,
  legalName: string | null,
): { token: string; words: string[] } | null {
  if (legalName === null) return null;
  return { token: sealVerifiedName(cfg.cprHmacSecret, { userId: viewerId, legalName }), words: legalNameWords(legalName) };
}

/**
 * MitID's legal name for the account verified with this identity, sealed for
 * the pick. The token is checked as for binding (18+ included); then it must
 * be THIS account's identity, and `name` must have at least two words.
 */
async function verifiedNameOffer(
  request: FastifyRequest,
  viewerId: number,
  cfg: MitidConfig,
  idToken: string,
  nonce?: string,
): Promise<{ token: string; words: string[] }> {
  const { cprHash, claims } = await verifyMitidToken(request, cfg, idToken, nonce);
  const owner = await request.data((ctx) => authRepo.findUserIdByCprHash(ctx, cprHash));
  if (owner !== viewerId) {
    const ownHash = await request.data((ctx) => authRepo.mitidCprHashOf(ctx, viewerId));
    throw new Problem("validationFailed", {
      message: ownHash ? t(userMessages).verifiedNameOtherMitid : t(userMessages).verifiedNameNotMitidVerified,
      expected: true,
    });
  }
  const legalName = typeof claims.name === "string" ? normaliseLegalName(claims.name) : "";
  if (legalName === "") {
    // Which claims came, never their values: how a missing `name` is debugged.
    reportError(new Error(`MitID token without a name (claims: ${Object.keys(claims).sort().join(",")})`), {
      requestId: request.id,
      where: "mitid-name",
    });
    throw new Problem("validationFailed", { message: t(userMessages).verifiedNameNoName });
  }
  const words = legalNameWords(legalName);
  if (words.length < 2) {
    throw new Problem("validationFailed", { message: t(userMessages).verifiedNameOneWord, expected: true });
  }
  return { token: sealVerifiedName(cfg.cprHmacSecret, { userId: viewerId, legalName }), words };
}

/**
 * The app flow's code, exchanged for an id token (OSO-846): the state's age
 * checked, the PKCE verifier and the nonce derived for THIS caller. Shared by
 * binding an identity and by turning on a confirmed name, which start the
 * same flow (`POST /me/identity-verification/app-flow`).
 */
async function appFlowIdToken(
  request: FastifyRequest,
  cfg: MitidConfig,
  viewerId: number,
  input: { code: string; state: string },
): Promise<{ idToken: string; nonce: string }> {
  const { code, state } = input;
  const freshness = checkAppState(state);
  if (freshness === "expired") {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidFlowExpired,
    });
  }
  if (freshness === "unrecognised") {
    // We never mint a state like this: an app or contract bug.
    reportError(new Error("MitID app flow: unrecognised state"), {
      requestId: request.id,
      where: "mitid-app-state",
    });
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidFlowUnrecognised,
    });
  }

  const derive = (kind: "verifier" | "nonce") =>
    deriveAppSecret(cfg.cprHmacSecret, kind, viewerId, state);
  let idToken: string | null = null;
  try {
    idToken = await exchangeAppCode({
      domain: cfg.domain,
      clientId: cfg.clientId,
      redirectUri: appUrl("/verificer"),
      code,
      verifier: derive("verifier"),
    });
  } catch (error) {
    // Idura unreachable or broken, not the member's doing: reported, and
    // still the member's "try again" rather than a 500.
    reportError(error, { requestId: request.id, where: "mitid-token-exchange" });
  }
  if (!idToken) {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidUnverifiable,
    });
  }
  return { idToken, nonce: derive("nonce") };
}

/**
 * THE TOKEN'S CHECKS, shared by binding an identity and by turning on a
 * confirmed name: signature, issuer, audience, expiry and nonce, a subject,
 * and 18 or older. Resolves to the identity's hash and the claims (the
 * confirmed name reads `name` from them).
 */
async function verifyMitidToken(
  request: FastifyRequest,
  cfg: MitidConfig,
  idToken: string,
  nonce?: string,
): Promise<{ cprHash: string; claims: Record<string, unknown> }> {
  const jwks = await fetchJwks(cfg.domain);
  // Idura's keys unreachable is an upstream fault, not the member's token.
  if (!jwks) {
    reportError(new Error("MitID JWKS could not be fetched"), {
      requestId: request.id,
      where: "mitid-jwks",
    });
  }
  const claims = jwks
    ? await verifyIdToken(idToken, {
        jwks,
        issuer: `https://${cfg.domain}`,
        audience: cfg.clientId,
      })
    : null;
  /**
   * ONE refusal for every way a token can fail — bad signature, wrong
   * issuer, wrong audience, expired, malformed, and a JWKS we could not
   * fetch. `verifyIdToken` returns `null` rather than a reason for exactly
   * this: telling a caller WHICH check failed is telling an attacker how
   * to iterate. A `nonce` that is not the one this flow asked for is the same
   * refusal: the app flow's nonce is what ties the token to THIS request.
   */
  if (!claims || (nonce !== undefined && claims.nonce !== nonce)) {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidUnverifiable,
    });
  }

  const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (subject === "") {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidNoIdentity,
    });
  }

  /**
   * 18 OR OLDER, from the token's `birthdate` (Idura sends it with `openid`).
   * Checked before anything is looked up or bound, so a refused person leaves
   * no hash behind and is offered no takeover. Compared and forgotten: the
   * date is never stored or logged. A token without one is refused, not let
   * through: the rule is the point.
   */
  const adult = isAdultByBirthdate(claims.birthdate);
  if (adult === null) {
    reportError(new Error("MitID token without a usable birthdate"), {
      requestId: request.id,
      where: "mitid-birthdate",
    });
    throw new Problem("validationFailed", { message: t(authMessages).mitidNoBirthdate });
  }
  if (!adult) {
    throw new Problem("forbidden", { message: t(authMessages).mitidUnderage, expected: true });
  }

  const cprHash = createHmac("sha256", cfg.cprHmacSecret)
    .update(subject)
    .digest("hex");
  return { cprHash, claims };
}

async function bindMitid(
  request: FastifyRequest,
  viewerId: number,
  cfg: MitidConfig,
  cprHash: string,
  legalName: string | null = null,
): Promise<string> {
  /**
   * ONLY THE HMAC IS KEPT (OSO-1577). A token may also carry `uuid`, the MitID
   * number in the clear; it was stored beside the hash, read by nothing. The
   * settings page and the announcement mail now promise that the number is not
   * kept, so it is not.
   */

  const verifiedAt = await request.data(async (ctx) => {
    await refuseBannedIdentity(ctx, cprHash);
    // Before the owner lookup: an identity in its wait is offered no takeover.
    await refuseMitidMoveCooldown(ctx, cprHash, viewerId);
    const owner = await authRepo.findUserIdByCprHash(ctx, cprHash);
    /**
     * SOMEBODY ELSE holds this identity. `409 cprAlreadyBound` is the code
     * §1.5 names for it, and the message says nothing about who: "which
     * account is this CPR on" is not a question this endpoint answers.
     */
    if (owner != null && owner !== viewerId) {
      /**
       * OSO-1606: the person has just proved they hold this MitID, so the
       * refusal offers to move the verification here, with a masked address
       * of the account that has it. No offer when that account is suspended
       * or gone: the refusal is then the bare one it always was.
       */
      const holder = await authRepo.findMitidHolder(ctx, owner);
      throw new Problem("cprAlreadyBound", {
        ...(holder?.movable
          ? {
              message: t(authMessages).mitidTakeoverOffer(maskEmail(holder.email)),
              takeover: {
                maskedEmail: maskEmail(holder.email),
                token: sealTakeover(cfg.cprHmacSecret, {
                  userId: viewerId,
                  ownerId: owner,
                  cprHash,
                  ...(legalName !== null ? { legalName } : {}),
                }),
              },
            }
          : {}),
      });
    }
    /**
     * ALREADY MINE. The legacy endpoint answered `already_verified_self`
     * as a 409 error; §2.1 lists exactly one 409 for this operation, and
     * an error for "the thing you asked for is already true" is what makes
     * a retry after a dropped response look like a failure. The upsert is
     * idempotent, so this simply re-stamps and succeeds.
     */
    try {
      return await authRepo.setMitidVerification(ctx, viewerId, {
        cprHash,
      });
    } catch (error) {
      /**
       * THE RACE THE PRE-CHECK ABOVE CANNOT WIN. Two MitID flows finishing
       * at the same instant both read "nobody holds it"; the unique index
       * is what stops the second, and this turns its refusal into the same
       * `409` the pre-check produces instead of a 500.
       */
      if (error instanceof authRepo.CprAlreadyBoundError) {
        throw new Problem("cprAlreadyBound");
      }
      if (error instanceof authRepo.MitidMoveCooldownError) throw mitidMoveCooldownProblem();
      throw error;
    }
  });
  return verifiedAt.toISOString();
}
