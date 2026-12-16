import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { config } from "../config.ts";
import { Problem } from "../http/problems.ts";
import { addressProvenance } from "./trust-proxy.ts";
import { t } from "../lib/i18n.ts";
import httpMessages from "../messages/http.ts";

/**
 * Per-route limits on the credential routes — spec D19.
 *
 * D19 makes rate limiting a CUTOVER BLOCKER rather than a nicety, and
 * `src/http/rate-limit.ts` is the answer to the half of it that is about
 * request volume: one shared hook, keyed on the viewer, 300 requests a minute.
 * Its own header says what it deliberately is not — "a blanket ceiling on
 * request VOLUME, not a per-action abuse limit… Do not express [those] by
 * tightening the number below: a ceiling low enough to stop conversation spam
 * would break scrolling a feed."
 *
 * Sign-in, password reset, signup and password change are exactly the
 * per-action case, and they are the worst one in the surface:
 *
 *   - the shared limiter is keyed on the VIEWER, and every one of these routes
 *     is called with NO viewer, so all of them fall back to the IP — which,
 *     behind the Next.js server-side proxy, is ONE bucket for the entire web
 *     app. 300/minute shared by every visitor is not a brute-force control; it
 *     is a shared allowance an attacker can exhaust on everyone else's behalf.
 *   - 300 password guesses a minute is 432,000 a day against one account.
 *   - `POST /password-resets` and `POST /registrations` both send mail to an
 *     address the CALLER chooses. Uncapped, they are a mail cannon pointed at
 *     a third party's inbox, and the reputational damage lands on our sending
 *     domain.
 *
 * Two keys per attempt, and both are needed:
 *   ORIGIN key   — the viewer id, or the client address for anonymous traffic.
 *                  Stops one client hammering many accounts (credential
 *                  stuffing), which an account-keyed counter never sees.
 *   SUBJECT key  — a hash of the identifier the request names (the login, the
 *                  reset address, the account whose password is changing).
 *                  Stops many clients hammering ONE account, which an
 *                  origin-keyed counter never sees because each address gets a
 *                  fresh bucket.
 *
 * THE SUBJECT KEY IS COUNTED FOR ADDRESSES THAT DO NOT EXIST, TOO. That is not
 * an oversight: a limiter that only counts real accounts is itself an
 * enumeration oracle — an attacker learns which addresses are registered by
 * observing which ones start answering 429. The counter is keyed on the string
 * the caller sent, normalised, never on a row.
 *
 * Two counters per origin, and each answers a different question.
 * The subject bucket counts FAILED attempts and is cleared on success
 * (`succeeded()`), so a person who mistypes twice and then gets it right is
 * not carrying a counter around.
 *
 * The ORIGIN is counted TWICE, because one number cannot answer both of the
 * questions that are asked of it:
 *
 *   perOriginFailure  charged on arrival and REFUNDED by a successful attempt
 *                     (`refund`), so what accumulates is FAILURE. This is the
 *                     credential-stuffing ceiling, and it is the one that must
 *                     not punish a shared address for signing in — see the
 *                     third-party lockout note below.
 *   perOriginTotal    charged on arrival and NEVER refunded. This is the
 *                     ceiling on what one caller can make this server DO.
 *
 * THE SECOND COUNTER EXISTS BECAUSE THE REFUND REMOVED THE FIRST ONE'S TEETH
 * FOR SUCCESSES, AND THAT WAS MEASURED, NOT THEORISED: with a single refunding
 * bucket, 180 consecutive sign-ins with ONE correct credential from ONE
 * address all answered 201 and left 180 rows in `sessions`, because a success
 * charges one unit and gives it straight back — the counter oscillates 0<->1
 * forever. So one valid or throwaway credential bought unlimited session
 * minting and unlimited argon2id work from a single address, and argon2id is
 * deliberately expensive: that is a CPU exhaustion vector wearing a rate
 * limiter's name. `sessions` rows live SESSION_TTL_DAYS = 365, so it was also
 * an unbounded write.
 *
 * Not simply dropping the refund, because the refund is not decoration either:
 * it is what stops an office, a school or a carrier NAT — ONE bucket for
 * hundreds of people — from spending its whole allowance on ordinary, correct
 * logins and then refusing a colleague whose password is right. Two counters
 * keep both properties: successes are free of the FAILURE budget, and they are
 * still bounded by a budget of their own. `perOriginTotal` is deliberately the
 * looser of the two (twice the failure ceiling), because a shared address's
 * successes are normal traffic and its failures are not.
 *
 * A subject bucket is a lockout vector by construction — anybody can burn
 * somebody else's sign-in allowance by guessing wrong at their address ten
 * times. That is accepted, deliberately, and bounded: the window is short, the
 * refusal carries `Retry-After`, and the alternative — no per-account ceiling
 * — is unlimited guessing against one account from a rotating address pool,
 * which is the attack that actually takes an account.
 *
 * The origin bucket is a lockout vector too, and it hits third parties.
 * The paragraph above reasons about the subject bucket only, and the origin
 * bucket is the one with collateral: an office, a school or a mobile carrier
 * behind ONE egress address is ONE bucket, so a person whose password is
 * correct can be refused for something a stranger at the same address did.
 *
 * The refund is what removes that for the normal case, and it refunds ONE unit
 * without clearing the counter, so an attacker holding a single valid
 * credential cannot use it to wipe a failure bucket they spent on other
 * people's accounts.
 *
 * WHAT IS DELIBERATELY LEFT: sixty FAILED sign-ins from one address in fifteen
 * minutes still throttles that address, whoever is behind it. That is the
 * control doing its job — sixty failures from one place is the credential
 * stuffing pattern, and the only way to be sure the sixty-first is a different
 * person is to have something better than an address to key on, which an
 * anonymous route does not.
 *
 * What the origin key is worth — read this before trusting any number above.
 * The guarantee: for a request whose address this process OBSERVED on its own
 * socket, and for a request from a signed-in viewer (keyed on the user id, not
 * the address), the ceilings above are exact.
 *
 * WHAT THE CODE CANNOT GUARANTEE. In this deployment `request.ip` is almost
 * never observed: Caddy appends the address it saw and Next.js forwards the
 * chain unchanged, so the value is an `X-Forwarded-For` entry — a string
 * written by whoever was closer to the client. `src/auth/trust-proxy.ts` makes
 * that entry the one OUR EDGE wrote *provided only our edge can hand us a
 * request*. A request that reaches this service through any other trusted-hop
 * path carries a header nobody of ours wrote, and it is BYTE-IDENTICAL to an
 * honest one: through Caddy the chain has one or two entries, straight to Next
 * it has zero or one, so no `TRUST_PROXY` value can tell them apart. MEASURED
 * against this very server, with the trust boundary in place: 70 sign-ins from
 * one socket, each carrying a single-entry `X-Forwarded-For`, produced ZERO
 * 429s — one fresh per-origin bucket per request.
 *
 * THE DEPLOYMENT PROPERTY THE GUARANTEE RESTS ON, in one sentence: *nothing
 * but our own edge can open a connection to this service, directly or through
 * a proxy that does not append a hop.* Today that property does NOT hold —
 * `next-server` binds `*:3000` and `*:3100` with `ufw` inactive and an ACCEPT
 * INPUT policy, and its `/api/v1/:path*` rewrite proxies to 127.0.0.1:4200
 * without adding an entry — so anyone on the internet can choose the address
 * this file keys on. Closing it is an OPS change (bind Next to 127.0.0.1, or
 * firewall 3000/3100); it is with the humans, and it cannot be done from here.
 *
 * What this file does about it, since it cannot close it: every CLAIMED
 * address — one derived from a header rather than observed on the socket, see
 * `addressProvenance` — is charged against a SHARED ceiling as well as its own
 * (`PROXIED_FANOUT` below). Rotating the header still buys a fresh per-address
 * bucket, but it no longer buys budget: the shared counter is the same counter
 * whatever the header says.
 *
 * THE DIRECTION THAT WAS CHOSEN, AND THE ONE THAT WAS NOT. Making the claimed
 * address key ONLY the shared bucket would be strictly safer against forgery
 * and strictly worse in use: every honest visitor's sign-in also arrives with
 * a claimed address, so one bucket would hold the whole site and the first
 * flood would refuse everybody's password. Keeping the per-address bucket
 * AND adding the shared ceiling keeps the ordinary case per-person and puts a
 * roof over the forged one. The roof is real collateral in the direction it
 * fails — a large enough flood of claimed-address failures will refuse honest
 * sign-ins for the rest of the window — and that is chosen deliberately: an
 * attacker who can mint sessions and burn argon2id without limit is the worse
 * outcome, and the ops change removes the roof's reachability entirely.
 *
 * Two key spaces, two stores — and the roof is not in the one that can be
 * flushed. The store is per-process, exactly as `src/http/rate-limit.ts` says
 * of its own: correct for the single-box deployment this runs on, and NOT
 * correct behind two web processes, where each would grant the full allowance.
 * When that day comes the fix is a shared store, not a smaller number.
 *
 * It has to be BOUNDED, because most of the keys are derived from strings the
 * CALLER chooses — the submitted login, and (see above) the claimed address.
 * An unbounded map keyed on attacker input is a memory exhaustion bug with a
 * security control's name on it.
 *
 * A single bounded map was wrong, and wrong in the direction that
 * mattered. One map with a capacity policy — sweep the expired, then drop the
 * oldest quarter — hands the ATTACKER the eviction decision, because the
 * attacker is the one deciding which keys exist. MEASURED against the previous
 * shape of this file: 60,000 requests with a rotating `X-Forwarded-For` bought
 * 10,500 argon2id verifications against a roof of 1,500, and 60,000 guesses at
 * one fixed login bought 69 against a per-subject ceiling of 10. The roof and
 * the victim's subject counter are each created ONCE, on the window's first
 * request, so insertion-order eviction deletes them first, every time. A
 * counter an attacker can flush is not a ceiling; it is a speed bump.
 *
 * So the two key spaces are held apart, because they are not the same kind of
 * thing and must not share a capacity policy:
 *
 *   FIXED    keys this FILE enumerates: the two roofs per bucket (`xf:`/`xt:`)
 *            and the three overflow counters per bucket (`xo:`). At most five
 *            per bucket, so at most 5 x |AUTH_LIMITS| = 30 entries, whatever
 *            any caller does. Nothing is ever evicted from it for capacity —
 *            there is no capacity to run out of. Entries leave only by
 *            expiring.
 *   ELASTIC  keys a CALLER brings: the per-origin pair (viewer id, or address)
 *            and the per-subject counter. Capacity `elasticCapacity()`.
 *
 * The elastic store never evicts a live counter either. Eviction is the
 * bug, not the policy that chooses the victim: dropping any live counter hands
 * back the budget it was holding, and the attacker picks which one. When the
 * store is full, expired entries are swept; if it is still full, the new key
 * is simply NOT CREATED, and the attempt is charged against the fixed-store
 * OVERFLOW counter for its class instead — one for origin-total, one for
 * origin-failure, one for subject, per bucket, each carrying the SAME ceiling a
 * private counter would have had. Saturation therefore fails CLOSED: callers
 * who could not be given a counter of their own share a single small one, and
 * counters that already exist — the roofs, the victim's subject bucket, every
 * honest visitor already in the map — are untouched.
 *
 * The collateral is stated rather than hidden: while the store is saturated,
 * a caller arriving with a key nobody has used yet shares a per-bucket budget
 * with every other such caller. That is the same shape of collateral as the
 * roof above and it is accepted for the same reason — a bounded refusal beats
 * an unbounded grant. It is also hard to reach: the roofs cap the number of
 * CLAIMED-address keys creatable in one window at about 40,000 across all the
 * anonymous buckets (see the arithmetic at `MAX_ELASTIC_ENTRIES`), so a claimed-address
 * flood alone cannot saturate the store at all.
 *
 * A refused attempt costs nothing — the ordering that makes the bounds hold.
 * `chargeAuthAttempt` DECIDES against every counter that applies before it
 * CHARGES any of them. That is not tidiness. Charging as it went meant a
 * request the roof was about to refuse had already inserted two fresh keys of
 * its own — so refused traffic grew the map at two entries a request, which is
 * precisely the resource the capacity policy exists to protect, and it was
 * what drove the store to eviction in the measurement above.
 *
 * Two properties fall out and both are wanted: the store can only be grown by
 * attempts that were ALLOWED, and therefore only within the ceilings; and a
 * caller who is already refused cannot deepen anybody's lockout — in
 * particular cannot keep burning down a victim's subject bucket with requests
 * that were never going to be verified.
 *
 * What this file guarantees, what it cannot, and what the difference rests on.
 * In scope, counted rather than implied: the eleven calls to
 * `chargeAuthAttempt` at `src/routes/v1/sessions.ts:301` (signIn, the only one
 * that reports success back), `:514` (passwordReset), `:583`
 * (passwordResetRedeem), `requireAccountProof` (passwordChange — for
 * `POST /me/password`, `DELETE /me` and, since OSO-1081, `POST /me/email-change`
 * alike),
 * `src/routes/v1/registrations.ts:135` (registration), `:236` (activation) and
 * `src/routes/v1/invite-links.ts` (registration again — the open-link signup,
 * OSO-409), `src/routes/v1/registrations.ts`'s MitID routes (mitidAppFlow —
 * OSO-846, the website's token routes since OSO-2333), and `src/routes/v1/login-codes.ts` (loginCode,
 * loginCodeRedeem — OSO-866, and emailChange,
 * emailChangeConfirm — OSO-902, and accountCode — OSO-1081), and
 * `src/routes/v1/two-step.ts` (passkeyOptions, passkeySignIn — OSO-2224, and
 * mitidAppFlow again for the two-step reset). Everything
 * below is a statement about THOSE routes.
 *
 * IT IS NO LONGER ONE CALL PER BUCKET. `registration` is charged from two
 * routes, and they SHARE the bucket deliberately: they are two doors into the
 * same act, so a limit that let an attacker spend the quota twice by
 * alternating between them would not be a limit on creating accounts.
 *
 * GUARANTEES, unconditionally, for any request stream those routes can be
 * handed, hostile headers included:
 *   - No more than `perOriginTotal x PROXIED_FANOUT` attempts, and no more than
 *     `perOriginFailure x PROXIED_FANOUT` net failures, per window across ALL
 *     claimed addresses combined — or, for the two open sign-up buckets, the
 *     roof an operator set instead (`OPERATOR_TUNING`), which is just as
 *     fixed. Rotating the header buys a fresh per-address bucket and no
 *     budget.
 *   - Per process, all of it: see "two key spaces, two stores" above.
 *   - No more than `perSubject` failed attempts per window against a subject
 *     whose counter exists, from any number of origins.
 *   - Both counters above live in a store nothing can evict them from, and the
 *     other store cannot be made to evict a live counter at all.
 *   - Bounded memory: at most five fixed entries per bucket plus
 *     `elasticCapacity()` — `MAX_ELASTIC_ENTRIES` unless a roof was raised.
 *
 * CANNOT GUARANTEE: that a per-ADDRESS number means anything, when the address
 * is claimed. A forged header still gets its own bucket; the roof is what
 * stands behind it, and the roof is a site-wide number, not a per-attacker one.
 * Nor can it guarantee anything at all across two web processes.
 *
 * AND IT GUARANTEES NOTHING ABOUT THE LEGACY SURFACE, which is the honest
 * scope of every number above and is stated here because the deployed UI is
 * the legacy one. `POST /session`, `POST /session/forgot_password`,
 * `PUT /u/password-reset/:token.json`, `POST /theta/signup` and
 * `PUT /theta/activate/:token` (src/routes/auth.ts) verify passwords, send
 * mail and mint sessions WITHOUT calling this file: the only ceiling over
 * them is the shared 300/minute volume limiter in `src/http/rate-limit.ts`,
 * which is keyed on `ip:<request.ip>` — the same claimed address — and has no
 * roof of its own. So a caller who rotates `X-Forwarded-For` gets 300 password
 * verifications a minute per forged address on the legacy login, and D19's
 * per-SUBJECT ceiling does not exist there at all. Extending these buckets
 * over those five handlers is a DECISION and not a patch, which is why it is
 * not made here: the roof's collateral (a large enough flood of claimed-
 * address failures refuses honest sign-ins for the rest of the window) would
 * land on the login page real people use, and that trade has only been taken
 * for /api/v1 so far. Whoever takes it owns both halves.
 *
 * THE DEPLOYMENT PROPERTY THE PER-ADDRESS NUMBERS REST ON is the one stated
 * above: *nothing but our own edge can open a connection to this service,
 * directly or through a proxy that does not append a hop.* The guarantees in
 * the list do NOT rest on it — they were written to hold when it is false,
 * which today it is.
 */

