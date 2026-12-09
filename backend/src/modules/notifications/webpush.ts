import { createECDH } from "node:crypto";
import { createRequire } from "node:module";
import { isWebPushEndpoint } from "../../lib/webpush-endpoint.ts";
import { guardedDispatcher } from "../link-previews/fetch.ts";
import { notificationsConfig } from "./config.ts";

/**
 * WEB PUSH, BY THE LIBRARY THAT OWNS THE SPECS
 *
 *   RFC 8291 — Message Encryption for Web Push (the "aes128gcm" scheme)
 *   RFC 8188 — Encrypted Content-Encoding for HTTP (the body framing)
 *   RFC 8292 — VAPID (the `Authorization: vapid t=…, k=…` header)
 *
 * All three used to be implemented here by hand — HKDF-Extract/Expand over
 * `createHmac`, ECDH over `createECDH`, AES-128-GCM over `createCipheriv`, and
 * an ES256 JWT assembled from a JWK. That code was correct, and correct is not
 * the same as maintained: `web-push` is the reference Node implementation of
 * both RFCs, it is what the plugin's rubygem was, and it has the adversarial
 * mileage a careful reading of the specs cannot buy. The whole stack is now
 * `webpush.generateRequestDetails()`.
 *
 * WHY generateRequestDetails AND NOT sendNotification. The library's own
 * sender is `node:https`; this service delivers over `fetch`, and the delivery
 * contract below — every failure comes back as a `PushResult`, never as an
 * exception, and 404/410 is `gone` — is what `jobs.ts` prunes subscriptions
 * on. `generateRequestDetails` is the library's supported seam for exactly
 * this: it does the encryption and the VAPID signing and hands back the
 * headers and the body, and the transport stays ours. Nothing crypto-shaped
 * is left in this file.
 *
 * WHAT THIS FILE STILL ENFORCES ITSELF, because the library does not:
 *
 *   1. KEY ENCODING. `usePushSubscription.ts` sends STANDARD base64 (`btoa`
 *      over the raw key bytes) and VAPID keys are conventionally base64url —
 *      and `web-push` *rejects* a VAPID key containing `+`, `/` or `=`
 *      outright (`urlsafe-base64-helper.js`). Every key is decoded with Node's
 *      tolerant base64url decoder, which accepts both alphabets, and re-encoded
 *      to unpadded base64url before it is handed over.
 *   2. THE 0x04 PREFIX. `web-push` checks that a key decodes to 65 bytes; it
 *      does not check that it is an *uncompressed* point.
 *   3. THE VAPID PAIR. `web-push` signs with the private scalar and copies the
 *      public key into `k=` without ever relating the two, so a mismatched
 *      pair becomes a 401 from Mozilla with no useful message. The public
 *      point is re-derived from the scalar and compared, so it fails HERE.
 */

const require_ = createRequire(import.meta.url);

interface RequestDetails {
  method: string;
  headers: Record<string, string | number>;
  body: Buffer | null;
  endpoint: string;
}

interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

interface WebPushModule {
  generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      TTL: number;
      urgency: string;
      contentEncoding: string;
      vapidDetails: VapidDetails;
    },
  ): RequestDetails;
}

// `web-push` is CommonJS and ships no type declarations, and `package.json` is
// orchestrator-owned so `@types/web-push` cannot be added from here. The
// surface actually used is four lines of interface, above.
const webpush = require_("web-push") as WebPushModule;

const CONTENT_ENCODING = "aes128gcm";
/** Four weeks, the same default `web-push` uses. */
const DEFAULT_TTL_SECONDS = 2419200;

/**
 * Still exported: `test/notification-jobs.test.ts` builds its VAPID fixtures
 * with it. It is a base64url encoder, not a cryptographic primitive.
 */
export function encodeBase64Url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

/**
 * One decoder for both alphabets. Node's `base64url` decoder accepts `+`, `/`
 * and `=` as well as `-` and `_`, so this normalises standard base64 and
 * base64url alike onto the unpadded base64url `web-push` insists on.
 */
function toBase64Url(value: string): string {
  return Buffer.from(value, "base64url").toString("base64url");
}

export interface Subscription {
  endpoint: string;
  /** The subscription's public key, 65 bytes uncompressed P-256. */
  p256dh: string;
  /** The subscription's 16-byte auth secret. */
  auth: string;
}

/**
 * Validate and normalise a browser's keys.
 *
 * This throws rather than returning a failed `PushResult`, and deliberately:
 * a subscription whose keys are the wrong shape is a stored-data bug, not a
 * push service having a bad afternoon, and that is the behaviour `jobs.ts` has
 * always seen.
 */
function subscriptionKeys(subscription: Subscription): {
  p256dh: string;
  auth: string;
} {
  const point = Buffer.from(subscription.p256dh, "base64url");
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("p256dh is not an uncompressed P-256 point");
  }
  const auth = Buffer.from(subscription.auth, "base64url");
  if (auth.length !== 16) {
    throw new Error("auth secret must be 16 bytes");
  }
  return { p256dh: point.toString("base64url"), auth: auth.toString("base64url") };
}

