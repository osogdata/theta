import { createHmac, timingSafeEqual } from "node:crypto";
import { keyProvider } from "../../crypto/dm/kek.ts";
import { unwrapKeys } from "../../crypto/dm/keys.ts";
import { DmKeysUnavailableError } from "../../crypto/dm/errors.ts";

/**
 * GODKENDELSESAPP: RFC 6238 (TOTP) over RFC 4226 (HOTP), with `node:crypto`
 * and nothing else. SHA-1, 6 digits, 30-second steps, one step of drift
 * either way (D2): the defaults every authenticator app uses.
 *
 * THE SECRET AT REST is a data key from the DM key provider
 * (`src/crypto/dm/kek.ts`: OpenBao transit in production, the local KEK
 * elsewhere): its first 20 bytes are the secret, and the row stores only the
 * wrapped key (`two_step_factors.secret_ciphertext`). So the secret is never
 * in the database in the clear, no second cipher or key exists for it, and
 * every unwrap is in OpenBao's audit log like a conversation key.
 */

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** RFC 4226 recommends 160 bits; the key provider's data keys are 256. */
const SECRET_BYTES = 20;
/** Steps accepted either side of now: ±30 s of clock drift. */
const DRIFT_STEPS = 1;

/** RFC 4226 §5.3: HMAC-SHA-1 over the counter, dynamic truncation. */
export function hotp(secret: Buffer, counter: number, digits: number = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return binary.toString().padStart(digits, "0");
}

/** The 30-second step `unixMs` falls in. */
export function totpStep(unixMs: number): number {
  return Math.floor(unixMs / 1000 / TOTP_STEP_SECONDS);
}

/**
 * The step `code` is valid for, within ±1 step of `now`, and NEWER than
 * `lastUsedStep` (replay: a code, or an older one, that was already accepted
 * is refused). Null for anything else. The newest matching step wins, so a
 * code from the step ahead cannot be followed by the current one.
 */
export function matchTotp(
  secret: Buffer,
  code: string,
  now: number,
  lastUsedStep: number | null,
): number | null {
  const typed = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(typed)) return null;
  const current = totpStep(now);
  for (let step = current + DRIFT_STEPS; step >= current - DRIFT_STEPS; step--) {
    if (lastUsedStep !== null && step <= lastUsedStep) break;
    const expected = Buffer.from(hotp(secret, step));
    if (timingSafeEqual(expected, Buffer.from(typed))) return step;
  }
  return null;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32, unpadded: what `otpauth://` URIs and the apps' manual entry take. */
export function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/**
 * The URI an authenticator app reads from a QR code (Key Uri Format). The
 * label is "Theta:<email>" so a person with several accounts can tell them
 * apart in the app.
 */
export function otpauthUri(secret: Buffer, account: string): string {
  const label = encodeURIComponent(`Theta:${account}`);
  const params = new URLSearchParams({
    secret: base32(secret),
    issuer: "Theta",
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** A fresh secret, and the wrapped key it is stored as. */
export async function newTotpSecret(): Promise<{ secret: Buffer; wrapped: string }> {
  const { key, wrapped } = await keyProvider().newDataKey();
  return { secret: Buffer.from(key.subarray(0, SECRET_BYTES)), wrapped };
}

/** The secret behind a stored `secret_ciphertext`. Throws when it does not unwrap. */
export async function openTotpSecret(wrapped: string): Promise<Buffer> {
  const key = (await unwrapKeys([wrapped])).get(wrapped);
  if (!key) throw new DmKeysUnavailableError("two-step: an authenticator secret does not unwrap");
  return Buffer.from(key.subarray(0, SECRET_BYTES));
}
