import type { components } from "@theta/api-client";

/**
 * PASSKEYS IN THE BROWSER (OSO-2225 phase B, OSO-2224's routes). The server
 * speaks WebAuthn's JSON form (base64url for every byte string), the browser
 * speaks ArrayBuffers; this is the translation, both ways, and nothing else.
 * Written out rather than taken from `PublicKeyCredential.parse*FromJSON`,
 * which Safari before 18.4 and older Chromes lack.
 */

type Schemas = components["schemas"];
export type CreationOptionsJSON = Schemas["PasskeyCreationOptions"];
export type RequestOptionsJSON = Schemas["PasskeyRequestOptions"];
export type RegistrationJSON = Schemas["PasskeyRegistrationInput"];
export type AssertionJSON = Schemas["PasskeyAssertionInput"];

function fromBase64url(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function toBase64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

type Descriptor = { id: string; type: "public-key"; transports?: string[] };
const descriptors = (list: Descriptor[] | undefined): PublicKeyCredentialDescriptor[] | undefined =>
  list?.map((d) => ({ id: fromBase64url(d.id), type: d.type, transports: d.transports as AuthenticatorTransport[] }));

/**
 * PASSKEYS ARE OFF IN V1 (Niels, 2026-12-12): two-step is the authenticator
 * app and recovery codes only. Every passkey offer on the site (the sign-in
 * autofill, the setup, "Tilføj en adgangsnøgle", the two-step screen) asks
 * `passkeysSupported` first, so this one switch hides them all:
 * `NEXT_PUBLIC_THETA_PASSKEYS=1` at build time, beside the backend's
 * `THETA_PASSKEYS=1`. Read on each call (Next inlines the value), so a test
 * can switch it on with `vi.stubEnv`.
 */
export const passkeysOn = (): boolean => process.env.NEXT_PUBLIC_THETA_PASSKEYS === "1";

/** This browser can make and use passkeys at all, and Theta offers them (`passkeysOn`). */
export function passkeysSupported(): boolean {
  return passkeysOn() && typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && !!navigator.credentials;
}

/**
 * This device can make a passkey of its own, unlocked by a fingerprint, a
 * face or the screen lock (`isUserVerifyingPlatformAuthenticatorAvailable`),
 * rather than only on a phone or a security key held up to it.
 */
export async function platformPasskeyAvailable(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  const check = window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;
  return typeof check === "function" ? check.call(window.PublicKeyCredential).catch(() => false) : false;
}

/** This browser can offer passkeys in a field's autofill (conditional mediation, D3). */
export async function autofillSupported(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  const check = window.PublicKeyCredential.isConditionalMediationAvailable;
  return typeof check === "function" ? check.call(window.PublicKeyCredential).catch(() => false) : false;
}

/** Make a passkey for the options `POST /me/two-step/passkeys/options` answered. */
export async function createPasskey(options: CreationOptionsJSON): Promise<RegistrationJSON> {
  const publicKey: PublicKeyCredentialCreationOptions = {
    ...(options as unknown as PublicKeyCredentialCreationOptions),
    challenge: fromBase64url(options.challenge),
    user: { ...options.user, id: fromBase64url(options.user.id) },
    excludeCredentials: descriptors(options.excludeCredentials),
  };
  const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
  if (!credential) throw new DOMException("No passkey was made.", "NotAllowedError");
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: "public-key",
    response: {
      clientDataJSON: toBase64url(response.clientDataJSON),
      attestationObject: toBase64url(response.attestationObject),
      ...(typeof response.getTransports === "function" ? { transports: response.getTransports() } : {}),
    },
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
    clientExtensionResults: { ...credential.getClientExtensionResults() },
  };
}

/**
 * Use a passkey for the options a `passkey-options` route answered. With
 * `conditional`, the browser offers it in the autofill of a field marked
 * `autocomplete="… webauthn"` and the promise waits until one is picked (or
 * `signal` aborts it).
 */
export async function getPasskey(
  options: RequestOptionsJSON,
  { conditional = false, signal }: { conditional?: boolean; signal?: AbortSignal } = {},
): Promise<AssertionJSON> {
  const publicKey: PublicKeyCredentialRequestOptions = {
    ...(options as unknown as PublicKeyCredentialRequestOptions),
    challenge: fromBase64url(options.challenge),
    allowCredentials: descriptors(options.allowCredentials),
  };
  const credential = (await navigator.credentials.get({
    publicKey,
    signal,
    ...(conditional ? { mediation: "conditional" as CredentialMediationRequirement } : {}),
  })) as PublicKeyCredential | null;
  if (!credential) throw new DOMException("No passkey was used.", "NotAllowedError");
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: "public-key",
    response: {
      clientDataJSON: toBase64url(response.clientDataJSON),
      authenticatorData: toBase64url(response.authenticatorData),
      signature: toBase64url(response.signature),
      ...(response.userHandle ? { userHandle: toBase64url(response.userHandle) } : {}),
    },
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
    clientExtensionResults: { ...credential.getClientExtensionResults() },
  };
}

/** The person closed the browser's passkey prompt, or it timed out: not an error to report. */
export function passkeyCancelled(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError");
}

/** The device already holds a passkey for this account (one of `excludeCredentials`). */
export function passkeyExists(error: unknown): boolean {
  return error instanceof DOMException && error.name === "InvalidStateError";
}
