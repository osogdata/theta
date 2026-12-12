import { randomInt } from "node:crypto";
import { activeKeyId, ringKeyIds } from "../../crypto/keys.ts";
import { hashToken } from "../../auth/tokens.ts";

/**
 * RESERVEKODER (D2): ten one-time codes, ten characters each, shown as
 * `xxxxx-xxxxx`, stored only as `hashToken`. 50 bits each, from Crockford's
 * base32 (lower case, no i, l, o or u), so nothing on paper is ambiguous;
 * what a person types back is read generously (`normalizeRecoveryCode`).
 *
 * `hashToken` takes a token that names its ring key, so the stored value is
 * `hashToken("<active kid>.<code>")`, and a code is looked up under every key
 * in the ring (`recoveryCodeHashes`): a code printed before a key rotation
 * still works after it.
 */

export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const LENGTH = 10;

/** Ten fresh codes as shown (`xxxxx-xxxxx`) and the hashes to store. */
export function mintRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes: string[] = [];
  for (let n = 0; n < RECOVERY_CODE_COUNT; n++) {
    let raw = "";
    for (let i = 0; i < LENGTH; i++) raw += ALPHABET[randomInt(ALPHABET.length)];
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  const kid = activeKeyId();
  return { codes, hashes: codes.map((code) => hashToken(`${kid}.${normalizeRecoveryCode(code)!}`)) };
}

/**
 * What was typed, as stored: lower case, spaces and hyphens dropped, and the
 * letters Crockford reads as digits (o → 0, i and l → 1). Null for anything
 * that cannot be a code, so a wrong length is not a database round trip.
 */
export function normalizeRecoveryCode(typed: string): string | null {
  const code = typed
    .toLowerCase()
    .replace(/[\s-]+/g, "")
    .replace(/o/g, "0")
    .replace(/[il]/g, "1");
  if (code.length !== LENGTH) return null;
  for (const c of code) if (!ALPHABET.includes(c)) return null;
  return code;
}

/** Every stored form `typed` could have, one per key in the ring. */
export function recoveryCodeHashes(typed: string): string[] {
  const code = normalizeRecoveryCode(typed);
  if (code === null) return [];
  return ringKeyIds().map((kid) => hashToken(`${kid}.${code}`));
}
