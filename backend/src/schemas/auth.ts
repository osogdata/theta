import { z } from "zod";
import { VerificationCompletedSchema } from "./identity-verification.ts";
import { VerifiedNameOfferSchema } from "./verified-names.ts";
import {
  confirmedAdultField,
  entityId,
  MAX_PASSWORD,
  MIN_PASSWORD,
  passwordField,
  timestamp,
} from "./common.ts";
import { MeSchema, UserSummarySchema } from "./user.ts";
import { t } from "../lib/i18n.ts";
import authMessages from "../messages/auth.ts";

/**
 * Authentication — spec §2.1 #3-#9 and #11.
 *
 * Sign in, sign out, the session list, password reset, signup, activation,
 * password change and MitID. Every one of them was designed in §2.1 and none
 * of them existed on `/api/v1` until this slice; §4.1 Step 4 deletes
 * `/theta/*`, so without these nobody can log in after the cutover.
 *
 * What these schemas are careful about is not shape. A request schema on this
 * surface is also an ORACLE surface. Two rules are applied here and restated at
 * each route:
 *
 *  1. **A failure must not distinguish "no such account" from "wrong
 *     password", or "already registered" from "not registered".** That is a
 *     property of the HANDLERS, but the schemas must not undo it — which is
 *     why `login` below is a plain bounded string and not `z.email()`. A
 *     stricter schema would answer `422` for `not-an-address` and `401` for
 *     `nobody@example.com`, and while neither reveals whether an account
 *     exists, the difference is a free signal about the parser that a uniform
 *     answer simply does not give.
 *  2. **Emailed tokens travel in POST BODIES, not paths** (§2.1's own note).
 *     A token in a path is a token in every access log, proxy cache and
 *     `Referer` header between the client and here. The one exception the spec
 *     grants — `GET /invites/token/{token}` — is a landing page that must work
 *     before there is a client at all; a password reset has a form in front of
 *     it and needs no such thing.
 */

/**
 * The password rules live in `common.ts` — `schemas/invites.ts` needs them for
 * the open-link signup body (OSO-409), and reaching into THIS file for them
 * pulled every auth schema into that module's graph, which changed what the
 * OpenAPI dump emitted for unrelated operations. Re-exported here because
 * every existing caller reads them from this file.
 */
export { MAX_PASSWORD, MIN_PASSWORD, passwordField };

/**
 * An emailed token: activation, password reset.
 *
 * `[a-f0-9]{64}` is what `mintEmailToken()` produces (§2.1: "tokens are hex")
 * and it is NOT enforced here, for the same reason `src/routes/v1/invites.ts`
 * does not shape-check an invite token: a malformed token must get the SAME
 * answer as a well-formed one that names nothing, or the difference tells a
 * guesser which half they got wrong. The only bound is a sanity cap so the
 * hash function is never handed a megabyte.
 */
export const emailTokenField = (): z.ZodString => z.string().min(1).max(512);

/* #3, in. */

export const LoginBodySchema = z
  .strictObject({
    /**
     * THE ACCOUNT'S EMAIL. The field keeps the name `login` because that is
     * what §2.1 writes and what the form field has always been called on the
     * wire — but ruling O-22 removed the username arm from
     * `findLoginCandidate`, so an address is the only thing that can match.
     */
    login: z.string().min(1).max(320),
    password: z.string().min(1).max(MAX_PASSWORD),
  })
  .meta({ id: "LoginBody" });

/* #3, out. */

/**
 * The bearer half of D6's "one row, two carriers".
 *
 * The token is in the BODY because the Expo binary has no cookie jar; the
 * cookie is set on the same response because the browser ignores the body.
 * They are the same `sessions` row, so `DELETE /sessions/{id}` revokes either.
 *
 * A WEB CLIENT MUST NOT PERSIST THIS. The cookie is `HttpOnly` precisely so
 * that no script can read the session credential; copying the body's `token`
 * into `localStorage` hands it back to every XSS the CSP does not stop. It is
 * here for the client that cannot use a cookie at all.
 */
/** Absent when the request carried `Origin`: see `bodyToken` in src/auth/session.ts (OSO-1616). */
const bodyTokenField = () =>
  z
    .string()
    .optional()
    .describe(
      "The session credential, for a client with no cookie jar. LEFT OUT when the request " +
        "carries an `Origin` header (a browser): the `_t` cookie is that client's carrier.",
    );

