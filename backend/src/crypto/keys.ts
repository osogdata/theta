import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { config, type Config } from "../config.ts";
import { KEY_ID_PATTERN } from "./key-ring.ts";

/**
 * ONE KEY PER PURPOSE, DERIVED, AND A KEY ID ON EVERYTHING WE SIGN.
 *
 * Every secret the app computes with is `HKDF-SHA256(master[kid], info =
 * "theta:<purpose>:v1")`. Two consequences, and they are the point:
 *
 *  - A LEAK IS CONTAINED TO ITS PURPOSE. The media-URL key forges media URLs
 *    and nothing else; a cursor MAC can never be replayed as a media
 *    signature. Before this, one shared session secret did all eight jobs.
 *  - ROTATION IS NOT AN OUTAGE — done in two deploys. Values carry the key
 *    id that made them (`k1.<mac>`, tokens `k1.<random>`), new ones are made
 *    with the ACTIVE id, and every id in the ring verifies. A new key is
 *    added to every pod's ring first and activated in a second rollout, so
 *    no pod ever sees a key id it does not know.
 *    theta-internal/runbooks/rotate-master-key.md.
 *
 * Derived keys are memoised per parsed config, so `resetConfig()` in a test
 * starts clean without this module needing a reset hook of its own.
 */

export type Purpose =
  | "token-hash"
  | "login-code"
  | "invite-token"
  // "Kopiér link"'s token for an email invitation (OSO-2228): src/modules/auth/tokens.ts.
  | "invite-copy"
  | "group-invite-link"
  | "personal-invite-link"
  | "conversation-invite-link"
  | "messenger-claim"
  | "media-url"
  | "bunny-url"
  // OSO-1450: the credential in a local TUS ticket (src/modules/uploads/tus.ts).
  | "video-tus"
  | "link-preview-image"
  | "cursor"
  // AES-256-GCM over a cursor key part the caller may not read — Anbefalet's
  // score (`sealKeyPart` in src/http/cursor.ts).
  | "cursor-enc"
  | "anon-author-ref"
  | "email-preferences"
  | "group-avatar-url"
  // AES-256-GCM over interop secrets at rest (src/modules/interop/secrets.ts):
  // a verification provider's client secret, the webhook secrets.
  | "interop-secret-enc"
  // HMAC of a connected app's OIDC client secret — the stored verifier.
  | "interop-client-secret"
  // Keygrip keys for oidc-provider's own cookies (interaction, session) —
  // src/modules/interop/oidc/provider.ts. One per kid in the ring.
  | "oidc-cookie"
  // The stateless OIDC-client flow for external verification
  // (src/modules/interop/verification/flow.ts): the state's MAC, and the PKCE
  // verifier and nonce derived from it.
  | "verification-flow"
  // OSO-2223: the MAC on a two-step enrolment token, which carries a wrapped
  // authenticator secret between start and confirm (src/modules/two-step/service.ts).
  | "two-step-enrolment";

export class UnknownKeyIdError extends Error {
  constructor(kid: string) {
    super(`unknown key id ${kid}`);
    this.name = "UnknownKeyIdError";
  }
}

const derived = new WeakMap<Config, Map<string, Buffer>>();

export function activeKeyId(): string {
  return config().activeKeyId;
}

/**
 * Every key id in the ring, the ACTIVE one first. For a consumer that takes a
 * key LIST rather than `<kid>.`-prefixed values — Keygrip signs with the first
 * and verifies with all, which is the same two-deploy rotation as above.
 */
export function ringKeyIds(): string[] {
  const active = activeKeyId();
  return [active, ...[...config().masterKeys.keys()].filter((kid) => kid !== active)];
}

export function isKnownKeyId(kid: string): boolean {
  return config().masterKeys.has(kid);
}

export function purposeKey(purpose: Purpose, kid: string): Buffer {
  const cfg = config();
  let cache = derived.get(cfg);
  if (!cache) {
    cache = new Map();
    derived.set(cfg, cache);
  }
  const slot = `${kid}\u0000${purpose}`;
  const hit = cache.get(slot);
  if (hit) return hit;

  const master = cfg.masterKeys.get(kid);
  if (!master) throw new UnknownKeyIdError(kid);
  const key = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), `theta:${purpose}:v1`, 32));
  cache.set(slot, key);
  return key;
}

export function mac(purpose: Purpose, kid: string, message: string): Buffer {
  return createHmac("sha256", purposeKey(purpose, kid)).update(message).digest();
}

/** `<kid>.<base64url HMAC>` under the ACTIVE key. */
export function signWithKeyId(purpose: Purpose, message: string): string {
  const kid = activeKeyId();
  return `${kid}.${mac(purpose, kid, message).toString("base64url")}`;
}

/**
 * Constant-time check of a `signWithKeyId` value under the key it names. An
 * unknown or missing key id is `false`, never a throw: every caller answers a
 * bad signature with a 404, and a 500 would tell the prober something.
 */
export function verifyWithKeyId(purpose: Purpose, message: string, signed: string): boolean {
  const split = splitKeyId(signed);
  if (!split || !isKnownKeyId(split.kid)) return false;
  const expected = Buffer.from(mac(purpose, split.kid, message).toString("base64url"));
  const actual = Buffer.from(split.rest);
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/** `k1.rest` → `{ kid: "k1", rest: "rest" }`; anything else → null. */
export function splitKeyId(value: string): { kid: string; rest: string } | null {
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const kid = value.slice(0, dot);
  if (!KEY_ID_PATTERN.test(kid)) return null;
  return { kid, rest: value.slice(dot + 1) };
}
