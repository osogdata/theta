import {
  createHash,
  createHmac,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type JsonWebKey,
} from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_LIMITS, resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { config, resetConfig } from "../src/config.ts";
import { identityVerificationRepo } from "../src/data/index.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { reportError } from "../src/sentry.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, uniq } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-846 — MitID from the app: `POST /me/identity-verification/app-flow` and
 * `/app-flow/complete`.
 *
 * Idura is a stubbed `fetch` that behaves like the real broker where it
 * matters: it remembers the `code_challenge` and `nonce` each authorize URL
 * carried, refuses a `code_verifier` whose S256 is not that challenge
 * (`400 invalid_grant`), and signs an id token with the nonce the flow asked
 * for. So the tests prove the SERVER'S derivations agree with each other end
 * to end, and the nonce/verifier formula is pinned against the contract once.
 */

vi.mock("../src/sentry.ts", () => ({
  reportError: vi.fn(),
  startErrorTracking: () => false,
  stopErrorTracking: async () => {},
}));
const reported = vi.mocked(reportError);

const DOMAIN = "theta-app-test.criipto.id";
const CLIENT_ID = "urn:theta:app-test";
const CPR_SECRET = "test-cpr-hmac-secret";
const KID = "app-key-1";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as JsonWebKey), kid: KID, use: "sig", alg: "RS256" }],
};

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function signIdToken(claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", birthdate: "1980-01-01", exp: now + 300, iat: now, ...claims });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

/** What the stubbed broker knows about each code it "issued". */
interface Issued {
  challenge: string;
  nonce: string;
  sub: string;
  idNonce?: string;
  /** More claims for the id token, or claims to replace. */
  claims?: Record<string, unknown>;
}
const issued = new Map<string, Issued>();
let tokenRequests: URLSearchParams[] = [];
/** When set, the token endpoint answers this instead of doing its job. */
let tokenOverride: (() => Response) | null = null;
let jwksDown = false;

let app: FastifyInstance;
let realFetch: typeof fetch;

beforeAll(async () => {
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = CPR_SECRET;
  resetAuthEnv();
  clearJwksCache();

  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === `https://${DOMAIN}/.well-known/jwks.json`) {
      return jwksDown ? new Response("down", { status: 503 }) : Response.json(JWKS);
    }
    if (url === `https://${DOMAIN}/oauth2/token`) {
      const form = new URLSearchParams(String(init?.body));
      tokenRequests.push(form);
      if (tokenOverride) return tokenOverride();
      const grant = issued.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      if (!grant || createHash("sha256").update(verifier).digest("base64url") !== grant.challenge) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({ id_token: signIdToken({ sub: grant.sub, nonce: grant.idNonce ?? grant.nonce, ...grant.claims }) });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.IDURA_DOMAIN;
  delete process.env.IDURA_CLIENT_ID;
  delete process.env.IDURA_CPR_HMAC_SECRET;
  resetAuthEnv();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  tokenRequests = [];
  tokenOverride = null;
  jwksDown = false;
  reported.mockClear();
});
afterEach(() => {
  // The spies made with vi.spyOn; `reported` is a vi.mock and keeps its (cleared) state.
  vi.restoreAllMocks();
});

const HEADERS = { "x-theta-client": "theta-test/1.0", "content-type": "application/json" };

async function member(): Promise<{ id: number; cookie: string }> {
  const user = await createUser({ active: true, name: "App Bruger" });
  return { id: user.id, cookie: await signIn(user.id) };
}

async function startFlow(cookie: string, userAgent?: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/me/identity-verification/app-flow",
    headers: { ...HEADERS, cookie, ...(userAgent && { "user-agent": userAgent }) },
    payload: {},
  });
  expect(res.statusCode).toBe(201);
  const data = res.json<{ data: { authorizeUrl: string; state: string } }>().data;
  return { ...data, url: new URL(data.authorizeUrl) };
}

/** Run the member through "MitID": the broker issues a code for this authorize URL. */
function mitidIssuesCode(url: URL, sub: string, extra: Partial<Issued> = {}): string {
  const code = randomBytes(12).toString("base64url");
  issued.set(code, {
    challenge: url.searchParams.get("code_challenge")!,
    nonce: url.searchParams.get("nonce")!,
    sub,
    ...extra,
  });
  return code;
}

