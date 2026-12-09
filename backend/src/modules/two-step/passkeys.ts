import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { z } from "zod";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { config } from "../../config.ts";
import { appUrl } from "../mail/templates.ts";
import type { PasskeyCreationOptionsSchema, PasskeyRequestOptionsSchema } from "../../schemas/two-step.ts";

/**
 * ADGANGSNØGLER: WebAuthn through `@simplewebauthn/server` (OSO-2224, spec
 * D2/D3). This file is the only place that knows the relying party and the
 * library; the routes hand it JSON and get facts back.
 *
 * THE RELYING PARTY is the site's public address (`FRONTEND_URL`): its host
 * is the RP ID (app.theta.dk, stage.theta.dk, a dev box), its origin the one
 * a browser signs for. The Android app signs for its own origin
 * (`THETA_PASSKEY_ANDROID_ORIGINS`); the iOS app for the web's.
 *
 * User verification (Face ID, a PIN) is REQUIRED every time, and a new
 * passkey must be discoverable (a resident key): that is what lets the email
 * field on /login offer it with no address typed (D3).
 *
 * THE USER HANDLE IS THE ACCOUNT ID, as decimal text. A discoverable
 * credential hands it back in every assertion, so an anonymous sign-in knows
 * whose passkeys to read (`passkeyHolder`). It names nothing an account's
 * profile URL does not, and a forged one only finds no credential.
 */

export type { AuthenticationResponseJSON, RegistrationResponseJSON };

/** A WebAuthn challenge is good this long (D8), and so is the ceremony. */
export const CHALLENGE_TTL_MS = 5 * 60_000;

export function relyingParty(): { rpId: string; origins: string[] } {
  // The site is the one every link is built on (`appUrl`, the single frontend-origin accessor).
  const site = new URL(appUrl());
  return { rpId: site.hostname, origins: [site.origin, ...config().THETA_PASSKEY_ANDROID_ORIGINS] };
}

export function userHandleOf(userId: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(String(userId), "utf8"));
}

/** The account a discoverable credential names, or null for a handle we did not write. */
export function passkeyHolder(response: AuthenticationResponseJSON): number | null {
  const handle = response.response.userHandle;
  if (!handle) return null;
  const text = Buffer.from(handle, "base64url").toString("utf8");
  if (!/^[1-9]\d{0,14}$/.test(text)) return null;
  return Number(text);
}

/**
 * The challenge the client says it signed, read out of `clientDataJSON`, so
 * the route can take that row before anything is verified. Null for a body
 * that is not one.
 */
export function signedChallenge(response: { response: { clientDataJSON: string } }): string | null {
  try {
    const challenge = decodeClientDataJSON(response.response.clientDataJSON).challenge;
    return typeof challenge === "string" && challenge.length > 0 ? challenge : null;
  } catch {
    return null;
  }
}

export interface StoredPasskey {
  credentialId: Buffer;
  transports: string[] | null;
}

const transportsOf = (p: StoredPasskey) =>
  p.transports && p.transports.length > 0 ? { transports: p.transports } : {};

/** The library's JSON, as the contract states it (the same object; its interfaces lack the index signature). */
type CreationOptions = z.infer<typeof PasskeyCreationOptionsSchema>;
type RequestOptions = z.infer<typeof PasskeyRequestOptionsSchema>;

export async function registrationOptions(
  user: { id: number; email: string; name: string },
  existing: readonly StoredPasskey[],
): Promise<CreationOptions> {
  const options = await generateRegistrationOptions({
    rpName: "Theta",
    rpID: relyingParty().rpId,
    userName: user.email,
    userDisplayName: user.name,
    userID: userHandleOf(user.id),
    timeout: CHALLENGE_TTL_MS,
    attestationType: "none",
    // The same authenticator twice is refused by the browser, not by us.
    excludeCredentials: existing.map((p) => ({ id: p.credentialId.toString("base64url"), ...transportsOf(p) })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
  });
  return options as unknown as CreationOptions;
}

/** For a sign-in with no address (`allow` empty) or the account's own passkeys. */
export async function authenticationOptions(allow: readonly StoredPasskey[]): Promise<RequestOptions> {
  const options = await generateAuthenticationOptions({
    rpID: relyingParty().rpId,
    timeout: CHALLENGE_TTL_MS,
    userVerification: "required",
    ...(allow.length > 0
      ? { allowCredentials: allow.map((p) => ({ id: p.credentialId.toString("base64url"), ...transportsOf(p) })) }
      : {}),
  });
  return options as unknown as RequestOptions;
}

export interface NewPasskey {
  credentialId: Buffer;
  publicKey: Buffer;
  signCount: number;
  transports: string[];
}

/** The new credential, or null for anything that does not verify (one refusal for all). */
export async function verifyRegistration(
  response: RegistrationResponseJSON,
  challenge: string,
): Promise<NewPasskey | null> {
  const rp = relyingParty();
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
    });
    if (!result.verified) return null;
    const { credential } = result.registrationInfo;
    return {
      credentialId: Buffer.from(credential.id, "base64url"),
      publicKey: Buffer.from(credential.publicKey),
      signCount: credential.counter,
      transports: credential.transports ?? response.response.transports ?? [],
    };
  } catch {
    return null;
  }
}

/**
 * The counter the authenticator now reports, or null when the assertion does
 * not verify. The library refuses a counter that did not grow (a cloned
 * key), unless both are 0, which is what synced passkeys always send.
 */
export async function verifyAssertion(
  response: AuthenticationResponseJSON,
  challenge: string,
  stored: { credentialId: Buffer; publicKey: Buffer; signCount: number | null },
): Promise<number | null> {
  const rp = relyingParty();
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
      credential: {
        id: stored.credentialId.toString("base64url"),
        publicKey: new Uint8Array(stored.publicKey),
        counter: stored.signCount ?? 0,
      },
    });
    return result.verified ? result.authenticationInfo.newCounter : null;
  } catch {
    return null;
  }
}
