import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, uniq } from "./factories.ts";
import { createSignedInUser, PASSWORD } from "./auth-helpers.ts";

/**
 * THE SHARED RATE LIMITER (spec D19)
 *
 * The limiter is OFF for the rest of the suite — see `RATE_LIMIT_ENABLED` in
 * src/config.ts, and the reason there. This file is the one that turns it on,
 * so the thing D19 calls a cutover blocker is actually exercised rather than
 * merely configured.
 *
 * Four properties, all of which a wrong limiter gets wrong:
 *   1. it refuses, with 429;
 *   2. the refusal is the ONE error shape (`error`/`errors`/`error_code`) and
 *      carries `Retry-After` — a 429 a client cannot back off from is a 429
 *      that turns into a retry storm;
 *   3. the key is the VIEWER, so throttling one member does not throttle
 *      another (behind the Next.js proxy, IP-keying would put every member of
 *      the site in one bucket);
 *   4. `/health` is never throttled, because a limiter that takes the instance
 *      out of rotation has turned an abuse control into an outage; nor is the
 *      LiveKit webhook, whose events all come from one address (OSO-1655).
 *
 * DRIVEN THROUGH /api/v1 SINCE STEP 4. It used to sign in over `POST /session`
 * and spend its allowance on `GET /session/current.json`; both are deleted, so
 * it is `POST /api/v1/sessions` and `GET /api/v1/me` — the same two acts, on
 * the surface that has them. THE ASSERTED SHAPE CHANGED WITH THE SURFACE and
 * that is the point of D19 rather than an accommodation: the limiter throws an
 * `ApiError` and the v1 handler turns it into the ONE Problem envelope, with
 * `error.code = "rateLimited"` AND a numeric `error.retryAfter` beside the
 * `Retry-After` header. A client that can read the envelope can back off
 * without parsing a Danish sentence, which is what the old `error_code` body
 * could not offer.
 */

const MAX = 5;

const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let alice: string;
let bob: string;

beforeAll(async () => {
  process.env.RATE_LIMIT_ENABLED = "1";
  process.env.RATE_LIMIT_MAX = String(MAX);
  process.env.RATE_LIMIT_WINDOW_MS = "60000";
  resetConfig();

  app = await buildServer();
  await app.ready();

  const a = await createSignedInUser({ email: `${uniq("rl-alice")}@example.test` });
  const b = await createSignedInUser({ email: `${uniq("rl-bob")}@example.test` });
  // Signing in costs requests against the anonymous (IP) bucket, so it happens
  // before any of the assertions below.
  alice = await login(a.email);
  bob = await login(b.email);
});

afterAll(async () => {
  await app?.close();
  await closeFactories();
  delete process.env.RATE_LIMIT_ENABLED;
  delete process.env.RATE_LIMIT_MAX;
  delete process.env.RATE_LIMIT_WINDOW_MS;
  resetConfig();
});

/** Sign in over `POST /api/v1/sessions` and keep the session cookie. */
async function login(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/sessions",
    headers: { ...CLIENT, "content-type": "application/json" },
    payload: { login: email, password: PASSWORD },
  });
  if (res.statusCode !== 201) {
    throw new Error(`sign in as ${email}: ${res.statusCode} ${res.body}`);
  }
  const cookie = res.cookies.find((c) => c.name === "_t");
  if (!cookie) throw new Error(`sign in as ${email}: no session cookie`);
  return `_t=${cookie.value}`;
}

/** A cheap, always-200 authenticated read. */
async function get(cookie: string): Promise<{ status: number; headers: Record<string, unknown>; body: unknown }> {
  const res = await app.inject({
    method: "GET",
    url: "/api/v1/me",
    headers: { cookie },
  });
  return { status: res.statusCode, headers: res.headers, body: res.json() };
}

describe("the shared rate limiter", () => {
  it("refuses past the ceiling with a 429 in the one error shape", async () => {
    for (let i = 0; i < MAX; i += 1) {
      const ok = await get(alice);
      expect(ok.status, `request ${i + 1} of ${MAX} should be inside the window`).toBe(200);
    }

    const refused = await get(alice);
    expect(refused.status).toBe(429);
    expect(refused.headers["retry-after"]).toBeDefined();

    const body = refused.body as {
      error: { code: string; message: string; retryAfter: number | null };
    };
    expect(body.error.code).toBe("rateLimited");
    // Danish, and it reaches a member.
    expect(body.error.message).toMatch(/For mange forespørgsler/);
    /**
     * D19's numeric field, and the reason it exists: the seconds must be
     * READABLE, not buried in a sentence. Asserted to AGREE with the header,
     * because two numbers that can disagree are a client backing off wrong.
     */
    expect(body.error.retryAfter).toBeGreaterThan(0);
    expect(String(body.error.retryAfter)).toBe(String(refused.headers["retry-after"]));
  });

  it("keys on the viewer, so one member's ceiling is not another's", async () => {
    // Alice is still refused from the test above; Bob has spent nothing.
    expect((await get(alice)).status).toBe(429);
    expect((await get(bob)).status).toBe(200);
  });

  it("never throttles /health", async () => {
    for (let i = 0; i < MAX * 3; i += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/health",
        headers: { cookie: alice },
      });
      expect(res.statusCode).toBe(200);
    }
  });

  it("never throttles the LiveKit webhook: every event comes from one LiveKit pod", async () => {
    // Anonymous, so the IP bucket the sign-ins above already spent from. The
    // signature is checked (401 here: LiveKit is not configured in this file)
    // but never the volume; signed events are 200 in livekit-webhook.test.ts.
    for (let i = 0; i < MAX * 3; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/hooks/livekit",
        headers: { "content-type": "application/webhook+json", authorization: "not-a-jwt" },
        payload: "{}",
      });
      expect(res.statusCode).toBe(401);
    }
  });
});
