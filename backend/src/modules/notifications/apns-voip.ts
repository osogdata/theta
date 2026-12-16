import { createPrivateKey, sign } from "node:crypto";
import http2 from "node:http2";
import { config } from "../../config.ts";
import type { CallRingPayload } from "./call-ring.ts";

/**
 * APNs VOIP PUSH, STRAIGHT TO APPLE (OSO-1655, spec §5.2). An iPhone's
 * incoming call is a PushKit push, which Expo cannot send: HTTP/2 to APNs
 * with token auth (a `.p8` key), from Node's own `http2` and `crypto`.
 *
 * Every failure comes back as a result, never as an exception, as `webpush.ts`
 * does: a ring goes on to the person's other devices. `gone` (410, or a 400
 * `BadDeviceToken`) is what `call-ring.ts` prunes the token on.
 */

const PRODUCTION_URL = "https://api.push.apple.com";
const SANDBOX_URL = "https://api.sandbox.push.apple.com";
/** Apple refuses a provider token older than an hour and too-frequent new ones; 50 minutes sits between. */
const JWT_LIFETIME_MS = 50 * 60_000;
const TIMEOUT_MS = 10_000;

export interface ApnsResult {
  ok: boolean;
  gone: boolean;
  status: number;
}

/**
 * Where a token of this `env` is sent. A development build's token is a
 * sandbox token, which production APNs answers `BadDeviceToken` (and the
 * token would be pruned). A `THETA_APNS_URL` other than Apple's (a test's
 * stub) is used for both.
 */
export function apnsUrlFor(env: "sandbox" | "production" | undefined): string | null {
  const url = config().apnsVoip?.url;
  if (!url) return null;
  return env === "sandbox" && url === PRODUCTION_URL ? SANDBOX_URL : url;
}

let jwt: { value: string; madeAt: number; key: string } | null = null;

function providerToken(cfg: { keyId: string; teamId: string; key: string }): string {
  const cacheKey = `${cfg.keyId}:${cfg.teamId}`;
  if (jwt && jwt.key === cacheKey && Date.now() - jwt.madeAt < JWT_LIFETIME_MS) return jwt.value;
  const madeAt = Date.now();
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${part({ alg: "ES256", kid: cfg.keyId })}.${part({ iss: cfg.teamId, iat: Math.floor(madeAt / 1000) })}`;
  // A k8s secret may carry the PEM on one line with its newlines escaped.
  const key = createPrivateKey(cfg.key.replace(/\\n/g, "\n"));
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  jwt = { value: `${unsigned}.${signature.toString("base64url")}`, madeAt, key: cacheKey };
  return jwt.value;
}

/** One HTTP/2 session per APNs host, reopened when it closes or errors. */
const sessions = new Map<string, http2.ClientHttp2Session>();

function session(url: string): http2.ClientHttp2Session {
  const open = sessions.get(url);
  if (open && !open.closed && !open.destroyed) return open;
  const fresh = http2.connect(url);
  // Never keeps the process alive on its own.
  fresh.unref();
  const drop = () => {
    if (sessions.get(url) === fresh) sessions.delete(url);
  };
  fresh.on("error", drop);
  fresh.on("close", drop);
  fresh.on("goaway", drop);
  sessions.set(url, fresh);
  return fresh;
}

/** Close every session and forget the token. Tests and shutdown. */
export function closeApnsVoip(): void {
  for (const s of sessions.values()) s.close();
  sessions.clear();
  jwt = null;
}

export async function sendApnsVoip(
  token: string,
  payload: CallRingPayload,
  opts: { expiresAt: Date; topic?: string | undefined; env?: "sandbox" | "production" | undefined },
): Promise<ApnsResult> {
  const cfg = config().apnsVoip;
  const url = apnsUrlFor(opts.env);
  if (!cfg || !url) return { ok: false, gone: false, status: 0 };
  try {
    const { status, body } = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = session(url).request({
        ":method": "POST",
        ":path": `/3/device/${token}`,
        "apns-push-type": "voip",
        "apns-priority": "10",
        "apns-topic": opts.topic ?? cfg.topic,
        "apns-expiration": String(Math.floor(opts.expiresAt.getTime() / 1000)),
        authorization: `bearer ${providerToken(cfg)}`,
        "content-type": "application/json",
      });
      let status = 0;
      let body = "";
      req.setEncoding("utf8");
      req.setTimeout(TIMEOUT_MS, () => req.close(http2.constants.NGHTTP2_CANCEL));
      req.on("response", (headers) => (status = Number(headers[":status"])));
      req.on("data", (chunk: string) => (body += chunk));
      req.on("end", () => resolve({ status, body }));
      req.on("close", () => resolve({ status, body }));
      req.on("error", reject);
      req.end(JSON.stringify(payload));
    });
    const reason = status === 200 ? null : reasonOf(body);
    // A rejected provider token is made afresh next time.
    if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") jwt = null;
    return { ok: status === 200, gone: status === 410 || (status === 400 && reason === "BadDeviceToken"), status };
  } catch (err) {
    console.error("[apns-voip] send failed", err instanceof Error ? err.message : err);
    return { ok: false, gone: false, status: 0 };
  }
}

function reasonOf(body: string): string | null {
  try {
    const reason = (JSON.parse(body) as { reason?: unknown }).reason;
    return typeof reason === "string" ? reason : null;
  } catch {
    return null;
  }
}
