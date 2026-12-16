import { generateKeyPairSync, verify } from "node:crypto";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../../../src/config.ts";
import { apnsUrlFor, closeApnsVoip, sendApnsVoip } from "../../../src/modules/notifications/apns-voip.ts";
import type { CallRingPayload } from "../../../src/modules/notifications/call-ring.ts";

/**
 * THE APNs VOIP SENDER (OSO-1655, spec §5.2): HTTP/2 straight to APNs with a
 * token-auth JWT. A local h2c server stands in for APNs.
 */

const APNS = ["THETA_APNS_KEY_ID", "THETA_APNS_TEAM_ID", "THETA_APNS_KEY", "THETA_APNS_TOPIC", "THETA_APNS_URL"] as const;
const saved = Object.fromEntries(APNS.map((v) => [v, process.env[v]]));

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

interface Seen {
  headers: http2.IncomingHttpHeaders;
  body: string;
}
const seen: Seen[] = [];
let reply: { status: number; body?: string } = { status: 200 };
let server: http2.Http2Server;

beforeAll(async () => {
  server = http2.createServer();
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => (body += chunk));
    stream.on("end", () => {
      seen.push({ headers, body });
      stream.respond({ ":status": reply.status });
      stream.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  process.env.THETA_APNS_KEY_ID = "KEY123";
  process.env.THETA_APNS_TEAM_ID = "TEAM456";
  // As a k8s secret hands it over: one line, the newlines escaped.
  process.env.THETA_APNS_KEY = pem.replace(/\n/g, "\\n");
  process.env.THETA_APNS_TOPIC = "dk.theta.app.voip";
  process.env.THETA_APNS_URL = `http://127.0.0.1:${port}`;
  resetConfig();
});

afterEach(() => {
  seen.length = 0;
  reply = { status: 200 };
});

afterAll(async () => {
  closeApnsVoip();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const v of APNS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
  resetConfig();
});

const payload: CallRingPayload = {
  type: "call_ring",
  call_id: 101,
  conversation_id: 202,
  media: "video",
  is_group: false,
  caller: { id: 303, name: "Mette", avatar: null },
  group: null,
  expires_at: "2026-11-30T12:01:00.000Z",
};
const expiresAt = new Date("2026-11-30T12:01:00.000Z");
const TOKEN = "abc0123456789def".repeat(4);

describe("sendApnsVoip", () => {
  it("posts a voip push to /3/device/<token> with the APNs headers and the payload", async () => {
    const result = await sendApnsVoip(TOKEN, payload, { expiresAt });

    expect(result).toEqual({ ok: true, gone: false, status: 200 });
    expect(seen).toHaveLength(1);
    const { headers, body } = seen[0]!;
    expect(headers[":method"]).toBe("POST");
    expect(headers[":path"]).toBe(`/3/device/${TOKEN}`);
    expect(headers["apns-push-type"]).toBe("voip");
    expect(headers["apns-priority"]).toBe("10");
    expect(headers["apns-topic"]).toBe("dk.theta.app.voip");
    expect(headers["apns-expiration"]).toBe(String(expiresAt.getTime() / 1000));
    expect(JSON.parse(body)).toEqual(payload);
  });

  it("signs an ES256 JWT with the key id, the team as issuer, and reuses it", async () => {
    await sendApnsVoip(TOKEN, payload, { expiresAt });
    await sendApnsVoip(TOKEN, payload, { expiresAt });

    const auth = String(seen[0]!.headers.authorization);
    expect(auth).toMatch(/^bearer /);
    const jwt = auth.slice("bearer ".length);
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY123" });
    const claims = JSON.parse(Buffer.from(c!, "base64url").toString());
    expect(claims.iss).toBe("TEAM456");
    expect(Math.abs(claims.iat - Date.now() / 1000)).toBeLessThan(60);
    const signature = Buffer.from(s!, "base64url");
    expect(signature).toHaveLength(64);
    expect(
      verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, signature),
    ).toBe(true);
    expect(String(seen[1]!.headers.authorization)).toBe(auth);
  });

  it("sends to the topic it is given", async () => {
    await sendApnsVoip(TOKEN, payload, { expiresAt, topic: "dk.theta.app.dev.voip" });
    expect(seen[0]!.headers["apns-topic"]).toBe("dk.theta.app.dev.voip");
  });

  it("a 410 is gone", async () => {
    reply = { status: 410, body: JSON.stringify({ reason: "Unregistered" }) };
    expect(await sendApnsVoip(TOKEN, payload, { expiresAt })).toEqual({ ok: false, gone: true, status: 410 });
  });

  it("a 400 BadDeviceToken is gone, another 400 is not", async () => {
    reply = { status: 400, body: JSON.stringify({ reason: "BadDeviceToken" }) };
    expect(await sendApnsVoip(TOKEN, payload, { expiresAt })).toEqual({ ok: false, gone: true, status: 400 });
    reply = { status: 400, body: JSON.stringify({ reason: "BadExpirationDate" }) };
    expect(await sendApnsVoip(TOKEN, payload, { expiresAt })).toEqual({ ok: false, gone: false, status: 400 });
  });
});

describe("apnsUrlFor", () => {
  it("a sandbox token goes to Apple's sandbox host; a configured stub stays the stub", () => {
    const stub = process.env.THETA_APNS_URL;
    expect(apnsUrlFor("sandbox")).toBe(stub);
    expect(apnsUrlFor("production")).toBe(stub);
    delete process.env.THETA_APNS_URL;
    resetConfig();
    try {
      expect(apnsUrlFor("sandbox")).toBe("https://api.sandbox.push.apple.com");
      expect(apnsUrlFor("production")).toBe("https://api.push.apple.com");
    } finally {
      process.env.THETA_APNS_URL = stub;
      resetConfig();
    }
  });
});
