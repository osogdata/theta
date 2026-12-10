import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/**
 * THE LEGAL NAME, HELD BY THE CLIENT FOR TEN MINUTES, NOT BY US.
 *
 * Turning on a confirmed name is two steps: MitID, then picking which of the
 * legal name's words to show. Nothing is stored until the pick is saved
 * (decision 2026-12-09), so the name MitID gave travels between the two steps
 * sealed (AES-256-GCM under a key derived from the CPR HMAC secret, its own
 * label), bound to the account that proved it. The client cannot read a name
 * it did not get from us, nor forge or reuse one for another account.
 */

const LABEL = "theta-verified-name-v1";
export const VERIFIED_NAME_TTL_S = 10 * 60;

export interface VerifiedNameClaim {
  /** The account that proved the identity, and the only one that may redeem. */
  userId: number;
  legalName: string;
  /**
   * MitID's legal name differs from the one the account's confirmed name
   * already stands on (drizzle/0198): the pick that follows replaces it and
   * is free. Absent (false) when the confirmed name was off, or the same.
   */
  newLegalName?: boolean;
}

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update(LABEL).digest();
}

export function sealVerifiedName(secret: string, claim: VerifiedNameClaim, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const body = JSON.stringify({
    u: claim.userId,
    n: claim.legalName,
    ...(claim.newLegalName ? { c: true } : {}),
    e: Math.floor(now / 1000) + VERIFIED_NAME_TTL_S,
  });
  const sealed = Buffer.concat([cipher.update(body, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** The claim, or `null` for anything tampered, malformed or expired. */
export function openVerifiedName(secret: string, token: string, now = Date.now()): VerifiedNameClaim | null {
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const body: unknown = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
    if (typeof body !== "object" || body === null) return null;
    const { u, n, c, e } = body as Record<string, unknown>;
    if (typeof u !== "number" || typeof n !== "string" || typeof e !== "number") return null;
    if (e < Math.floor(now / 1000)) return null;
    return c === true ? { userId: u, legalName: n, newLegalName: true } : { userId: u, legalName: n };
  } catch {
    return null;
  }
}
