import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify as verifySignature,
} from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import { resetNotificationsConfig } from "../src/modules/notifications/config.ts";
import { sendWebPush } from "../src/modules/notifications/webpush.ts";
import { guardedDispatcher } from "../src/modules/link-previews/fetch.ts";
import { isWebPushEndpoint } from "../src/lib/webpush-endpoint.ts";

/**
 * Web push, proved by DECRYPTING WHAT GOES ON THE WIRE.
 *
 * `webpush.ts` no longer implements RFC 8291 — `web-push` does — so there is
 * nothing left to unit-test in isolation and these tests drive `sendWebPush`,
 * the one thing `jobs.ts` calls. `fetch` is stubbed, the request it was handed
 * is captured, and the test then plays the BROWSER: it walks RFC 8291
 * backwards with the subscription's private key and asserts the payload comes
 * back byte for byte.
 *
 * That is the whole point of keeping this shape after the migration. The
 * receiver side below is an independent implementation of the same two RFCs
 * the deleted code implemented, so a passing test says the library puts the
 * same bytes on the wire the hand-rolled version did — which a push service
 * will never tell you (it answers 201 and the browser silently discards a
 * message it cannot decrypt).
 */

const previousEnv = { ...process.env };
const realFetch = globalThis.fetch;

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Buffer | null;
  redirect: RequestInit["redirect"];
  dispatcher: unknown;
}

let captured: CapturedRequest[] = [];
let responseStatus = 201;
let fetchThrows: Error | null = null;

function stubFetch(): void {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(
      (init?.headers ?? {}) as Record<string, string>,
    )) {
      headers[name] = value;
    }
    captured.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: init?.body ? Buffer.from(init.body as Uint8Array) : null,
      redirect: init?.redirect,
      dispatcher: init?.dispatcher,
    });
    if (fetchThrows) throw fetchThrows;
    return new Response(null, { status: responseStatus });
  }) as typeof fetch;
}

function onlyRequest(): CapturedRequest {
  expect(captured).toHaveLength(1);
  return captured[0]!;
}

/** A browser's subscription: a P-256 keypair and a 16-byte auth secret. */
function makeSubscription() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: "https://updates.push.services.mozilla.com/wpush/v2/abc123",
    // STANDARD base64, because that is what `usePushSubscription.ts` sends:
    // it builds its keys with btoa() over the raw bytes, not base64url.
    p256dh: ecdh.getPublicKey().toString("base64"),
    auth: randomBytes(16).toString("base64"),
    privateKey: ecdh.getPrivateKey(),
    publicKey: ecdh.getPublicKey(),
  };
}

// --- the receiver's half of RFC 8291 §3.4 + RFC 8188 §2, owned by the test ---

function hkdfExtract(salt: Buffer, ikm: Buffer): Buffer {
  return createHmac("sha256", salt).update(ikm).digest();
}

function hkdfExpand(prk: Buffer, info: Buffer, length: number): Buffer {
  return createHmac("sha256", prk)
    .update(Buffer.concat([info, Buffer.from([1])]))
    .digest()
    .subarray(0, length);
}

function decrypt(
  body: Buffer,
  subscription: { privateKey: Buffer; publicKey: Buffer; auth: string },
): string {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const serverPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);

  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(subscription.privateKey);
  const shared = ecdh.computeSecret(serverPublic);

  // Two extractions with DIFFERENT salts: the auth secret first (RFC 8291
  // §3.3), the per-message salt second (RFC 8188 §2.2).
  const authPrk = hkdfExtract(Buffer.from(subscription.auth, "base64url"), shared);
  const ikm = hkdfExpand(
    authPrk,
    Buffer.concat([
      Buffer.from("WebPush: info\0", "utf8"),
      subscription.publicKey,
      serverPublic,
    ]),
    32,
  );

  const prk = hkdfExtract(salt, ikm);
  const key = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);

  const tag = ciphertext.subarray(ciphertext.length - 16);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);

  // The last byte is the record delimiter: 0x02 for the final record.
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

