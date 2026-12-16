import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cachedSession,
  clearSessionCache,
  forgetSessionsOf,
  rememberSession,
  sessionCacheEpoch,
} from "../src/auth/session-cache.ts";
import { hashToken, mintToken } from "../src/auth/tokens.ts";
import { resetConfig } from "../src/config.ts";
import { registry } from "../src/lib/metrics.ts";
import { buildServer } from "../src/server.ts";
import { CLIENT_HEADER } from "./auth-helpers.ts";
import { admin, closeFactories, createUser } from "./factories.ts";

/**
 * THE SESSION CACHE (src/auth/session-cache.ts), switched on for this file
 * only: vitest.config.ts turns it off for the rest of the suite.
 *
 * "Another pod" is played by the admin connection: a row changed by SQL is a
 * change this process never heard of, which is exactly what the cache is
 * allowed to miss for up to its TTL. A change made through the API is one it
 * must not miss.
 */

let app: FastifyInstance;

beforeAll(async () => {
  process.env.THETA_SESSION_CACHE_TTL_MS = "5000";
  resetConfig();
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  process.env.THETA_SESSION_CACHE_TTL_MS = "0";
  resetConfig();
  clearSessionCache();
  await app.close();
  await closeFactories();
});

beforeEach(() => {
  clearSessionCache();
});

/** A live session for `userId`; the raw token, and its row id. */
async function session(userId: number, expires = "1 day"): Promise<{ token: string; id: number }> {
  const token = mintToken();
  const [row] = await admin<{ id: string }[]>`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${userId}, ${hashToken(token)}, now() + ${expires}::interval)
    RETURNING id`;
  return { token, id: Number(row!.id) };
}

const cookie = (token: string) => ({ cookie: `_t=${token}` });

/** `GET /sessions` answers 200 signed in and 401 signed out. */
async function listSessions(headers: NonNullable<InjectOptions["headers"]>): Promise<number> {
  const res = await app.inject({ method: "GET", url: "/api/v1/sessions", headers });
  return res.statusCode;
}

async function lookups(): Promise<{ hit: number; miss: number }> {
  const text = await registry.metrics();
  const read = (outcome: string) =>
    Number(new RegExp(`^theta_session_cache_lookups_total\\{outcome="${outcome}"\\} (\\d+)`, "m").exec(text)?.[1] ?? 0);
  return { hit: read("hit"), miss: read("miss") };
}

async function revokeBySql(token: string): Promise<void> {
  await admin`UPDATE sessions SET revoked_at = now() WHERE token_hash = ${hashToken(token)}`;
}