export const SessionCredentialsSchema = z
  .object({
    /**
     * THE `sessions` ROW this credential is. It is the address of the resource
     * — `DELETE /sessions/{sessionId}` — which is what makes the `201`'s
     * `Location` header point at something real, and what lets a client
     * recognise itself in `GET /sessions` without a second round trip.
     *
     * It is not a secret and not a credential: knowing an id buys nothing,
     * because every operation on one carries `WHERE user_id = <viewer>`.
     */
    sessionId: entityId("session"),
    token: bodyTokenField(),
    expiresAt: timestamp(),
  })
  .meta({ id: "SessionCredentials" });

/**
 * What a successful sign-in, activation or redeemed reset answers with.
 *
 * It carries the whole `Me` document rather than a bare id, so the client that
 * just signed in does not have to make a second call to render its first
 * screen — the badge counters and the global capabilities are exactly what the
 * header needs on first paint, and `GET /me` is the one hoisted composite
 * (§0.1.4) for that reason.
 */
export const AuthenticatedSessionSchema = z
  .object({
    sessionId: entityId("session"),
    token: bodyTokenField(),
    expiresAt: timestamp(),
    /**
     * OSO-2223 (D4): the account has two-step, so this session is PENDING:
     * every route but the two-step ones answers `403 twoStepRequired` until
     * `POST /two-step/verify` passes. `user` then carries the identity
     * (id, name, email, avatar, appearance) and nothing else: badges zero,
     * no experiments, no capabilities. Read `GET /me` once verified.
     */
    twoStepRequired: z.boolean(),
    user: MeSchema,
  })
  .meta({ id: "AuthenticatedSession" });

/**
 * What redeeming a login LINK answered (OSO-1056). The links went 2026-12-01
 * and `POST /login-links/redeem` only answers 410 now; the schema stays so
 * the contract an installed app was built against is unchanged.
 */
export const LoginLinkSessionSchema = AuthenticatedSessionSchema.extend({
  redirect: z.string().nullable(),
}).meta({ id: "LoginLinkSession" });

/* The session list. */

/**
 * One live session — §2.1's `GET /sessions`, which exists on NEITHER surface
 * today. A user who cannot see or revoke their own sessions has no answer at
 * all to a stolen cookie: the only remedy is a password reset, which is a
 * bigger hammer than "sign out that old phone".
 *
 * WHAT IS NOT HERE: the token, and any hash of it. A list that carried a
 * credential per row would be the invite-list mistake (A9) repeated on the
 * session table — one screen handing its reader the means to BE every listed
 * device.
 */
export const SessionSchema = z
  .object({
    id: entityId("session"),
    createdAt: timestamp(),
    /**
     * When this session was last used. `null` for one that has not made a
     * request since it was minted — `resolveSession` stamps it at most once
     * every fifteen minutes, so it is a "roughly when", not an audit log.
     */
    lastSeenAt: timestamp().nullable(),
    expiresAt: timestamp(),
    /**
     * The `User-Agent` the session was created with, verbatim and unparsed.
     *
     * Unparsed on purpose: turning it into "iPhone · Safari" is a lookup table
     * that goes stale and mislabels the device somebody is trying to
     * recognise. The raw string is ugly and it is correct.
     */
    userAgent: z.string().nullable(),
    /** The address it was created from. The caller's own data, about itself. */
    ipAddress: z.string().nullable(),
    /** True for the session that is making THIS request. */
    isCurrent: z.boolean(),
    can: z
      .object({
        /**
         * D11: computed by the same predicate `DELETE /sessions/{id}` enforces
         * — "this row is mine". True for every row this collection can return,
         * because the query cannot return anybody else's; it is published so a
         * client renders the button from the contract rather than from an
         * assumption, and so the correspondence is testable in both
         * directions.
         *
         * Revoking the CURRENT session is allowed and is simply a logout.
         */
        revoke: z.boolean(),
      })
      .meta({ id: "SessionCapabilities" }),
  })
  .meta({ id: "Session" });

export type Session = z.infer<typeof SessionSchema>;

/* #5 / #6. */

export const PasswordResetRequestBodySchema = z
  .strictObject({
    /** An email address. See `LoginBodySchema.login` for why it is not typed. */
    login: z.string().min(1).max(320),
  })
  .meta({ id: "PasswordResetRequestBody" });