/** A VAPID keypair in the raw form the config holds. */
function makeVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const pubJwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const privJwk = privateKey.export({ format: "jwk" }) as { d: string };

  return {
    point: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(pubJwk.x, "base64url"),
      Buffer.from(pubJwk.y, "base64url"),
    ]),
    scalar: Buffer.from(privJwk.d, "base64url"),
  };
}

const vapid = makeVapidKeys();

function useVapidKeys(publicKey: string, privateKey: string): void {
  process.env.THETA_VAPID_PUBLIC_KEY = publicKey;
  process.env.THETA_VAPID_PRIVATE_KEY = privateKey;
  resetNotificationsConfig();
}

function restoreVapidKeys(): void {
  useVapidKeys(vapid.point.toString("base64url"), vapid.scalar.toString("base64url"));
}

beforeAll(() => {
  process.env.THETA_VAPID_CONTACT = "mailto:ops@example.org";
  restoreVapidKeys();
  stubFetch();
});

afterEach(() => {
  captured = [];
  responseStatus = 201;
  fetchThrows = null;
  restoreVapidKeys();
});

afterAll(() => {
  globalThis.fetch = realFetch;
  process.env = previousEnv;
  resetNotificationsConfig();
});

describe("sendWebPush — the request", () => {
  it("sends a body the subscription can decrypt, the way a browser would", async () => {
    const subscription = makeSubscription();
    const payload = JSON.stringify({
      title: "Ada kommenterede dit opslag",
      body: "Så hyggeligt! Jeg kommer gerne på lørdag ☀️",
      data: { url: "/grupper/nabo/opslag/12#kommentar-34", notification_id: 5 },
    });

    const result = await sendWebPush(subscription, payload);
    expect(result).toEqual({ status: 201, gone: false, error: undefined });

    const request = onlyRequest();
    expect(request.url).toBe(subscription.endpoint);
    expect(request.method).toBe("POST");
    expect(decrypt(request.body!, subscription)).toBe(payload);
  });

  it("frames the body exactly as RFC 8188 says", async () => {
    const subscription = makeSubscription();
    await sendWebPush(subscription, "hej");

    const body = onlyRequest().body!;
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body.readUInt8(20)).toBe(65);
    // 21-byte header + 65-byte key + "hej" + delimiter + 16-byte GCM tag.
    expect(body.length).toBe(21 + 65 + 4 + 16);
  });

  it("sets the headers a push service requires", async () => {
    const subscription = makeSubscription();
    await sendWebPush(subscription, "hej");

    const { headers } = onlyRequest();
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers["Content-Type"]).toBe("application/octet-stream");
    expect(headers["TTL"]).toBe("2419200");
    expect(headers["Urgency"]).toBe("normal");
  });

  it("honours an explicit TTL and urgency", async () => {
    const subscription = makeSubscription();
    await sendWebPush(subscription, "hej", { ttlSeconds: 60, urgency: "high" });

    const { headers } = onlyRequest();
    expect(headers["TTL"]).toBe("60");
    expect(headers["Urgency"]).toBe("high");
  });

  it("uses a fresh salt and a fresh ephemeral key for every message", async () => {
    // Reusing either with the same subscription would reuse the key stream.
    const subscription = makeSubscription();
    await sendWebPush(subscription, "hej");
    await sendWebPush(subscription, "hej");

    const [a, b] = captured;
    expect(a!.body!.subarray(0, 16).equals(b!.body!.subarray(0, 16))).toBe(false);
    expect(a!.body!.subarray(21, 86).equals(b!.body!.subarray(21, 86))).toBe(false);
    expect(a!.body!.equals(b!.body!)).toBe(false);
  });

  it("refuses a malformed subscription rather than sending nonsense", async () => {
    const subscription = makeSubscription();

    // 65 bytes, but not an uncompressed point: `web-push` checks the LENGTH
    // only, so this check is ours and this assertion is what proves it.
    const notAPoint = Buffer.concat([Buffer.from([2]), subscription.publicKey.subarray(1)]);
    await expect(
      sendWebPush({ ...subscription, p256dh: notAPoint.toString("base64") }, "x"),
    ).rejects.toThrow(/uncompressed P-256/);

    await expect(
      sendWebPush({ ...subscription, p256dh: Buffer.alloc(10).toString("base64") }, "x"),
    ).rejects.toThrow(/uncompressed P-256/);

    await expect(
      sendWebPush({ ...subscription, auth: Buffer.alloc(8).toString("base64") }, "x"),
    ).rejects.toThrow(/16 bytes/);

    expect(captured).toHaveLength(0);
  });
});

