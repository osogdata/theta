import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/**
 * MOVING A MITID VERIFICATION TO ANOTHER ACCOUNT (OSO-1606).
 *
 * A MitID that already verifies another account is refused with
 * `409 cprAlreadyBound`. The person has just proved they hold that MitID, so
 * the refusal carries an OFFER: a masked e-mail address of the other account
 * and a sealed token that `POST /me/identity-verification/takeover` redeems.
 *
 * THE TOKEN IS THE PROOF, kept nowhere. It is AES-256-GCM under a key derived
 * from `IDURA_CPR_HMAC_SECRET`, and holds who proved it, which account held
 * the identity, the identity's HMAC and when the offer ends. Sealed and not
 * merely signed, so the HMAC never leaves the server in the clear. Only the
 * account that got it can redeem it, for ten minutes.
 *
 * ONLY A MASKED ADDRESS IS SHOWN (Niels, 2026-11-25): MitID proves the
 * credential, not the hands holding it, so the other account's name, picture
 * and profile are not shown to whoever holds it.
 */
const LABEL = "theta-mitid-takeover-v1";
export const TAKEOVER_TTL_S = 10 * 60;

export interface TakeoverClaim {
  /** The account that proved the identity, and the only one that may redeem. */
  userId: number;
  /** The account the identity verified when the offer was made. */
  ownerId: number;
  cprHash: string;
  /** "Verificér med navn": MitID's legal name, offered for the pick once the move is made. */
  legalName?: string;
}

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update(LABEL).digest();
}

export function sealTakeover(secret: string, claim: TakeoverClaim, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const body = JSON.stringify({ u: claim.userId, o: claim.ownerId, h: claim.cprHash, n: claim.legalName, e: Math.floor(now / 1000) + TAKEOVER_TTL_S });
  const sealed = Buffer.concat([cipher.update(body, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** The claim, or `null` for anything that is not a live token of ours: forged, cut short, expired. */
export function openTakeover(secret: string, token: string, now = Date.now()): TakeoverClaim | null {
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const body: unknown = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
    if (typeof body !== "object" || body === null) return null;
    const { u, o, h, n, e } = body as Record<string, unknown>;
    if (typeof u !== "number" || typeof o !== "number" || typeof h !== "string" || typeof e !== "number") return null;
    if (n !== undefined && typeof n !== "string") return null;
    if (e < Math.floor(now / 1000)) return null;
    return { userId: u, ownerId: o, cprHash: h, ...(n !== undefined ? { legalName: n } : {}) };
  } catch {
    return null;
  }
}

/**
 * `ops@team.example.com` → `o•••@t•••.com`: the first character of the name and of
 * the domain, and the top-level domain. Enough for the account's own holder to
 * know which address it is, and little use to anybody else.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "•••";
  const first = (s: string) => Array.from(s)[0] ?? "";
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${first(email)}•••@${first(domain)}•••${tld}`;
}