/** One bucket: what it counts and how much of it is allowed. */
export interface Allowance {
  /**
   * FAILED attempts per window from ONE origin (viewer id, or client address).
   * Charged on arrival — the decision has to be made before anything is
   * verified — and refunded by a successful attempt, so what accumulates is
   * failure. The credential-stuffing ceiling.
   */
  perOriginFailure: number;
  /**
   * ATTEMPTS per window from ONE origin, successful or not, NEVER refunded.
   * The ceiling on what one caller can make this server do: sessions minted,
   * argon2id verifications performed, mail sent. See the header for the
   * measurement that says why one refunding counter is not enough.
   */
  perOriginTotal: number;
  /** Failed attempts per window against ONE subject (login, address, user). */
  perSubject: number;
  windowMs: number;
}

/**
 * The numbers, in one table so they can be read against each other rather than
 * hunted through six handlers.
 *
 * They are deliberately generous for a human and hostile to a script: a person
 * who has forgotten their password tries three or four times, and nobody
 * legitimately signs in twenty times in fifteen minutes from one address —
 * except the Next.js proxy, which is why the per-ORIGIN sign-in allowance is
 * the loosest number here and the per-SUBJECT one is the tight one.
 */
export const AUTH_LIMITS = {
  /**
   * `POST /sessions`. The subject is the submitted login.
   *
   * The only bucket where the two origin numbers differ in effect, because it
   * is the only route that reports success back to the limiter: 60 failures,
   * 120 attempts. 120 correct sign-ins from one address in a quarter of an
   * hour is a NAT with a busy morning; it is not a script minting sessions.
   */
  signIn: { perOriginFailure: 60, perOriginTotal: 120, perSubject: 10, windowMs: 15 * 60_000 },
  /** `POST /password-resets`. Sends mail; the subject is the address. */
  passwordReset: { perOriginFailure: 10, perOriginTotal: 20, perSubject: 5, windowMs: 60 * 60_000 },
  /** `POST /password-resets/redeem`. The subject is the token itself. */
  passwordResetRedeem: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 60 * 60_000 },
  /**
   * `POST /login-codes` (OSO-866). Sends mail, so the per-ADDRESS number is
   * `passwordReset`'s. The per-ORIGIN numbers are looser, because this is a
   * routine way to sign in rather than a rare reset, and a school or a mobile
   * carrier puts many members behind one address. It never reports success —
   * refunding only real accounts would make the 429 an enumeration oracle —
   * so `perOriginFailure` is the ceiling that binds.
   */
  loginCode: { perOriginFailure: 30, perOriginTotal: 60, perSubject: 5, windowMs: 60 * 60_000 },
  /**
   * `POST /login-codes/redeem`. The subject is the address. This is the FAST
   * half of the guessing limit and it is per process; the half that has to
   * hold across replicas and restarts — five wrong codes spend a code, ten a
   * day refuse codes for the account — is counted in Postgres by the route.
   */
  loginCodeRedeem: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 60 * 60_000 },
  /**
   * `POST /me/email-change` (OSO-902). Sends mail to an address the caller
   * chose, so `passwordReset`'s numbers; the subject is the new address.
   */
  emailChange: { perOriginFailure: 10, perOriginTotal: 20, perSubject: 5, windowMs: 60 * 60_000 },
  /**
   * `POST /me/account-code` (OSO-1081). Sends mail, though only to the
   * account's own address, so `emailChange`'s numbers; the subject is the
   * account. The code is checked by the act it confirms, under `passwordChange`.
   */
  accountCode: { perOriginFailure: 10, perOriginTotal: 20, perSubject: 5, windowMs: 60 * 60_000 },
  /** `POST /me/email-change/confirm`. The subject is the account; the DB caps are the route's, as for login codes. */
  emailChangeConfirm: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 60 * 60_000 },
  /**
   * `POST /registrations` AND `POST /invite-links/token/{token}/registrations`
   * (and its personal-link twin, OSO-454, which is the same handler).
   * The first sends nothing and creates accounts; the second creates accounts
   * AND sends mail to an address the CALLER chose, which is the mail-cannon
   * shape `passwordReset`'s numbers were picked for. These are already the
   * same numbers, and the subject is the submitted address on both.
   */
  registration: { perOriginFailure: 10, perOriginTotal: 20, perSubject: 5, windowMs: 60 * 60_000 },
  /**
   * `POST /events/{id}/signups` (OSO-785) — the anonymous form on a public
   * event. The same mail-cannon shape as `registration`, so the PER-ADDRESS
   * number is the same: 5 an hour is a person resending and fixing a typo,
   * and it is what bounds the mail any one inbox can be sent.
   *
   * THE PER-ORIGIN NUMBERS ARE NOT `registration`'s, because the audience is
   * not: a sign-up link is shared to a crowd, and a crowd is one address —
   * the venue's Wi-Fi or a carrier NAT, where ten people signing up within the
   * hour is the event working, not an attack (QA hit `registration`'s 10 on a
   * single box). Nothing reports success to this bucket (every 202 looks
   * alike), so every attempt counts against both origin numbers and they are
   * set equal: 60 an hour is a full room signing up over a talk's first
   * minutes, while a script cycling addresses from one origin still stops at
   * 60 mails an hour — and at `PROXIED_FANOUT` times that in total, the
   * ceiling every bucket shares.
   */
  eventSignup: { perOriginFailure: 60, perOriginTotal: 60, perSubject: 5, windowMs: 60 * 60_000 },
  /**
   * `POST /group-creation-requests` (OSO-1499) — the launch page,
   * `/opret-faellesskab`. `eventSignup`'s shape at a larger crowd: at the
   * launch EVERY participant is asked to fill it in on the venue's Wi-Fi, one
   * address, within the same hour. So 200 per origin (both numbers equal,
   * nothing reports success), and 5 per address an hour, which is what bounds
   * the code mails one inbox can be sent. A signed-in creator is keyed on
   * the account, like every signed-in viewer, and the subject is their own
   * address.
   */
  groupCreation: { perOriginFailure: 200, perOriginTotal: 200, perSubject: 5, windowMs: 60 * 60_000 },
  /**
   * `POST /group-creation-requests/preview` and `/redeem` (OSO-1502): the
   * launch page's confirm link, opened and pressed; and `/redeem-code`
   * (OSO-1554), the code typed back into the page instead. The same crowd on
   * the same Wi-Fi as `groupCreation`, each person typing the code once (or
   * looking at the link once and pressing once), so twice its 200 per origin.
   * `activation`'s 40 had the 41st creator at the venue told "for mange
   * forsøg". For the link the subject is the token: 256 random bits that no
   * rate of guessing reaches, so its 10 only stops one link being hammered.
   * For the code it is the address, and 10 an hour is `loginCodeRedeem`'s:
   * the fast half of the guessing limit, the Postgres half (five a code, ten
   * a day an address) being the route's.
   */
  groupCreationConfirm: { perOriginFailure: 400, perOriginTotal: 400, perSubject: 10, windowMs: 60 * 60_000 },
  /**
   * `POST /signup-requests` (open sign-up, 2026-11-27). Every answer is the
   * same 202, so nothing reports success and both origin numbers are equal:
   * `eventSignup`'s 60 an hour (a room signing up after a talk), and 5 per
   * address an hour, which bounds the code mails one inbox can be sent.
   */
  signupRequest: { perOriginFailure: 60, perOriginTotal: 60, perSubject: 5, windowMs: 60 * 60_000 },
  /**
   * `POST /signup-requests/redeem-code`: each of those people typing the code
   * once, so twice the origin numbers; per address `loginCodeRedeem`'s 10,
   * the fast half of the guessing limit (the Postgres half is the route's).
   */
  signupConfirm: { perOriginFailure: 120, perOriginTotal: 120, perSubject: 10, windowMs: 60 * 60_000 },
  /**
   * `POST /name-changes/undo` (drizzle/0200): a name change's "Fortryd" link,
   * pressed. `activation`'s numbers; the subject is the token, which no rate
   * of guessing reaches, so its 10 only stops one link being hammered.
   */
  nameUndo: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 60 * 60_000 },
  /** `POST /registrations/activate`. The subject is the token. */
  activation: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 60 * 60_000 },
  /**
   * `POST /registrations/activation-resend` (OSO-1237). Sends mail, though only
   * to the address the old link went to, so `registration`'s numbers; the
   * subject is the old token, which names that one inbox.
   */
  activationResend: { perOriginFailure: 10, perOriginTotal: 20, perSubject: 5, windowMs: 60 * 60_000 },
  /** `POST /me/password`, `DELETE /me` and the proof step of `POST /me/email-change`. The subject is the signed-in account. */
  passwordChange: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 15 * 60_000 },
  /**
   * `POST /me/identity-verification/app-flow/complete` (OSO-846) — the call
   * that reaches Idura's token endpoint; starting a flow reaches nothing and
   * is not charged. The subject is the signed-in account, and a successful
   * verification refunds, so the point is only that a signed-in loop cannot
   * hammer Idura. Every other route that takes a MitID token shares it
   * (the website's `POST /me/identity-verification` and
   * `POST /me/verified-name/mitid` since OSO-2333, and the two-step reset):
   * one act through several doors, one allowance.
   */
  mitidAppFlow: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 15 * 60_000 },
  /**
   * `POST /me/two-step/totp` (OSO-2223): each start asks the key provider for
   * a data key. The subject is the signed-in account; every start is charged
   * and none is refunded. Its own bucket, so starts never spend the
   * password guesses `passwordChange` counts.
   */
  twoStepEnrol: { perOriginFailure: 20, perOriginTotal: 40, perSubject: 10, windowMs: 15 * 60_000 },
  /**
   * The three WebAuthn options calls (OSO-2224): `POST /sessions/passkey/options`,
   * `POST /two-step/passkey-options` and `POST /me/two-step/passkeys/options`.
   * Each stores a challenge row. A TOTAL-only bucket, never refunded (so the
   * failure count equals the total), and no subject: nobody is named yet on
   * the sign-in. 600 per 15 minutes from one origin is far above any page.
   *
   * NOT UNDER THE SHARED ROOF (`ROOFLESS`): `/login` and every members-only
   * page's sign-in card ask for options on load, so a roof of 25 origins'
   * worth would let a handful of busy addresses (one IPv6 /64, a shared event
   * link) turn passkey autofill off for everybody. The rows clear themselves
   * (five minutes, the options call's own clean-up, the purge), so the roof
   * would protect nothing worth that. Its counters live in a store of their
   * own (`roofless`) so that a claimed-address flood here cannot use the
   * room the roofed buckets' arithmetic counts on.
   */
  passkeyOptions: { perOriginFailure: 600, perOriginTotal: 600, perSubject: 600, windowMs: 15 * 60_000 },
  /**
   * `POST /sessions/passkey` (OSO-2224): `signIn`'s numbers. The subject is the
   * credential id; a signature cannot be guessed, so this only bounds
   * the work one origin can ask for.
   */
  passkeySignIn: { perOriginFailure: 60, perOriginTotal: 120, perSubject: 10, windowMs: 15 * 60_000 },
  /**
   * `POST /client-metrics` (OSO-1616 #20) — not a credential, but the same
   * question: how much one signed-in caller may make this route do. Always
   * signed in, so keyed on the account (every device of it), with no subject.
   * The web client posts at most once a minute while a video plays, plus once
   * when the tab is hidden, so 180 an hour is three tabs' worth; it is what
   * bounds how far one account can push the played-seconds counter.
   */
  clientMetrics: { perOriginFailure: 180, perOriginTotal: 180, perSubject: 180, windowMs: 60 * 60_000 },
} as const satisfies Record<string, Allowance>;