export const PasswordResetRedeemBodySchema = z
  .strictObject({
    token: emailTokenField(),
    password: passwordField(),
  })
  .meta({ id: "PasswordResetRedeemBody" });

/* Login with a code from an email (OSO-866). */

export const LoginCodeRequestBodySchema = z
  .strictObject({
    /** An email address. Untyped for the reason `LoginBodySchema.login` is. */
    email: z.string().min(1).max(320),
    /**
     * IGNORED since 2026-12-01. Both shaped the mail's login link (OSO-1056),
     * which the mail no longer carries. Still accepted because the object is
     * strict: an installed app sends `client: "app"`, and refusing it would
     * break that app's code login.
     */
    redirect: z.string().nullish(),
    client: z.enum(["app", "web"]).nullish(),
  })
  .meta({ id: "LoginCodeRequestBody" });

export const LoginCodeRedeemBodySchema = z
  .strictObject({
    email: z.string().min(1).max(320),
    /**
     * The six digits from the mail. Not shape-checked beyond a sanity cap:
     * spaces are dropped server-side (the mail sets the code with letter
     * spacing, and a copy can carry them), and anything else is simply a
     * wrong code, with the same answer as every other wrong code.
     */
    code: z.string().min(1).max(32),
  })
  .meta({ id: "LoginCodeRedeemBody" });

/**
 * A mailed token, in the body. Named for the login link it was made for (gone
 * 2026-12-01); the event sign-up and group-creation redeems still take it, and
 * the name is the OpenAPI component's, so it stays.
 */
export const LoginLinkRedeemBodySchema = z
  .strictObject({
    token: emailTokenField(),
  })
  .meta({ id: "LoginLinkRedeemBody" });

/**
 * PROOF THAT THE PERSON AT THE KEYBOARD IS THE ACCOUNT HOLDER, not just the
 * holder of a cookie (`requireAccountProof`). Without it a stolen session
 * becomes a stolen ACCOUNT in one request, and the theft survives the owner
 * revoking every session. One of the two, and the account decides which:
 */
const accountProof = {
  /** For an account that has a password. A code is no way round it. */
  currentPassword: z.string().min(1).max(MAX_PASSWORD).optional(),
  /**
   * For an account with NO password (`Me.hasPassword` false, OSO-1081): the
   * six digits `POST /me/account-code` mailed to the account's CURRENT
   * address, spent by the act it confirms. Spaces dropped, as for a login code.
   */
  emailCode: z.string().min(1).max(32).optional(),
};

/* Change my address (OSO-902). */

export const EmailChangeRequestBodySchema = z
  .strictObject({
    /** The NEW address. Trimmed and stored as typed; uniqueness is case-insensitive. */
    email: z.string().trim().email({ error: () => t(authMessages).invalidEmail }).max(320),
    /**
     * Proof of the CURRENT owner (OSO-1081): the code to the new address only
     * proves the new address, so without this any session could move the
     * account to its own mailbox and take it over.
     */
    ...accountProof,
  })
  .meta({ id: "EmailChangeRequestBody" });

export const EmailChangeConfirmBodySchema = z
  .strictObject({
    /** The six digits mailed to the new address; spaces dropped, as for a login code. */
    code: z.string().min(1).max(32),
  })
  .meta({ id: "EmailChangeConfirmBody" });

/* #7 / #8. */

/**
 * OPEN SIGN-UP (`POST /signup-requests`, 2026-11-27): the invitation form's
 * fields without the invitation. The address is lowercased here, as it is
 * stored and looked up.
 */
export const SignupRequestBodySchema = z
  .strictObject({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email({ error: () => t(authMessages).invalidEmail })
      .max(320),
    firstName: z.string().trim().min(1, { error: () => t(authMessages).enterFirstName }).max(255),
    lastName: z.string().trim().min(1, { error: () => t(authMessages).enterLastName }).max(255),
    password: passwordField(),
    confirmedAdult: confirmedAdultField(),
    /**
     * "Send igen" from the same browser (2026-12-08): the key an earlier 202
     * gave it. While that key has a live request for the address, the answer
     * is the SAME key and its earlier codes keep working (at most three);
     * otherwise it is ignored and a new key is minted. Optional: a client
     * that never sends it gets today's behaviour.
     */
    request: z.string().min(1).max(256).optional(),
  })
  .meta({ id: "SignupRequestBody" });