describe("sendWebPush — the VAPID header", () => {
  function parseAuthorization(header: string): {
    encodedHeader: string;
    encodedClaims: string;
    signature: string;
    key: string;
  } {
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, token, key] = match!;
    const [encodedHeader, encodedClaims, signature] = token!.split(".");
    return {
      encodedHeader: encodedHeader!,
      encodedClaims: encodedClaims!,
      signature: signature!,
      key: key!,
    };
  }

  it("signs a verifiable ES256 JWT for the endpoint's origin", async () => {
    const before = Math.floor(Date.now() / 1000);
    await sendWebPush(makeSubscription(), "hej");
    const after = Math.floor(Date.now() / 1000);

    const parsed = parseAuthorization(onlyRequest().headers["Authorization"]!);

    expect(
      JSON.parse(Buffer.from(parsed.encodedHeader, "base64url").toString()),
    ).toEqual({ typ: "JWT", alg: "ES256" });

    const claims = JSON.parse(Buffer.from(parsed.encodedClaims, "base64url").toString());
    // The audience is the ORIGIN, not the full endpoint — a token scoped to
    // the path would be rejected by every push service.
    expect(claims.aud).toBe("https://updates.push.services.mozilla.com");
    expect(claims.sub).toBe("mailto:ops@example.org");
    // RFC 8292 caps `exp` at 24 hours; twelve limits the blast radius of a
    // leaked token.
    expect(claims.exp).toBeGreaterThanOrEqual(before + 12 * 3600);
    expect(claims.exp).toBeLessThanOrEqual(after + 12 * 3600);

    // The push service verifies with the key in `k=`; so do we. A DER-encoded
    // signature instead of the raw r||s pair fails right here.
    const point = Buffer.from(parsed.key, "base64url");
    const publicKey = createPublicKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33, 65).toString("base64url"),
      },
    });

    const ok = verifySignature(
      "sha256",
      Buffer.from(`${parsed.encodedHeader}.${parsed.encodedClaims}`, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(parsed.signature, "base64url"),
    );
    expect(ok).toBe(true);
  });

  it("accepts VAPID keys stored as STANDARD base64, not just base64url", async () => {
    // `web-push` rejects anything with `+`, `/` or `=` in it outright, so
    // without the normalisation in `webpush.ts` this send never leaves the
    // process — and a key that fails at the push service, not in a test, is
    // exactly the silent failure this asserts against.
    useVapidKeys(vapid.point.toString("base64"), vapid.scalar.toString("base64"));

    const result = await sendWebPush(makeSubscription(), "hej");
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(201);

    const parsed = parseAuthorization(onlyRequest().headers["Authorization"]!);
    // The key advertised in `k=` is the base64url form regardless.
    expect(parsed.key).toBe(vapid.point.toString("base64url"));
  });

  it("refuses a public key that does not belong to the private key", async () => {
    // `web-push` signs with the scalar and copies the public key into `k=`
    // without ever relating them; unchecked, this is a 401 from Mozilla with
    // no useful message.
    const other = makeVapidKeys();
    useVapidKeys(other.point.toString("base64url"), vapid.scalar.toString("base64url"));

    const result = await sendWebPush(makeSubscription(), "hej");
    expect(result.error).toMatch(/does not match the private key/);
    expect(captured).toHaveLength(0);
  });

  it("refuses a public key that is not an uncompressed point", async () => {
    const compressed = Buffer.concat([Buffer.from([2]), vapid.point.subarray(1)]);
    useVapidKeys(compressed.toString("base64url"), vapid.scalar.toString("base64url"));

    const result = await sendWebPush(makeSubscription(), "hej");
    expect(result.error).toMatch(/uncompressed P-256/);
    expect(captured).toHaveLength(0);
  });

  it("refuses to sign with no keys configured", async () => {
    useVapidKeys("", "");

    const result = await sendWebPush(makeSubscription(), "hej");
    // A configuration problem is a FAILED SEND, not an exception: the caller
    // is looping over one user's other devices.
    expect(result).toEqual({ status: 0, gone: false, error: "VAPID keys are not configured" });
    expect(captured).toHaveLength(0);
  });
});