function complete(cookie: string, payload: { code: string; state: string; withName?: boolean }) {
  return app.inject({
    method: "POST",
    url: "/api/v1/me/identity-verification/app-flow/complete",
    headers: { ...HEADERS, cookie },
    payload,
  });
}

const cprHashOf = (sub: string) => createHmac("sha256", CPR_SECRET).update(sub).digest("hex");

async function boundHash(userId: number): Promise<string | null> {
  const rows = await admin<{ mitid_cpr_hash: string | null }[]>`
    SELECT mitid_cpr_hash FROM user_profiles WHERE user_id = ${userId}`;
  return rows[0]?.mitid_cpr_hash ?? null;
}

describe("POST /me/identity-verification/app-flow", () => {
  it("returns an authorize URL with the contract's parameters and a well-formed state", async () => {
    const { id, cookie } = await member();
    const { state, url } = await startFlow(cookie);

    expect(state).toMatch(/^app\.[0-9a-z]+\.[A-Za-z0-9_-]{22,}$/);
    const iat = parseInt(state.split(".")[1]!, 36);
    expect(Math.abs(iat - Date.now() / 1000)).toBeLessThan(5);

    expect(`${url.origin}${url.pathname}`).toBe(`https://${DOMAIN}/oauth2/authorize`);
    const p = Object.fromEntries(url.searchParams);
    const key = createHmac("sha256", CPR_SECRET).update("theta-mitid-app-v1").digest();
    const hmac = (kind: string) =>
      createHmac("sha256", key)
        .update(`theta-mitid-app-v1|${kind}|${id}|${state}`)
        .digest("base64url");
    expect(p).toEqual({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: `${config().frontendUrl}/verificer`,
      scope: "openid",
      acr_values: "urn:grn:authn:dk:mitid:substantial",
      state,
      nonce: hmac("nonce"),
      code_challenge: createHash("sha256").update(hmac("verifier")).digest("base64url"),
      code_challenge_method: "S256",
    });
  });

  it("asks MitID to switch back to the iOS app", async () => {
    const { cookie } = await member();
    const { url } = await startFlow(cookie, "Theta-app/1.0.9 (ios 18.1)");
    expect(url.searchParams.get("login_hint")).toBe(
      `appswitch:ios appswitch:resumeUrl:${config().frontendUrl}/indstillinger/verificering`,
    );
  });

  it("sends no app switch for the Android app: its resume link would close the Custom Tab", async () => {
    const { cookie } = await member();
    const { url } = await startFlow(cookie, "Theta-app/1.0.9 (android 35)");
    expect(url.searchParams.has("login_hint")).toBe(false);
  });

  it("sends no app switch for a caller that is not the app", async () => {
    const { cookie } = await member();
    const { url } = await startFlow(cookie, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)");
    expect(url.searchParams.has("login_hint")).toBe(false);
  });

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/me/identity-verification/app-flow",
      headers: HEADERS,
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("POST /me/identity-verification/app-flow/complete", () => {
  it("exchanges the code with the derived verifier and the website's redirect_uri, then binds", async () => {
    const { id, cookie } = await member();
    const { state, url } = await startFlow(cookie);
    const sub = uniq("app-subject");
    const code = mitidIssuesCode(url, sub);

    const res = await complete(cookie, { code, state });
    expect(res.statusCode).toBe(201);
    expect(Number.isFinite(Date.parse(res.json().data.verifiedAt))).toBe(true);
    expect(await boundHash(id)).toBe(cprHashOf(sub));

    expect(tokenRequests).toHaveLength(1);
    const form = Object.fromEntries(tokenRequests[0]!);
    expect(form).toEqual({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${config().frontendUrl}/verificer`,
      client_id: CLIENT_ID,
      code_verifier: expect.any(String),
    });
    expect(reported).not.toHaveBeenCalled();

    // Re-verifying the identity already bound to the same member succeeds.
    const again = await startFlow(cookie);
    const res2 = await complete(cookie, { code: mitidIssuesCode(again.url, sub), state: again.state });
    expect(res2.statusCode).toBe(201);
  });

  it("refuses an id token carrying another nonce, and binds nothing", async () => {
    const { id, cookie } = await member();
    const { state, url } = await startFlow(cookie);
    const code = mitidIssuesCode(url, uniq("nonce-subject"), { idNonce: "somebody-elses-nonce" });

    const res = await complete(cookie, { code, state });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(await boundHash(id)).toBeNull();
  });

  /** OSO-2333: the authorize URL asks for substantial, but only the signed token is believed. */
  it("binds only a token issued at substantial or high", async () => {
    const attempt = async (claims: Record<string, unknown>) => {
      const { id, cookie } = await member();
      const { state, url } = await startFlow(cookie);
      const res = await complete(cookie, { code: mitidIssuesCode(url, uniq("level-subject"), { claims }), state });
      return { status: res.statusCode, bound: (await boundHash(id)) !== null };
    };

    expect(await attempt({ authenticationtype: "urn:grn:authn:dk:mitid:low" })).toEqual({ status: 422, bound: false });
    expect(await attempt({ authenticationtype: undefined })).toEqual({ status: 422, bound: false });
    expect(await attempt({ acr: "urn:grn:authn:dk:mitid:low" })).toEqual({ status: 422, bound: false });
    expect(reported).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("level Theta does not accept") }),
      expect.objectContaining({ where: "mitid-level" }),
    );
    expect(await attempt({ authenticationtype: "urn:grn:authn:dk:mitid:substantial" })).toEqual({ status: 201, bound: true });
    expect(await attempt({ authenticationtype: "urn:grn:authn:dk:mitid:high" })).toEqual({ status: 201, bound: true });
    expect(await attempt({ authenticationtype: undefined, acr: "urn:grn:authn:dk:mitid:high" })).toEqual({
      status: 201,
      bound: true,
    });
  });

  it("rejects an expired state quietly, without calling Idura", async () => {
    const { cookie } = await member();
    const now = Math.floor(Date.now() / 1000);
    const state = `app.${(now - 16 * 60).toString(36)}.${randomBytes(16).toString("base64url")}`;
    const res = await complete(cookie, { code: "any-code", state });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toMatch(/udløbet/);
    expect(tokenRequests).toHaveLength(0);
    expect(reported).not.toHaveBeenCalled();

    // A verified member too: only a refused exchange is forgiven, never a state error.
    const fresh = await startFlow(cookie);
    expect((await complete(cookie, { code: mitidIssuesCode(fresh.url, uniq("expired-subject")), state: fresh.state })).statusCode).toBe(201);
    expect((await complete(cookie, { code: "any-code", state })).statusCode).toBe(422);
  });

  it("rejects and REPORTS a malformed or future state, without calling Idura", async () => {
    const { cookie } = await member();
    const now = Math.floor(Date.now() / 1000);
    const rand = randomBytes(16).toString("base64url");
    const states = [
      "not-an-app-state",
      `app.${now.toString(36)}`,
      `app.${now.toString(36)}.short`,
      `web.${now.toString(36)}.${rand}`,
      `app.${(now + 60 * 60).toString(36)}.${rand}`,
    ];
    for (const state of states) {
      const res = await complete(cookie, { code: "any-code", state });
      expect(res.statusCode, state).toBe(422);
      expect(res.json().error.code, state).toBe("validationFailed");
      expect(res.json().error.message, state).toMatch(/kunne ikke genkendes/);
    }
    expect(tokenRequests).toHaveLength(0);
    expect(reported).toHaveBeenCalledTimes(states.length);
    expect(reported.mock.calls.every(([, c]) => c.where === "mitid-app-state")).toBe(true);
  });

  /**
   * Another member's state and code: the state is not signed, so this is
   * refused by PKCE — the verifier derived for THIS caller does not match the
   * challenge the other member's authorize URL carried — at Idura.
   */
  it("refuses another member's state and code, via the verifier Idura rejects", async () => {
    const alice = await member();
    const mallory = await member();
    const { state, url } = await startFlow(alice.cookie);
    const code = mitidIssuesCode(url, uniq("alice-subject"));

    const res = await complete(mallory.cookie, { code, state });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(tokenRequests).toHaveLength(1);
    expect(await boundHash(mallory.id)).toBeNull();
    expect(reported).not.toHaveBeenCalled();
  });

  it("answers 422 unreported when Idura refuses the code", async () => {
    const { cookie } = await member();
    const { state } = await startFlow(cookie);
    tokenOverride = () => Response.json({ error: "invalid_grant" }, { status: 400 });

    const res = await complete(cookie, { code: "spent-code", state });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(reported).not.toHaveBeenCalled();
  });

  /**
   * THETA-APP-24: the app is suspended behind the MitID app when the 201 goes
   * out, and sends the spent code again when it comes back. Idura refuses a
   * used code with `invalid_request` and a description (not `invalid_grant`);
   * a broker that is down meanwhile is the same success.
   */
  it("answers a verified member's re-sent, refused code as the success it was, unreported", async () => {
    for (const refusal of [
      () => Response.json({ error: "invalid_request", error_description: "code already used" }, { status: 400 }),
      () => Response.json({ error: "invalid_grant" }, { status: 400 }),
      () => new Response("upstream down", { status: 503 }),
    ]) {
      const { id, cookie } = await member();
      const { state, url } = await startFlow(cookie);
      const sub = uniq("resend-subject");
      const code = mitidIssuesCode(url, sub);
      const first = await complete(cookie, { code, state });
      expect(first.statusCode).toBe(201);

      tokenOverride = refusal;
      const again = await complete(cookie, { code, state, withName: true });
      expect(again.statusCode, again.body).toBe(201);
      expect(again.json().data).toEqual({ ...first.json().data, nameOffer: null });
      // Exchanged, not skipped: the refusal came from Idura.
      expect(tokenRequests).toHaveLength(2);
      expect(reported).not.toHaveBeenCalled();
      expect(await boundHash(id)).toBe(cprHashOf(sub));
      tokenRequests = [];
      tokenOverride = null;
    }
  });

  /** The retry can land while the first call is still binding: the stamp is read once more after a wait. */
  it("waits once for the first call to commit when a spent code's retry overtakes it", async () => {
    const { id, cookie } = await member();
    const { state, url } = await startFlow(cookie);
    const sub = uniq("overtaken-subject");
    const code = mitidIssuesCode(url, sub);
    expect((await complete(cookie, { code, state })).statusCode).toBe(201);

    // The first read sees no stamp yet; the second, after the wait, the real one.
    const read = vi.spyOn(identityVerificationRepo, "mitIdVerifiedAt").mockResolvedValueOnce(null);
    tokenOverride = () => Response.json({ error: "invalid_request", error_description: "code already used" }, { status: 400 });
    const began = Date.now();
    const again = await complete(cookie, { code, state });
    expect(again.statusCode, again.body).toBe(201);
    expect(read).toHaveBeenCalledTimes(2);
    expect(Date.now() - began).toBeGreaterThanOrEqual(1500);
    expect(reported).not.toHaveBeenCalled();
    expect(await boundHash(id)).toBe(cprHashOf(sub));
  });

  it("tells Sentry what Idura said, on one line and cut at 200 characters, for an unverified member", async () => {
    const { cookie } = await member();
    const { state } = await startFlow(cookie);
    // A newline in a tag value makes Sentry drop the tag.
    tokenOverride = () =>
      Response.json({ error: "invalid_request", error_description: `used\n  ${"x".repeat(300)}` }, { status: 400 });

    const res = await complete(cookie, { code: "used-code", state });
    expect(res.statusCode).toBe(422);
    const [error, context] = reported.mock.calls[0]!;
    const reason = `invalid_request: used ${"x".repeat(200 - "invalid_request: used ".length)}`;
    expect(context).toEqual({ requestId: res.json().meta.requestId, where: "mitid-token-exchange", tags: { idura_reason: reason } });
    expect((error as Error).message).toBe(`Idura token endpoint answered 400 ${reason}`);
  });

  it("answers 422 and REPORTS when Idura fails or rejects OUR configuration", async () => {
    const { cookie } = await member();
    // Only `invalid_request`, Idura's answer to a spent code, waits for a first call that may still be binding.
    for (const [override, waits] of [
      [() => new Response("upstream down", { status: 503 }), false],
      [() => Response.json({ error: "invalid_client" }, { status: 400 }), false],
      [() => Response.json({ error: "invalid_request" }, { status: 400 }), true],
      [() => new Response("<html>bad request</html>", { status: 400 }), false],
      [
        () => {
          throw new TypeError("fetch failed");
        },
        false,
      ],
    ] as const) {
      reported.mockClear();
      const { state } = await startFlow(cookie);
      tokenOverride = override;
      const began = Date.now();
      const res = await complete(cookie, { code: "any-code", state });
      expect(Date.now() - began >= 1500, String(override)).toBe(waits);
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe("validationFailed");
      expect(reported).toHaveBeenCalledTimes(1);
      expect(reported.mock.calls[0]![1].where).toBe("mitid-token-exchange");
      expect(reported.mock.calls[0]![1].requestId).toBe(res.json().meta.requestId);
    }
  });

  it("answers 422 and REPORTS when Idura's keys cannot be fetched after the exchange", async () => {
    const { id, cookie } = await member();
    const { state, url } = await startFlow(cookie);
    const code = mitidIssuesCode(url, uniq("jwks-subject"));
    clearJwksCache();
    jwksDown = true;

    const res = await complete(cookie, { code, state });
    expect(res.statusCode).toBe(422);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported.mock.calls[0]![1].where).toBe("mitid-jwks");
    expect(await boundHash(id)).toBeNull();
  });

  it("rate-limits a signed-in loop before it reaches Idura", async () => {
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
    resetAuthRateLimits();
    try {
      const { cookie } = await member();
      const limit = AUTH_LIMITS.mitidAppFlow.perSubject;

      // A successful verification refunds: it does not eat the allowance.
      const ok = await startFlow(cookie);
      const res = await complete(cookie, { code: mitidIssuesCode(ok.url, uniq("rl-subject")), state: ok.state });
      expect(res.statusCode).toBe(201);

      // Starting flows reaches no one and costs nothing.
      for (let i = 0; i < limit + 1; i += 1) await startFlow(cookie);

      tokenOverride = () => Response.json({ error: "invalid_grant" }, { status: 400 });
      const loop = async (cookie: string) => {
        const { state } = await startFlow(cookie);
        tokenRequests = [];
        const statuses: number[] = [];
        for (let i = 0; i < limit + 1; i += 1) {
          statuses.push((await complete(cookie, { code: `c${i}`, state })).statusCode);
        }
        expect(statuses.at(-1)).toBe(429);
        expect(tokenRequests).toHaveLength(limit);
        return statuses.slice(0, -1);
      };
      // Verified by now, so each refused code is answered 201 (above), but charged: the loop still ends.
      expect((await loop(cookie)).every((s) => s === 201)).toBe(true);
      // And an unverified member's: refused, every one.
      expect((await loop((await member()).cookie)).every((s) => s === 422)).toBe(true);
    } finally {
      delete process.env.RATE_LIMIT_ENABLED;
      resetConfig();
      resetAuthRateLimits();
    }
  });

  it("409s an identity already bound to another member", async () => {
    const first = await member();
    const second = await member();
    const sub = uniq("shared-app-subject");

    const a = await startFlow(first.cookie);
    expect((await complete(first.cookie, { code: mitidIssuesCode(a.url, sub), state: a.state })).statusCode).toBe(201);

    const b = await startFlow(second.cookie);
    const res = await complete(second.cookie, { code: mitidIssuesCode(b.url, sub), state: b.state });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("cprAlreadyBound");
    expect(await boundHash(second.id)).toBeNull();

    // Verified themselves, they are still refused the other's: a fresh code is exchanged, never forgiven.
    const own = await startFlow(second.cookie);
    expect((await complete(second.cookie, { code: mitidIssuesCode(own.url, uniq("own-subject")), state: own.state })).statusCode).toBe(201);
    const c = await startFlow(second.cookie);
    expect((await complete(second.cookie, { code: mitidIssuesCode(c.url, sub), state: c.state })).statusCode).toBe(409);
  });

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/me/identity-verification/app-flow/complete",
      headers: HEADERS,
      payload: { code: "c", state: "app.x.y" },
    });
    expect(res.statusCode).toBe(401);
  });
});
