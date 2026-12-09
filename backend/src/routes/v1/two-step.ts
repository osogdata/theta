import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { isPending, type AuthUser } from "../../auth/session.ts";
import { sessionsRepo, twoStepRepo, usersRepo, type DataContext } from "../../data/index.ts";
import type { FactorRow } from "../../data/two-step.ts";
import { cursorFingerprint, decodeCursor, limitOf, pageInfo, paginationFields } from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute, STAFF } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { t } from "../../lib/i18n.ts";
import twoStepMessages from "../../messages/two-step.ts";
import { twoStepLive } from "../../modules/two-step/policy.ts";
import { mintRecoveryCodes, recoveryCodeHashes } from "../../modules/two-step/recovery-codes.ts";
import {
  openEnrolment,
  recordTwoStepChange,
  requireFreshTwoStep,
  signEnrolment,
  TWO_STEP_FAILURE_CAP,
  TWO_STEP_FAILURE_WINDOW_MS,
} from "../../modules/two-step/service.ts";
import { matchTotp, newTotpSecret, openTotpSecret, otpauthUri, base32 } from "../../modules/two-step/totp.ts";
import {
  RecoveryCodesSchema,
  TwoStepFactorSchema,
  RenameFactorBodySchema,
  SecurityEventSchema,
  TotpConfirmBodySchema,
  TotpConfirmedSchema,
  TotpEnrolmentSchema,
  TwoStepSchema,
  TwoStepVerifyBodySchema,
} from "../../schemas/two-step.ts";
import { requireAccountProof } from "./sessions.ts";
import { spendAccountCode, wrongAccountCode } from "./login-codes.ts";

/**
 * TOTRINSBEKRÆFTELSE, THE MEMBER'S SIDE AND THE CHECK ITSELF (OSO-2223; spec
 * theta-internal/plans/superpowers/specs/2026-12-09-totrinsbekraeftelse-design.md).
 *
 * Passkeys (OSO-2224) come later: their columns exist and `passkey` is a
 * method name, answered `501` until then.
 *
 * Every write here is the person's own account, so open to an unverified one
 * (`unverified: "allowed"`). Only `GET /me/two-step` and `POST /two-step/verify`
 * answer a PENDING session (`twoStepPending`).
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

/** Staff before the date (to set up ahead), everyone from it (D13). Raw flags: before the date nothing is masked. */
function mayEnrol(user: AuthUser): boolean {
  return twoStepLive() || user.admin || user.moderator;
}

function fieldFailure(path: string, message: string): Problem {
  return new Problem("validationFailed", { message, fields: [{ path, code: "validationFailed", message }] });
}