describe("sendWebPush — the answer", () => {
  it("reports a subscription the push service has dropped as gone", async () => {
    for (const status of [404, 410]) {
      responseStatus = status;
      const result = await sendWebPush(makeSubscription(), "hej");
      // `jobs.ts` DELETES the subscription row on this flag. Anything else and
      // a dead endpoint is retried until the end of time.
      expect(result.gone).toBe(true);
      expect(result.status).toBe(status);
      captured = [];
    }
  });

  it("reports any other failure as an error the caller can retry", async () => {
    responseStatus = 500;
    const result = await sendWebPush(makeSubscription(), "hej");
    expect(result).toEqual({
      status: 500,
      gone: false,
      error: "push service answered 500",
    });
  });

  it("turns a network failure into a result, not an exception", async () => {
    fetchThrows = new Error("getaddrinfo ENOTFOUND updates.push.services.mozilla.com");
    const result = await sendWebPush(makeSubscription(), "hej");
    expect(result).toEqual({
      status: 0,
      gone: false,
      error: "getaddrinfo ENOTFOUND updates.push.services.mozilla.com",
    });
  });
});

/**
 * The endpoint comes from the request body, and the backend POSTs to it on
 * every notification: it is held to the push services browsers use, when it is
 * stored and again here, where a row stored before the check still arrives.
 */
const PUSH_SERVICE_ENDPOINTS = [
  "https://fcm.googleapis.com/fcm/send/dGVzdA:APA91bExample",
  "https://jmt17.google.com/fcm/send/dGVzdA:APA91bExample",
  "https://web.push.apple.com/QExampleToken",
  "https://updates.push.services.mozilla.com/wpush/v2/abc123",
  "https://wns2-db5p.notify.windows.com/w/?token=BQYAAAExample",
];

const REFUSED_ENDPOINTS = [
  "http://fcm.googleapis.com/fcm/send/x", // not https
  "https://fcm.googleapis.com:8443/fcm/send/x", // not the default port
  "https://user:pw@fcm.googleapis.com/fcm/send/x", // credentials
  "https://fcm.googleapis.com.example.org/fcm/send/x", // the name as a prefix
  "https://evilpush.services.mozilla.com/x", // the suffix without its dot
  "https://google.com/fcm/send/x", // a Google host that is not FCM
  "https://169.254.169.254/latest/meta-data",
  "http://10.0.0.1:9093/api/v2/alerts",
  "https://localhost/x",
  "https://[::1]/x",
  "file:///etc/passwd",
  "not a url",
];

describe("isWebPushEndpoint", () => {
  it.each(PUSH_SERVICE_ENDPOINTS)("accepts %s", (endpoint) => {
    expect(isWebPushEndpoint(endpoint)).toBe(true);
  });

  it.each(REFUSED_ENDPOINTS)("refuses %s", (endpoint) => {
    expect(isWebPushEndpoint(endpoint)).toBe(false);
  });
});

describe("sendWebPush — the endpoint", () => {
  it.each(PUSH_SERVICE_ENDPOINTS)("sends to %s", async (endpoint) => {
    const result = await sendWebPush({ ...makeSubscription(), endpoint }, "hej");
    expect(result).toEqual({ status: 201, gone: false, error: undefined });
    expect(onlyRequest().url).toBe(endpoint);
  });

  it.each(REFUSED_ENDPOINTS)("never opens a request to %s", async (endpoint) => {
    const result = await sendWebPush({ ...makeSubscription(), endpoint }, "hej");
    // An error, not `gone`: `jobs.ts` counts it and prunes the row once it has
    // failed long enough, as it would any dead subscription.
    expect(result).toEqual({
      status: 0,
      gone: false,
      error: "endpoint is not a known web push service",
    });
    expect(captured).toHaveLength(0);
  });

  it("does not follow a redirect, and connects through the address guard", async () => {
    await sendWebPush(makeSubscription(), "hej");
    const request = onlyRequest();
    expect(request.redirect).toBe("manual");
    expect(request.dispatcher).toBe(guardedDispatcher);
  });

  it("reports a redirect as a failed push", async () => {
    responseStatus = 307;
    const result = await sendWebPush(makeSubscription(), "hej");
    expect(result).toEqual({ status: 307, gone: false, error: "push service answered 307" });
  });
});