/** Buckets with no shared roof over claimed addresses (see `passkeyOptions`). */
const ROOFLESS: ReadonlySet<AuthBucket> = new Set<AuthBucket>(["passkeyOptions"]);

/**
 * How much more the SHARED ceiling over all CLAIMED addresses allows than one
 * address does. One number, stated rather than tuned, and it is the roof the
 * header's residual section describes.
 *
 * Sized against the corpus this service is migrating: ~101,000 accounts. A
 * generous peak — five per cent of the membership signing in on one day, all
 * of it crammed into the busiest quarter of an hour — is a few hundred
 * sign-ins per window, so 25 x 120 = 3,000 attempts sits an order of magnitude
 * above real traffic while still bounding an attacker who rotates the header
 * to 3,000 argon2id verifications per quarter hour (~0.2 of a core) instead of
 * "as many as the socket will carry". The FAILURE roof, 25 x 60 = 1,500, is
 * further still above organic failure: honest successes refund it.
 */
export const PROXIED_FANOUT = 25;

export type AuthBucket = keyof typeof AUTH_LIMITS;

/**
 * WHAT AN OPERATOR MAY CHANGE WITHOUT A DEPLOY — the open sign-up's two
 * buckets, and nothing else (`RATE_LIMIT_SIGNUP_*`, src/config.ts).
 *
 * WHY THESE TWO EXIST. The roof above was sized for SIGN-INS by a membership
 * that already exists — "five per cent of the membership on one day". The
 * open sign-up has no such membership: a launch on 2026-12-04 expects about
 * 20,000 NEW people in four hours, ~5,000 an hour before retries and typos.
 * In production every anonymous address is CLAIMED (Traefik writes
 * `X-Forwarded-For`; see `addressProvenance`), so every one of them is charged
 * to the roof, and `signupRequest`'s roof is 60 x 25 = 1,500 an hour per
 * process — ~3,000 site-wide on two replicas. The 3,001st honest person of
 * the hour would be told "for mange forsøg", and so would everybody after
 * them until the window rolled. That is the roof's stated collateral (see the
 * header) arriving from honest traffic alone, which it was never sized for.
 *
 * WHY AN ABSOLUTE ROOF, NOT A PER-BUCKET FANOUT. Both would raise it. The
 * fanout is a MULTIPLIER on the per-origin number, so with a fanout knob the
 * roof moves whenever the per-origin number does — and the per-origin number
 * is the other thing a launch wants raised (a school or a carrier NAT is one
 * address). Raising it from 60 to 300 for a crowded Wi-Fi would quietly
 * multiply the site-wide ceiling on argon2id work and mail by five. The roof
 * is the number that BOUNDS COST — hashes computed, mails sent to addresses
 * the caller chose — so it is the number the operator writes, in the unit
 * they will reason in ("attempts an hour, per process"), and it stays where
 * it was put whatever the per-origin number does. `PROXIED_FANOUT` itself
 * stays one constant, stated rather than tuned, for every other bucket.
 *
 * WHAT DOES NOT MOVE:
 *   - the per-SUBJECT number (5 an hour per address for a request, 10 for a
 *     confirm). It bounds the mail any one inbox can be sent and the fast half
 *     of code guessing; neither has anything to do with a crowd. The slow half
 *     of guessing — five wrong a code, ten a day an address — is in Postgres
 *     and does not care about any number here.
 *   - the FAILURE roof's meaning. It keeps the bucket's own failure-to-total
 *     ratio (1:1 for both, since both origin numbers are equal), so it is
 *     raised with the total roof and still never refunded below zero. For
 *     `signupRequest` nothing ever reports success, so the failure roof binds
 *     exactly as the total does; for `signupConfirm` a right code refunds it,
 *     so it keeps meaning "wrong codes, site-wide".
 *   - the order of the checks, decide-then-charge, the two stores.
 *
 * WHAT RAISING THE ROOF COSTS, AND WHY IT IS STILL A ROOF. Every allowed
 * request is one argon2id (64 MiB, ~50-150 ms, through `admitPasswordWork`,
 * which bounds how many run at once, NOT how many an hour) and one code mail
 * via Resend, to an address the caller wrote. At R per process and N
 * replicas, an attacker rotating the header can buy R x N of each an hour,
 * honest traffic included in the same R x N. That is still a fixed number —
 * the property the header asks of a roof — it is simply a larger one, chosen
 * for one day by somebody who can see the replica count. Set it back when the
 * launch is over.
 *
 * THE ELASTIC STORE GROWS WITH IT: a raised roof lets more claimed-address
 * attempts create keys, so `elasticCapacity()` adds their room on top of
 * `MAX_ELASTIC_ENTRIES` rather than let the arithmetic there go stale.
 */
