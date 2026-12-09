import type { components, Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf, unwrapV1 } from "./theta";

/**
 * Totrinsbekræftelse on `/api/v1` (OSO-2223's routes, OSO-2225's screens).
 * The acts that need a fresh check (removing a factor, turning it off, new
 * recovery codes, adding a factor while it is on) answer `403
 * twoStepStepUpRequired`; the transport handles that (`lib/twoStep.ts`), so
 * nothing here does.
 */

type Schemas = components["schemas"];
export type TwoStep = Schemas["TwoStep"];
export type TwoStepFactor = Schemas["TwoStepFactor"];
export type TotpEnrolment = Schemas["TotpEnrolment"];
export type TotpConfirmed = Schemas["TotpConfirmed"];
export type SecurityEvent = Schemas["SecurityEvent"];
export type TwoStepMethod = Schemas["TwoStepVerifyBodyInput"]["method"];

/** How this account and this session stand; answers a pending session too, with the methods only. */
export async function fetchTwoStep(): Promise<TwoStep> {
  return dataOf<TwoStep>(await thetaApi.http.GET("/me/two-step", {}));
}

/** Pass the second factor on this session: a wrong code is a field-level `422` on `code`. */
export async function verifyTwoStep(method: TwoStepMethod, code: string): Promise<TwoStep> {
  return dataOf<TwoStep>(await thetaApi.http.POST("/two-step/verify", { body: { method, code } }));
}

/** A fresh secret for an authenticator app; nothing is stored until `confirmTotp`. */
export async function startTotp(): Promise<TotpEnrolment> {
  return dataOf<TotpEnrolment>(await thetaApi.http.POST("/me/two-step/totp", {}));
}

/**
 * Store the app with its first code. The first factor turns two-step on and
 * needs the account's proof; the answer then carries the recovery codes, once.
 */
export async function confirmTotp(body: Schemas["TotpConfirmBodyInput"]): Promise<TotpConfirmed> {
  return dataOf<TotpConfirmed>(await thetaApi.http.POST("/me/two-step/totp/confirm", { body }));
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
