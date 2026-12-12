import ThetaCredentials, { type PasskeyAnswer } from "../../modules/theta-credentials";

/**
 * ADGANGSNØGLER IN THE APP (OSO-2226) over modules/theta-credentials: the
 * server's WebAuthn options in, the credential out as the object the server's
 * `credential` field takes. Both platforms hand back WebAuthn's JSON; this
 * only fills what one leaves out and the server's schema requires.
 */

export type PasskeyResult =
  | { credential: Record<string, unknown> }
  // `detail`: the phone's own words for a failure (iOS/Android), shown only in the dev build.
  | { error: "cancelled" | "none" | "failed" | "unavailable"; detail?: string };

/**
 * PASSKEYS ARE OFF IN V1 (Niels, 2026-12-12): two-step is the authenticator
 * app and recovery codes only. Every passkey offer in the app (the login's
 * autofill and saved-login sheet, the setup, "Tilføj en adgangsnøgle", the
 * two-step card) asks `passkeysAvailable` first, so this one line hides them
 * all. Keep it in step with the backend's `THETA_PASSKEYS` and the web's
 * `NEXT_PUBLIC_THETA_PASSKEYS`.
 */
export const PASSKEYS = false;

/** This build can make and use passkeys (both functions are in its native module), and Theta offers them (`PASSKEYS`). */
export function passkeysAvailable(): boolean {
  if (!PASSKEYS) return false;
  if (typeof ThetaCredentials?.createPasskey !== "function" || typeof ThetaCredentials?.getPasskey !== "function") return false;
  return ThetaCredentials.passkeysSupported?.() ?? true;
}

export type Biometry = "faceId" | "touchId" | "fingerprint" | null;

/**
 * How this phone unlocks a passkey, for the buttons that name it ("Brug Face
 * ID"). Null when it has none set up, or on a build from before the module
 * could say: the buttons then say "Brug adgangsnøgle".
 */
export function biometry(): Biometry {
  try {
    return ThetaCredentials?.biometry?.() ?? null;
  } catch {
    return null;
  }
}

/** The credential's JSON as the server reads it, or null when it is not one. */
export function credentialOf(json: string): Record<string, unknown> | null {
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!c || typeof c !== "object" || typeof c.id !== "string") return null;
  const response = (c.response ?? {}) as Record<string, unknown>;
  // Android may send a null user handle; the server's field is a string or absent.
  if (response.userHandle === null) delete response.userHandle;
  return { ...c, rawId: c.rawId ?? c.id, type: "public-key", response, clientExtensionResults: c.clientExtensionResults ?? {} };
}

function result(answer: PasskeyAnswer): PasskeyResult {
  if ("error" in answer) return { error: answer.error, detail: answer.message };
  const credential = credentialOf(answer.json);
  return credential ? { credential } : { error: "failed" };
}

/** A new passkey for `options` (`POST /me/two-step/passkeys/options`). */
export async function makePasskey(options: unknown): Promise<PasskeyResult> {
  if (!passkeysAvailable()) return { error: "unavailable" };
  return result(await ThetaCredentials!.createPasskey!(JSON.stringify(options)));
}

/** The account's passkey answering `options` (`POST /two-step/passkey-options`). */
export async function answerWithPasskey(options: unknown): Promise<PasskeyResult> {
  if (!passkeysAvailable()) return { error: "unavailable" };
  return result(await ThetaCredentials!.getPasskey!(JSON.stringify(options)));
}