const OPERATOR_TUNING = {
  signupRequest: { perOrigin: "RATE_LIMIT_SIGNUP_REQUEST_PER_ORIGIN", roof: "RATE_LIMIT_SIGNUP_REQUEST_ROOF" },
  signupConfirm: { perOrigin: "RATE_LIMIT_SIGNUP_CONFIRM_PER_ORIGIN", roof: "RATE_LIMIT_SIGNUP_CONFIRM_ROOF" },
} as const satisfies Partial<Record<AuthBucket, { perOrigin: string; roof: string }>>;

type TunableBucket = keyof typeof OPERATOR_TUNING;

function isTunable(bucket: AuthBucket): bucket is TunableBucket {
  return Object.hasOwn(OPERATOR_TUNING, bucket);
}

/** A bucket's numbers as this process will apply them: the table, then the operator's. */
export interface EffectiveLimits {
  allowance: Allowance;
  /** The shared ceiling over every claimed address: attempts. */
  roofTotal: number;
  /** The shared ceiling over every claimed address: net failures. */
  roofFailure: number;
}

/**
 * The table's numbers with the operator's overrides applied. For every bucket
 * but the two above, and for those two with nothing set, it is exactly
 * `AUTH_LIMITS[bucket]` and `x PROXIED_FANOUT` — what this file did before.
 */