describe("the session cache", () => {
  it("answers a repeat GET from memory, and counts it", async () => {
    const user = await createUser();
    const { token } = await session(user.id);
    const before = await lookups();
    expect(await listSessions(cookie(token))).toBe(200);
    expect(await listSessions(cookie(token))).toBe(200);
    const after = await lookups();
    expect(after.miss - before.miss).toBe(1);
    expect(after.hit - before.hit).toBe(1);
  });

  it("serves a session revoked elsewhere until the TTL, to GETs only: a write asks the database", async () => {
    const user = await createUser();
    const { token } = await session(user.id);
    expect(await listSessions(cookie(token))).toBe(200);
    await revokeBySql(token);

    // The accepted window: another pod's revocation is not heard of here.
    expect(await listSessions(cookie(token))).toBe(200);
    // A write is judged by the database: signed out, so 401 and not 404.
    const write = await app.inject({
      method: "DELETE",
      url: "/api/v1/sessions/123456789012345",
      headers: { ...cookie(token), ...CLIENT_HEADER },
    });
    expect(write.statusCode).toBe(401);
  });

  it("never reads it for GET /me, so verification and revocation show at once", async () => {
    const user = await createUser();
    const { token } = await session(user.id);
    expect(await listSessions(cookie(token))).toBe(200);

    // MitID completed on another pod.
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${user.id}, now())`;
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: cookie(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.verification).toMatchObject({ isVerified: true, method: "mitid" });

    await revokeBySql(token);
    const gone = await app.inject({ method: "GET", url: "/api/v1/me", headers: cookie(token) });
    expect(gone.json().data).toBeNull();
  });

  it("forgets a session signed out here at once", async () => {
    const user = await createUser();
    const { token } = await session(user.id);
    expect(await listSessions(cookie(token))).toBe(200);
    const out = await app.inject({
      method: "DELETE",
      url: "/api/v1/sessions/current",
      headers: { ...cookie(token), ...CLIENT_HEADER },
    });
    expect(out.statusCode).toBe(204);
    // The same token presented again, as a second tab or a stale app would.
    expect(await listSessions(cookie(token))).toBe(401);
  });

  it("forgets another device signed out from here at once", async () => {
    const user = await createUser();
    const laptop = await session(user.id);
    const phone = await session(user.id);
    const bearer = { authorization: `Bearer ${phone.token}` };
    expect(await listSessions(bearer)).toBe(200);

    const revoke = await app.inject({
      method: "DELETE",
      url: `/api/v1/sessions/${phone.id}`,
      headers: { ...cookie(laptop.token), ...CLIENT_HEADER },
    });
    expect(revoke.statusCode).toBe(204);
    expect(await listSessions(bearer)).toBe(401);
  });

  it("never stores a refusal: a token that starts working is accepted at once", async () => {
    const user = await createUser();
    const token = mintToken();
    expect(await listSessions(cookie(token))).toBe(401);
    await admin`
      INSERT INTO sessions (user_id, token_hash, expires_at)
      VALUES (${user.id}, ${hashToken(token)}, now() + interval '1 day')`;
    expect(await listSessions(cookie(token))).toBe(200);
  });

  it("never stores a session waiting for two-step: a pass on another pod counts at once", async () => {
    const user = await createUser();
    const { token } = await session(user.id);
    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
      VALUES (${user.id}, 'totp', 'App', 'not-a-real-secret')`;
    expect(await listSessions(cookie(token))).toBe(403);
    // Another pod's verify: this process never heard of it.
    await admin`UPDATE sessions SET two_step_at = now() WHERE token_hash = ${hashToken(token)}`;
    expect(await listSessions(cookie(token))).toBe(200);
  });

  it("does not serve a session past its own expiry, inside the TTL", async () => {
    const user = await createUser();
    const { token } = await session(user.id, "1.2 seconds");
    expect(await listSessions(cookie(token))).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 1400));
    expect(await listSessions(cookie(token))).toBe(401);
  });

  it("still stamps a last-seen that is due on a would-be hit", async () => {
    const user = await createUser();
    const { token } = await session(user.id);
    const seen = async () =>
      (await admin<{ at: Date | null }[]>`SELECT last_seen_at AS at FROM users WHERE id = ${user.id}`)[0]!.at;

    // The service worker's read stamps no account last-seen (see `touchDue`),
    // so the entry it leaves says the account is due one.
    const sw = { ...cookie(token), "x-theta-client": "theta-web-sw/1.0" };
    expect(await listSessions(sw)).toBe(200);
    expect(await seen()).toBeNull();

    const before = await lookups();
    expect(await listSessions(cookie(token))).toBe(200);
    expect(await seen()).not.toBeNull();
    // That request went to the database; the next one need not.
    expect(await listSessions(cookie(token))).toBe(200);
    const after = await lookups();
    expect(after.miss - before.miss).toBe(1);
    expect(after.hit - before.hit).toBe(1);
  });

  it("is off at TTL 0", async () => {
    process.env.THETA_SESSION_CACHE_TTL_MS = "0";
    resetConfig();
    try {
      const user = await createUser();
      const { token } = await session(user.id);
      expect(await listSessions(cookie(token))).toBe(200);
      await revokeBySql(token);
      expect(await listSessions(cookie(token))).toBe(401);
    } finally {
      process.env.THETA_SESSION_CACHE_TTL_MS = "5000";
      resetConfig();
    }
  });
});

describe("forgetSessionsOf", () => {
  const entry = (userId: number) => ({
    user: {
      id: userId, name: null, firstName: null, lastName: null, email: "a@example.org",
      admin: false, moderator: false, avatarUploadId: null, locale: null,
      theme: null, textSize: null, boldText: null, highContrast: null,
      active: true, suspendedTill: null, isOrganisation: false,
    },
    sessionId: 1,
    verification: null,
    twoStep: { enrolled: false, at: null, app: false },
    sessionSeenAt: Date.now(),
    userSeenAt: Date.now(),
  });
  const tomorrow = new Date(Date.now() + 86_400_000);

  it("drops every entry of the account", () => {
    rememberSession("hash-a", entry(7), tomorrow, sessionCacheEpoch(), Date.now());
    rememberSession("hash-b", entry(7), tomorrow, sessionCacheEpoch(), Date.now());
    rememberSession("hash-c", entry(8), tomorrow, sessionCacheEpoch(), Date.now());
    forgetSessionsOf({}, 7);
    expect(cachedSession("hash-a", Date.now())).toBeNull();
    expect(cachedSession("hash-b", Date.now())).toBeNull();
    expect(cachedSession("hash-c", Date.now())).not.toBeNull();
  });

  it("keeps a lookup that began before the forget from storing what it read", () => {
    const since = sessionCacheEpoch();
    forgetSessionsOf({}, 9);
    rememberSession("hash-d", entry(9), tomorrow, since, Date.now());
    expect(cachedSession("hash-d", Date.now())).toBeNull();
    // One that began after it may.
    rememberSession("hash-d", entry(9), tomorrow, sessionCacheEpoch(), Date.now());
    expect(cachedSession("hash-d", Date.now())).not.toBeNull();
  });
});
