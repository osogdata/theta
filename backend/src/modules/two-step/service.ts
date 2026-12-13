import type { FastifyRequest } from "fastify";
import type { AuthUser } from "../../auth/session.ts";
import { signWithKeyId, verifyWithKeyId } from "../../crypto/keys.ts";
import { sessionsRepo, twoStepRepo, usersRepo, type DataContext } from "../../data/index.ts";
import type { FactorKind, FactorRow, SecurityEventKind } from "../../data/two-step.ts";
import type { UserRecord } from "../../data/users.ts";
import { Problem } from "../../http/problems.ts";
import { config } from "../../config.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import twoStepMessages from "../../messages/two-step.ts";
import { buildTwoStepEmail, sendEmailInTx, type TwoStepChange } from "../mail/index.ts";
import { displayName } from "../users/display-name.ts";
import { STEP_UP_WINDOW_MS } from "./policy.ts";
import { mintRecoveryCodes } from "./recovery-codes.ts";

/**
 * STEP-UP (D6): the act needs a second factor passed within 15 minutes on
 * THIS session, else `403 twoStepStepUpRequired`; the client asks for one
 * (`POST /two-step/verify`) and sends the request again.
 *
 * An account without two-step passes: before `THETA_TWO_STEP_FROM` a staff
 * member may not have it yet, and from it the staff gate has already taken a
 * staff account's powers (`staffLockOf`), so a staff route never gets here
 * for one. The member's own two-step acts require two-step before they ask.
 *
 * Call it AFTER the route's own guard (`requireSiteAdmin`), so a member is
 * told 403 forbidden and not "confirm again".
 */
export function requireFreshTwoStep(request: FastifyRequest, now: number = Date.now()): void {
  const session = request.authSession;
  if (!session || !session.twoStep.enrolled) return;
  const at = session.twoStep.at;
  if (at === null || now - at.getTime() > STEP_UP_WINDOW_MS) {
    throw new Problem("twoStepStepUpRequired");
  }
}

/**
 * PASSKEYS ARE OFF unless `THETA_PASSKEYS=1` (v1 is the authenticator app
 * only): every passkey route calls this first, so a passkey can be neither
 * made, nor asked for, nor used to sign in. `404`, with the reason said.
 */
export function requirePasskeys(): void {
  if (!config().passkeys) throw new Problem("notFound", { message: t(twoStepMessages).passkeysOff });
}

/** D8: wrong authenticator or recovery codes per account per window. */
export const TWO_STEP_FAILURE_CAP = 10;
export const TWO_STEP_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A two-step change, recorded (D10) and, when it is one D9 names, mailed to
 * the account at once, in the caller's transaction: no log line or mail for
 * a change that rolled back.
 */
export async function recordTwoStepChange(
  ctx: DataContext,
  request: FastifyRequest,
  user: AuthUser,
  kind: SecurityEventKind,
  opts: { detail?: Record<string, unknown>; mail?: TwoStepChange } = {},
): Promise<void> {
  await twoStepRepo.insertSecurityEvent(ctx, {
    userId: user.id,
    actorId: user.id,
    sessionId: request.authSession?.id ?? null,
    kind,
    ...(opts.detail ? { detail: opts.detail } : {}),
  });
  const change = opts.mail;
  if (change) {
    await sendEmailInTx(
      ctx,
      withLocale(user.locale, () => buildTwoStepEmail({ to: user.email, change })),
      request.log,
    );
  }
}

/**
 * A FACTOR WAS JUST STORED (`insertTotp`, `insertPasskey`), in the same
 * transaction. While two-step is on (`first` false) it is active at once:
 * this session passed it, and the "added" mail. The FIRST factor was stored
 * WAITING: it answers the ten recovery codes (shown once) and nothing else
 * changes until `turnOnTwoStep`. Answers the codes or null.
 */