/** `POST /signup-requests/redeem-code`: the code from the mail, with the address it went to. */
export const SignupCodeBodySchema = z
  .strictObject({
    email: z.string().trim().toLowerCase().max(320),
    /** The key `POST /signup-requests` answered this browser with. */
    request: z.string().min(1).max(256),
    /** As on `POST /login-codes/redeem`: spaces are dropped, anything else is a wrong code. */
    code: z.string().min(1).max(32),
    /**
     * "Inviter en ven" (2026-12-04): the personal invitation link the sign-up
     * started from. A NEW account records its creator as the inviter, who is
     * told as the link's own sign-up would tell them. A dead or unknown link
     * is ignored: the account is made all the same.
     */
    personalLink: z.string().min(1).max(256).optional(),
  })
  .meta({ id: "SignupCodeBody" });

/**
 * `POST /signup-requests`' answer: a random key for this browser alone, the
 * same shape for every address. The code is spent only with it.
 */
export const SignupRequestKeySchema = z.object({ request: z.string() }).meta({ id: "SignupRequestKey" });

export const RegistrationBodySchema = z
  .strictObject({
    email: z.string().email({ error: () => t(authMessages).invalidEmail }).max(320),
    /**
     * FIRST AND LAST NAME, AS TWO FIELDS (OSO-430). `signup_controller.rb:41`
     * asked for one string and refined "at least two words", which a double
     * first name can only satisfy by lying about where its boundary is. Two
     * required fields ask for exactly what is stored, and the `422` still
     * names the specific field the form should mark.
     */
    firstName: z.string().trim().min(1, { error: () => t(authMessages).enterFirstName }).max(255),
    lastName: z.string().trim().min(1, { error: () => t(authMessages).enterLastName }).max(255),
    password: passwordField(),
    /**
     * REGISTRATION IS INVITE-ONLY, and that is the OBSERVED PRODUCTION STATE
     * rather than a decision made here (quirk A2):
     * `SiteSetting.allow_new_registrations` reads FALSE on the live instance,
     * and the signup page renders "Kun via invitation" without a token.
     *
     * It is nullable-optional rather than required because the CONTRACT is
     * "signup, which currently requires an invitation": a future open
     * registration is a policy change in the handler, not a new operation.
     */
    inviteToken: emailTokenField().nullable().optional(),
    confirmedAdult: confirmedAdultField(),
  })
  .meta({ id: "RegistrationBody" });

export const RegistrationSchema = z
  .object({
    user: UserSummarySchema,
    /**
     * `null` when the account still has to be activated. Today it never is —
     * an invited address is already proven, so the account is created active
     * and signed in (the plugin's own reasoning, `signup_controller.rb:47`) —
     * but the field exists so that turning activation on is a policy change
     * and not a contract break.
     */
    session: SessionCredentialsSchema.nullable(),
    requiresActivation: z.boolean(),
  })
  .meta({ id: "Registration" });

/**
 * `password` IS FOR THE ACCOUNT THAT DOES NOT HAVE ONE YET, and it is optional
 * because most accounts do.
 *
 * The open-link signup (OSO-409) deliberately does not take a password on its
 * public form: the form is filled in by whoever holds the link, who may not be
 * the person whose address they typed. So the credential is set HERE, by
 * whoever opened the mail — the one party the address has been proved to.
 * Activating an account with no credential and no `password` is refused rather
 * than producing an account nobody can sign into.
 */
export const ActivationBodySchema = z
  .strictObject({
    token: emailTokenField(),
    password: passwordField().optional(),
  })
  .meta({ id: "ActivationBody" });

/**
 * OSO-1237: the activation link asked about, or asked to be sent again. The
 * token is all the caller gives — never an address: a new link goes where the
 * old one went.
 */
export const ActivationLinkBodySchema = z
  .strictObject({ token: emailTokenField() })
  .meta({ id: "ActivationLinkBody" });

/**
 * `next` is the `?next=` the expired link's page was opened with — a Messenger
 * claim page (OSO-1016) puts one on its activation mail, and the token does
 * not hold it. Only a same-site path is carried onto the new link; anything
 * else is dropped, never refused (`landingPath`, login-codes.ts).
 */
