import { useSyncExternalStore } from "react";

import { apiFetch, errorCode } from "./http";
import { answerWithPasskey } from "./passkeys";

/**
 * TOTRINSBEKRÆFTELSE IN THE APP (OSO-2226; spec theta-internal/plans/
 * superpowers/specs/2026-12-09-totrinsbekraeftelse-design.md). The words are
 * the spec's: Totrinsbekræftelse, Adgangsnøgle (`passkey`), Godkendelsesapp
 * (`totp`), Reservekoder (`recoveryCode`).
 *
 * Two moments ask for the second factor. A session of an account with
 * two-step is PENDING until it passes one (D4): the login screen's two-step
 * card (AuthProvider's `pending` state). And a few acts need it passed within
 * 15 minutes (D6, the step-up): the server answers `403
 * twoStepStepUpRequired`, the native transport asks `requestStepUp()`, the
 * shell's StepUpSheet asks for a factor, and the request goes once more.
 */

export type TwoStepFactor = { id: number; kind: "passkey" | "totp"; name: string; createdAt: string; lastUsedAt: string | null };

/** `GET /me/two-step`. `methods.mitid` comes with the passkeys' server (OSO-2224); older ones omit it. */
export type TwoStep = {
  enabled: boolean;
  pending: boolean;
  methods: { totp: boolean; passkey: boolean; recoveryCode: boolean; mitid?: boolean };
  factors: TwoStepFactor[];
  recoveryCodesLeft: number | null;
  verifiedAt: string | null;
  mayEnrol: boolean;
  /** `THETA_TWO_STEP_FROM` has passed: offered to members, not only staff. */
  live?: boolean;
  /**
   * The session signed in more than 15 minutes ago: setting up the first method
   * asks "Er det dig?" (the password, or a mailed code). Older servers omit it
   * and always ask.
   */
  setupProofRequired?: boolean;
};

export type TwoStepMethod = "totp" | "recoveryCode" | "passkey";

/** The query key `GET /me/two-step` is kept under (Konto's row, the settings screen). */
export const TWO_STEP_KEY = ["me", "twoStep"] as const;

/**
 * Why a check did not pass: the server's own sentence when it gave one (a
 * wrong code, ten wrong in a day, a passkey that did not verify), else what
 * kind of failure. `cancelled`: the member closed the passkey sheet; nothing is said.
 */
export type VerifyRefusal = {
  /** `notOn`: two-step is no longer on (`409`, reset elsewhere); `signedOut`: the session is gone (`401`). */
  kind: "refused" | "offline" | "unknown" | "cancelled" | "noPasskey" | "notOn" | "signedOut";
  message: string | null;
};

/** The server's sentence for a refused field (`422`), or its problem's. */
export function serverSentence(body: unknown): string | null {
  const error = (body as { error?: { message?: unknown; fields?: { message?: unknown }[] | null } } | null)?.error;
  const field = error?.fields?.[0]?.message;
  if (typeof field === "string" && field) return field;
  return typeof error?.message === "string" && error.message ? error.message : null;
}

export async function readTwoStep(token: string): Promise<TwoStep | null> {
  const res = await apiFetch("/me/two-step", { token });
  return res.status === 200 ? ((res.body as { data?: TwoStep } | null)?.data ?? null) : null;
}

/**
 * Passes the second factor on this session (`POST /two-step/verify`): the
 * code from the authenticator app, a recovery code, or the account's passkey
 * (its options first, then the phone's own sheet). Null when it passed.
 */