export function effectiveLimits(bucket: AuthBucket): EffectiveLimits {
  const table: Allowance = AUTH_LIMITS[bucket];
  const ratio = table.perOriginFailure / table.perOriginTotal;
  let allowance = table;
  let roofTotal = table.perOriginTotal * PROXIED_FANOUT;
  let roofFailure = table.perOriginFailure * PROXIED_FANOUT;
  if (isTunable(bucket)) {
    const names = OPERATOR_TUNING[bucket];
    const cfg = config();
    const perOrigin = cfg[names.perOrigin];
    if (perOrigin != null) {
      allowance = {
        ...table,
        perOriginTotal: perOrigin,
        perOriginFailure: Math.max(1, Math.round(perOrigin * ratio)),
      };
    }
    // Deliberately NOT derived from `perOrigin`: see "why an absolute roof".
    const roof = cfg[names.roof];
    if (roof != null) {
      roofTotal = roof;
      roofFailure = Math.max(1, Math.round(roof * ratio));
    }
  }
  return { allowance, roofTotal, roofFailure };
}

interface Counter {
  count: number;
  resetAt: number;
}

/**
 * THE FIXED STORE. Every key in it is spelled out in this file: `xf:<bucket>`
 * and `xt:<bucket>` (the roofs over all claimed addresses) and `xo:<kind>:
 * <bucket>` (the three overflow counters). Five per bucket, and no caller can
 * add another — so there is no capacity policy here,
 * and therefore nothing an attacker can make this store forget. That is the
 * whole reason it is a separate map: the counters that MUST hold are the ones
 * whose cardinality this file controls.
 */