/**
 * The VAPID subject is a URL, in every environment — OSO-413.
 *
 * `web-push`'s `validateSubject` accepts only an `https:` or `mailto:` URL and
 * throws otherwise. `sendWebPush` catches everything and answers with a
 * `PushResult`, because one endpoint failing must not cost a member their other
 * devices — which means a misconfigured contact does not crash, it just makes
 * every push on the site fail quietly. The hand-rolled stack `4bbc067` replaced
 * had no such rule, so an environment carrying `Theta` or a bare address in
 * `THETA_VAPID_CONTACT` was fine yesterday and is total push failure today.
 *
 * `config()` therefore refuses to load rather than letting the site come up in
 * that state. Only when push is configured at all: with no public key nothing
 * is ever signed and the value is inert.
 */
describe("THETA_VAPID_CONTACT", () => {
  const withContact = (contact: string, publicKey: string): (() => void) => {
    return () => {
      process.env.THETA_VAPID_CONTACT = contact;
      process.env.THETA_VAPID_PUBLIC_KEY = publicKey;
      resetConfig();
      try {
        config();
      } finally {
        resetConfig();
      }
    };
  };

  const somePublicKey = (): string => vapid.point.toString("base64url");

  afterEach(() => {
    process.env.THETA_VAPID_CONTACT = "mailto:ops@example.org";
    restoreVapidKeys();
    resetConfig();
  });

  it("accepts the two schemes web-push will sign for", () => {
    expect(withContact("mailto:ops@example.org", somePublicKey())).not.toThrow();
    expect(withContact("https://theta.dk/kontakt", somePublicKey())).not.toThrow();
  });

  it("refuses a contact that is not a URL — the shape that silently kills push", () => {
    expect(withContact("Theta", somePublicKey())).toThrow(
      /THETA_VAPID_CONTACT is unusable \(not a URL\)/,
    );
    // A bare email address is the mistake this is actually guarding against:
    // it LOOKS like a contact and `new URL` reads no scheme in it.
    expect(withContact("ops@example.org", somePublicKey())).toThrow(
      /THETA_VAPID_CONTACT is unusable/,
    );
  });

  /**
   * AND THE MESSAGE HAS TO STAND ON ITS OWN. Nobody could read the value on
   * the deployed environments when this guard was written, so the first time
   * it fires may well be a deploy aborting at boot. An operator reading only
   * that line needs the variable, what is wrong with the value, what a good
   * one looks like, and how to run without push at all.
   */
  it("says what to put there, not just that the value is wrong", () => {
    const bad = withContact("ops@example.org", somePublicKey());
    expect(bad).toThrow(/THETA_VAPID_CONTACT/);
    expect(bad, "an accepted mailto: and an accepted https: form").toThrow(
      /mailto:\S+ or https:\/\/\S+/,
    );
    expect(bad, "the way to run with no push at all").toThrow(
      /THETA_VAPID_PUBLIC_KEY/,
    );
    expect(bad, "and the value it actually got").toThrow(/ops@example\.org/);
  });

  it("refuses a URL in a scheme web-push does not accept", () => {
    expect(withContact("http://theta.dk/kontakt", somePublicKey())).toThrow(
      /scheme is http:/,
    );
  });

  /** `web-push` only warns; Apple answers BadJwtToken, so it is a failure. */
  it("refuses a localhost contact", () => {
    expect(withContact("https://localhost/kontakt", somePublicKey())).toThrow(
      /localhost/,
    );
  });

  /** Nothing signs anything without a public key, so nothing is asked of it. */
  it("is not checked while push is switched off", () => {
    expect(withContact("Theta", "")).not.toThrow();
  });
});