export async function afterFactorAdded(
  ctx: DataContext,
  request: FastifyRequest,
  user: AuthUser,
  factor: FactorRow,
  first: boolean,
): Promise<string[] | null> {
  if (first) {
    const minted = mintRecoveryCodes();
    await twoStepRepo.replaceRecoveryCodes(ctx, user.id, minted.hashes);
    return minted.codes;
  }
  const sessionId = request.authSession?.id ?? null;
  if (sessionId !== null) await sessionsRepo.stampTwoStep(ctx, user.id, sessionId);
  await recordTwoStepChange(ctx, request, user, "factor_added", {
    detail: { factor: factor.kind, factorId: factor.id },
    mail: { kind: "factorAdded", name: factor.name },
  });
  return null;
}

/**
 * "SLÅ TOTRINSBEKRÆFTELSE TIL" (`activateSetup` just made the waiting factor
 * active), in the same transaction: this session passed it when it was made,
 * every other session is pending from now (D4), the log and the "on" mail.
 */
export async function turnOnTwoStep(
  ctx: DataContext,
  request: FastifyRequest,
  user: AuthUser,
  sessionId: number,
  factorKind: FactorKind,
): Promise<void> {
  await sessionsRepo.stampTwoStep(ctx, user.id, sessionId);
  await sessionsRepo.clearOtherTwoStep(ctx, user.id, sessionId);
  await recordTwoStepChange(ctx, request, user, "two_step_enabled", {
    detail: { factor: factorKind },
    mail: { kind: "enabled" },
  });
}

/**
 * D7: SOMEBODY'S TWO-STEP WAS RESET, by their MitID or by an admin. When the
 * account is STAFF (its raw flags, not the session's masked ones), every
 * site admin is told at once, in the caller's transaction.
 */
export async function mailAdminsOfStaffReset(
  ctx: DataContext,
  request: FastifyRequest,
  target: UserRecord,
  byAdmin: boolean,
): Promise<void> {
  if (!(target.admin || target.moderator)) return;
  const name = displayName(target);
  for (const admin of await usersRepo.siteAdminContacts(ctx)) {
    await sendEmailInTx(
      ctx,
      withLocale(admin.locale, () =>
        buildTwoStepEmail({ to: admin.email, change: { kind: "staffReset", name, byAdmin } }),
      ),
      request.log,
    );
  }
}

/** A step-up staff action on somebody else's account, in the log (D10). */
export async function recordStaffAction(
  ctx: DataContext,
  request: FastifyRequest,
  targetId: number,
  kind: SecurityEventKind,
  detail?: Record<string, unknown>,
): Promise<void> {
  const actor = request.authUser;
  if (!actor) return;
  await twoStepRepo.insertSecurityEvent(ctx, {
    userId: targetId,
    actorId: actor.id,
    sessionId: request.authSession?.id ?? null,
    kind,
    ...(detail ? { detail } : {}),
  });
}

/**
 * THE ENROLMENT TOKEN: what `POST /me/two-step/totp` hands out and the
 * confirm sends back, so a half-finished setup needs no row. It carries the
 * WRAPPED secret (opened only by the key provider), the account and an
 * expiry, MACed under the key ring: it cannot be moved to another account,
 * outlive 15 minutes, or carry a secret the server did not make.
 */
const ENROLMENT_TTL_MS = 15 * 60_000;

export function signEnrolment(userId: number, wrapped: string, now: number = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, w: wrapped, e: now + ENROLMENT_TTL_MS }),
  ).toString("base64url");
  return `${payload}.${signWithKeyId("two-step-enrolment", payload)}`;
}

/** The wrapped secret, or null for a token that is not this account's, not ours, or expired. */
export function openEnrolment(userId: number, token: string, now: number = Date.now()): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  if (!verifyWithKeyId("two-step-enrolment", payload, token.slice(dot + 1))) return null;
  try {
    const { u, w, e } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      u: unknown;
      w: unknown;
      e: unknown;
    };
    if (u !== userId || typeof w !== "string" || typeof e !== "number" || now > e) return null;
    return w;
  } catch {
    return null;
  }
}