const fixed = new Map<string, Counter>();

/**
 * THE ELASTIC STORE. Keys a caller brings: `of:`/`ot:` per origin (a viewer id
 * or an address) and `s:` per subject. Cardinality is not ours to bound, so
 * capacity is.
 */
const elastic = new Map<string, Counter>();

/**
 * How many caller-chosen counters may exist at once. About 90 bytes an entry
 * with the Map's own overhead.
 *
 * SIZED ABOVE WHAT THE CEILINGS THEMSELVES PERMIT, which is the property worth
 * having: a request that is refused creates no key at all (see
 * `chargeAuthAttempt`), so keys can only be created by ALLOWED attempts, and
 * the roofs cap allowed attempts from claimed addresses per window at
 * `perOriginTotal x PROXIED_FANOUT` — 3,000 for signIn, 5,000 for
 * groupCreation, 10,000 for groupCreationConfirm, 3,000 for passkeySignIn,
 * 500 to 1,500 for the other anonymous buckets. At three fresh keys an attempt
 * (origin total, origin failure, subject) that is ~9,000 live entries from the
 * 15-minute signIn roof, ~15,000 from groupCreation's, ~30,000 from
 * groupCreationConfirm's, ~9,000 from passkeySignIn's (OSO-2224) and ~16,000
 * from the other 60-minute buckets: ~79,000 of the 100,000. passkeyOptions
 * (OSO-2224) has no roof and so no place in this sum: its counters live in
 * their own store (`roofless`, `MAX_ROOFLESS_ENTRIES`). A claimed-address flood
 * therefore cannot saturate this store, with room left
 * for observed addresses and signed-in viewers. Saturation needs a genuinely
 * distributed attacker holding tens of thousands of real source addresses,
 * which is exactly the case where failing closed is the right answer.
 * (~9 MB at 100,000.)
 */
export const MAX_ELASTIC_ENTRIES = 100_000;

/** Fresh keys one allowed attempt can create: origin total, origin failure, subject. */
const KEYS_PER_ATTEMPT = 3;

/**
 * `MAX_ELASTIC_ENTRIES`, plus the room an operator's raised roof needs.
 *
 * The arithmetic above holds for the TABLE's roofs. A raised sign-up roof
 * lets that many more claimed-address attempts through a window, each able to
 * create three keys, and without this a large enough raise would let a
 * claimed-address flood saturate the store after all — and saturation sends
 * every NEW honest address to one shared overflow counter with a single
 * address's allowance, which on a launch day is the outage this was meant to
 * prevent. So the store grows with the roof: at the defaults this is exactly
 * `MAX_ELASTIC_ENTRIES`; at the largest roof config accepts (100,000) about
 * 27 MB more per bucket raised that far. Lowering a roof never shrinks it
 * below the constant.
 */
export function elasticCapacity(): number {
  let extra = 0;
  for (const bucket of Object.keys(OPERATOR_TUNING) as TunableBucket[]) {
    const raised = effectiveLimits(bucket).roofTotal - AUTH_LIMITS[bucket].perOriginTotal * PROXIED_FANOUT;
    if (raised > 0) extra += KEYS_PER_ATTEMPT * raised;
  }
  return MAX_ELASTIC_ENTRIES + extra;
}