export const ActivationResendBodySchema = z
  .strictObject({ token: emailTokenField(), next: z.string().nullish() })
  .meta({ id: "ActivationResendBody" });

/**
 * `usable`: choose a password. `expired`: unused and out of time, on an account
 * that is still waiting — a new link may be sent. `spent`: the account is
 * already active, or this link was used; sign in instead.
 */
export const ActivationStatusSchema = z
  .object({ status: z.enum(["usable", "expired", "spent"]) })
  .meta({ id: "ActivationStatus" });

/* #9. */

export const ChangePasswordBodySchema = z
  .strictObject({
    /** The proof; an account with no password chooses its first one with the code. */
    ...accountProof,
    newPassword: passwordField(),
  })
  .meta({ id: "ChangePasswordBody" });

/* OSO-692 — `DELETE /me`. The same proof, for the same reason: a stolen
   cookie must not be able to erase an account. */

export const DeleteAccountBodySchema = z
  .strictObject({
    ...accountProof,
    /**
     * The `soleAdminGroups` of `GET /me/deletion-preview` the member agreed
     * to delete with the account. Every one of them must be named, or the
     * deletion is `409 lastAdmin`; the ids decide nothing else.
     */
    deleteGroupIds: z.array(entityId("group")).max(1000).optional(),
  })
  .meta({ id: "DeleteAccountBody" });

/* #11. */

export const IdentityVerificationBodySchema = z
  .strictObject({
    /**
     * The OIDC id token from the MitID broker. §2.1 calls the field
     * `oidcResult`; it is the raw compact JWS, verified against the broker's
     * JWKS by `src/modules/auth/jwt.ts` — read that file's header before
     * touching anything near it.
     */
    idToken: z.string().min(1).max(8192),
  })
  .meta({ id: "IdentityVerificationBody" });

/**
 * "Verificér med navn": the same MitID also reads the legal name for
 * "Navn bekræftet", so the person picks their shown name straight after with
 * no second MitID. The name is sealed into `nameOffer`, never stored here.
 */
const withName = z.boolean().optional();

export const VerifyIdentityBodySchema = IdentityVerificationBodySchema.extend({ withName }).meta({
  id: "VerifyIdentityBody",
});

/**
 * The result of a MitID verification.
 *
 * NOTHING IDENTIFYING IS ON IT, and that is the design rather than an
 * omission: the CPR number is never stored (only HMAC-SHA256(secret, sub) is,
 * so the uniqueness constraint works without the service ever holding the
 * identifier), so there is nothing to return but the fact and its timestamp.
 */
export const IdentityVerificationSchema = z
  .object({
    verifiedAt: timestamp(),
    /**
     * OSO-1577: what being verified set in motion, the joins and launch-page
     * groups that were kept while the person was unverified. Both lists are
     * empty when nothing was kept.
     */
    completed: VerificationCompletedSchema,
    /**
     * With `withName` (or a takeover offered from such a request): the legal
     * name's words and a sealed ten-minute token for `PUT /me/verified-name`.
     * `null` when not asked for, or when MitID sent no usable name (the
     * verification itself still stands).
     */
    nameOffer: VerifiedNameOfferSchema.nullable(),
  })
  .meta({ id: "IdentityVerification" });

/** OSO-1606: the `takeover.token` a `409 cprAlreadyBound` carried. */
export const MitidTakeoverBodySchema = z
  .strictObject({ token: z.string().min(1).max(2048) })
  .meta({ id: "MitidTakeoverBody" });

/** OSO-846: where the app sends the member to start MitID, and the state to hand back. */
export const MitidAppFlowSchema = z
  .object({
    authorizeUrl: z.string(),
    state: z.string(),
  })
  .meta({ id: "MitidAppFlow" });

/** OSO-846: what the auth session returned to `theta://verificer`. */
export const MitidAppFlowCompleteBodySchema = z
  .strictObject({
    code: z.string().min(1).max(2048),
    state: z.string().min(1).max(256),
  })
  .meta({ id: "MitidAppFlowCompleteBody" });

export const VerifyIdentityAppFlowCompleteBodySchema = MitidAppFlowCompleteBodySchema.extend({ withName }).meta({
  id: "VerifyIdentityAppFlowCompleteBody",
});

