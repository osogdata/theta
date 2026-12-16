import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { config } from "../../config.ts";
import { isPending, startSession, type AuthUser } from "../../auth/session.ts";
import { authRepo, sessionsRepo, twoStepRepo, usersRepo, withData, type DataContext } from "../../data/index.ts";
import type { ChallengePurpose, FactorRow } from "../../data/two-step.ts";
import { cursorFingerprint, decodeCursor, limitOf, pageInfo, paginationFields } from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute, PUBLIC, STAFF } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import organisationMessages from "../../messages/organisations.ts";
import twoStepMessages from "../../messages/two-step.ts";
import { requireMitidConfig } from "../../modules/auth/env.ts";
import { appFlowIdToken, startAppFlow, webResetNonce } from "../../modules/auth/mitid-app-flow.ts";
import { mitidSubjectHash } from "../../modules/auth/mitid-subject.ts";
import { buildTwoStepEmail, sendEmailInTx } from "../../modules/mail/index.ts";
import { displayName } from "../../modules/users/display-name.ts";
import {
  authenticationOptions,
  CHALLENGE_TTL_MS,
  passkeyHolder,
  registrationOptions,
  signedChallenge,
  verifyAssertion,
  verifyRegistration,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "../../modules/two-step/passkeys.ts";
import {
  OFFER_AGAIN_AFTER_MS,
  OFFER_MOST_DISMISSALS,
  SETUP_WINDOW_MS,
  SETUP_WITHOUT_PROOF_MS,
  twoStepLive,
} from "../../modules/two-step/policy.ts";
import { mintRecoveryCodes, recoveryCodeHashes } from "../../modules/two-step/recovery-codes.ts";
import {
  afterFactorAdded,
  mailAdminsOfStaffReset,
  openEnrolment,
  recordStaffAction,
  recordTwoStepChange,
  requireFreshTwoStep,
  requirePasskeys,
  signEnrolment,
  turnOnTwoStep,
  TWO_STEP_FAILURE_CAP,
  TWO_STEP_FAILURE_WINDOW_MS,
} from "../../modules/two-step/service.ts";
import { matchTotp, newTotpSecret, openTotpSecret, otpauthUri, base32 } from "../../modules/two-step/totp.ts";
import { AuthenticatedSessionSchema, IdentityVerificationBodySchema, MitidAppFlowCompleteBodySchema, MitidAppFlowSchema } from "../../schemas/auth.ts";
import {
  PasskeyCreationOptionsSchema,
  MitidResetStartSchema,
  PasskeyOptionsBodySchema,
  PasskeyRegisterBodySchema,
  PasskeyRequestOptionsSchema,
  PasskeySignInBodySchema,
  RecoveryCodesSchema,
  TwoStepFactorAddedSchema,
  TwoStepFactorSchema,
  RenameFactorBodySchema,
  SecurityEventSchema,
  TotpConfirmBodySchema,
  TotpConfirmedSchema,
  TotpEnrolmentSchema,
  TwoStepSchema,
  TwoStepVerifyBodySchema,
} from "../../schemas/two-step.ts";
import { authenticatedSession, requireAccountProof } from "./sessions.ts";
import { spendAccountCode, wrongAccountCode } from "./login-codes.ts";

/**
 * TOTRINSBEKRÆFTELSE, THE MEMBER'S SIDE AND THE CHECK ITSELF (OSO-2223; spec
 * theta-internal/plans/superpowers/specs/2026-12-09-totrinsbekraeftelse-design.md).
 *
 * Passkeys, the passkey sign-in from the email field and the two resets
 * (MitID, admin) are OSO-2224.
 *
 * Every write here is the person's own account, so open to an unverified one
 * (`unverified: "allowed"`). Only the routes a two-step screen needs answer a
 * PENDING session (`twoStepPending`): `GET /me/two-step`, the verify and its
 * passkey options, and the MitID reset.
 */

const FactorIdParams = z.object({ id: z.coerce.number().int().positive() });
const UserIdParams = z.object({ id: z.coerce.number().int().positive() });

function serializeFactor(row: FactorRow): z.infer<typeof TwoStepFactorSchema> {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

/**
 * Staff before the date (to set up ahead), everyone from it (D13). Raw flags: before the date nothing is masked.
 * An organisation's account always: it may not write until it has two-step (drizzle/0215).
 */
function mayEnrol(user: AuthUser): boolean {
  return twoStepLive() || user.admin || user.moderator || user.isOrganisation;
}

/** An organisation's account keeps two-step: it is what lets it write (src/db/verified.ts). */
function refuseOrganisationTurningOff(user: AuthUser): void {
  if (user.isOrganisation) throw new Problem("forbidden", { message: t(organisationMessages).lastFactor });
}

function fieldFailure(path: string, message: string): Problem {
  return new Problem("validationFailed", { message, fields: [{ path, code: "validationFailed", message }] });
}

function sessionIdOf(request: FastifyRequest): number {
  const id = request.authSession?.id;
  if (id === undefined) throw new Problem("unauthenticated");
  return id;
}

const challengeExpiry = (): Date => new Date(Date.now() + CHALLENGE_TTL_MS);

/**
 * "ER DET DIG?" Turning two-step on asks the account's proof only of a
 * session whose OWN sign-in (`sessions.created_at`) and last accepted setup
 * proof (`sessions.setup_proven_at`) are both more than 15 minutes ago. One
 * proof covers the wizard's calls for 15 minutes, so a mailed code is not
 * asked for again on each.
 */
async function setupNeedsProof(ctx: DataContext, request: FastifyRequest, userId: number): Promise<boolean> {
  const at = await sessionsRepo.setupProvenSince(ctx, userId, sessionIdOf(request));
  return at === null || Date.now() - at.getTime() > SETUP_WITHOUT_PROOF_MS;
}

type AsViewer = <T>(fn: (ctx: DataContext) => Promise<T>) => Promise<T>;

/**
 * A PASSKEY ASSERTION, CHECKED (OSO-2224): the challenge it signed is spent
 * (bound to `binding`, and committed before the signature is looked at, so a
 * failed try burns it), the passkey is read as `holder` through `asHolder`,
 * and the signature, origin, RP, user verification and counter are checked.
 * The factor and its new counter, or null for every kind of failure. The
 * caller spends the counter (`spendPasskey`) in its own write.
 */
async function checkAssertion(
  credential: AuthenticationResponseJSON,
  binding: { purpose: ChallengePurpose; userId: number | null; sessionId: number | null },
  holder: number,
  asHolder: AsViewer,
): Promise<{ factorId: number; counter: number } | null> {
  const challenge = signedChallenge(credential);
  if (challenge === null) return null;
  const stored = await asHolder(async (ctx) =>
    (await twoStepRepo.takeChallenge(ctx, { challenge, ...binding }, new Date()))
      ? twoStepRepo.findPasskey(ctx, holder, Buffer.from(credential.id, "base64url"))
      : null,
  );
  if (!stored) return null;
  const counter = await verifyAssertion(credential, challenge, stored);
  return counter === null ? null : { factorId: stored.id, counter };
}

async function twoStepDocument(
  ctx: DataContext,
  request: FastifyRequest,
  user: AuthUser,
): Promise<z.infer<typeof TwoStepSchema>> {
  const [factors, left, cprHash, needsProof] = await Promise.all([
    twoStepRepo.listFactors(ctx, user.id),
    twoStepRepo.recoveryCodesLeft(ctx, user.id),
    authRepo.ownCprHash(ctx, user.id),
    setupNeedsProof(ctx, request, user.id),
  ]);
  const twoStep = request.authSession?.twoStep ?? { enrolled: factors.length > 0, at: null, app: false };
  const enabled = factors.length > 0;
  const pending = isPending({ ...twoStep, enrolled: enabled });
  return {
    enabled,
    pending,
    methods: {
      totp: factors.some((f) => f.kind === "totp"),
      // Off (`THETA_PASSKEYS`), a passkey already on the account is not offered either.
      passkey: config().passkeys && factors.some((f) => f.kind === "passkey"),
      recoveryCode: enabled && left > 0,
      mitid: enabled && cprHash !== null,
    },
    factors: pending ? [] : factors.map(serializeFactor),
    // A waiting setup's codes are not the account's until it is turned on.
    recoveryCodesLeft: pending ? null : enabled ? left : 0,
    verifiedAt: twoStep.at?.toISOString() ?? null,
    setupProofRequired: !enabled && needsProof,
    mayEnrol: mayEnrol(user),
    live: twoStepLive(),
  };
}

export async function twoStepRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/me/two-step",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    freshSession: true,
    summary: "Min totrinsbekræftelse.",
    description:
      "Whether two-step is on, how this session stands (`pending`: it has not " +
      "passed it, and only the two-step routes answer), the methods the " +
      "two-step screen may offer, and, once passed, the factors and how many " +
      "recovery codes are left. Answers a pending session, with the methods only. " +
      "A first factor waiting for `POST /me/two-step/activate` is not listed and " +
      "does not make it `enabled`.",
    response: { data: TwoStepSchema },
    handler: async (request) => {
      const user = request.requireUser();
      return ok(await request.data((ctx) => twoStepDocument(ctx, request, user)));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/totp",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Start opsætning af en godkendelsesapp.",
    description:
      "A fresh secret, as base32 and as an `otpauth://` URI for the QR code, " +
      "and an `enrolment` token to send back with the first code to " +
      "`POST /me/two-step/totp/confirm` within 15 minutes. Nothing is stored " +
      "yet; while two-step is off, a setup left unfinished (its waiting factor " +
      "and codes) is dropped. `409 conflict` when the account already has an authenticator app; " +
      "`429` past 10 starts in 15 minutes; " +
      "`403 twoStepStepUpRequired` when two-step is on and this session has " +
      "not passed it in 15 minutes; `403 forbidden` before " +
      "`THETA_TWO_STEP_FROM` for anyone but staff.",
    status: 201,
    response: { data: TotpEnrolmentSchema },
    handler: async (request) => {
      const user = request.requireUser();
      if (!mayEnrol(user)) throw new Problem("forbidden", { message: t(twoStepMessages).enrolNotOpen });
      requireFreshTwoStep(request);
      // Each start asks the key provider for a data key: its own bucket, per
      // person (10 in 15 minutes), every start charged and none refunded.
      chargeAuthAttempt(request, "twoStepEnrol", String(user.id));
      const exists = await request.data(async (ctx) => {
        if (!(await sessionsRepo.hasTwoStep(ctx, user.id))) await twoStepRepo.discardSetup(ctx, user.id);
        return (await twoStepRepo.findTotp(ctx, user.id)) !== null;
      });
      if (exists) throw new Problem("conflict", { message: t(twoStepMessages).totpExists });
      const { secret, wrapped } = await newTotpSecret();
      return ok({
        secret: base32(secret),
        otpauthUri: otpauthUri(secret, user.email),
        enrolment: signEnrolment(user.id, wrapped),
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/totp/confirm",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Gem godkendelsesappen med den første kode.",
    description:
      "Checks `code` against the secret in `enrolment` and stores the app. " +
      "The FIRST factor is stored WAITING and answers the ten recovery codes " +
      "(shown once); two-step comes on only with `POST /me/two-step/activate` " +
      "from this session (nothing is mailed or changed before). It needs the " +
      "account's proof (`currentPassword`, or `emailCode` for an account with " +
      "no password) when `GET /me/two-step` says `setupProofRequired`, and " +
      "none (`{}`) otherwise; an accepted proof covers this session's setup " +
      "calls for 15 minutes. A factor added while two-step is on is active at " +
      "once, needs a step-up instead, counts this session as verified and " +
      "mails the account. A wrong code or an expired setup is a `422`.",
    status: 201,
    schema: { body: TotpConfirmBodySchema },
    response: { data: TotpConfirmedSchema },
    handler: async (request) => {
      const user = request.requireUser();
      if (!mayEnrol(user)) throw new Problem("forbidden", { message: t(twoStepMessages).enrolNotOpen });
      const body = request.body;
      const sessionId = sessionIdOf(request);
      const wrapped = openEnrolment(user.id, body.enrolment);
      if (!wrapped) throw fieldFailure("enrolment", t(twoStepMessages).enrolmentExpired);

      const enrolled = await request.data((ctx) => sessionsRepo.hasTwoStep(ctx, user.id));
      if (enrolled) requireFreshTwoStep(request);
      const proof = !enrolled && (await request.data((ctx) => setupNeedsProof(ctx, request, user.id)));
      const code = proof ? await requireAccountProof(request, user, body) : null;

      // The key provider is asked OUTSIDE the transaction, as the DM keys are.
      const secret = await openTotpSecret(wrapped);
      const step = matchTotp(secret, body.code, Date.now(), null);
      if (step === null) throw fieldFailure("code", t(twoStepMessages).wrongCode);

      const name = body.name ?? t(twoStepMessages).totpName;
      const done = await request.data(async (ctx) => {
        await twoStepRepo.lockSetup(ctx, user.id);
        // RETURNED, NOT THROWN: a wrong code's count has to commit.
        if (code !== null && !(await spendAccountCode(ctx, user.id, "account_proof", code))) {
          return "wrongProof" as const;
        }
        if (proof) await sessionsRepo.markSetupProven(ctx, user.id, sessionId);
        // Read under the lock: an activation elsewhere has committed or waits.
        const first = !(await sessionsRepo.hasTwoStep(ctx, user.id));
        // Two-step came on since the read above (another tab): a step-up, as for any later factor.
        if (!first && !enrolled) requireFreshTwoStep(request);
        if (first) await twoStepRepo.discardSetup(ctx, user.id);
        const factor = await twoStepRepo.insertTotp(ctx, {
          userId: user.id,
          name,
          secretCiphertext: wrapped,
          usedStep: step,
          setupSessionId: first ? sessionId : null,
        });
        if (!factor) throw new Problem("conflict", { message: t(twoStepMessages).totpExists });
        const recoveryCodes = await afterFactorAdded(ctx, request, user, factor, first);
        return { factor: serializeFactor(factor), recoveryCodes };
      });
      if (done === "wrongProof") throw wrongAccountCode("emailCode");
      return ok(done);
    },
  });

  /* passkeys as a factor (OSO-2224) */

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/passkeys/options",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Start oprettelse af en adgangsnøgle.",
    description:
      "The WebAuthn creation options for `navigator.credentials.create()`: a " +
      "discoverable credential with user verification, the account's own " +
      "passkeys excluded. The challenge is good once, for five minutes, from " +
      "this session. Then `POST /me/two-step/passkeys`. " +
      "THE ACCOUNT'S PROOF IS ASKED HERE, before the device makes a passkey: " +
      "for a first factor while `GET /me/two-step` says `setupProofRequired`, " +
      "`currentPassword` (or `emailCode` for an account with no password, " +
      "spent here), each a field-level `422` when wrong; on a session signed " +
      "in, or proven here or at the confirm, within 15 minutes the body is " +
      "`{}`. An accepted proof covers this session's setup calls for 15 " +
      "minutes. A first factor drops a setup " +
      "left unfinished. While two-step is on: `403 twoStepStepUpRequired` when this " +
      "session has not passed it in 15 minutes, and the body is `{}`. " +
      "`403 forbidden` before `THETA_TWO_STEP_FROM` for anyone but staff. " +
      "Rate limited per account (`429`).",
    schema: { body: PasskeyOptionsBodySchema },
    response: { data: PasskeyCreationOptionsSchema },
    handler: async (request) => {
      requirePasskeys();
      const user = request.requireUser();
      if (!mayEnrol(user)) throw new Problem("forbidden", { message: t(twoStepMessages).enrolNotOpen });
      const sessionId = sessionIdOf(request);
      // Each call stores a challenge row: charged to the account, never refunded.
      chargeAuthAttempt(request, "passkeyOptions", null);
      const enrolled = await request.data((ctx) => sessionsRepo.hasTwoStep(ctx, user.id));
      if (enrolled) requireFreshTwoStep(request);
      const proof = !enrolled && (await request.data((ctx) => setupNeedsProof(ctx, request, user.id)));
      const code = proof ? await requireAccountProof(request, user, request.body) : null;
      const options = await request.data(async (ctx) => {
        // RETURNED, NOT THROWN: a wrong code's count has to commit.
        if (code !== null && !(await spendAccountCode(ctx, user.id, "account_proof", code))) return null;
        if (proof) await sessionsRepo.markSetupProven(ctx, user.id, sessionId);
        if (!enrolled) await twoStepRepo.discardSetup(ctx, user.id);
        const existing = await twoStepRepo.listPasskeys(ctx, user.id);
        const created = await registrationOptions({ id: user.id, email: user.email, name: displayName(user) }, existing);
        await twoStepRepo.insertChallenge(ctx, {
          challenge: created.challenge,
          // The challenge carries the proof (or the fresh sign-in) to `POST /me/two-step/passkeys`.
          purpose: enrolled ? "register" : "register-proven",
          userId: user.id,
          sessionId,
          expiresAt: challengeExpiry(),
        });
        return created;
      });
      if (!options) throw wrongAccountCode("emailCode");
      return ok(options);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/passkeys",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Gem en adgangsnøgle.",
    description:
      "Verifies the new credential against the challenge from " +
      "`POST /me/two-step/passkeys/options` (spent either way) and stores it " +
      "with `name`. The FIRST factor (only with a challenge asked while " +
      "two-step was off) is stored WAITING, as the authenticator app's: it " +
      "answers the ten recovery codes and two-step comes on with " +
      "`POST /me/two-step/activate`. A factor added while two-step is on is " +
      "active at once, needs a step-up and counts this session as verified. A " +
      "credential that does not verify, or a challenge that does not fit, is a " +
      "`422` on `credential`; one already registered is `409 conflict`. " +
      "Mails the account.",
    status: 201,
    schema: { body: PasskeyRegisterBodySchema },
    response: { data: TwoStepFactorAddedSchema },
    handler: async (request) => {
      requirePasskeys();
      const user = request.requireUser();
      if (!mayEnrol(user)) throw new Problem("forbidden", { message: t(twoStepMessages).enrolNotOpen });
      const sessionId = sessionIdOf(request);
      const body = request.body;
      const enrolled = await request.data((ctx) => sessionsRepo.hasTwoStep(ctx, user.id));
      if (enrolled) requireFreshTwoStep(request);

      const credential = body.credential as unknown as RegistrationResponseJSON;
      const challenge = signedChallenge(credential);
      // Turning two-step on takes only a challenge whose options took the proof.
      const purpose = enrolled ? (["register", "register-proven"] as const) : ("register-proven" as const);
      const taken =
        challenge !== null &&
        (await request.data((ctx) =>
          twoStepRepo.takeChallenge(ctx, { challenge, purpose, userId: user.id, sessionId }, new Date()),
        ));
      const passkey = taken ? await verifyRegistration(credential, challenge) : null;
      if (!passkey) throw fieldFailure("credential", t(twoStepMessages).passkeyFailed);

      const name = body.name ?? t(twoStepMessages).passkeyName;
      const done = await request.data(async (ctx) => {
        await twoStepRepo.lockSetup(ctx, user.id);
        // Read under the lock: an activation elsewhere has committed or waits.
        const first = !(await sessionsRepo.hasTwoStep(ctx, user.id));
        // Two-step came on since the read above (another tab): a step-up, as for any later factor.
        // Untested: the window is between two transactions of one request, which no test can enter.
        if (!first && !enrolled) requireFreshTwoStep(request);
        if (first) await twoStepRepo.discardSetup(ctx, user.id);
        const factor = await twoStepRepo.insertPasskey(ctx, {
          userId: user.id,
          name,
          ...passkey,
          setupSessionId: first ? sessionId : null,
        });
        if (!factor) throw new Problem("conflict", { message: t(twoStepMessages).passkeyExists });
        const recoveryCodes = await afterFactorAdded(ctx, request, user, factor, first);
        return { factor: serializeFactor(factor), recoveryCodes };
      });
      return ok(done);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/activate",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå totrinsbekræftelse til.",
    description:
      "The setup's last step, once the recovery codes are saved: the first " +
      "factor THIS session stored waiting (`POST /me/two-step/totp/confirm`, " +
      "`POST /me/two-step/passkeys`) becomes active. Two-step is on: this " +
      "session counts as verified (it just proved the factor), every other " +
      "session of the account becomes pending (not signed out), and the " +
      "account is mailed. `409 conflict` when this session has no waiting " +
      "factor (never made here, replaced by a newer setup, or made more than " +
      "15 minutes ago, which is then dropped with its codes: start again), " +
      "or when two-step is already on. Answers `GET /me/two-step`.",
    response: { data: TwoStepSchema },
    handler: async (request) => {
      const user = request.requireUser();
      if (!mayEnrol(user)) throw new Problem("forbidden", { message: t(twoStepMessages).enrolNotOpen });
      const sessionId = sessionIdOf(request);
      const on = await request.data(async (ctx) => {
        await twoStepRepo.lockSetup(ctx, user.id);
        // On already (another session's setup): nothing to turn on, and no second mail.
        if (await sessionsRepo.hasTwoStep(ctx, user.id)) return false;
        /**
         * Only a factor made within the setup's 15 minutes (the enrolment
         * token's): its making was the proof. An older one is a setup left
         * lying, and activating it would hand an old session a fresh stamp
         * with no proof at all. RETURNED, NOT THROWN, so dropping it commits.
         */
        const since = new Date(Date.now() - SETUP_WINDOW_MS);
        const [factor] = await twoStepRepo.activateSetup(ctx, user.id, sessionId, since);
        if (!factor) {
          await twoStepRepo.dropStaleSetup(ctx, user.id, sessionId, since);
          return false;
        }
        await turnOnTwoStep(ctx, request, user, sessionId, factor.kind);
        return true;
      });
      if (!on) throw new Problem("conflict", { message: t(twoStepMessages).enrolmentExpired });
      const twoStep = { ...request.authSession!.twoStep, enrolled: true, at: new Date() };
      request.authSession = { ...request.authSession!, twoStep };
      return ok(await request.data((ctx) => twoStepDocument(ctx, request, user)));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/offer/dismiss",
    visibility: AUTHENTICATED,
    vouched: "anywhere",
    summary: "Ikke nu til totrinsbekræftelse.",
    description:
      "\"Ikke nu\" (\"Spring over\" in the welcome) on the offer after sign-in " +
      "(`Me.twoStepOffer`): it is shown again 30 days later, and never after " +
      "the second time. Counted only while the offer is showing, so the web " +
      "and the app both answering one sign-in count once. 204.",
    response: { noContent: true },
    handler: async (request) => {
      const user = request.requireUser();
      const now = new Date();
      await request.data((ctx) =>
        twoStepRepo.dismissOffer(ctx, user.id, now, {
          most: OFFER_MOST_DISMISSALS,
          showAgainFrom: new Date(now.getTime() - OFFER_AGAIN_AFTER_MS),
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/two-step/passkey-options",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    summary: "Start bekræftelse med en adgangsnøgle.",
    description:
      "The WebAuthn request options for `navigator.credentials.get()`, for " +
      "the two-step screen or a step-up: the account's passkeys only, user " +
      "verification required. The challenge is good once, for five minutes, " +
      "from this session; answer it with `POST /two-step/verify` method " +
      "`passkey`. Answers a pending session. `409 conflict` when the account " +
      "has no passkey. Rate limited per account (`429`).",
    response: { data: PasskeyRequestOptionsSchema },
    handler: async (request) => {
      requirePasskeys();
      const user = request.requireUser();
      const sessionId = sessionIdOf(request);
      chargeAuthAttempt(request, "passkeyOptions", null);
      const options = await request.data(async (ctx) => {
        const passkeys = await twoStepRepo.listPasskeys(ctx, user.id);
        if (passkeys.length === 0) return null;
        const created = await authenticationOptions(passkeys);
        await twoStepRepo.insertChallenge(ctx, {
          challenge: created.challenge,
          purpose: "two-step",
          userId: user.id,
          sessionId,
          expiresAt: challengeExpiry(),
        });
        return created;
      });
      if (!options) throw new Problem("conflict", { message: t(twoStepMessages).noPasskey });
      return ok(options);
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/me/two-step/factors/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Omdøb en adgangsnøgle eller godkendelsesapp.",
    description: "Only the name. 404 for a factor that is not the caller's.",
    schema: { params: FactorIdParams, body: RenameFactorBodySchema },
    response: { data: TwoStepFactorSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const row = await request.data((ctx) =>
        twoStepRepo.renameFactor(ctx, user.id, request.params.id, request.body.name),
      );
      if (!row) throw new Problem("notFound");
      return ok(serializeFactor(row));
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/two-step/factors/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern en adgangsnøgle eller godkendelsesapp.",
    description:
      "Needs a step-up (`403 twoStepStepUpRequired` when this session has not " +
      "passed two-step in 15 minutes). Removing the LAST factor turns two-step " +
      "off and deletes the recovery codes. Mails the account. 404 for a " +
      "factor that is not the caller's.",
    schema: { params: FactorIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.requireUser();
      requireFreshTwoStep(request);
      const removed = await request.data(async (ctx) => {
        const row = await twoStepRepo.deleteFactor(ctx, user.id, request.params.id);
        if (!row) return false;
        if ((await twoStepRepo.countFactors(ctx, user.id)) === 0) {
          // Thrown inside the transaction, so the factor stays.
          refuseOrganisationTurningOff(user);
          await twoStepRepo.deleteAllFactors(ctx, user.id);
          await recordTwoStepChange(ctx, request, user, "two_step_disabled", {
            detail: { factor: row.kind, factorId: row.id },
            mail: { kind: "disabled" },
          });
        } else {
          await recordTwoStepChange(ctx, request, user, "factor_removed", {
            detail: { factor: row.kind, factorId: row.id },
            mail: { kind: "factorRemoved", name: row.name },
          });
        }
        return true;
      });
      if (!removed) throw new Problem("notFound");
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/two-step",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå totrinsbekræftelse fra.",
    description:
      "Removes every factor and the recovery codes. Needs a step-up. Mails " +
      "the account. 204 when it was not on.",
    response: { noContent: true },
    handler: async (request) => {
      const user = request.requireUser();
      refuseOrganisationTurningOff(user);
      requireFreshTwoStep(request);
      await request.data(async (ctx) => {
        if ((await twoStepRepo.deleteAllFactors(ctx, user.id)) === 0) return;
        await recordTwoStepChange(ctx, request, user, "two_step_disabled", { mail: { kind: "disabled" } });
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/two-step/recovery-codes",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Lav nye reservekoder.",
    description:
      "Ten new codes, shown once; the old ten stop working. Needs a step-up. " +
      "`409 conflict` when two-step is not on.",
    status: 201,
    response: { data: RecoveryCodesSchema },
    handler: async (request) => {
      const user = request.requireUser();
      requireFreshTwoStep(request);
      const codes = await request.data(async (ctx) => {
        if (!(await sessionsRepo.hasTwoStep(ctx, user.id))) return null;
        const minted = mintRecoveryCodes();
        await twoStepRepo.replaceRecoveryCodes(ctx, user.id, minted.hashes);
        await recordTwoStepChange(ctx, request, user, "recovery_codes_regenerated");
        return minted.codes;
      });
      if (!codes) throw new Problem("conflict", { message: t(twoStepMessages).notEnabled });
      return ok({ recoveryCodes: codes });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/two-step/verify",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    summary: "Bekræft med totrinsbekræftelse.",
    description:
      "Passes the second factor on THIS session: a pending session becomes a " +
      "full one, and a full one is fresh for a step-up (15 minutes) and for " +
      "staff powers (7 days on the web, 30 in the app). `totp`: the six " +
      "digits; a code that was already accepted is refused. `recoveryCode`: " +
      "one of the ten, spent, and the account is mailed. `passkey`: " +
      "`credential` answering `POST /two-step/passkey-options`; one that " +
      "does not verify is a `422` on `credential`, and is not counted. " +
      "A wrong code is a field-level `422` on `code`; " +
      "ten wrong codes in 24 hours refuse codes for the rest of the window " +
      "(a passkey still works). `409 conflict` when two-step is not on. " +
      "Answers `GET /me/two-step`.",
    schema: { body: TwoStepVerifyBodySchema },
    response: { data: TwoStepSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const sessionId = sessionIdOf(request);
      const { method, code = "" } = request.body;
      // The session the document describes is the one just stamped.
      const verified = async () => {
        const twoStep = { ...request.authSession!.twoStep, enrolled: true, at: new Date() };
        request.authSession = { ...request.authSession!, twoStep };
        return ok(await request.data((ctx) => twoStepDocument(ctx, request, user)));
      };

      /**
       * ONE BRANCH PER METHOD. The failure cap (D8) is the CODES' limit: only
       * `totp` and `recoveryCode` take its lock, so a passkey (its own
       * branch here) is never refused by it, by construction.
       */
      if (method === "passkey") {
        // Not counted against D8's cap: a signature cannot be guessed.
        const credential = request.body.credential as AuthenticationResponseJSON | undefined;
        const binding = { purpose: "two-step" as const, userId: user.id, sessionId };
        const passed = credential ? await checkAssertion(credential, binding, user.id, (fn) => request.data(fn)) : null;
        const spent =
          passed !== null &&
          (await request.data(async (ctx) => {
            if (!(await twoStepRepo.spendPasskey(ctx, passed.factorId, passed.counter))) return false;
            await sessionsRepo.stampTwoStep(ctx, user.id, sessionId);
            return true;
          }));
        if (!spent) throw fieldFailure("credential", t(twoStepMessages).passkeyFailed);
        return verified();
      }

      const read = await request.data(async (ctx) => ({
        enrolled: await sessionsRepo.hasTwoStep(ctx, user.id),
        failures: await twoStepRepo.failuresNow(ctx, user.id, new Date(), TWO_STEP_FAILURE_WINDOW_MS),
        totp: method === "totp" ? await twoStepRepo.findTotp(ctx, user.id) : null,
      }));
      if (!read.enrolled) throw new Problem("conflict", { message: t(twoStepMessages).notEnabled });
      // Capped: refused before the key provider is asked to open anything.
      if (read.failures >= TWO_STEP_FAILURE_CAP) throw fieldFailure("code", t(twoStepMessages).tooManyTries);
      const totp = read.totp;
      // The key provider is asked before the transaction (and its row lock).
      const secret = totp ? await openTotpSecret(totp.secretCiphertext) : null;

      const outcome = await request.data(async (ctx) => {
        const now = new Date();
        // Locked first: concurrent guesses queue here (D8), and the count is
        // read again under the lock.
        const failures = await twoStepRepo.lockFailures(ctx, user.id, now, TWO_STEP_FAILURE_WINDOW_MS);
        if (failures >= TWO_STEP_FAILURE_CAP) return "capped" as const;

        let passed = false;
        if (method === "totp" && totp && secret) {
          const step = matchTotp(secret, code, now.getTime(), totp.lastUsedStep);
          passed = step !== null && (await twoStepRepo.spendTotpStep(ctx, totp.id, step));
        } else if (method === "recoveryCode") {
          passed = await twoStepRepo.spendRecoveryCode(ctx, user.id, recoveryCodeHashes(code));
          if (passed) {
            const left = await twoStepRepo.recoveryCodesLeft(ctx, user.id);
            await recordTwoStepChange(ctx, request, user, "recovery_code_used", {
              detail: { left },
              mail: { kind: "recoveryCodeUsed", left },
            });
          }
        }
        if (!passed) {
          // RETURNED, NOT THROWN: the count has to commit.
          const count = await twoStepRepo.recordFailure(ctx, user.id, now, TWO_STEP_FAILURE_WINDOW_MS);
          if (count === TWO_STEP_FAILURE_CAP) {
            await recordTwoStepChange(ctx, request, user, "two_step_failure_cap_hit", { detail: { method } });
          }
          return count >= TWO_STEP_FAILURE_CAP ? ("capped" as const) : ("wrong" as const);
        }
        await sessionsRepo.stampTwoStep(ctx, user.id, sessionId);
        return "passed" as const;
      });
      if (outcome === "capped") throw fieldFailure("code", t(twoStepMessages).tooManyTries);
      if (outcome === "wrong") throw fieldFailure("code", t(twoStepMessages).wrongCode);
      return verified();
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/users/:id/security-events",
    visibility: STAFF,
    tier: "internal",
    summary: "En brugers sikkerhedslog.",
    description:
      "Site admins only (D10): two-step changes and the step-up staff actions " +
      "taken on the account, newest first, kept a year. Cursor-paged.",
    schema: { params: UserIdParams, querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: SecurityEventSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const userId = request.params.id;
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("security-events", String(userId));
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;
      const page = await request.data(async (ctx) => {
        if (!(await usersRepo.findUserById(ctx, userId))) throw new Problem("notFound");
        return twoStepRepo.listSecurityEventsPage(ctx, { userId, limit, after });
      });
      return okPage(
        page.rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          actorId: row.actorId,
          detail: row.detail,
          createdAt: row.createdAt.toISOString(),
        })),
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* the passkey sign-in from the email field (OSO-2224, D3) */

  defineRoute(app, {
    method: "POST",
    url: "/sessions/passkey/options",
    unverified: "allowed",
    visibility: PUBLIC,
    // A new sign-in: a pending session here is nobody, as on `POST /sessions`.
    twoStepPending: "anonymous",
    summary: "Start log ind med en adgangsnøgle.",
    description:
      "The WebAuthn request options for the email field's autofill " +
      "(`navigator.credentials.get({ mediation: \"conditional\" })`): no " +
      "`allowCredentials`, so the device offers any passkey it holds for this " +
      "site; user verification required. The challenge is good once, for five " +
      "minutes. Answer it with `POST /sessions/passkey`. No account is named, " +
      "so nothing here says whether one exists. Rate limited per origin " +
      "(`429`), generously: every /login asks once.",
    response: { data: PasskeyRequestOptionsSchema },
    handler: async (request) => {
      requirePasskeys();
      // Every call is charged and none refunded: each stores a row.
      chargeAuthAttempt(request, "passkeyOptions", null);
      return ok(
        await request.data(async (ctx) => {
          await twoStepRepo.deleteExpiredAnonymousChallenges(ctx, new Date());
          const options = await authenticationOptions([]);
          await twoStepRepo.insertChallenge(ctx, {
            challenge: options.challenge,
            purpose: "sign-in",
            userId: null,
            sessionId: null,
            expiresAt: challengeExpiry(),
          });
          return options;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/sessions/passkey",
    unverified: "allowed",
    visibility: PUBLIC,
    // A new sign-in: a pending session here is nobody, as on `POST /sessions`.
    twoStepPending: "anonymous",
    status: 201,
    summary: "Log ind med en adgangsnøgle.",
    description:
      "Signs in with the passkey that answered `POST /sessions/passkey/options`. " +
      "A passkey is both factors (D3): the session has passed two-step at once " +
      "(`twoStepRequired: false`). Otherwise exactly `POST /sessions`: both " +
      "carriers, the full `Me`, a suspended, deleted or not yet activated account refused, an app " +
      "too old for two-step refused with `403 appUpdateRequired`. Every " +
      "failure (spent or unknown challenge, unknown passkey, a signature that " +
      "does not verify) is the same `401 invalidCredentials`. Rate limited per " +
      "origin and per credential.",
    schema: { body: PasskeySignInBodySchema },
    response: { data: AuthenticatedSessionSchema },
    handler: async (request, reply) => {
      requirePasskeys();
      const credential = request.body.credential as unknown as AuthenticationResponseJSON;
      const attempt = chargeAuthAttempt(request, "passkeySignIn", credential.id);
      const refused = () => new Problem("invalidCredentials", { message: t(twoStepMessages).passkeyFailed });
      const holder = passkeyHolder(credential);
      if (holder === null) throw refused();
      /**
       * AS THE ACCOUNT THE PASSKEY NAMES (its user handle), under RLS, the
       * way `email-preferences.ts` acts as its token's member: the passkey's
       * signature over our single-use challenge is what authorises it, and a
       * handle that is not its account finds no passkey to verify against.
       */
      const asHolder: AsViewer = (fn) => withData({ id: holder, isStaff: false }, fn);
      const passed = await checkAssertion(
        credential,
        { purpose: "sign-in", userId: null, sessionId: null },
        holder,
        asHolder,
      );
      if (!passed) throw refused();
      const signedIn = await asHolder(async (ctx) => {
        if (!(await twoStepRepo.spendPasskey(ctx, passed.factorId, passed.counter))) return null;
        const user = await usersRepo.findUserById(ctx, holder);
        // Not yet activated: refused, as `POST /sessions` refuses it.
        if (!user || !user.active) return null;
        await usersRepo.touchLastSeen(ctx, holder);
        // Refuses a suspended or deleted account and an old app, and rolls the use back.
        const started = await startSession(ctx, reply, request, holder, { twoStepPassed: true });
        return { user, started };
      });
      if (!signedIn) throw refused();
      attempt.succeeded();
      const session = await authenticatedSession(request, signedIn.started, signedIn.user);
      void reply.header("Location", `/api/v1/sessions/${session.sessionId}`);
      return ok(session);
    },
  });

  /* recovery: MitID (D7.2) */

  /** No MitID on the account: there is nothing to compare with (the screen says "Kontakt os"). */
  async function requireOwnMitid(request: FastifyRequest, user: AuthUser): Promise<void> {
    if ((await request.data((ctx) => authRepo.ownCprHash(ctx, user.id))) === null) {
      throw new Problem("conflict", { message: t(twoStepMessages).mitidNotOnAccount });
    }
  }

  /**
   * THE RESET ITSELF, once a MitID has been verified to `cprHash`. Compared
   * with THIS account's stored hash and nothing else: a mismatch says only
   * that it is not this account's, and nothing about any other. A match
   * takes every factor and recovery code, signs out every other session, and
   * leaves this one a full session of an account without two-step. MitID
   * verification itself is not touched.
   */
  async function resetWithMitid(request: FastifyRequest, user: AuthUser, cprHash: string) {
    const sessionId = sessionIdOf(request);
    const outcome = await request.data(async (ctx) => {
      const own = await authRepo.ownCprHash(ctx, user.id);
      if (own === null) return "noMitid" as const;
      if (own.length !== cprHash.length || !timingSafeEqual(Buffer.from(own), Buffer.from(cprHash))) {
        return "mismatch" as const;
      }
      const removed = await twoStepRepo.deleteAllFactors(ctx, user.id);
      // THROWN, so the recovery codes' delete rolls back with it.
      if (removed === 0) throw new Problem("conflict", { message: t(twoStepMessages).notEnabled });
      await sessionsRepo.revokeOtherSessions(ctx, user.id, sessionId);
      await recordTwoStepChange(ctx, request, user, "two_step_reset_mitid", {
        detail: { factors: removed },
        mail: { kind: "resetByMitid" },
      });
      // The raw flags: a pending staff session's are masked.
      const row = await usersRepo.findUserById(ctx, user.id);
      if (row) await mailAdminsOfStaffReset(ctx, request, row, false);
      return "reset" as const;
    });
    if (outcome === "noMitid") throw new Problem("conflict", { message: t(twoStepMessages).mitidNotOnAccount });
    if (outcome === "mismatch") throw new Problem("validationFailed", { message: t(twoStepMessages).mitidMismatch });
    request.authSession = { ...request.authSession!, twoStep: { ...request.authSession!.twoStep, enrolled: false, at: null } };
    return ok(await request.data((ctx) => twoStepDocument(ctx, request, user)));
  }

  const RESET_EFFECT =
    "If it is the MitID the account is verified with: every passkey, the " +
    "authenticator app and the recovery codes are removed, every OTHER session " +
    "is signed out, this one becomes a full session, and the account is mailed " +
    "(a staff account's reset also mails every site admin). Another MitID is " +
    "`422 validationFailed` and changes nothing. `409 conflict` when the " +
    "account has no MitID verification (`methods.mitid` false: \"Kontakt os\") " +
    "or no two-step. Answers a pending session, and answers `GET /me/two-step`.";

  defineRoute(app, {
    method: "POST",
    url: "/two-step/mitid-reset/start",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    summary: "Start nulstilling af totrinsbekræftelse med MitID.",
    description:
      "The website's flow: the `nonce` to hand Idura (the Criipto SDK's " +
      "`nonce`) for the MitID login whose id token goes to " +
      "`POST /two-step/mitid-reset`. Bound to this session. `409 conflict` " +
      "when the account has no MitID verification. Answers a pending session.",
    response: { data: MitidResetStartSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const cfg = requireMitidConfig(request.id);
      await requireOwnMitid(request, user);
      return ok({ nonce: webResetNonce(cfg.cprHmacSecret, user.id, sessionIdOf(request)) });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/two-step/mitid-reset",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    summary: "Nulstil totrinsbekræftelse med MitID.",
    description:
      "The website's flow: `idToken` is the MitID id token the page got from " +
      "Idura with the nonce `POST /two-step/mitid-reset/start` gave this " +
      "session, verified as `POST /me/identity-verification` verifies it; " +
      "another nonce is `422 validationFailed`. " +
      RESET_EFFECT,
    schema: { body: IdentityVerificationBodySchema },
    response: { data: TwoStepSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const cfg = requireMitidConfig(request.id);
      await requireOwnMitid(request, user);
      const attempt = chargeAuthAttempt(request, "mitidAppFlow", String(user.id));
      const nonce = webResetNonce(cfg.cprHmacSecret, user.id, sessionIdOf(request));
      const answer = await resetWithMitid(request, user, await mitidSubjectHash(request, cfg, request.body.idToken, nonce));
      attempt.succeeded();
      return answer;
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/two-step/mitid-reset/app-flow",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    status: 201,
    summary: "Start nulstilling af totrinsbekræftelse med MitID fra appen.",
    description:
      "As `POST /me/identity-verification/app-flow`, for the reset: open " +
      "`authorizeUrl` in the platform's auth session and send the code and " +
      "`state` to `/two-step/mitid-reset/app-flow/complete`. Its verifier and " +
      "nonce are derived for this purpose, so a verification flow's code " +
      "cannot finish a reset. `409 conflict` when the account has no MitID " +
      "verification. Answers a pending session.",
    response: { data: MitidAppFlowSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const cfg = requireMitidConfig(request.id);
      await requireOwnMitid(request, user);
      return ok(startAppFlow(cfg, user.id, request.headers["user-agent"], "two-step-reset"));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/two-step/mitid-reset/app-flow/complete",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    twoStepPending: "allowed",
    summary: "Afslut nulstilling af totrinsbekræftelse med MitID fra appen.",
    description:
      "Exchanges the code as `/me/identity-verification/app-flow/complete` " +
      "does (an expired or foreign state, a refused exchange or a wrong nonce " +
      "is `422 validationFailed`). " +
      RESET_EFFECT,
    schema: { body: MitidAppFlowCompleteBodySchema },
    response: { data: TwoStepSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const cfg = requireMitidConfig(request.id);
      await requireOwnMitid(request, user);
      const attempt = chargeAuthAttempt(request, "mitidAppFlow", String(user.id));
      const { idToken, nonce } = await appFlowIdToken(request, cfg, user.id, request.body, "two-step-reset");
      const answer = await resetWithMitid(request, user, await mitidSubjectHash(request, cfg, idToken, nonce));
      attempt.succeeded();
      return answer;
    },
  });

  /* recovery: an admin, after a video meeting with photo ID (D7.3) */

  defineRoute(app, {
    method: "POST",
    url: "/admin/users/:id/two-step-reset",
    visibility: STAFF,
    tier: "internal",
    summary: "Nulstil en brugers totrinsbekræftelse.",
    description:
      "Site admins only, with a step-up (`403 twoStepStepUpRequired`). Removes " +
      "the member's passkeys, authenticator app and recovery codes and signs " +
      "out every session of theirs; logged with the admin as actor and mailed " +
      "to the member (and, for a staff account, to every site admin). " +
      "`409 conflict` when the member has no two-step, or it is the admin's " +
      "own account (their settings do that). 404 for an unknown user.",
    schema: { params: UserIdParams },
    response: { noContent: true },
    handler: async (request) => {
      requireSiteAdmin(request);
      requireFreshTwoStep(request);
      const targetId = request.params.id;
      if (request.optionalUser()?.id === targetId) {
        throw new Problem("conflict", { message: t(twoStepMessages).resetSelf });
      }
      await request.data(async (ctx) => {
        const target = await usersRepo.findUserById(ctx, targetId);
        if (!target) throw new Problem("notFound");
        const removed = await twoStepRepo.adminResetTwoStep(ctx, targetId);
        if (removed === 0) throw new Problem("conflict", { message: t(twoStepMessages).notEnabled });
        await sessionsRepo.revokeAllSessions(ctx, targetId);
        await recordStaffAction(ctx, request, targetId, "two_step_reset_by_admin", { factors: removed });
        await sendEmailInTx(
          ctx,
          withLocale(target.locale, () =>
            buildTwoStepEmail({ to: target.email, change: { kind: "resetByAdmin" } }),
          ),
          request.log,
        );
        await mailAdminsOfStaffReset(ctx, request, target, true);
      });
    },
  });
}