/**
 * The configured VAPID identity, normalised and checked.
 *
 * `web-push` picks its own 12-hour expiry (RFC 8292 caps it at 24) and signs
 * ES256 with the raw r||s signature `jws` produces, which is the pair of
 * details the hand-rolled version documented as the easy way to earn a
 * contentless 401.
 */
function vapidDetails(): VapidDetails {
  const cfg = notificationsConfig();
  if (!cfg.THETA_VAPID_PUBLIC_KEY || !cfg.THETA_VAPID_PRIVATE_KEY) {
    throw new Error("VAPID keys are not configured");
  }

  const point = Buffer.from(cfg.THETA_VAPID_PUBLIC_KEY, "base64url");
  const scalar = Buffer.from(cfg.THETA_VAPID_PRIVATE_KEY, "base64url");
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("VAPID public key is not an uncompressed P-256 point");
  }
  if (scalar.length !== 32) {
    throw new Error("VAPID private key must be 32 bytes");
  }

  // Not crypto — a config assertion. `web-push` never relates the two halves.
  const derived = createECDH("prime256v1");
  derived.setPrivateKey(scalar);
  if (!derived.getPublicKey().equals(point)) {
    throw new Error("VAPID public key does not match the private key");
  }

  return {
    subject: cfg.THETA_VAPID_CONTACT,
    publicKey: toBase64Url(cfg.THETA_VAPID_PUBLIC_KEY),
    privateKey: toBase64Url(cfg.THETA_VAPID_PRIVATE_KEY),
  };
}

function endpointHost(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    const credentials = url.username || url.password ? "(credentials)@" : "";
    return url.host ? `${url.protocol}//${credentials}${url.host}` : `a ${url.protocol} endpoint`;
  } catch {
    return "an endpoint that is not a URL";
  }
}

export interface PushResult {
  status: number;
  /** 404/410: the browser dropped the subscription for good. */
  gone: boolean;
  error?: string | undefined;
}

/**
 * Deliver one encrypted payload. Network failures — and a missing VAPID
 * configuration — come back as a result, not an exception, because the
 * caller's job is to keep going for the user's OTHER devices: one endpoint
 * timing out must not cost somebody their phone notification.
 *
 * ONE REQUEST PER CALL, and `jobs.ts` awaits them one at a time. There is no
 * batching and no rate limiting here, there was none before, and `web-push`
 * introduces none — the Web Push protocol has no batch endpoint.
 */
export async function sendWebPush(
  subscription: Subscription,
  payload: string,
  options: { ttlSeconds?: number; urgency?: string } = {},
): Promise<PushResult> {
  // Before the keys, so a row this refuses fails the same way every time and
  // is pruned like any dead subscription (jobs.ts), never sent to.
  if (!isWebPushEndpoint(subscription.endpoint)) {
    // Scheme and host only: the rest of an endpoint is the device's push token. A
    // real browser's host showing up here means the list needs it, and the
    // row is pruned within a day or so otherwise.
    console.warn(`[theta-push] not sending to ${endpointHost(subscription.endpoint)}: not a known web push service`);
    return { status: 0, gone: false, error: "endpoint is not a known web push service" };
  }
  const keys = subscriptionKeys(subscription);

  try {
    const details = webpush.generateRequestDetails(
      { endpoint: subscription.endpoint, keys },
      payload,
      {
        TTL: options.ttlSeconds ?? DEFAULT_TTL_SECONDS,
        urgency: options.urgency ?? "normal",
        contentEncoding: CONTENT_ENCODING,
        vapidDetails: vapidDetails(),
      },
    );

    // `fetch` wants string header values; `web-push` numbers its TTL. It also
    // sets `Content-Length`, which undici recomputes from the body — the same
    // number either way.
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(details.headers)) {
      headers[name] = String(value);
    }

    const response = await fetch(details.endpoint, {
      method: details.method,
      headers,
      ...(details.body ? { body: new Uint8Array(details.body) } : {}),
      // The host is checked above; these keep it that way. A push service
      // answers a send itself and has no reason to redirect one, so a 3xx is
      // a failed push rather than a hop to an address nobody checked, and the
      // socket only opens to a public address whatever the name resolves to.
      redirect: "manual",
      dispatcher: guardedDispatcher,
      // A hung send holds one of the push pool's slots, and a shutdown
      // waits for it (jobPool.ts); undici alone would give it five minutes.
      signal: AbortSignal.timeout(10_000),
    });

    return {
      status: response.status,
      gone: response.status === 404 || response.status === 410,
      error: response.ok ? undefined : `push service answered ${response.status}`,
    };
  } catch (err) {
    return {
      status: 0,
      gone: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
