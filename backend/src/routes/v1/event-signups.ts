import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { reportError } from "../../sentry.ts";
import { holdUntilFloor } from "../../auth/password.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { startSession } from "../../auth/session.ts";
import { hashToken } from "../../auth/tokens.ts";
import { authRepo, eventsRepo, usersRepo } from "../../data/index.ts";
import { activateOrHoldLinkJoins } from "../../modules/verification/held.ts";
import { defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { currentLocale, t, withLocale } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import { eventSignupUrl } from "../../modules/auth/links.ts";
import { mintEmailToken } from "../../modules/auth/tokens.ts";
import { confirmEventSignup } from "../../modules/events/signup.ts";
import {
  buildEventSignupEmail,
  LOGIN_CODE_TTL_MINUTES,
  RESET_TTL_HOURS,
  mailedInTx,
  type ComposedEmail,
} from "../../modules/mail/index.ts";
import { LoginLinkRedeemBodySchema } from "../../schemas/auth.ts";
import { EventSignupBodySchema, EventSignupSessionSchema } from "../../schemas/event-signups.ts";
import { tellInviterOfActivation } from "./registrations.ts";
import { authenticatedSession } from "./sessions.ts";

/**
 * SIGN UP FOR A PUBLIC EVENT WITHOUT AN ACCOUNT (OSO-785, PR B).
 *
 * A public event with open sign-up shows a stranger a form — first name, last
 * name, e-mail — and the form records NOTHING but a mail. DOUBLE OPT-IN: the
 * address is proved by the click, and the sign-up the form asked for (this
 * event, and "Bliv også medlem af <gruppe>") rides on the mailed token
 * (`email_tokens.event_id`, `join_group`) until then.
 *
 *   no account        an inactive account WITHOUT a password, as the open-link
 *                     signup makes one (`signUpThroughLink`), and a 48-hour
 *                     `signup` token to `/tilmelding/<token>`. Its button
 *                     spends it here (`POST /event-signups/redeem`): the
 *                     account is activated with no password — it signs in by
 *                     mail from then on (OSO-1056) — and signed in.
 *   never activated   the same, reusing the account. Its name is not touched:
 *                     whoever typed this address is not proved to own it.
 *   an account        a `login` token (OSO-1056) with the event as its
 *                     `redirect` — its usual 15 minutes, older login codes
 *                     expired — to the SAME `/tilmelding/<token>` page and
 *                     redeem, which only signs it in. `/tilmelding` always
 *                     opens in the browser.
 *
 * Either way the sign-up is applied AT THE CLICK, by `confirmEventSignup`:
 * `going`, `interested` if it has filled up meanwhile, nothing if open sign-up
 * is no longer in force — and the person is signed in regardless.
 *
 * ALWAYS 202 AND AN EMPTY BODY, released at the same floor, whatever the
 * address's state — the open-link signup's rule, for its reason: the form is
 * open to anybody, so its answer must not say whether an address has an
 * account. Only the inbox learns which mail it was.
 */

const EventIdParams = z.object({ id: z.coerce.number().int().positive() });

export async function eventSignupRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/events/:id/signups",
    unverified: "allowed",
    // The anonymous form: open to a vouched-only account as to an unverified
    // one. Its group, if outside the vouch, is not joined at the click (signup.ts).
    vouched: "anywhere",
    visibility: PUBLIC,
    status: 202,
    summary: "Tilmeld dig en offentlig begivenhed uden konto.",
    description:
      "The anonymous sign-up form on a public event with `openSignup` (OSO-785). " +
      "202 AND AN EMPTY BODY for every address — new, never activated or an " +
      "existing account — and the difference goes by mail: a confirmation " +
      "link that creates and signs in a passwordless account, or one that " +
      "signs the owner in — both to `/tilmelding`, both spent by " +
      "`POST /event-signups/redeem`, which applies the sign-up. 404 for an " +
      "event that does not open to an anonymous viewer or takes no open " +
      "sign-up; 409 `eventAtCapacity` when it is already full (not on an " +
      "invite-only event, which takes requests when full). Rate limited " +
      "per address (5 an hour) and per origin (60 an hour — a venue's Wi-Fi " +
      "is one origin).",
    schema: { params: EventIdParams, body: EventSignupBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      const { id } = request.params;
      const { email, firstName, lastName } = request.body;
      chargeAuthAttempt(request, "eventSignup", email);

      /**
       * THE FLOOR, as on the open-link signup: the three paths below do
       * visibly different amounts of work, and the empty 202 is worth nothing
       * if a stopwatch can tell them apart. (The 404 and 409 below answer
       * about the EVENT, which is public, not about the address.)
       */
      const startedAt = process.hrtime.bigint();
      // EVERY outcome at the floor, a refusal or a failure included: a fast
      // answer for one address and not another is the enumeration oracle.
      try {
        // Queued in the transaction that creates the account and its token: both or neither.
        let mailing = false;
        await request.data((ctx) => mailedInTx(ctx, request.log, async (): Promise<ComposedEmail | null> => {
          const event = await eventsRepo.findEventForDiscussionPage(ctx, id);
          // Open to an ANONYMOUS reader, whoever is asking: the form is theirs.
          const opens = event != null && (await eventsRepo.publiclyVisibleEvents(ctx, [id])).has(id);
          if (!event || !opens || !event.openSignup) throw new Problem("notFound");
          // An invite-only event takes requests when it is full; a listed
          // address that finds it full at the click lands `interested`.
          if (!event.inviteOnly && event.capacity != null && event.goingCount >= event.capacity) {
            throw new Problem("eventAtCapacity");
          }

          // The group the box NAMED, stored — not re-read at the click.
          const joinGroupId = request.body.joinGroup === true ? event.signupGroupId : null;
          // The note, for the request the click makes if the address is not
          // on an invite-only event's list. Decided at the click: the list
          // may change in between, and only the click proves the address.
          const intent = { eventId: event.id, joinGroupId, eventNote: request.body.note || null };

          /**
           * A NEW ADDRESS IS CLAIMED WITHOUT A NAME, AND WITHOUT THROWING: two
           * submits racing for one address must both end in the 202 an
           * existing address gets (a unique violation was a 500 for one of
           * them — an oracle). The loser re-reads and takes the branch the
           * winner's row calls for. The name rides on the token and is written
           * at the click, when the address is proved.
           */
          let existing = await authRepo.findUserByEmail(ctx, email);
          if (!existing) {
            // No credential, on purpose: see `EventSignupBody`.
            const created = await authRepo.createUserIfEmailFree(ctx, {
              firstName: null,
              lastName: null,
              email,
              passwordHash: null,
              active: false,
            });
            if (created) {
              await authRepo.ensureProfile(ctx, created.id);
              existing = { id: created.id, email, active: false, locale: null };
            } else {
              existing = await authRepo.findUserByEmail(ctx, email);
            }
          }
          // A deleted account still holds the address: nothing to mail.
          if (!existing) return null;
          const account = existing;
          mailing = true;

          if (account.active) {
            /**
             * `POST /login-codes`'s own steps: the newest mail is the one that
             * works, so the account's outstanding login codes are spent.
             * Mailed to a suspended account too, as a login code is — the
             * redeem is where a session is refused.
             */
            await authRepo.expireEmailTokens(ctx, account.id, "login");
            const token = mintEmailToken();
            await authRepo.createEmailToken(ctx, {
              userId: account.id,
              email: account.email,
              tokenHash: hashToken(token),
              scope: "login",
              redirect: `/begivenheder/${event.id}`,
              ...intent,
              expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
            });
            return withLocale(account.locale, () =>
              buildEventSignupEmail({
                to: account.email,
                url: eventSignupUrl(token, event.id),
                eventTitle: event.title,
                account: "existing",
              }),
            );
          }

          // As for the login link above: the newest mail for this event is the one that works.
          await authRepo.expireEventSignupTokens(ctx, account.id, event.id);
          const token = mintEmailToken();
          await authRepo.createEmailToken(ctx, {
            userId: account.id,
            email,
            tokenHash: hashToken(token),
            scope: "signup",
            ...intent,
            firstName,
            lastName,
            expiresAt: new Date(Date.now() + RESET_TTL_HOURS * 3_600_000),
          });
          // The account's language if it chose one, else this page's.
          return withLocale(account.locale ?? currentLocale(), () =>
            buildEventSignupEmail({
              to: email,
              url: eventSignupUrl(token, event.id),
              eventTitle: event.title,
              account: "new",
            }),
          );
        })).catch((err: unknown) => {
          /**
           * The one address that is never mailed (a deleted account's) never
           * reaches the token or the queue, so a failure there would answer
           * 500 for every address but that one. Reported, and the same 202.
           * A refusal about the EVENT, or a failure before the address is
           * looked at, is the same for every address and stays what it is.
           */
          if (!mailing || err instanceof Problem) throw err;
          request.log.error({ err }, "event sign-up: the request could not be stored or queued");
          reportError(err, { requestId: request.id, where: "POST /events/{id}/signups" });
        });
      } finally {
        await holdUntilFloor(startedAt);
      }
      return ok(null);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/event-signups/redeem",
    unverified: "allowed",
    visibility: PUBLIC,
    summary: "Bekræft en tilmelding fra mailen, og log ind.",
    description:
      "Spends the token an event sign-up mailed (OSO-785). A `signup` token " +
      "(a NEW or never activated address) activates the account WITHOUT a " +
      "password — it signs in by mail from then on; a `login` token (an " +
      "existing account) only signs in. Either signs in exactly as " +
      "`POST /login-codes/redeem` does, and then applies the sign-up: " +
      "`going`, `interested` when the event has filled up, nothing " +
      "(`closed`) when open sign-up is no longer in force. On an invite-only " +
      "event an address not on its list becomes an attendance request " +
      "instead: `requestPending: true`, `outcome: failed` (the enum is not " +
      "widened), and the event page shows the pending request. `redirect` is " +
      "where to land. The token is in the BODY, and the page submits it only " +
      "on a press — never on load, or a mail scanner would spend it. An " +
      "unknown, spent or expired token — or one no event sign-up minted — is " +
      "the same `410`. An account with two-step is signed in as PENDING and " +
      "answered `403 twoStepRequired` (the cookie is on the reply): nothing is " +
      "signed up and the token is not spent; send it again once " +
      "`POST /two-step/verify` has passed.",
    schema: { body: LoginLinkRedeemBodySchema },
    response: { data: EventSignupSessionSchema },
    handler: async (request, reply) => {
      const { token } = request.body;
      const attempt = chargeAuthAttempt(request, "activation", token);

      const minted = await request.data(async (ctx) => {
        const hash = hashToken(token);
        const found =
          (await authRepo.findSpendableEmailToken(ctx, hash, "signup")) ??
          (await authRepo.findSpendableEmailToken(ctx, hash, "login"));
        // Only an event sign-up's: an open-link signup's token sets a
        // password, and a plain login code's row has no event.
        if (!found || found.eventId == null) return null;
        if (!(await authRepo.confirmEmailToken(ctx, found.id))) return null;

        // A `login` token was minted for an ACTIVE account: it only signs in.
        let firstActivation = false;
        if (found.scope === "signup") {
          firstActivation = await authRepo.activateUser(ctx, found.userId);
          await authRepo.ensureProfile(ctx, found.userId);
          // What an earlier open-link signup of this address left waiting, as
          // `POST /registrations/activate` delivers it: this click proves the
          // same address.
          // OSO-1577: kept as held joins instead, while the person is unverified.
          await activateOrHoldLinkJoins(ctx, found.userId, { parents: false });
          /**
           * THE NAME THE FORM WAS GIVEN, NOW — the clicker has proved the
           * address, the submitter had not. Only on the click that activates,
           * and only onto an account with no name: a never-activated account
           * that has one (an open-link signup's) keeps it, and a later
           * sign-up link must not rename an account in use.
           */
          if (firstActivation && found.firstName != null && found.lastName != null) {
            await authRepo.setUserNameIfUnnamed(ctx, found.userId, {
              firstName: found.firstName,
              lastName: found.lastName,
            });
          }
        }

        const user = await usersRepo.findUserById(ctx, found.userId);
        if (!user) return null;
        await usersRepo.touchLastSeen(ctx, user.id);
        // Throws — and rolls the activation back — for an account that may
        // not hold a session, as every sign-in does.
        const started = await startSession(ctx, reply, request, user.id, { carryTwoStep: true });
        /**
         * A TWO-STEP ACCOUNT, SIGNED IN AS PENDING (OSO-2223): the mail proved
         * one factor, so the sign-up is not applied. The token is given back
         * in this transaction; the page sends it again once the session has
         * passed the second factor, and that full session's stamp carries
         * over to the new one (`startSession`), which then signs up.
         */
        if (started.twoStepRequired) await authRepo.unconfirmEmailToken(ctx, found.id);
        return {
          started,
          user,
          firstActivation,
          intent: { eventId: found.eventId, joinGroupId: found.joinGroupId, note: found.eventNote },
          activated: found.scope === "signup",
        };
      });

      if (!minted) throw new Problem("gone", { message: t(authMessages).activationLinkInvalid });
      attempt.succeeded();
      // The cookie on this reply is the pending session (see above).
      if (minted.started.twoStepRequired) throw new Problem("twoStepRequired");

      const session = await authenticatedSession(request, minted.started, minted.user);
      if (minted.firstActivation) await tellInviterOfActivation(request, minted.user.id);
      // OSO-1353: the click proved the address. BEFORE the sign-up (OSO-1486):
      // an invitation to the group its "bliv medlem" names then lets them in,
      // where joining after it left them in the approval queue.
      if (minted.activated) {
        await request.data((ctx) => authRepo.claimEmailInvites(ctx, minted.user.id));
      }
      const landing = await confirmEventSignup(request, {
        ...minted.intent,
        userId: minted.user.id,
        newAccount: minted.firstActivation,
      });
      return ok({ ...session, ...landing });
    },
  });
}