/**
 * Sweeping a full store is O(n). Under saturation every request would ask for
 * one, so a failed sweep buys a second of quiet before the next attempt; the
 * cost of the staleness is that an entry may sit expired for up to a second
 * before its slot is reused.
 */
const SWEEP_COOLDOWN_MS = 1_000;
let nextSweepAt = 0;

/**
 * THE ROOFLESS STORE (OSO-2224): the per-origin counters of the `ROOFLESS`
 * buckets. No roof bounds how many claimed addresses can make keys here, so
 * they are kept out of `elastic`, whose size the arithmetic above bounds;
 * a full store sends a NEW origin to the bucket's overflow counter (one
 * origin's allowance, shared), exactly as `elastic` does, and touches no
 * other bucket. 50,000 entries is 25,000 origins in one window (two keys
 * each), ~4.5 MB.
 */
const roofless = new Map<string, Counter>();
export const MAX_ROOFLESS_ENTRIES = 50_000;
let nextRooflessSweepAt = 0;

/** Test seam. The suite runs every file in one process; buckets are global. */
export function resetAuthRateLimits(): void {
  fixed.clear();
  elastic.clear();
  roofless.clear();
  nextSweepAt = 0;
  nextRooflessSweepAt = 0;
}

/** Test seam: how full each store is, so the capacity path can be proven. */
export function authRateLimitStoreSizes(): { fixed: number; elastic: number } {
  return { fixed: fixed.size, elastic: elastic.size };
}

/**
 * `RATE_LIMIT_ENABLED` — the same switch the shared limiter reads, so the
 * suite is not asserting a limiter by accident in every file and the one test
 * that wants it turns it on explicitly. Defaults to on outside `NODE_ENV=test`.
 */
function enabled(): boolean {
  return config().rateLimitEnabled;
}

/**
 * Drop what has expired. Expiry and a SUCCESSFUL sign-in clearing its own
 * subject bucket (`clearSubject`) are the only two ways an entry leaves either
 * store: nothing here evicts a counter that is still holding budget.
 */
function sweepExpired(now: number): void {
  for (const [key, counter] of elastic) {
    if (counter.resetAt <= now) elastic.delete(key);
  }
  for (const [key, counter] of fixed) {
    if (counter.resetAt <= now) fixed.delete(key);
  }
}

/**
 * One counter, resolved: which store holds it, under what name, with what
 * ceiling, and whether it is SHARED — a roof or an overflow counter that
 * stands in for many callers, which changes what a success is allowed to do to
 * it (see `clearSubject`).
 */
interface Site {
  store: Map<string, Counter>;
  key: string;
  max: number;
  shared: boolean;
}

function fixedSite(key: string, max: number): Site {
  return { store: fixed, key, max, shared: true };
}

/**
 * Resolve a caller-chosen key to its own counter, or — when the store is full
 * of LIVE counters — to the shared overflow counter for its class.
 *
 * Not evicting: whatever policy chose the victim, evicting a live counter
 * gives back the budget it was holding, and the caller filling the store is
 * the caller choosing the victim. Refusing to allocate is the same bound on
 * memory with the opposite failure direction: the newcomer shares a small
 * budget instead of the incumbent losing theirs.
 *
 * A key that is already present resolves to itself even if it has expired: the
 * slot is spent either way, so reusing it costs nothing.
 *
 * The capacity is checked per key rather than per attempt, so one attempt can
 * overshoot the capacity by at most the two other keys it resolves.
 */
function elasticSite(key: string, max: number, overflow: string, now: number, bucket: AuthBucket): Site {
  if (ROOFLESS.has(bucket)) return rooflessSite(key, max, overflow, now);
  if (elastic.has(key)) return { store: elastic, key, max, shared: false };
  // The constant first: below it there is nothing to compute.
  if (elastic.size >= MAX_ELASTIC_ENTRIES && elastic.size >= elasticCapacity()) {
    if (now >= nextSweepAt) {
      sweepExpired(now);
      nextSweepAt = now + SWEEP_COOLDOWN_MS;
    }
    if (elastic.size >= elasticCapacity()) return fixedSite(overflow, max);
  }
  return { store: elastic, key, max, shared: false };
}

/** The `ROOFLESS` buckets' counters: `elasticSite`'s rule over their own store. */
function rooflessSite(key: string, max: number, overflow: string, now: number): Site {
  if (roofless.has(key)) return { store: roofless, key, max, shared: false };
  if (roofless.size >= MAX_ROOFLESS_ENTRIES) {
    if (now >= nextRooflessSweepAt) {
      for (const [k, counter] of roofless) if (counter.resetAt <= now) roofless.delete(k);
      nextRooflessSweepAt = now + SWEEP_COOLDOWN_MS;
    }
    if (roofless.size >= MAX_ROOFLESS_ENTRIES) return fixedSite(overflow, max);
  }
  return { store: roofless, key, max, shared: false };
}

/**
 * Would this counter refuse? Returns the seconds to wait, or null.
 *
 * READ-ONLY, deliberately: nothing is created and nothing is charged, so a
 * decision can be taken across every counter that applies before any of them
 * is touched.
 */
function peek(site: Site, now: number): number | null {
  const existing = site.store.get(site.key);
  if (!existing || existing.resetAt <= now) return null;
  if (existing.count < site.max) return null;
  return Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
}

/** Take one unit. Only ever called after every `peek` has passed. */
function charge(site: Site, windowMs: number, now: number): void {
  const existing = site.store.get(site.key);
  if (!existing || existing.resetAt <= now) {
    site.store.set(site.key, { count: 1, resetAt: now + windowMs });
    return;
  }
  existing.count += 1;
}

/**
 * Give one unit back.
 *
 * Used by a SUCCESSFUL sign-in to refund its own attempt against the origin
 * FAILURE bucket (and the shared failure roof, when the address was a claim) —
 * see `chargeAuthAttempt`. It refunds ONE unit and never removes the counter:
 * an attacker who holds one valid credential must not be able to clear a
 * bucket they have spent on somebody else's accounts.
 *
 * IT NEVER TOUCHES THE TOTAL BUCKET. That is the whole point of there being
 * two: a success is free of the failure budget and is still counted against
 * the work budget.
 */
function refund(site: Site): void {
  const existing = site.store.get(site.key);
  if (!existing || existing.resetAt <= Date.now()) return;
  existing.count = Math.max(0, existing.count - 1);
}

