import type { components, Me, Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf, unwrapV1 } from "./theta";
import type { AssertionJSON, CreationOptionsJSON, RegistrationJSON, RequestOptionsJSON } from "../webauthn";

/**
 * Totrinsbekræftelse on `/api/v1` (OSO-2223's routes, OSO-2225's screens).
 * The acts that need a fresh check (removing a factor, turning it off, new
 * recovery codes, adding a factor while it is on) answer `403
 * twoStepStepUpRequired`; the transport handles that (`lib/twoStep.ts`), so
 * nothing here does.
 */

type Schemas = components["schemas"];
/**
 * `setupProofRequired` (the setup redo, PR #227): this session signed in
 * more than 15 minutes ago, so turning two-step on asks "Er det dig?" first.
 * Typed here until PR #227's schema is merged in.
 */
export type TwoStep = Schemas["TwoStep"] & { setupProofRequired: boolean };

/**
 * `Me.twoStepOffer` (PR #227): offer two-step right after this sign-in, and
 * at the end of the welcome. The server decides (two-step open, none yet,
 * verified with MitID, not put off twice, the last "Ikke nu" 30+ days ago).
 */
export const twoStepOffered = (me: Me | null | undefined): boolean =>
  (me as { twoStepOffer?: boolean } | null | undefined)?.twoStepOffer === true;

/** The account's proof before its first factor (`setupProofRequired`), or nothing. */
export type SetupProof = { currentPassword: string } | { emailCode: string } | Record<string, never>;

/** The routes PR #227 adds, until its schema is merged in. */
const untyped = thetaApi.http as unknown as { POST: (path: string, init: object) => Promise<Parameters<typeof unwrapV1>[0]> };
export type TwoStepFactor = Schemas["TwoStepFactor"];
export type TotpEnrolment = Schemas["TotpEnrolment"];
export type TotpConfirmed = Schemas["TotpConfirmed"];
export type SecurityEvent = Schemas["SecurityEvent"];
export type TwoStepMethod = Schemas["TwoStepVerifyBodyInput"]["method"];

/** How this account and this session stand; answers a pending session too, with the methods only. */
export async function fetchTwoStep(): Promise<TwoStep> {
  return dataOf<TwoStep>(await thetaApi.http.GET("/me/two-step", {}));
}

/**
 * Pass the second factor on this session: a wrong code is a field-level
 * `422` on `code`, a passkey that does not verify one on `credential`.
 */
export async function verifyTwoStep(
  proof: { method: "totp" | "recoveryCode"; code: string } | { method: "passkey"; credential: AssertionJSON },
): Promise<TwoStep> {
  return dataOf<TwoStep>(await thetaApi.http.POST("/two-step/verify", { body: proof }));
}

/** A challenge for this account's passkeys, for the two-step screen or a step-up. `409` without one. */
export async function passkeyChallenge(): Promise<RequestOptionsJSON> {
  return dataOf<RequestOptionsJSON>(await thetaApi.http.POST("/two-step/passkey-options", {}));
}

/**
 * Options to make a new passkey on this device. Turning two-step on, they
 * take the account's proof (`currentPassword`, or `emailCode` for an
 * account without one), checked BEFORE the device makes anything: a missing
 * or wrong one is a field-level `422`. While two-step is on, `{}` and a
 * step-up (the transport).
 */
export async function passkeyRegistration(proof: SetupProof = {}): Promise<CreationOptionsJSON> {
  return dataOf<CreationOptionsJSON>(await thetaApi.http.POST("/me/two-step/passkeys/options", { body: proof }));
}

/**
 * Store the new passkey. The first factor answers the recovery codes, once
 * (two-step is on only after `activateTwoStep`); one already stored is `409`.
 */
export async function addPasskey(body: { credential: RegistrationJSON; name?: string }): Promise<Schemas["TwoStepFactorAdded"]> {
  return dataOf<Schemas["TwoStepFactorAdded"]>(await thetaApi.http.POST("/me/two-step/passkeys", { body }));
}

/**
 * The nonce for a MitID reset's login (the Criipto SDK's `nonce`), bound to
 * this session: the reset refuses an id token without it. `409` when the
 * account has no MitID to compare with.
 */
export async function mitidResetNonce(): Promise<string> {
  return dataOf<Schemas["MitidResetStart"]>(await thetaApi.http.POST("/two-step/mitid-reset/start", {})).nonce;
}

/**
 * MITID INSTEAD (D7.2): the id token of the MitID the account is verified
 * with removes every factor and makes this pending session a full one.
 * Another MitID is `422`; no MitID on the account (or no two-step) `409`.
 */
export async function resetTwoStepWithMitid(idToken: string): Promise<TwoStep> {
  return dataOf<TwoStep>(await thetaApi.http.POST("/two-step/mitid-reset", { body: { idToken } }));
}

/** Staff (D7.3): remove a member's two-step after a video meeting. Step-up; `409` for oneself or none. */
export async function adminResetTwoStep(userId: number): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/admin/users/{id}/two-step-reset", { params: { path: { id: userId } } }));
}

/** A fresh secret for an authenticator app; nothing is stored until `confirmTotp`. */
export async function startTotp(): Promise<TotpEnrolment> {
  return dataOf<TotpEnrolment>(await thetaApi.http.POST("/me/two-step/totp", {}));
}

/**
 * Store the app with its first code. The first factor carries the account's
 * proof when `setupProofRequired`, and answers the recovery codes, once:
 * two-step is on only after `activateTwoStep`.
 */
export async function confirmTotp(body: Schemas["TotpConfirmBodyInput"]): Promise<TotpConfirmed> {
  return dataOf<TotpConfirmed>(await thetaApi.http.POST("/me/two-step/totp/confirm", { body }));
}

/**
 * TURN IT ON (setup step 2): the first factor and its recovery codes were
 * stored waiting; this makes them count, mails the account, and counts this
 * session as passed. Leaving the setup before it leaves two-step off.
 */
export async function activateTwoStep(): Promise<void> {
  unwrapV1<unknown>(await untyped.POST("/me/two-step/activate", {}));
}

/** "Ikke nu" or "Spring over" on the offer: asked again in 30 days, once. */
export async function dismissTwoStepOffer(): Promise<void> {
  unwrapV1<null>(await untyped.POST("/me/two-step/offer/dismiss", {}));
}

export async function renameFactor(id: number, name: string): Promise<TwoStepFactor> {
  return dataOf<TwoStepFactor>(
    await thetaApi.http.PATCH("/me/two-step/factors/{id}", { params: { path: { id } }, body: { name } }),
  );
}

/** Removing the last one turns two-step off. */
export async function removeFactor(id: number): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/me/two-step/factors/{id}", { params: { path: { id } } }));
}

export async function turnOffTwoStep(): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/me/two-step", {}));
}

/** Ten new codes, shown once; the old ones stop working. */
export async function newRecoveryCodes(): Promise<string[]> {
  return dataOf<Schemas["RecoveryCodes"]>(await thetaApi.http.POST("/me/two-step/recovery-codes", {}))
    .recoveryCodes;
}

/** A person's security log, for site admins (D10). Newest first. */
export async function fetchSecurityEvents(userId: number, cursor?: string | null): Promise<Page<SecurityEvent>> {
  return pageOf<SecurityEvent>(
    await thetaApi.http.GET("/admin/users/{id}/security-events", {
      params: { path: { id: userId }, query: cursor ? { cursor } : {} },
    }),
  );
}