async function twoStepDocument(
  ctx: DataContext,
  request: FastifyRequest,
  user: AuthUser,
): Promise<z.infer<typeof TwoStepSchema>> {
  const [factors, left] = await Promise.all([
    twoStepRepo.listFactors(ctx, user.id),
    twoStepRepo.recoveryCodesLeft(ctx, user.id),
  ]);
  const twoStep = request.authSession?.twoStep ?? { enrolled: factors.length > 0, at: null, app: false };
  const enabled = factors.length > 0;
  const pending = isPending({ ...twoStep, enrolled: enabled });
  return {
    enabled,
    pending,
    methods: {
      totp: factors.some((f) => f.kind === "totp"),
      passkey: factors.some((f) => f.kind === "passkey"),
      recoveryCode: enabled && left > 0,
    },
    factors: pending ? [] : factors.map(serializeFactor),
    recoveryCodesLeft: pending ? null : left,
    verifiedAt: twoStep.at?.toISOString() ?? null,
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
      "recovery codes are left. Answers a pending session, with the methods only.",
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
      "yet. `409 conflict` when the account already has an authenticator app; " +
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
      // Each start asks the key provider for a data key: the account-proof
      // bucket, per person (10 in 15 minutes), as the other account doors.
      const attempt = chargeAuthAttempt(request, "passwordChange", String(user.id));
      if (await request.data((ctx) => twoStepRepo.findTotp(ctx, user.id))) {
        throw new Problem("conflict", { message: t(twoStepMessages).totpExists });
      }
      const { secret, wrapped } = await newTotpSecret();
      attempt.succeeded();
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
      "The FIRST factor turns two-step on: it needs the account's proof " +
      "(`currentPassword`, or `emailCode` for an account with no password), " +
      "answers the ten recovery codes (shown once), and every other session " +
      "of the account becomes pending (not signed out). A factor added while " +
      "two-step is on needs a step-up instead. This session counts as " +
      "verified either way. A wrong code or an expired setup is a `422`. " +
      "Mails the account.",
    status: 201,
    schema: { body: TotpConfirmBodySchema },
    response: { data: TotpConfirmedSchema },
    handler: async (request) => {
      const user = request.requireUser();
      if (!mayEnrol(user)) throw new Problem("forbidden", { message: t(twoStepMessages).enrolNotOpen });
      const body = request.body;
      const wrapped = openEnrolment(user.id, body.enrolment);
      if (!wrapped) throw fieldFailure("enrolment", t(twoStepMessages).enrolmentExpired);

      const enrolled = await request.data((ctx) => sessionsRepo.hasTwoStep(ctx, user.id));
      const code = enrolled ? null : await requireAccountProof(request, user, body);
      if (enrolled) requireFreshTwoStep(request);

      // The key provider is asked OUTSIDE the transaction, as the DM keys are.
      const secret = await openTotpSecret(wrapped);
      const step = matchTotp(secret, body.code, Date.now(), null);
      if (step === null) throw fieldFailure("code", t(twoStepMessages).wrongCode);

      const sessionId = request.authSession?.id ?? null;
      const name = body.name ?? t(twoStepMessages).totpName;
      const done = await request.data(async (ctx) => {
        // RETURNED, NOT THROWN: a wrong code's count has to commit.
        if (code !== null && !(await spendAccountCode(ctx, user.id, "account_proof", code))) {
          return "wrongProof" as const;
        }
        const first = !(await sessionsRepo.hasTwoStep(ctx, user.id));
        const factor = await twoStepRepo.insertTotp(ctx, {
          userId: user.id,
          name,
          secretCiphertext: wrapped,
          usedStep: step,
        });
        if (!factor) throw new Problem("conflict", { message: t(twoStepMessages).totpExists });
        let recoveryCodes: string[] | null = null;
        if (sessionId !== null) await sessionsRepo.stampTwoStep(ctx, user.id, sessionId);
        if (first) {
          const minted = mintRecoveryCodes();
          await twoStepRepo.replaceRecoveryCodes(ctx, user.id, minted.hashes);
          recoveryCodes = minted.codes;
          if (sessionId !== null) await sessionsRepo.clearOtherTwoStep(ctx, user.id, sessionId);
          await recordTwoStepChange(ctx, request, user, "two_step_enabled", {
            detail: { factor: "totp" },
            mail: { kind: "enabled" },
          });
        } else {
          await recordTwoStepChange(ctx, request, user, "factor_added", {
            detail: { factor: "totp", factorId: factor.id },
            mail: { kind: "factorAdded", name: factor.name },
          });
        }
        return { factor: serializeFactor(factor), recoveryCodes };
      });
      if (done === "wrongProof") throw wrongAccountCode("emailCode");
      return ok(done);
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
      "one of the ten, spent, and the account is mailed. `passkey`: `501` " +
      "until passkeys arrive. A wrong code is a field-level `422` on `code`; " +
      "ten wrong codes in 24 hours refuse codes for the rest of the window " +
      "(a passkey still works). `409 conflict` when two-step is not on. " +
      "Answers `GET /me/two-step`.",
    schema: { body: TwoStepVerifyBodySchema },
    response: { data: TwoStepSchema },
    handler: async (request) => {
      const user = request.requireUser();
      const sessionId = request.authSession?.id;
      if (sessionId === undefined) throw new Problem("unauthenticated");
      const { method, code = "" } = request.body;
      /**
       * ONE BRANCH PER METHOD. The failure cap (D8) is the CODES' limit: only
       * `totp` and `recoveryCode` take its lock, so a passkey (OSO-2224, its
       * own branch here) is never refused by it, by construction.
       */
      if (method === "passkey") {
        throw new Problem("notImplemented", { message: t(twoStepMessages).passkeyNotYet });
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

      // The session the document describes is the one just stamped.
      const at = new Date();
      request.authSession = {
        ...request.authSession!,
        twoStep: { ...request.authSession!.twoStep, enrolled: true, at },
      };
      return ok(await request.data((ctx) => twoStepDocument(ctx, request, user)));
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
}