/**
 * A correct password clears the SUBJECT bucket, so somebody who mistypes twice
 * and then gets it right is not carrying a counter around.
 *
 * Unless the bucket is shared: under saturation the subject resolves to the
 * per-bucket overflow counter, which stands for every subject that could not
 * be given one of its own; clearing that would let one throwaway credential
 * wipe a budget spent on other people's accounts — the same thing `refund`
 * refuses to do. One unit back, no more.
 */
function clearSubject(site: Site): void {
  if (site.shared) refund(site);
  else site.store.delete(site.key);
}

/**
 * The subject, hashed.
 *
 * The map holds a truncated sha256 rather than the address itself so that a
 * heap dump, a debugger or a future log line of this structure is not a list
 * of every address that tried to sign in. Truncation to 128 bits is ample —
 * this is a bucket name, not a credential.
 */
function subjectKey(bucket: AuthBucket, subject: string): string {
  const digest = createHash("sha256")
    .update(bucket)
    .update("\n")
    .update(subject.trim().toLowerCase())
    .digest("hex")
    .slice(0, 32);
  return `s:${bucket}:${digest}`;
}

/**
 * The four origin counters an attempt can consume.
 *
 * `failure`/`total` are this caller's own. `sharedFailure`/`sharedTotal` are
 * the roof over every CLAIMED address at once and are null when there is
 * nothing to roof: a signed-in viewer (keyed on the user id, which no header
 * can change) or an address this process observed on its own socket.
 */
interface OriginCounters {
  /** Refunded by a success. */
  failure: string;
  /** Never refunded. */
  total: string;
  sharedFailure: string | null;
  sharedTotal: string | null;
}

function originCounters(bucket: AuthBucket, request: FastifyRequest): OriginCounters {
  const id = request.viewer.id;
  if (id != null) {
    return {
      failure: `of:${bucket}:u:${id}`,
      total: `ot:${bucket}:u:${id}`,
      sharedFailure: null,
      sharedTotal: null,
    };
  }
  const claimed = addressProvenance(request) === "claimed";
  return {
    failure: `of:${bucket}:ip:${request.ip}`,
    total: `ot:${bucket}:ip:${request.ip}`,
    // ONE key for every claimed address, deliberately: an attacker choosing
    // the key is an attacker choosing the bucket, so the roof must not be
    // keyed on anything they wrote.
    sharedFailure: claimed ? `xf:${bucket}` : null,
    sharedTotal: claimed ? `xt:${bucket}` : null,
  };
}

function refuse(retryAfter: number): never {
  throw new Problem("rateLimited", {
    message: t(httpMessages).tooManyAttempts(retryAfter),
    retryAfter,
  });
}

/**
 * A handle on the ONE subject bucket this attempt consumed, so the route can
 * say whether the attempt succeeded. `POST /sessions` calls `succeeded()` on a
 * correct password and nothing on a wrong one.
 */
export interface AuthAttempt {
  succeeded(): void;
}

const NO_OP: AuthAttempt = { succeeded: () => {} };

/**
 * Charge one attempt against every bucket that applies, or throw `429` with
 * `Retry-After` and `meta.retryAfter` (D19, §1.5).
 *
 * FIVE COUNTERS AT MOST, IN THIS ORDER, AND THE ORDER IS DELIBERATE:
 *
 *   1. the caller's own ORIGIN TOTAL   (never refunded)
 *   2. the caller's own ORIGIN FAILURE (refunded by `succeeded()`)
 *   3. the SHARED roof over all claimed addresses, total then failure, and
 *      only for an address that came out of a header
 *   4. the SUBJECT
 *
 * ORIGIN BEFORE SUBJECT: a caller who has already exhausted their own
 * allowance must not be able to keep burning down a victim's subject bucket
 * with requests that were going to be refused anyway — charging the subject
 * first would make the lockout vector cheaper than the attack it defends
 * against. OWN BEFORE SHARED, for the same shape of reason: a caller who is
 * already over their own ceiling must not go on spending everybody else's.
 *
 * DECIDE FIRST, THEN CHARGE — every counter is resolved and PEEKED before any
 * of them is charged, and an attempt that is going to be refused touches
 * nothing at all. The order above is the order of the peek, so which ceiling
 * is reported (and its `Retry-After`) is unchanged.
 *
 * That is a correctness property, not a tidy-up. When each counter was charged
 * as it was reached, a request the roof was about to refuse had ALREADY
 * inserted two fresh keys of its own, so refused traffic grew the counter
 * store without bound and drove it into eviction — which is how the roof used
 * to get deleted. See the header. It also means a refused caller can no longer
 * deepen a victim's subject lockout for free.
 *
 * `subject` is `null` where the route has no identifier to key on. The origin
 * buckets still apply.
 */
export function chargeAuthAttempt(
  request: FastifyRequest,
  bucket: AuthBucket,
  subject: string | null,
): AuthAttempt {
  if (!enabled()) return NO_OP;
  // The table's numbers, or the operator's for the two sign-up buckets.
  const { allowance: limits, roofTotal, roofFailure } = effectiveLimits(bucket);
  const origin = originCounters(bucket, request);
  const now = Date.now();

  // Resolved in refusal order. The roofs are FIXED-store sites by
  // construction: `xf:`/`xt:` are two keys per bucket and nothing a caller
  // sends can add another, which is why they can live somewhere with no
  // capacity policy and therefore no eviction.
  const total = elasticSite(origin.total, limits.perOriginTotal, `xo:ot:${bucket}`, now, bucket);
  const failure = elasticSite(origin.failure, limits.perOriginFailure, `xo:of:${bucket}`, now, bucket);
  const sites: Site[] = [total, failure];

  let sharedFailure: Site | null = null;
  if (origin.sharedTotal != null && origin.sharedFailure != null && !ROOFLESS.has(bucket)) {
    sharedFailure = fixedSite(origin.sharedFailure, roofFailure);
    sites.push(fixedSite(origin.sharedTotal, roofTotal), sharedFailure);
  }

  const named = subject == null ? "" : subject.trim();
  const subjectSite =
    named === ""
      ? null
      : elasticSite(subjectKey(bucket, named), limits.perSubject, `xo:s:${bucket}`, now, bucket);
  if (subjectSite != null) sites.push(subjectSite);

  for (const site of sites) {
    const retryAfter = peek(site, now);
    if (retryAfter !== null) refuse(retryAfter);
  }
  for (const site of sites) charge(site, limits.windowMs, now);

  const refundOrigin = (): void => {
    refund(failure);
    if (sharedFailure != null) refund(sharedFailure);
  };

  if (subjectSite == null) return { succeeded: refundOrigin };

  return {
    succeeded: () => {
      clearSubject(subjectSite);
      refundOrigin();
    },
  };
}