export async function verifyTwoStep(
  token: string,
  method: TwoStepMethod,
  code = "",
  /** Passed: the account's two-step as it is now (`recoveryCodesLeft` after a recovery code). */
  onPassed?: (doc: TwoStep | null) => void,
): Promise<VerifyRefusal | null> {
  let body: Record<string, unknown> = { method, code: code.trim() };
  if (method === "passkey") {
    const options = await apiFetch("/two-step/passkey-options", { method: "POST", token, body: {} });
    // Its 409 is "no passkey on the account", not "two-step is off".
    if (options.status === 409) return { kind: "noPasskey", message: serverSentence(options.body) };
    if (options.status !== 200) return refusal(options.status, options.body);
    const answer = await answerWithPasskey((options.body as { data?: unknown } | null)?.data);
    if ("error" in answer) {
      if (answer.error === "cancelled") return { kind: "cancelled", message: null };
      return { kind: answer.error === "none" ? "noPasskey" : "unknown", message: null };
    }
    body = { method, credential: answer.credential };
  }
  const res = await apiFetch("/two-step/verify", { method: "POST", token, body });
  if (res.status !== 200) return refusal(res.status, res.body);
  onPassed?.((res.body as { data?: TwoStep } | null)?.data ?? null);
  return null;
}

function refusal(status: number, body: unknown): VerifyRefusal {
  if (status === 0) return { kind: "offline", message: null };
  if (status === 401) return { kind: "signedOut", message: null };
  if (status === 409) return { kind: "notOn", message: null };
  if (status === 422 || status === 429) return { kind: "refused", message: serverSentence(body) };
  return { kind: "unknown", message: null };
}

/**
 * The passkey sign-in's options (D3, `POST /sessions/passkey/options`): any
 * passkey this phone holds for the site. Null from a server without passkeys
 * (OSO-2224) or with no line: the login offers saved passwords alone.
 */
export async function passkeySignInOptions(): Promise<unknown> {
  const res = await apiFetch("/sessions/passkey/options", { method: "POST", body: {} });
  return res.status === 200 ? ((res.body as { data?: unknown } | null)?.data ?? null) : null;
}

/** The answer is the server's "go to the two-step screen" (D4). */
export function isTwoStepRequired(status: number, body: unknown): boolean {
  return status === 403 && errorCode(body) === "twoStepRequired";
}

export function isStepUpRequired(status: number, body: unknown): boolean {
  return status === 403 && errorCode(body) === "twoStepStepUpRequired";
}

/* ── the step-up: one ask at a time, for the whole app ── */

type Ask = { promise: Promise<boolean>; resolve: (passed: boolean) => void };
let ask: Ask | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/**
 * The act needs a second factor passed within 15 minutes: true once the sheet
 * has passed one, false when it was closed. Asked twice at once (two calls
 * refused together), both wait for the same sheet. With no sheet mounted
 * (signed out, fixture mode) the answer is no at once.
 */
export function requestStepUp(): Promise<boolean> {
  if (ask) return ask.promise;
  if (hosts === 0) return Promise.resolve(false);
  let resolve!: (passed: boolean) => void;
  const promise = new Promise<boolean>((r) => (resolve = r));
  ask = { promise, resolve };
  emit();
  return promise;
}

/** The sheet's answer: passed, or closed. */
export function settleStepUp(passed: boolean): void {
  const a = ask;
  ask = null;
  emit();
  a?.resolve(passed);
}

/** The sheet is up while this is true. */
export function useStepUpAsked(): boolean {
  return useSyncExternalStore(subscribe, () => ask !== null);
}

/** The sheet's host counts itself in (`useEffect`), so an ask with nobody to answer it is no. */
export function hostStepUp(): () => void {
  hosts++;
  return () => {
    hosts--;
    if (hosts === 0) settleStepUp(false);
  };
}

/* ── the offer after a sign-in (spec decision 6): once per sign-in ── */

let offerDue = false;
const offerListeners = new Set<() => void>();
const subscribeOffer = (l: () => void) => (offerListeners.add(l), () => void offerListeners.delete(l));

/** A sign-in (not an app start on a kept session): the shell may offer two-step once, if `Me.twoStepOffer` says so. */
export function offerAfterSignIn(): void {
  offerDue = true;
  offerListeners.forEach((l) => l());
}

/** The offer was shown, or the server said no: not again until the next sign-in. */
export function offerSettled(): void {
  if (!offerDue) return;
  offerDue = false;
  offerListeners.forEach((l) => l());
}

export function useOfferDue(): boolean {
  return useSyncExternalStore(subscribeOffer, () => offerDue);
}
