import {
  createHmac,
  createSign,
  generateKeyPairSync,
  type JsonWebKey,
} from "node:crypto";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import * as passwords from "../src/auth/password.ts";
import {
  hashPassword,
  legacyPbkdf2Hash,
} from "../src/auth/password.ts";
import { passwordWork } from "../src/auth/password-work.ts";
import { usersRepo } from "../src/data/index.ts";
import {
  AUTH_LIMITS,
  MAX_ELASTIC_ENTRIES,
  PROXIED_FANOUT,
  authRateLimitStoreSizes,
  chargeAuthAttempt,
  resetAuthRateLimits,
} from "../src/auth/rate-limit.ts";
import { addressProvenance, parseTrustProxy } from "../src/auth/trust-proxy.ts";
import { hashToken, mintToken } from "../src/auth/tokens.ts";
import { clearJwksCache, fetchJwks } from "../src/modules/auth/jwt.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { copiedInviteToken, shortInviteToken } from "../src/modules/auth/tokens.ts";
import { claimsFor } from "../src/modules/interop/oidc/account.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { BROWSER, createEmailToken, createInvite, expectBodyToken, expectCookieOnly } from "./auth-helpers.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";
import { insertSealedMessages } from "./dm-crypto-helpers.ts";

/**
 * §2.1 — THE AUTHENTICATION SURFACE OF /api/v1
 *
 * Sign in, sign out, the session list, password reset, signup, activation,
 * password change and MitID. Step 4 of the port deletes `/theta/*`; before
 * this slice `/api/v1` had `GET /me` and nothing else, so nobody could have
 * logged in after the cutover.
 *
 * WHAT THIS FILE IS FOR, BEYOND "THE ROUTES WORK". Six properties, each of
 * which is a real defence and none of which any other test in the suite
 * covers:
 *
 *  1. THE TWO ENUMERATION ORACLES ARE CLOSED, IN STATUS *AND* IN TIME.
 *     `POST /sessions` answers the same 401 for an unknown address and a wrong
 *     password — the legacy handler already did — and now spends the same
 *     WORK on both, which it did not: with no candidate row it returned before
 *     hashing anything, so an unknown address answered ~50x faster than a real
 *     one. `signInTiming` below is the regression test, and it fails by two
 *     orders of magnitude if `verifyAgainstDummy` is removed.
 *     `POST /password-resets` answers a byte-identical 202 either way.
 *  2. LEGACY PBKDF2 IS VERIFIED AND REHASHED IN PLACE. Every migrated account
 *     is on Discourse's PBKDF2; losing this path locks all of them out. The
 *     test asserts the sign-in works, the columns are nulled, the algorithm
 *     flips, and the SAME password still works afterwards.
 *  3. THE BEARER CARRIER IS THE ONLY CARRIER WHEN IT IS PRESENT. This is what
 *     makes `src/http/client-header.ts`'s bearer exemption sound: a request
 *     carrying `Authorization: Bearer <garbage>` is anonymous even with a
 *     valid cookie. Without that precedence the exemption is a way to make a
 *     cookie-authenticated mutation with no `X-Theta-Client` at all.
 *  4. NO WEAKENING OF D6 FOR "ROUTES WITH NO SESSION YET". Login, signup and
 *     password-reset are asserted to REQUIRE `X-Theta-Client`, because login
 *     CSRF and cross-site mail floods are the attacks they are exposed to.
 *  5. SESSIONS ARE OWNED. `sessions` has no RLS policy, so the ownership
 *     predicate lives in the repository's own WHERE. Revoking somebody else's
 *     session is a 404 byte-identical to a missing one, and their session
 *     still works afterwards.
 *  6. `can.revoke` CORRESPONDENCE IN BOTH DIRECTIONS (D11).
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING_ID = 987_654_321;
const PASSWORD = "hemmeligt-og-langt-123";
const NEW_PASSWORD = "endnu-mere-hemmeligt-456";

// MitID

const DOMAIN = "theta-test.criipto.id";
const CLIENT_ID = "urn:theta:test";
const ISSUER = `https://${DOMAIN}`;
const CPR_SECRET = "test-cpr-hmac-secret";
const KID = "test-key-1";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
const JWKS = { keys: [{ ...jwk, kid: KID, use: "sig", alg: "RS256" }] };

const b64 = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function signIdToken(claims: Record<string, unknown> = {}): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const body = b64({
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "mitid-subject-default",
    exp: Math.floor(Date.now() / 1000) + 300,
    iat: Math.floor(Date.now() / 1000),
    ...claims,
  });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

const cprHashOf = (subject: string): string =>
  createHmac("sha256", CPR_SECRET).update(subject).digest("hex");

// helpers

let app: FastifyInstance;
let outbox: MailOutbox;
let realFetch: typeof fetch;

/** `requestId` is the only per-request byte in an envelope. */
const strip = (body: string): string =>
  body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

function call(options: InjectOptions & { url: string }) {
  const headers: Record<string, string> = {
    ...(options.payload === undefined
      ? {}
      : { "content-type": "application/json" }),
    ...CLIENT,
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  return app.inject({ ...options, headers });
}

/** An account that can actually sign in through `POST /api/v1/sessions`. */
async function seedAccount(
  overrides: Parameters<typeof createUser>[0] = {},
): Promise<SeededUser> {
  return createUser({
    passwordAlgorithm: "argon2id",
    passwordHash: await hashPassword(PASSWORD),
    active: true,
    name: "Test Bruger",
    ...overrides,
  });
}

async function passwordRow(userId: number): Promise<{
  password_algorithm: string | null;
  password_hash: string | null;
  legacy_password_salt: string | null;
  legacy_password_iterations: number | null;
  active: boolean;
}> {
  const rows = await admin<
    {
      password_algorithm: string | null;
      password_hash: string | null;
      legacy_password_salt: string | null;
      legacy_password_iterations: number | null;
      active: boolean;
    }[]
  >`SELECT password_algorithm, password_hash, legacy_password_salt,
           legacy_password_iterations, active
      FROM users WHERE id = ${userId}`;
  return rows[0]!;
}

/** A session row minted directly, so the test can name its id. */
async function seedSession(
  userId: number,
  overrides: {
    createdAt?: string;
    revoked?: boolean;
    expiresAt?: string;
    userAgent?: string;
  } = {},
): Promise<{ id: number; cookie: string }> {
  const token = mintToken();
  const rows = await admin<{ id: number }[]>`
    INSERT INTO sessions (user_id, token_hash, expires_at, user_agent,
                          revoked_at, created_at)
    VALUES (${userId}, ${hashToken(token)},
            ${overrides.expiresAt
              ? admin.unsafe(`'${overrides.expiresAt}'::timestamptz`)
              : admin.unsafe("now() + interval '1 day'")},
            ${overrides.userAgent ?? "seeded/1.0"},
            ${overrides.revoked ? admin.unsafe("now()") : null},
            ${overrides.createdAt
              ? admin.unsafe(`'${overrides.createdAt}'::timestamptz`)
              : admin.unsafe("now()")})
    RETURNING id`;
  return { id: Number(rows[0]!.id), cookie: `_t=${token}` };
}

async function sessionRow(
  id: number,
): Promise<{ revoked_at: Date | null } | undefined> {
  const rows = await admin<{ revoked_at: Date | null }[]>`
    SELECT revoked_at FROM sessions WHERE id = ${id}`;
  return rows[0];
}

// lifecycle

beforeAll(async () => {
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = CPR_SECRET;
  resetAuthEnv();
  clearJwksCache();

  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url === `https://${DOMAIN}/.well-known/jwks.json`) {
      return new Response(JSON.stringify(JWKS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.IDURA_DOMAIN;
  delete process.env.IDURA_CLIENT_ID;
  delete process.env.IDURA_CPR_HMAC_SECRET;
  resetAuthEnv();
  restoreMailOutbox();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  outbox.clear();
  // The limiter's store is process-global; every `describe` starts from zero
  // so one file's fixtures cannot 429 the next test's happy path.
  resetAuthRateLimits();
});

/**
 * OSO-1616 #3. The cookie is HttpOnly so that no script can read the session;
 * the same credential in the JSON undid that for every browser. A request
 * that carries `Origin` is a browser's and gets the cookie alone. The app's
 * has none and keeps the token, which is the only carrier it has.
 */
describe("the body's token is only for a client that sent no Origin", () => {
  const routes: Record<string, () => Promise<{ url: string; payload: Record<string, unknown> }>> = {
    "POST /sessions": async () => {
      const user = await seedAccount();
      return { url: "/api/v1/sessions", payload: { login: user.email, password: PASSWORD } };
    },
    "POST /password-resets/redeem": async () => {
      const user = await seedAccount();
      const token = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
      return { url: "/api/v1/password-resets/redeem", payload: { token, password: NEW_PASSWORD } };
    },
    "POST /registrations/activate": async () => {
      const user = await seedAccount({ active: false });
      const token = await createEmailToken({ userId: user.id, email: user.email, scope: "signup" });
      return { url: "/api/v1/registrations/activate", payload: { token } };
    },
    "POST /registrations": async () => {
      const inviter = await createUser();
      const group = await createGroup({ privacyLevel: "private_group" });
      const email = `${uniq("invited")}@example.test`;
      const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
      return {
        url: "/api/v1/registrations",
        payload: { firstName: "Nyt", lastName: "Menneske", password: PASSWORD, email, inviteToken: invite.token },
      };
    },
  };

  it.each(Object.keys(routes))("%s: a browser gets the cookie and no token", async (name) => {
    const res = await call({ method: "POST", ...(await routes[name]!()), headers: BROWSER });
    expectCookieOnly(res);
    // The cookie alone is a working session.
    const cookie = res.cookies.find((c) => c.name === "_t")!.value;
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `_t=${cookie}` } });
    expect(me.json<{ data: { id: number } | null }>().data).not.toBeNull();
  });

  it.each(Object.keys(routes))("%s: a client with no Origin still gets the token", async (name) => {
    expectBodyToken(await call({ method: "POST", ...(await routes[name]!()) }));
  });

  // Present in any form counts: the header's being there is the signal.
  it.each(["null", ""])("`Origin: %s` gets no token either, and is signed in", async (origin) => {
    const res = await call({ method: "POST", ...(await routes["POST /sessions"]!()), headers: { origin } });
    expectCookieOnly(res);
  });
});

// #3 — POST /sessions

describe("POST /api/v1/sessions", () => {
  it("signs in, sets the `_t` cookie AND returns a bearer token for the same row", async () => {
    const user = await seedAccount();

    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<{
      data: {
        sessionId: number;
        token: string;
        expiresAt: string;
        user: { id: number; email: string };
      };
      meta: { requestId: string };
    }>();
    expect(body.data.user.id).toBe(user.id);
    // §1.5: the 201 names the row it created, and the address is a real one.
    expect(res.headers.location).toBe(`/api/v1/sessions/${body.data.sessionId}`);
    expect(body.data.user.email).toBe(user.email);
    expect(typeof body.data.token).toBe("string");
    expect(body.data.token.length).toBeGreaterThan(20);
    expect(Number.isFinite(Date.parse(body.data.expiresAt))).toBe(true);
    expect(body.meta.requestId).toBeTruthy();

    const cookie = res.cookies.find((c) => c.name === "_t");
    expect(cookie).toBeDefined();
    expect(cookie!.httpOnly).toBe(true);
    expect(cookie!.sameSite).toBe("Lax");
    expect(cookie!.path).toBe("/");

    // D6: ONE row, two carriers. The cookie and the body token must resolve to
    // the same session — the whole session-list contract rests on it.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM sessions
      WHERE id = ${body.data.sessionId} AND user_id = ${user.id}
        AND token_hash = ${hashToken(body.data.token)}`;
    expect(rows[0]!.n).toBe(1);
    expect(hashToken(cookie!.value)).toBe(hashToken(body.data.token));
  });

  it("the bearer token authenticates GET /me", async () => {
    const user = await seedAccount();
    const signedIn = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    const token = signedIn.json<{ data: { token: string } }>().data.token;

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ data: { id: number } }>().data.id).toBe(user.id);

    // `sessionId` is the row the bearer request authenticates as, so the list
    // marks exactly it — the two carriers are ONE session (D6).
    const sessionId = signedIn.json<{ data: { sessionId: number } }>().data.sessionId;
    const list = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { authorization: `Bearer ${token}` },
    });
    const current = list
      .json<{ data: { id: number; isCurrent: boolean }[] }>()
      .data.filter((s) => s.isCurrent)
      .map((s) => s.id);
    expect(current).toEqual([sessionId]);
  });

  it("answers a wrong password and an unknown address with the SAME body", async () => {
    const user = await seedAccount();

    const wrong = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: "forkert-adgangskode" },
    });
    const unknown = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: `${uniq("nobody")}@example.test`, password: PASSWORD },
    });

    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json<{ error: { code: string } }>().error.code).toBe(
      "invalidCredentials",
    );
    expect(strip(unknown.body)).toBe(strip(wrong.body));
    // §1.6: `Bearer`, never `Basic` — a Basic challenge pops the browser's own
    // login dialog over the app.
    expect(wrong.headers["www-authenticate"]).toBe("Bearer");
  });

  it("refuses a correct password on an INACTIVE account, with the same code", async () => {
    const user = await seedAccount({ active: false });
    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json<{ error: { code: string } }>().error.code).toBe(
      "invalidCredentials",
    );
    expect(res.cookies.find((c) => c.name === "_t")).toBeUndefined();
  });

  it("refuses an account with no password at all (a staged invite placeholder)", async () => {
    const user = await createUser({ staged: true, passwordAlgorithm: null });
    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
  });

  /**
   * D6, not weakened for the route that has no session yet.
   *
   * Login CSRF is a real attack: a cross-site form that signs the victim's
   * browser into the ATTACKER's account turns everything the victim writes
   * next into content the attacker reads. A cross-site form cannot set a
   * custom header, which is exactly why the header is the defence here too.
   */
  it("requires X-Theta-Client even though there is no session yet", async () => {
    const user = await seedAccount();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { "content-type": "application/json" },
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe(
      "clientHeaderRequired",
    );
  });

  it("refuses an unknown body key (strictObject, §1.7)", async () => {
    const user = await seedAccount();
    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD, rememberMe: true },
    });
    expect(res.statusCode).toBe(422);
  });
});

// LEGACY PBKDF2 — the path that carries 100,965 migrated accounts

describe("legacy PBKDF2 credentials", () => {
  const SALT = "ba12d62c9b91a3ae37a3963a42f9b7d1";
  // 1,000 rather than production's 600,000: the CODE PATH is identical and the
  // golden vector at the real iteration count is pinned by test/auth.test.ts.
  const ITERATIONS = 1_000;

  async function seedLegacyAccount(): Promise<SeededUser> {
    return createUser({
      active: true,
      passwordAlgorithm: "pbkdf2_sha256",
      passwordHash: await legacyPbkdf2Hash(PASSWORD, SALT, ITERATIONS),
      legacyPasswordSalt: SALT,
      legacyPasswordIterations: ITERATIONS,
    });
  }

  it("verifies, signs in, and REHASHES to argon2id in the same request", async () => {
    const user = await seedLegacyAccount();

    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(201);

    const row = await passwordRow(user.id);
    expect(row.password_algorithm).toBe("argon2id");
    expect(row.password_hash!.startsWith("$argon2id$")).toBe(true);
    // Nulled in the SAME write, so the account can never take the old path
    // again — the `users_password_algorithm_shape` CHECK is what makes that
    // one statement rather than two.
    expect(row.legacy_password_salt).toBeNull();
    expect(row.legacy_password_iterations).toBeNull();
  });

  it("the SAME password still works after the rehash", async () => {
    const user = await seedLegacyAccount();
    const first = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(first.statusCode).toBe(201);

    const second = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(second.statusCode).toBe(201);
  });

  it("a wrong password against a legacy account does NOT rehash anything", async () => {
    const user = await seedLegacyAccount();
    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: "forkert-adgangskode" },
    });
    expect(res.statusCode).toBe(401);
    expect((await passwordRow(user.id)).password_algorithm).toBe("pbkdf2_sha256");
  });
});

// THE TIMING ORACLE — a regression test with teeth

describe("sign-in timing", () => {
  /**
   * THE REGRESSION THIS PINS. The legacy handler returned immediately when
   * `findLoginCandidate` came back null, and spent a full argon2id
   * verification (~100 ms, by design) when it did not. That is a ~50x
   * difference between "this address has an account" and "it does not", on a
   * route needing no authentication — an enumeration oracle wearing a correct
   * status code, measurable over the internet and not merely on localhost.
   *
   * The fix is `verifyAgainstDummy` in src/auth/password.ts: the miss path
   * runs a real argon2id verification against a hash nobody holds.
   *
   * THE ASSERTION IS DELIBERATELY LOOSE — 40% of the hit path's time, taking
   * the MINIMUM of several samples so a scheduling hiccup cannot fail it. It
   * is not measuring "constant time"; it is measuring the difference between
   * "does the KDF run" and "does it not", which is two orders of magnitude.
   * Without the fix the ratio is ~0.01 and this fails on any machine.
   */
  const SAMPLES = 5;

  async function fastest(payload: { login: string; password: string }) {
    let best = Infinity;
    for (let i = 0; i < SAMPLES; i += 1) {
      resetAuthRateLimits();
      const started = process.hrtime.bigint();
      const res = await call({ method: "POST", url: "/api/v1/sessions", payload });
      const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
      expect(res.statusCode).toBe(401);
      best = Math.min(best, elapsed);
    }
    return best;
  }

  it("spends comparable time on an unknown address and a wrong password", async () => {
    const user = await seedAccount();

    const known = await fastest({ login: user.email, password: "forkert-kode-123" });
    const unknown = await fastest({
      login: `${uniq("ghost")}@example.test`,
      password: "forkert-kode-123",
    });

    expect(unknown).toBeGreaterThan(known * 0.4);
  });
});

// THE BEARER CARRIER — the rule the CSRF exemption rests on

describe("carrier precedence", () => {
  /**
   * `src/http/client-header.ts` exempts a bearer request from the
   * `X-Theta-Client` requirement, because a cross-site HTML form cannot set an
   * `Authorization` header. That exemption is only sound if the cookie can
   * never authenticate a request that carries one — otherwise "send
   * `Authorization: Bearer anything`" is a way to drop the header requirement
   * while still riding the victim's cookie.
   */
  it("a garbage bearer header makes the request anonymous even with a valid cookie", async () => {
    const user = await seedAccount();
    const cookie = await signIn(user.id);

    const withCookie = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie },
    });
    expect(withCookie.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);

    const withBoth = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie, authorization: "Bearer not-a-real-token" },
    });
    expect(withBoth.statusCode).toBe(200);
    expect(withBoth.json<{ data: unknown }>().data).toBeNull();
  });

  it("a bearer mutation needs no X-Theta-Client; a cookie mutation still does", async () => {
    const user = await seedAccount();
    const signedIn = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    const token = signedIn.json<{ data: { token: string } }>().data.token;
    const cookie = signedIn.cookies.find((c) => c.name === "_t")!.value;

    const bearer = await app.inject({
      method: "DELETE",
      url: "/api/v1/sessions/current",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bearer.statusCode).toBe(204);

    const cookieOnly = await app.inject({
      method: "DELETE",
      url: "/api/v1/sessions/current",
      headers: { cookie: `_t=${cookie}` },
    });
    expect(cookieOnly.statusCode).toBe(403);
  });

  it("an unknown Authorization SCHEME falls through to the cookie", async () => {
    // A proxy that adds `Authorization: Basic …` in front of the service must
    // not sign every browser out.
    const user = await seedAccount();
    const cookie = await signIn(user.id);
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie, authorization: "Basic dXNlcjpwYXNz" },
    });
    expect(res.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);
  });
});

// #4 — DELETE /sessions/current

describe("DELETE /api/v1/sessions/current", () => {
  it("revokes the session and clears the cookie", async () => {
    const user = await seedAccount();
    const signedIn = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    const cookie = `_t=${signedIn.cookies.find((c) => c.name === "_t")!.value}`;

    const res = await call({
      method: "DELETE",
      url: "/api/v1/sessions/current",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");

    const after = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie } });
    expect(after.json<{ data: unknown }>().data).toBeNull();
  });

  it("answers 204 with no session at all (§2.1: always)", async () => {
    const res = await call({ method: "DELETE", url: "/api/v1/sessions/current" });
    expect(res.statusCode).toBe(204);
  });
});

// GET /sessions and DELETE /sessions/{id}

describe("the session list", () => {
  it("401s an anonymous caller", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/sessions" });
    expect(res.statusCode).toBe(401);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("unauthenticated");
  });

  it("lists MY live sessions only, marks the current one, and carries no token", async () => {
    const user = await seedAccount();
    const other = await seedAccount();

    const mine = await seedSession(user.id, { userAgent: "phone/1.0" });
    const alsoMine = await seedSession(user.id, { userAgent: "laptop/1.0" });
    const revoked = await seedSession(user.id, { revoked: true });
    const expired = await seedSession(user.id, {
      expiresAt: "2020-01-01T00:00:00Z",
    });
    const theirs = await seedSession(other.id);

    const res = await call({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { cookie: mine.cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      data: { id: number; isCurrent: boolean; userAgent: string | null; can: { revoke: boolean } }[];
      page: { hasMore: boolean; nextCursor: string | null; limit: number };
    }>();

    const ids = body.data.map((s) => s.id).sort();
    expect(ids).toEqual([mine.id, alsoMine.id].sort());
    expect(ids).not.toContain(revoked.id);
    expect(ids).not.toContain(expired.id);
    expect(ids).not.toContain(theirs.id);

    expect(body.data.filter((s) => s.isCurrent).map((s) => s.id)).toEqual([mine.id]);
    expect(body.data.every((s) => s.can.revoke)).toBe(true);
    expect(body.page.hasMore).toBe(false);

    // A9, applied to the session table: a list that carried a credential per
    // row would hand its reader the means to BE every listed device.
    expect(res.body).not.toContain("token");
    expect(res.body).not.toContain(hashToken(mine.cookie.slice(3)));
  });

  it("pages on a MICROSECOND cursor without skipping a row", async () => {
    const user = await seedAccount();
    // Three rows inside ONE millisecond. A keyset bound minted from a
    // JavaScript `Date` truncates to milliseconds, and the middle row is then
    // returned by no page at all.
    const a = await seedSession(user.id, { createdAt: "2026-01-01T10:00:00.123400Z" });
    const b = await seedSession(user.id, { createdAt: "2026-01-01T10:00:00.123500Z" });
    const c = await seedSession(user.id, { createdAt: "2026-01-01T10:00:00.123600Z" });

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 5; guard += 1) {
      const url: string = `/api/v1/sessions?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await call({ method: "GET", url, headers: { cookie: a.cookie } });
      expect(res.statusCode).toBe(200);
      const page = res.json<{
        data: { id: number }[];
        page: { nextCursor: string | null; hasMore: boolean };
      }>();
      seen.push(...page.data.map((s) => s.id));
      if (!page.page.hasMore) break;
      cursor = page.page.nextCursor;
    }

    expect(seen).toEqual([c.id, b.id, a.id]);
  });

  it("refuses an unknown query parameter (§1.4)", async () => {
    const user = await seedAccount();
    const mine = await seedSession(user.id);
    const res = await call({
      method: "GET",
      url: "/api/v1/sessions?limitt=2",
      headers: { cookie: mine.cookie },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("unknownParameter");
  });

  it("revokes one of my own sessions and leaves the rest alone", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);
    const old = await seedSession(user.id);

    const res = await call({
      method: "DELETE",
      url: `/api/v1/sessions/${old.id}`,
      headers: { cookie: current.cookie },
    });
    expect(res.statusCode).toBe(204);
    expect((await sessionRow(old.id))!.revoked_at).not.toBeNull();
    expect((await sessionRow(current.id))!.revoked_at).toBeNull();

    const dead = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: old.cookie },
    });
    expect(dead.json<{ data: unknown }>().data).toBeNull();
  });

  /**
   * `sessions` HAS NO RLS POLICY (drizzle/0006 states the exemption and its
   * reason), so nothing beneath the repository will catch a missing ownership
   * predicate. This is the test that does.
   */
  it("someone else's session id is a 404 byte-identical to a missing one, and survives", async () => {
    const user = await seedAccount();
    const other = await seedAccount();
    const mine = await seedSession(user.id);
    const theirs = await seedSession(other.id);

    const denied = await call({
      method: "DELETE",
      url: `/api/v1/sessions/${theirs.id}`,
      headers: { cookie: mine.cookie },
    });
    const missing = await call({
      method: "DELETE",
      url: `/api/v1/sessions/${MISSING_ID}`,
      headers: { cookie: mine.cookie },
    });

    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
    expect((await sessionRow(theirs.id))!.revoked_at).toBeNull();

    const stillWorks = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: theirs.cookie },
    });
    expect(stillWorks.json<{ data: { id: number } | null }>().data?.id).toBe(other.id);
  });

  it("is idempotent: revoking an already-revoked session is a second 204", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);
    const old = await seedSession(user.id);

    const first = await call({
      method: "DELETE",
      url: `/api/v1/sessions/${old.id}`,
      headers: { cookie: current.cookie },
    });
    const second = await call({
      method: "DELETE",
      url: `/api/v1/sessions/${old.id}`,
      headers: { cookie: current.cookie },
    });
    expect(first.statusCode).toBe(204);
    expect(second.statusCode).toBe(204);
  });

  it("revoking the CURRENT session clears the cookie", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);

    const res = await call({
      method: "DELETE",
      url: `/api/v1/sessions/${current.id}`,
      headers: { cookie: current.cookie },
    });
    expect(res.statusCode).toBe(204);
    const cleared = res.cookies.find((c) => c.name === "_t");
    expect(cleared).toBeDefined();
    expect(cleared!.value).toBe("");
  });

  /**
   * D11, BOTH DIRECTIONS. `can.revoke: true` must mean the operation succeeds,
   * and a session the list cannot show must be one the operation refuses.
   */
  it("`can.revoke` corresponds to what DELETE actually does", async () => {
    const user = await seedAccount();
    const other = await seedAccount();
    const mine = await seedSession(user.id);
    const target = await seedSession(user.id);
    const theirs = await seedSession(other.id);

    const list = await call({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { cookie: mine.cookie },
    });
    const rows = list.json<{ data: { id: number; can: { revoke: boolean } }[] }>().data;
    const listed = rows.find((r) => r.id === target.id)!;
    expect(listed.can.revoke).toBe(true);
    expect(rows.some((r) => r.id === theirs.id)).toBe(false);

    expect(
      (
        await call({
          method: "DELETE",
          url: `/api/v1/sessions/${target.id}`,
          headers: { cookie: mine.cookie },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await call({
          method: "DELETE",
          url: `/api/v1/sessions/${theirs.id}`,
          headers: { cookie: mine.cookie },
        })
      ).statusCode,
    ).toBe(404);
  });
});

// #5 / #6 — password reset

describe("password reset", () => {
  it("always 202 and always the same body, whether or not the account exists", async () => {
    const user = await seedAccount();

    const known = await call({
      method: "POST",
      url: "/api/v1/password-resets",
      payload: { login: user.email },
    });
    const unknown = await call({
      method: "POST",
      url: "/api/v1/password-resets",
      payload: { login: `${uniq("ghost")}@example.test` },
    });

    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(strip(unknown.body)).toBe(strip(known.body));
    expect(outbox.to(user.email)).toHaveLength(1);
    expect(outbox.ofKind("password_reset")).toHaveLength(1);
  });

  it("sends NOTHING for an inactive account, and still answers 202", async () => {
    const user = await seedAccount({ active: false });
    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets",
      payload: { login: user.email },
    });
    expect(res.statusCode).toBe(202);
    expect(outbox.to(user.email)).toHaveLength(0);
  });

  it("requires X-Theta-Client — an uncapped cross-site form is a mail cannon", async () => {
    const user = await seedAccount();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/password-resets",
      headers: { "content-type": "application/json" },
      payload: { login: user.email },
    });
    expect(res.statusCode).toBe(403);
    expect(outbox.to(user.email)).toHaveLength(0);
  });

  it("redeems the emailed token, signs in, and revokes every other session", async () => {
    const user = await seedAccount();
    const older = await seedSession(user.id);

    await call({
      method: "POST",
      url: "/api/v1/password-resets",
      payload: { login: user.email },
    });
    const mail = outbox.to(user.email)[0]!;
    const token = /\/u\/password-reset\/(k[0-9]+\.[a-f0-9]+)/.exec(mail.text)?.[1];
    expect(token).toBeTruthy();

    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { token: string; user: { id: number } } }>().data;
    expect(data.user.id).toBe(user.id);

    // A reset is what somebody does when they think they are compromised.
    expect((await sessionRow(older.id))!.revoked_at).not.toBeNull();

    // The session the redemption handed back is live — the order of "revoke
    // everything" and "mint the new one" is load-bearing.
    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${data.token}` },
    });
    expect(me.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);

    // The old password is gone and the new one works.
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: PASSWORD },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: NEW_PASSWORD },
        })
      ).statusCode,
    ).toBe(201);
  });

  it("a reset token is single-use, and a spent one is the same 410 as an unknown one", async () => {
    const user = await seedAccount();
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });

    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/password-resets/redeem",
          payload: { token, password: NEW_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    const spent = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    const unknown = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token: "a".repeat(64), password: NEW_PASSWORD },
    });

    expect(spent.statusCode).toBe(410);
    expect(unknown.statusCode).toBe(410);
    expect(strip(unknown.body)).toBe(strip(spent.body));
  });

  it("an EXPIRED token is refused", async () => {
    const user = await seedAccount();
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(410);
  });

  // OSO-1616 #4: argon2id is the expensive step, and a guess must not buy it.
  it("hashes nothing for a token that cannot be spent: unknown, expired or used", async () => {
    const user = await seedAccount();
    const expired = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
      expiresAt: new Date(Date.now() - 1000),
    });
    const used = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
      confirmedAt: new Date(),
    });
    // Another scope's token is no reset token either.
    const login = await createEmailToken({ userId: user.id, email: user.email, scope: "login" });
    const live = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
    const redeem = (token: string) =>
      call({
        method: "POST",
        url: "/api/v1/password-resets/redeem",
        payload: { token, password: NEW_PASSWORD },
      });

    const hashing = vi.spyOn(passwords, "hashPassword");
    try {
      const refused = [];
      for (const token of ["a".repeat(64), expired, used, login]) {
        const res = await redeem(token);
        expect(res.statusCode).toBe(410);
        refused.push(strip(res.body));
      }
      expect(new Set(refused).size).toBe(1);
      expect(hashing).not.toHaveBeenCalled();

      // The spy does see the route's hashing: a spendable token is hashed for, once.
      expect((await redeem(live)).statusCode).toBe(200);
      expect(hashing).toHaveBeenCalledTimes(1);
    } finally {
      hashing.mockRestore();
    }
  });

  it("a completed reset ACTIVATES an account that never finished activation", async () => {
    const user = await seedAccount({ active: false });
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });
    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect((await passwordRow(user.id)).active).toBe(true);
  });

  it("refuses a too-short new password (§2.1's 10-character minimum)", async () => {
    const user = await seedAccount();
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });
    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: "kort" },
    });
    expect(res.statusCode).toBe(422);
    // The token must survive a rejected attempt, or a typo burns the link.
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/password-resets/redeem",
          payload: { token, password: NEW_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);
  });
});

// #7 / #8 — registration and activation

describe("POST /api/v1/registrations", () => {
  let group: SeededGroup;
  let inviter: SeededUser;

  beforeAll(async () => {
    group = await createGroup({ privacyLevel: "private_group", slug: uniq("reg") });
    inviter = await createUser({ name: "Inviter Person" });
  });

  const body = (over: Record<string, unknown> = {}) => ({
    email: `${uniq("ny")}@example.test`,
    firstName: "Nyt",
    lastName: "Menneske",
    password: PASSWORD,
    ...over,
  });

  it("creates an ACTIVE, signed-in, group-joined account from an invitation", async () => {
    const email = `${uniq("invited")}@example.test`;
    const invite = await createInvite({
      groupId: group.id,
      invitedById: inviter.id,
      email,
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      // The short form the mailed link carries (OSO-1218); the long one is the next test's.
      payload: body({ email, inviteToken: shortInviteToken(invite.id, invite.token) }),
    });

    expect(res.statusCode).toBe(201);
    const data = res.json<{
      data: {
        user: { id: number; name: string };
        session: { token: string } | null;
        requiresActivation: boolean;
      };
    }>().data;
    expect(data.requiresActivation).toBe(false);
    expect(data.session).not.toBeNull();
    expect(data.user.name).toBe("Nyt Menneske");
    expect(res.headers.location).toBe(`/api/v1/users/${data.user.id}`);

    expect((await passwordRow(data.user.id)).active).toBe(true);

    // The invitation is applied in the SAME transaction as the account (A4).
    const membership = await admin<{ status: string }[]>`
      SELECT status FROM memberships
      WHERE user_id = ${data.user.id} AND group_id = ${group.id}`;
    expect(membership[0]?.status).toBe("active");
    const accepted = await admin<{ accepted_at: Date | null }[]>`
      SELECT accepted_at FROM invites WHERE id = ${invite.id}`;
    expect(accepted[0]!.accepted_at).not.toBeNull();

    // Signed in, on both carriers.
    const cookie = res.cookies.find((c) => c.name === "_t");
    expect(cookie).toBeDefined();
    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${data.session!.token}` },
    });
    expect(me.json<{ data: { id: number } | null }>().data?.id).toBe(data.user.id);
    expect((await claimsFor(String(data.user.id), "openid email", null))!.email_verified).toBe(true);
  });

  it("confirms the address by mail first when the link was COPIED by the admin (OSO-2228)", async () => {
    const email = `${uniq("kopieret")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const membership = async (userId: number) =>
      (await admin<{ status: string }[]>`
        SELECT status FROM memberships WHERE user_id = ${userId} AND group_id = ${group.id}`)[0]?.status;

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email, inviteToken: copiedInviteToken(invite.id, invite.token) }),
    });
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json<{ data: { user: { id: number }; session: unknown; requiresActivation: boolean } }>().data;
    expect(data.requiresActivation).toBe(true);
    expect(data.session).toBeNull();
    expect(res.cookies.find((c) => c.name === "_t")).toBeUndefined();

    // Inactive, and the form's password was not kept: whoever opens the mail chooses it.
    const row = await passwordRow(data.user.id);
    expect(row.active).toBe(false);
    expect(row.password_hash).toBeNull();
    expect(await membership(data.user.id)).toBeUndefined();
    expect((await claimsFor(String(data.user.id), "openid email", null))!.email_verified).toBe(false);

    const mail = outbox.to(email);
    expect(mail).toHaveLength(1);
    const token = /\/login\/opret-konto\/([\w.-]+)/.exec(mail[0]!.text)![1]!;
    const activated = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(activated.statusCode, activated.body).toBe(200);

    // The mail proved the address: the account is on, and in the group it was invited to.
    expect((await passwordRow(data.user.id)).active).toBe(true);
    expect(await membership(data.user.id)).toBe("active");
    const [accepted] = await admin<{ accepted_at: Date | null }[]>`
      SELECT accepted_at FROM invites WHERE id = ${invite.id}`;
    expect(accepted!.accepted_at).not.toBeNull();
    expect((await claimsFor(String(data.user.id), "openid email", null))!.email_verified).toBe(true);
    const typedAtSignup = await call({ method: "POST", url: "/api/v1/sessions", payload: { login: email, password: PASSWORD } });
    expect(typedAtSignup.statusCode).toBe(401);
  });

  /** A signup through the copied link: the inactive, password-less account it leaves. */
  async function copiedSignup(invite: { id: number; token: string }, email: string): Promise<number> {
    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email, firstName: "Fra", lastName: "Kopien", inviteToken: copiedInviteToken(invite.id, invite.token) }),
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ data: { user: { id: number } } }>().data.user.id;
  }
  const memberOf = async (userId: number, groupId: number) =>
    (await admin<{ status: string }[]>`
      SELECT status FROM memberships WHERE user_id = ${userId} AND group_id = ${groupId}`)[0]?.status;

  it("lets the invitation MAIL finish the account a copied link left waiting (OSO-2228)", async () => {
    const email = `${uniq("venter")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const userId = await copiedSignup(invite, email);

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({
        email,
        firstName: "Ejer",
        lastName: "Selv",
        password: NEW_PASSWORD,
        inviteToken: shortInviteToken(invite.id, invite.token),
      }),
    });
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json<{ data: { user: { id: number; name: string }; session: { token: string } | null; requiresActivation: boolean } }>().data;
    expect(data.user).toMatchObject({ id: userId, name: "Ejer Selv" });
    expect(data.requiresActivation).toBe(false);
    expect(data.session).not.toBeNull();

    // The mailbox owner's name and password, the account on, the invitation taken up.
    const [row] = await admin<{ active: boolean; first_name: string; last_name: string }[]>`
      SELECT active, first_name, last_name FROM users WHERE id = ${userId}`;
    expect(row).toEqual({ active: true, first_name: "Ejer", last_name: "Selv" });
    expect(await memberOf(userId, group.id)).toBe("active");
    const [accepted] = await admin<{ accepted_at: Date | null }[]>`
      SELECT accepted_at FROM invites WHERE id = ${invite.id}`;
    expect(accepted!.accepted_at).not.toBeNull();
    expect((await call({ method: "POST", url: "/api/v1/sessions", payload: { login: email, password: NEW_PASSWORD } })).statusCode).toBe(201);
  });

  it("still answers 409 for every other existing account, and to a copied link", async () => {
    // An inactive account WITH a password.
    const withPassword = await seedAccount({ active: false });
    const one = await createInvite({ groupId: group.id, invitedById: inviter.id, email: withPassword.email });
    const refused = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email: withPassword.email, inviteToken: one.token }),
    });
    expect(refused.statusCode).toBe(409);
    expect((await passwordRow(withPassword.id)).active).toBe(false);

    // An account a copied link left waiting, and the copied link again.
    const email = `${uniq("igen")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const userId = await copiedSignup(invite, email);
    const again = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email, inviteToken: copiedInviteToken(invite.id, invite.token) }),
    });
    expect(again.statusCode).toBe(409);
    expect((await passwordRow(userId))).toMatchObject({ active: false, password_hash: null });
  });

  it("takes up the invitation when a password reset activates a copied link's account", async () => {
    const email = `${uniq("nulstil")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const userId = await copiedSignup(invite, email);
    const token = await createEmailToken({ userId, email, scope: "password_reset" });
    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await memberOf(userId, group.id)).toBe("active");
  });

  it("drops the kept invitation if it is revoked before the mail is answered", async () => {
    const email = `${uniq("tilbage")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const userId = await copiedSignup(invite, email);
    await admin`DELETE FROM invites WHERE id = ${invite.id}`;

    const token = /\/login\/opret-konto\/([\w.-]+)/.exec(outbox.to(email)[0]!.text)![1]!;
    const activated = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(activated.statusCode, activated.body).toBe(200);
    expect((await passwordRow(userId)).active).toBe(true);
    expect(await memberOf(userId, group.id)).toBeUndefined();
    expect(await admin`SELECT 1 FROM held_joins WHERE user_id = ${userId}`).toHaveLength(0);
  });

  it("is no open link: the copied token is refused there", async () => {
    const email = `${uniq("aaben")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const res = await call({
      method: "POST",
      url: `/api/v1/invite-links/token/${copiedInviteToken(invite.id, invite.token)}/registrations`,
      payload: { email, firstName: "Fra", lastName: "Kopien" },
    });
    expect(res.statusCode).toBe(404);
    expect(await admin`SELECT 1 FROM users WHERE lower(email) = ${email.toLowerCase()}`).toHaveLength(0);
  });

  /**
   * Signup mints no handle, because there is nowhere to put one — O-22.
   *
   * WHAT STOOD HERE. A test asserting that `generateOpaqueUsername` minted
   * sixteen digits with no relationship to the address — checked against the
   * ROW, because the handle was not on the v1 wire, so nothing a client could
   * see would have noticed the generator starting to derive it from the email
   * again. The generator existed for exactly one reason: `users.username` was
   * `NOT NULL`, so every signup had to write SOMETHING.
   *
   * drizzle/0023 dropped the column, `src/modules/auth/username.ts` is deleted
   * and `POST /api/v1/registrations` names no handle at all. The old assertion
   * cannot be rewritten against `name`: a display name is not an identifier
   * and is allowed to be anything, including the local part of an address the
   * person typed in themselves.
   *
   * SO THE REPLACEMENT ASSERTS WHAT MAKES THE OLD TEST UNNECESSARY, against
   * the CATALOGUE rather than a row — no handle column, so no generator can
   * regress into one and no insert can put an email-derived string there. An
   * account is `id`, `name` and `email`.
   */

  it("claims NO other invitation: an invite token proves no address (OSO-1353)", async () => {
    // Mallory invites an address with no account into her own group, reads the
    // token off the invitation, and signs up as that address. Another group's
    // pending invitation to it must not become hers.
    const email = `${uniq("offer")}@example.test`;
    const other = await createGroup({ privacyLevel: "private_group", slug: uniq("anden") });
    const own = await createInvite({ groupId: group.id, invitedById: inviter.id, email });
    const waiting = await createInvite({ groupId: other.id, invitedById: inviter.id, email });

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email, inviteToken: own.token }),
    });
    expect(res.statusCode, res.body).toBe(201);
    const { session } = res.json<{ data: { session: { token: string } } }>().data;
    const [row] = await admin<{ user_id: string | null }[]>`
      SELECT user_id FROM invites WHERE id = ${waiting.id}`;
    expect(row!.user_id).toBeNull();

    const put = await call({
      method: "PUT",
      url: `/api/v1/groups/${other.id}/membership`,
      headers: { authorization: `Bearer ${session.token}` },
      payload: {},
    });
    expect(put.statusCode, put.body).toBe(201);
    expect(put.json<{ data: { status: string } }>().data.status).toBe("pending");
  });
  it("creates an account with an id, a name and an email — and no handle", async () => {
    const local = uniq("uniktnavn");
    const email = `${local}@example.test`;
    const invite = await createInvite({
      groupId: group.id,
      invitedById: inviter.id,
      email,
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email, inviteToken: invite.token }),
    });
    expect(res.statusCode, res.body).toBe(201);
    const userId = res.json<{ data: { user: { id: number } } }>().data.user.id;

    const handleColumns = await admin<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'users'
         AND column_name IN ('username', 'username_lower')`;
    expect(handleColumns).toEqual([]);

    const rows = await admin<{ email: string }[]>`
      SELECT email FROM users WHERE id = ${userId}`;
    // The account the request created is reachable by its id and its address,
    // and by nothing else.
    expect(rows[0]!.email).toBe(email);
    expect(userId).toBeGreaterThan(0);
  });

  /**
   * MOVED HERE BY STEP 4, from test/auth-signup.test.ts. An email token is a
   * bearer credential mailed in plain text; `email_tokens` stores only its
   * hash, so a database dump is not a set of live links. Asserted from both
   * directions, because "the raw token is absent" is also true of a table that
   * stored nothing at all.
   */
  it("stores no raw email token anywhere — only its hash", async () => {
    const user = await seedAccount();
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });
    const raw = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM email_tokens WHERE token_hash = ${token}`;
    expect(raw[0]!.n).toBe(0);
    const hashed = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM email_tokens
       WHERE token_hash = ${hashToken(token)}`;
    expect(hashed[0]!.n).toBe(1);
  });

  /**
   * The enumeration property, asserted as bytes: five reasons to refuse, one
   * answer. If any of them ever grows its own code or sentence, a caller with
   * no invitation can ask this endpoint whether an address is registered.
   */
  it("answers every closed-registration reason with ONE byte-identical 403", async () => {
    const existing = await seedAccount();
    const someoneElse = await createInvite({
      groupId: group.id,
      invitedById: inviter.id,
      email: `${uniq("elsewhere")}@example.test`,
    });
    const spent = await createInvite({
      groupId: group.id,
      invitedById: inviter.id,
      email: `${uniq("spent")}@example.test`,
    });
    await admin`UPDATE invites SET accepted_at = now() WHERE id = ${spent.id}`;

    const answers = await Promise.all([
      // no token at all, address does not exist
      call({ method: "POST", url: "/api/v1/registrations", payload: body() }),
      // no token at all, address DOES exist
      call({
        method: "POST",
        url: "/api/v1/registrations",
        payload: body({ email: existing.email }),
      }),
      // an unknown token
      call({
        method: "POST",
        url: "/api/v1/registrations",
        payload: body({ inviteToken: "b".repeat(64) }),
      }),
      // a live token issued to a DIFFERENT address
      call({
        method: "POST",
        url: "/api/v1/registrations",
        payload: body({ inviteToken: someoneElse.token }),
      }),
      // a token that has already been spent
      call({
        method: "POST",
        url: "/api/v1/registrations",
        payload: body({ email: spent.email, inviteToken: spent.token }),
      }),
    ]);

    for (const res of answers) expect(res.statusCode).toBe(403);
    const bodies = answers.map((res) => strip(res.body));
    for (const value of bodies) expect(value).toBe(bodies[0]);
  });

  it("refuses a taken address ONLY to the holder of a live invitation for it", async () => {
    const existing = await seedAccount();
    const invite = await createInvite({
      groupId: group.id,
      invitedById: inviter.id,
      email: existing.email,
    });
    const res = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email: existing.email, inviteToken: invite.token }),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("conflict");
  });

  /**
   * An invitation that names an account is not an address oracle — OSO-441.
   *
   * The 409 above is allowed to be specific because of who can reach it: the
   * file header's argument is that a caller holding a live token for an
   * address is either the person who received the mail at it or the admin who
   * TYPED it, and the admin already knows the address.
   *
   * `POST /groups/{ref}/invites {userId}` broke the second half of that.
   * An admin can now mint an invitation for somebody they only picked out of
   * a NAME search, and `POST /invites/{id}/link` hands them the token for it
   * — so the pair (403 = wrong guess, 409 = right guess) turned this handler
   * into a way to CONFIRM a guessed address for a person whose address the
   * whole of `Invite.email`'s redaction exists to keep from them.
   *
   * So the specific answer is spent only where its justification still holds:
   * an invitation that carries a `user_id` can never legitimately be redeemed
   * through SIGNUP — that account exists, and its holder is routed to
   * `/invitationer/{token}` to accept — so folding it into the generic refusal
   * costs no honest caller anything and generates no support ticket.
   */
  it("does not let a token for an ACCOUNT invitation confirm the address", async () => {
    const target = await seedAccount();
    const byPerson = await createInvite({
      groupId: group.id,
      invitedById: inviter.id,
      email: target.email,
      // The one difference from the test above: this invitation names the
      // ACCOUNT, so `Invite.email` and `PublicInvite.email` are both `null`
      // and the token's holder is not supposed to learn the address.
      userId: target.id,
    });

    // The address, GUESSED right.
    const hit = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ email: target.email, inviteToken: byPerson.token }),
    });
    // And guessed wrong, with the same token.
    const miss = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({
        email: `${uniq("gaet")}@example.test`,
        inviteToken: byPerson.token,
      }),
    });

    expect(hit.statusCode).toBe(403);
    // BYTES, not just the status: a distinct sentence is the same oracle.
    expect(strip(hit.body)).toBe(strip(miss.body));

    // And the guess created nothing.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM users WHERE email = ${target.email}`;
    expect(rows[0]!.n).toBe(1);
  });

  it("insists on a full name and a long-enough password", async () => {
    // OSO-430: the two halves are separate REQUIRED fields, so "one name" is
    // no longer a refinement on a string — it is a missing field, named.
    const noLast = body({ inviteToken: "c".repeat(64) }) as Record<string, unknown>;
    delete noLast.lastName;
    const shortName = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: noLast,
    });
    expect(shortName.statusCode).toBe(422);
    expect(
      shortName.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!.path,
    ).toBe("lastName");

    const shortPassword = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: body({ password: "kort", inviteToken: "c".repeat(64) }),
    });
    expect(shortPassword.statusCode).toBe(422);
  });

  it("requires X-Theta-Client", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/registrations",
      headers: { "content-type": "application/json" },
      payload: body(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe(
      "clientHeaderRequired",
    );
  });
});

describe("POST /api/v1/registrations/activate", () => {
  it("claims the address's e-mail invitations as `invited` rows (OSO-1353)", async () => {
    const user = await seedAccount({ active: false });
    const inviter = await createUser({ name: uniq("Inviter") });
    const other = await createGroup({ privacyLevel: "private_group", slug: uniq("anden") });
    const held = await createGroup({ privacyLevel: "private_group", slug: uniq("holdt") });
    const membersOnly = await createGroup({ parentId: other.id, audience: "members_only" });
    const waiting = await createInvite({ groupId: other.id, invitedById: inviter.id, email: user.email.toUpperCase() });
    const sub = await createInvite({ groupId: membersOnly.id, invitedById: inviter.id, email: user.email });
    // A row already there (an open-link signup's) wins over the claim.
    await createInvite({ groupId: held.id, invitedById: inviter.id, email: user.email });
    await admin`INSERT INTO memberships (user_id, group_id, status, role)
                VALUES (${user.id}, ${held.id}, 'pending', 'member')`;
    const token = await createEmailToken({ userId: user.id, email: user.email, scope: "signup" });

    const res = await call({ method: "POST", url: "/api/v1/registrations/activate", payload: { token } });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await admin<{ group_id: string; status: string }[]>`
      SELECT group_id, status FROM memberships WHERE user_id = ${user.id}`;
    expect(Object.fromEntries(rows.map((r) => [Number(r.group_id), r.status]))).toEqual({
      [other.id]: "invited",
      [held.id]: "pending",
    });
    const invites = await admin<{ id: string; user_id: string | null }[]>`
      SELECT id, user_id FROM invites WHERE id IN (${waiting.id}, ${sub.id})`;
    const byId = Object.fromEntries(invites.map((r) => [Number(r.id), r.user_id && Number(r.user_id)]));
    expect(byId).toEqual({ [waiting.id]: user.id, [sub.id]: null });
  });

  it("activates the account and signs it in", async () => {
    const user = await seedAccount({ active: false });
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "signup",
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { token: string; user: { id: number } } }>().data;
    expect(data.user.id).toBe(user.id);
    expect((await passwordRow(user.id)).active).toBe(true);

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${data.token}` },
    });
    expect(me.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);
  });

  it("is single-use, and a spent token looks exactly like an unknown one", async () => {
    const user = await seedAccount({ active: false });
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "signup",
    });
    await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token },
    });

    const spent = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token },
    });
    const unknown = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token: "d".repeat(64) },
    });
    expect(spent.statusCode).toBe(410);
    expect(unknown.statusCode).toBe(410);
    expect(strip(unknown.body)).toBe(strip(spent.body));
  });

  it("refuses a PASSWORD-RESET token — the scope is part of the lookup", async () => {
    const user = await seedAccount({ active: false });
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });
    const res = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token },
    });
    expect(res.statusCode).toBe(410);
    expect((await passwordRow(user.id)).active).toBe(false);
  });
});

// #9 — POST /me/password

describe("POST /api/v1/me/password", () => {
  it("401s an anonymous caller", async () => {
    const res = await call({
      method: "POST",
      url: "/api/v1/me/password",
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(401);
  });

  it("changes the password, keeps THIS session, and revokes every other one", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);
    const elsewhere = await seedSession(user.id);

    const res = await call({
      method: "POST",
      url: "/api/v1/me/password",
      headers: { cookie: current.cookie },
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(204);

    expect((await sessionRow(elsewhere.id))!.revoked_at).not.toBeNull();
    expect((await sessionRow(current.id))!.revoked_at).toBeNull();

    const stillMe = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: current.cookie },
    });
    expect(stillMe.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);

    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: PASSWORD },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: NEW_PASSWORD },
        })
      ).statusCode,
    ).toBe(201);
  });

  /**
   * A 422 NAMING THE FIELD, NOT A 401. The session is fine; one field of the
   * body is not. A 401 on this surface means "your session is gone", which
   * every client reacts to by dropping its credentials — so a typo would sign
   * the user out.
   */
  it("refuses a wrong current password as a field failure, not a 401", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);

    const res = await call({
      method: "POST",
      url: "/api/v1/me/password",
      headers: { cookie: current.cookie },
      payload: { currentPassword: "forkert-adgangskode", newPassword: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(422);
    const error = res.json<{ error: { code: string; fields: { path: string }[] } }>().error;
    expect(error.code).toBe("validationFailed");
    expect(error.fields.map((f) => f.path)).toContain("currentPassword");

    // Nothing changed, and the session is untouched.
    expect((await sessionRow(current.id))!.revoked_at).toBeNull();
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: PASSWORD },
        })
      ).statusCode,
    ).toBe(201);
  });

  it("works for a LEGACY account and leaves it on argon2id", async () => {
    const salt = "ba12d62c9b91a3ae37a3963a42f9b7d1";
    const user = await createUser({
      active: true,
      passwordAlgorithm: "pbkdf2_sha256",
      passwordHash: await legacyPbkdf2Hash(PASSWORD, salt, 1_000),
      legacyPasswordSalt: salt,
      legacyPasswordIterations: 1_000,
    });
    const current = await seedSession(user.id);

    const res = await call({
      method: "POST",
      url: "/api/v1/me/password",
      headers: { cookie: current.cookie },
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(204);

    const row = await passwordRow(user.id);
    expect(row.password_algorithm).toBe("argon2id");
    expect(row.legacy_password_salt).toBeNull();
  });

  it("invalidates outstanding reset links", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });

    await call({
      method: "POST",
      url: "/api/v1/me/password",
      headers: { cookie: current.cookie },
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: "en-tredje-kode-789" },
    });
    expect(res.statusCode).toBe(410);
  });

  /**
   * OSO-1081: an event sign-up's account has NO password. It chooses its first
   * one without `currentPassword`; an account that has one cannot skip it.
   */
  it("lets an account with no password choose one with a code from its mailbox, keeping this session", async () => {
    const user = await createUser({ active: true, name: "Uden Kode" });
    const current = await seedSession(user.id);
    const elsewhere = await seedSession(user.id);
    const meOf = async () =>
      (
        await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: current.cookie } })
      ).json<{ data: { hasPassword: boolean } }>().data.hasPassword;
    expect(await meOf()).toBe(false);
    const choose = (payload: Record<string, string>) =>
      call({ method: "POST", url: "/api/v1/me/password", headers: { cookie: current.cookie }, payload });

    // THE STOLEN-COOKIE CHAIN (OSO-1081 review): the session alone cannot
    // choose a first password, which would then open every password door.
    const bare = await choose({ newPassword: NEW_PASSWORD });
    expect(bare.statusCode).toBe(422);
    expect(bare.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!.path).toBe("emailCode");
    expect((await passwordRow(user.id)).password_hash).toBeNull();

    const asked = await call({ method: "POST", url: "/api/v1/me/account-code", headers: { cookie: current.cookie } });
    expect(asked.statusCode).toBe(202);
    const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1]!;
    const wrong = ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");
    expect((await choose({ newPassword: NEW_PASSWORD, emailCode: wrong })).statusCode).toBe(422);
    expect((await passwordRow(user.id)).password_hash).toBeNull();

    const res = await choose({ newPassword: NEW_PASSWORD, emailCode: code });
    expect(res.statusCode, res.body).toBe(204);
    expect((await passwordRow(user.id)).password_algorithm).toBe("argon2id");
    expect((await sessionRow(elsewhere.id))!.revoked_at).not.toBeNull();
    expect((await sessionRow(current.id))!.revoked_at).toBeNull();
    expect(await meOf()).toBe(true);
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: NEW_PASSWORD },
        })
      ).statusCode,
    ).toBe(201);
  });

  it("refuses an account WITH a password that leaves the current one out", async () => {
    const user = await seedAccount();
    const current = await seedSession(user.id);

    const res = await call({
      method: "POST",
      url: "/api/v1/me/password",
      headers: { cookie: current.cookie },
      payload: { newPassword: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(422);
    const error = res.json<{ error: { fields: { path: string }[] } }>().error;
    expect(error.fields.map((f) => f.path)).toContain("currentPassword");
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: PASSWORD },
        })
      ).statusCode,
    ).toBe(201);
  });
});

// #11 — POST /me/identity-verification

describe("POST /api/v1/me/identity-verification", () => {
  it("binds the identity and stores only the HMAC, never the identifier", async () => {
    const user = await seedAccount();
    const cookie = await signIn(user.id);
    const subject = uniq("cpr-subject");

    const res = await call({
      method: "POST",
      url: "/api/v1/me/identity-verification",
      headers: { cookie },
      payload: { idToken: signIdToken({ sub: subject, uuid: "abc-123" }) },
    });
    expect(res.statusCode).toBe(201);
    expect(
      Number.isFinite(Date.parse(res.json<{ data: { verifiedAt: string } }>().data.verifiedAt)),
    ).toBe(true);

    const rows = await admin<{ mitid_cpr_hash: string; mitid_uuid: string | null }[]>`
      SELECT mitid_cpr_hash, mitid_uuid FROM user_profiles WHERE user_id = ${user.id}`;
    expect(rows[0]!.mitid_cpr_hash).toBe(cprHashOf(subject));
    // The MitID number in the clear is not kept, even when the token carries it (OSO-1577).
    expect(rows[0]!.mitid_uuid).toBeNull();
    // The subject itself must appear nowhere.
    expect(res.body).not.toContain(subject);
  });

  it("409s when the identity already backs ANOTHER account", async () => {
    const first = await seedAccount();
    const second = await seedAccount();
    const subject = uniq("shared-subject");

    await call({
      method: "POST",
      url: "/api/v1/me/identity-verification",
      headers: { cookie: await signIn(first.id) },
      payload: { idToken: signIdToken({ sub: subject }) },
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/me/identity-verification",
      headers: { cookie: await signIn(second.id) },
      payload: { idToken: signIdToken({ sub: subject }) },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("cprAlreadyBound");
  });

  /**
   * OSO-1606: the refusal offers to MOVE the verification, since the person
   * just proved they hold the MitID. Only a masked address is shown.
   */
  describe("moving the verification to this account", () => {
    type Refusal = { error: { code: string; message: string; takeover?: { maskedEmail: string; token: string } } };
    const verify = async (userId: number, subject: string) =>
      call({
        method: "POST",
        url: "/api/v1/me/identity-verification",
        headers: { cookie: await signIn(userId) },
        payload: { idToken: signIdToken({ sub: subject }) },
      });
    const takeover = async (userId: number, token: string) =>
      call({
        method: "POST",
        url: "/api/v1/me/identity-verification/takeover",
        headers: { cookie: await signIn(userId) },
        payload: { token },
      });
    const verifiedAt = async (userId: number) =>
      (await admin<{ verified_at: Date | null; mitid_cpr_hash: string | null }[]>`
        SELECT verified_at, mitid_cpr_hash FROM user_profiles WHERE user_id = ${userId}`)[0] ?? null;

    it("offers it with a masked address, moves it, and tells the old account", async () => {
      const first = await seedAccount();
      const second = await seedAccount();
      const subject = uniq("moved-subject");
      await verify(first.id, subject);

      const refused = await verify(second.id, subject);
      expect(refused.statusCode).toBe(409);
      const offer = refused.json<Refusal>().error.takeover!;
      expect(offer.maskedEmail).toMatch(/^.•••@.•••\.[a-z]+$/);
      // Not the address, the name or the id of the other account, anywhere in the answer.
      expect(refused.body).not.toContain(first.email);
      expect(refused.body).not.toContain(cprHashOf(subject));
      expect(refused.json<Refusal>().error.message).toContain(offer.maskedEmail);

      outbox.clear();
      const moved = await takeover(second.id, offer.token);
      expect(moved.statusCode).toBe(201);
      expect((await verifiedAt(second.id))!.mitid_cpr_hash).toBe(cprHashOf(subject));
      expect(await verifiedAt(first.id)).toMatchObject({ verified_at: null, mitid_cpr_hash: null });
      expect(outbox.ofKind("mitid_moved").map((m) => m.to)).toEqual([first.email]);
      expect(outbox.to(first.email)[0]!.text).not.toContain(second.email);

      // A retry is the same answer, and nobody is mailed twice.
      outbox.clear();
      expect((await takeover(second.id, offer.token)).statusCode).toBe(201);
      expect(outbox.ofKind("mitid_moved")).toHaveLength(0);
    });

    it("makes no offer when the other account is suspended, and refuses a token from before", async () => {
      const first = await seedAccount();
      const second = await seedAccount();
      const subject = uniq("suspended-subject");
      await verify(first.id, subject);
      const offer = (await verify(second.id, subject)).json<Refusal>().error.takeover!;

      await admin`UPDATE users SET suspended_till = now() + interval '1 year' WHERE id = ${first.id}`;
      const refused = await verify(second.id, subject);
      expect(refused.statusCode).toBe(409);
      expect(refused.json<Refusal>().error.takeover).toBeUndefined();

      const res = await takeover(second.id, offer.token);
      expect(res.statusCode).toBe(409);
      expect((await verifiedAt(first.id))!.mitid_cpr_hash).toBe(cprHashOf(subject));
    });

    it("refuses somebody else's token, a forged one, and one for an identity that has moved on", async () => {
      const first = await seedAccount();
      const second = await seedAccount();
      const third = await seedAccount();
      const subject = uniq("guarded-subject");
      await verify(first.id, subject);
      const offer = (await verify(second.id, subject)).json<Refusal>().error.takeover!;

      expect((await takeover(third.id, offer.token)).statusCode).toBe(422);
      expect((await takeover(second.id, `${offer.token.slice(0, -2)}xx`)).statusCode).toBe(422);
      expect((await takeover(second.id, "nonsense")).statusCode).toBe(422);
      expect((await verifiedAt(first.id))!.mitid_cpr_hash).toBe(cprHashOf(subject));

      // The identity goes to a third account; the second's older offer names the first, and is void.
      const thirds = (await verify(third.id, subject)).json<Refusal>().error.takeover!;
      expect((await takeover(third.id, thirds.token)).statusCode).toBe(201);
      expect((await takeover(second.id, offer.token)).statusCode).toBe(409);
      expect((await verifiedAt(third.id))!.mitid_cpr_hash).toBe(cprHashOf(subject));
    });
  });

  /**
   * Re-verifying an identity that is ALREADY yours succeeds. The legacy
   * endpoint answered `already_verified_self` as a 409; §2.1 lists exactly one
   * 409 for this operation, and an error for "the thing you asked for is
   * already true" is what makes a retry after a dropped response look like a
   * failure.
   */
  it("is idempotent for the same account", async () => {
    const user = await seedAccount();
    const cookie = await signIn(user.id);
    const token = signIdToken({ sub: uniq("mine-subject") });

    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/me/identity-verification",
          headers: { cookie },
          payload: { idToken: token },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/me/identity-verification",
          headers: { cookie },
          payload: { idToken: token },
        })
      ).statusCode,
    ).toBe(201);
  });

  it("refuses a token our JWKS did not sign, an alien audience and `alg: none`", async () => {
    const user = await seedAccount();
    const cookie = await signIn(user.id);

    const tampered = signIdToken({ sub: "x" }).split(".");
    tampered[2] = Buffer.from("nope").toString("base64url");

    const cases = [
      tampered.join("."),
      signIdToken({ aud: "urn:somebody:else" }),
      signIdToken({ iss: "https://evil.example" }),
      `${b64({ alg: "none", typ: "JWT", kid: KID })}.${b64({
        iss: ISSUER,
        aud: CLIENT_ID,
        sub: "forged",
        exp: Math.floor(Date.now() / 1000) + 300,
      })}.`,
      signIdToken({ exp: Math.floor(Date.now() / 1000) - 3600 }),
    ];

    for (const idToken of cases) {
      const res = await call({
        method: "POST",
        url: "/api/v1/me/identity-verification",
        headers: { cookie },
        payload: { idToken },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json<{ error: { code: string } }>().error.code).toBe(
        "validationFailed",
      );
    }

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM user_profiles
      WHERE user_id = ${user.id} AND mitid_cpr_hash IS NOT NULL`;
    expect(rows[0]!.n).toBe(0);
  });

  /**
   * The invariant, not the check that usually enforces it.
   *
   * The route reads `findUserIdByCprHash` before writing, which is an
   * affordance: two flows finishing at the same instant both read "nobody
   * holds it". `user_profiles_mitid_cpr_hash_key` is what actually stops the
   * second, and `CprAlreadyBoundError` is what turns its refusal into the same
   * 409 rather than a 500. This asserts the OUTCOME — one identity, one
   * account — whichever of the two paths produced it.
   */
  it("lets ONE identity back ONE account even when two flows race", async () => {
    const first = await seedAccount();
    const second = await seedAccount();
    const subject = uniq("racing-subject");
    const idToken = signIdToken({ sub: subject });

    const [a, b] = await Promise.all([
      call({
        method: "POST",
        url: "/api/v1/me/identity-verification",
        headers: { cookie: await signIn(first.id) },
        payload: { idToken },
      }),
      call({
        method: "POST",
        url: "/api/v1/me/identity-verification",
        headers: { cookie: await signIn(second.id) },
        payload: { idToken },
      }),
    ]);

    const statuses = [a.statusCode, b.statusCode].sort();
    expect(statuses).toEqual([201, 409]);

    const bound = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM user_profiles
      WHERE mitid_cpr_hash = ${cprHashOf(subject)}`;
    expect(bound[0]!.n).toBe(1);
  });

  it("401s an anonymous caller", async () => {
    const res = await call({
      method: "POST",
      url: "/api/v1/me/identity-verification",
      payload: { idToken: signIdToken() },
    });
    expect(res.statusCode).toBe(401);
  });
});

// OSO-566 — DELETE /me/identity-verification

describe("DELETE /api/v1/me/identity-verification", () => {
  async function verified(subject: string) {
    const user = await seedAccount();
    const cookie = await signIn(user.id);
    const res = await call({
      method: "POST",
      url: "/api/v1/me/identity-verification",
      headers: { cookie },
      payload: { idToken: signIdToken({ sub: subject, uuid: "uuid-1" }) },
    });
    expect(res.statusCode).toBe(201);
    return { user, cookie };
  }

  const columnsFor = (userId: number) =>
    admin<
      { verified_at: string | null; mitid_cpr_hash: string | null; mitid_uuid: string | null }[]
    >`SELECT verified_at, mitid_cpr_hash, mitid_uuid FROM user_profiles WHERE user_id = ${userId}`;

  it("clears all three columns, not just the badge", async () => {
    const subject = uniq("removable-subject");
    const { user, cookie } = await verified(subject);

    const res = await call({
      method: "DELETE",
      url: "/api/v1/me/identity-verification",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(204);

    const row = (await columnsFor(user.id))[0]!;
    expect(row.verified_at).toBeNull();
    // The HMAC is the one that matters: while it is set, the unique index
    // keeps the identity bound here and nothing can verify with it again.
    expect(row.mitid_cpr_hash).toBeNull();
    expect(row.mitid_uuid).toBeNull();
  });

  /**
   * THE POINT OF THE WHOLE OPERATION. Removing a binding has to release the
   * identity for real, or "fjern verificering" is a button that hides a badge
   * and strands the CPR on an account forever.
   */
  it("releases the identity for the same account and for another one", async () => {
    const subject = uniq("released-subject");
    const { cookie } = await verified(subject);

    await call({
      method: "DELETE",
      url: "/api/v1/me/identity-verification",
      headers: { cookie },
    });

    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/me/identity-verification",
          headers: { cookie },
          payload: { idToken: signIdToken({ sub: subject }) },
        })
      ).statusCode,
    ).toBe(201);

    await call({
      method: "DELETE",
      url: "/api/v1/me/identity-verification",
      headers: { cookie },
    });

    const other = await seedAccount();
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/me/identity-verification",
          headers: { cookie: await signIn(other.id) },
          payload: { idToken: signIdToken({ sub: subject }) },
        })
      ).statusCode,
    ).toBe(201);
  });

  /** Own profile only — there is no admin variant, and no way to name a target. */
  it("leaves everybody else's verification alone", async () => {
    const mine = await verified(uniq("mine-to-drop"));
    const theirs = await verified(uniq("theirs-to-keep"));

    await call({
      method: "DELETE",
      url: "/api/v1/me/identity-verification",
      headers: { cookie: mine.cookie },
    });

    expect((await columnsFor(theirs.user.id))[0]!.mitid_cpr_hash).not.toBeNull();
  });

  /**
   * Idempotent, and never verified is the same answer. "This identity is not
   * bound to me" is the state the caller asked for either way, so a retry
   * after a dropped response must not read as a failure.
   */
  it("204s for an account that was never verified, and again on a retry", async () => {
    const { cookie } = await verified(uniq("twice-subject"));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        (
          await call({
            method: "DELETE",
            url: "/api/v1/me/identity-verification",
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(204);
    }

    const fresh = await seedAccount();
    expect(
      (
        await call({
          method: "DELETE",
          url: "/api/v1/me/identity-verification",
          headers: { cookie: await signIn(fresh.id) },
        })
      ).statusCode,
    ).toBe(204);
  });

  it("401s an anonymous caller", async () => {
    const res = await call({
      method: "DELETE",
      url: "/api/v1/me/identity-verification",
    });
    expect(res.statusCode).toBe(401);
  });
});

// D19 — the per-route limits these routes most need

describe("rate limiting (D19)", () => {
  beforeAll(() => {
    // The SHARED limiter (src/http/rate-limit.ts) is installed at boot and
    // stays off; this switch is read per call by `chargeAuthAttempt`, so
    // flipping it here turns on the per-route buckets and nothing else.
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
  });

  afterAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
  });

  it("refuses repeated wrong guesses at ONE account with 429 + Retry-After", async () => {
    const user = await seedAccount();
    resetAuthRateLimits();

    let refused: Awaited<ReturnType<typeof call>> | null = null;
    for (let i = 0; i < 12; i += 1) {
      const res = await call({
        method: "POST",
        url: "/api/v1/sessions",
        payload: { login: user.email, password: `forkert-${i}-abcdefg` },
      });
      if (res.statusCode === 429) {
        refused = res;
        break;
      }
      expect(res.statusCode).toBe(401);
    }

    expect(refused).not.toBeNull();
    const body = refused!.json<{ error: { code: string; retryAfter: number | null } }>();
    expect(body.error.code).toBe("rateLimited");
    expect(body.error.retryAfter).toBeGreaterThan(0);
    expect(refused!.headers["retry-after"]).toBeTruthy();
  });

  /**
   * A LIMITER THAT ONLY COUNTS REAL ACCOUNTS IS ITSELF AN ENUMERATION ORACLE:
   * an attacker learns which addresses exist by seeing which ones start
   * answering 429. The counter is keyed on the SUBMITTED string.
   */
  it("counts guesses at an address that does not exist, too", async () => {
    resetAuthRateLimits();
    const ghost = `${uniq("ghost")}@example.test`;

    let refused = false;
    for (let i = 0; i < 12 && !refused; i += 1) {
      const res = await call({
        method: "POST",
        url: "/api/v1/sessions",
        payload: { login: ghost, password: `forkert-${i}-abcdefg` },
      });
      refused = res.statusCode === 429;
    }
    expect(refused).toBe(true);
  });

  it("caps password-reset mail per address", async () => {
    const user = await seedAccount();
    resetAuthRateLimits();
    outbox.clear();

    let refused = false;
    for (let i = 0; i < 8 && !refused; i += 1) {
      const res = await call({
        method: "POST",
        url: "/api/v1/password-resets",
        payload: { login: user.email },
      });
      refused = res.statusCode === 429;
    }
    expect(refused).toBe(true);
    expect(outbox.to(user.email).length).toBeLessThanOrEqual(5);
  });

  it("a correct sign-in clears the account's failure counter", async () => {
    const user = await seedAccount();
    resetAuthRateLimits();

    for (let i = 0; i < 8; i += 1) {
      await call({
        method: "POST",
        url: "/api/v1/sessions",
        payload: { login: user.email, password: `forkert-${i}-abcdefg` },
      });
    }
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: PASSWORD },
        })
      ).statusCode,
    ).toBe(201);
    // The bucket was cleared, so there is room to be wrong again.
    expect(
      (
        await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: user.email, password: "forkert-igen-abc" },
        })
      ).statusCode,
    ).toBe(401);
  });
});

/**
 * THE `Me` DOCUMENT AN AUTHENTICATED-SESSION ANSWER CARRIES
 *
 * `POST /sessions`, `POST /password-resets/redeem` and
 * `POST /registrations/activate` all embed the whole `Me` document "so the
 * first screen needs no second call". That is only true if the document is
 * the one the NEXT call would return — and it was not: the handler built it
 * inside the transaction the request arrived on, which is pinned to the
 * ANONYMOUS RLS viewer (`request.viewer` derives from `request.authUser`, and
 * on a sign-in that is still null). `notifications_select` filtered every row
 * out and `dmsRepo.unreadSummary` early-returned zeros, so every user got an
 * empty bell and an empty DM badge on first paint, every login.
 *
 * The assertion is deliberately "equals what `GET /me` answers with the token
 * this very response issued", not "equals 2": it pins the two documents to
 * each other, which is the property the embedding claims.
 */

/** `count` unread BELL notifications (1001 = reaction, a bell type). */
async function seedUnreadBell(userId: number, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await admin`
      INSERT INTO notifications (user_id, notification_type, read)
      VALUES (${userId}, 1001, false)`;
  }
}

/** One inbox conversation with one unread message for `userId`. */
async function seedUnreadDm(userId: number, fromId: number): Promise<void> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${fromId}) RETURNING id`;
  const conversationId = Number(rows[0]!.id);
  await admin`
    INSERT INTO conversation_participants (conversation_id, user_id, state)
    VALUES (${conversationId}, ${fromId}, 'accepted'),
           (${conversationId}, ${userId}, 'accepted')`;
  await insertSealedMessages(conversationId, [{ seq: 1, authorId: fromId, bodyRaw: "hej", bodyHtml: "<p>hej</p>" }]);
}

interface MeBadges {
  unreadNotificationCount: number;
  unreadConversationCount: number;
  unreadMessageCount: number;
}

async function badgesFromMe(token: string): Promise<MeBadges> {
  const me = await app.inject({
    method: "GET",
    url: "/api/v1/me",
    headers: { authorization: `Bearer ${token}` },
  });
  expect(me.statusCode).toBe(200);
  return me.json<{ data: { badges: MeBadges } }>().data.badges;
}

describe("the Me document an authenticated-session answer carries", () => {
  it("POST /sessions answers the badges of the user who just signed in", async () => {
    const user = await seedAccount();
    const sender = await seedAccount();
    await seedUnreadBell(user.id, 2);
    await seedUnreadDm(user.id, sender.id);

    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(201);
    const data = res.json<{ data: { token: string; user: { badges: MeBadges } } }>().data;

    expect(data.user.badges).toEqual({
      unreadNotificationCount: 2,
      unreadConversationCount: 1,
      unreadMessageCount: 1,
      hasUnseenDmActivity: false,
    });
    // The embedded document IS the document the next call answers.
    expect(data.user.badges).toEqual(await badgesFromMe(data.token));
  });

  it("POST /password-resets/redeem answers the badges of the user it signed in", async () => {
    const user = await seedAccount();
    const sender = await seedAccount();
    await seedUnreadBell(user.id, 3);
    await seedUnreadDm(user.id, sender.id);
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { token: string; user: { badges: MeBadges } } }>().data;

    expect(data.user.badges.unreadNotificationCount).toBe(3);
    expect(data.user.badges.unreadConversationCount).toBe(1);
    expect(data.user.badges).toEqual(await badgesFromMe(data.token));
  });

  /**
   * The third builder, which the previous sweep did not name.
   *
   * COUNTED, NOT ASSERTED: `grep -rn 'buildMe(' src/` has exactly THREE call
   * sites, in three files — `GET /me` (src/routes/v1/session.ts:60), the
   * shared authenticated-session answer that serves sign-in, redeem and
   * activate (src/routes/v1/sessions.ts:252), and `PATCH /me`
   * (src/routes/v1/users.ts:450). An earlier revision of this comment said
   * "four call sites, not three" and then listed three: the miscount was the
   * three ROUTES the middle one serves being added to the three CALLS. The
   * last call site is the one the written record of this invariant was
   * missing. It is SAFE, and the reason is worth
   * writing down rather than re-deriving: it mints nothing, so the viewer was
   * already resolved when the request arrived (`AUTHENTICATED`), and
   * `request.data()` therefore opens its transaction pinned to the person the
   * document describes. The bug this whole section exists for — a `Me` built
   * inside the ANONYMOUS transaction that minted the session, so
   * `notifications_select` and `unreadSummary` both answered zero — cannot
   * occur on a route that has no mint in it.
   *
   * Asserted rather than argued: the badges `PATCH /me` answers with are the
   * badges `GET /me` answers with for the same session, and the identity is
   * the patching viewer's.
   */
  it("PATCH /me answers the badges of the viewer it is editing", async () => {
    const user = await seedAccount();
    const sender = await seedAccount();
    await seedUnreadBell(user.id, 4);
    await seedUnreadDm(user.id, sender.id);

    const signedIn = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(signedIn.statusCode).toBe(201);
    const token = signedIn.json<{ data: { token: string } }>().data.token;

    const patched = await call({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { firstName: "Nyt", lastName: "Navn" },
    });
    expect(patched.statusCode).toBe(200);
    const me = patched.json<{
      data: { id: number; name: string; badges: MeBadges };
    }>().data;

    expect(me.id).toBe(user.id);
    expect(me.name).toBe("Nyt Navn");
    expect(me.badges).toEqual({
      unreadNotificationCount: 4,
      unreadConversationCount: 1,
      unreadMessageCount: 1,
      hasUnseenDmActivity: false,
    });
    expect(me.badges).toEqual(await badgesFromMe(token));
  });

  it("POST /registrations/activate answers the badges of the account it activated", async () => {
    const user = await seedAccount({ active: false });
    await seedUnreadBell(user.id, 1);
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "signup",
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { token: string; user: { badges: MeBadges } } }>().data;

    expect(data.user.badges.unreadNotificationCount).toBe(1);
    expect(data.user.badges).toEqual(await badgesFromMe(data.token));
  });
});

/**
 * A suspended account cannot obtain a session — on any path.
 *
 * `findSessionUser` refuses to authenticate a suspended account
 * (`suspended_till IS NULL OR suspended_till < now()`), so a session minted
 * for one is a credential that authenticates NOTHING: sign-in answered 201
 * with a live token and the whole `Me` document, `GET /me` then answered
 * `{"data": null}`, the `_t` cookie was set, and `next-app/middleware.ts`
 * waves anybody holding that cookie into the app — a login loop with no error
 * text anywhere, and a capability that lies in the D11 sense.
 *
 * The refusal is enforced where the session is MINTED (`createSession` inserts
 * `SELECT ... FROM users WHERE <can hold a session>`), which is why the reset
 * and activation paths below — neither of which has a suspension check of its
 * own — are covered by the same rule as sign-in.
 */

async function suspend(userId: number, interval: string): Promise<void> {
  await admin`
    UPDATE users SET suspended_till = now() + ${admin.unsafe(`interval '${interval}'`)}
    WHERE id = ${userId}`;
}

const sessionCount = async (userId: number): Promise<number> =>
  Number(
    (
      await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM sessions WHERE user_id = ${userId}`
    )[0]!.n,
  );

/**
 * `users.last_seen_at` — WRITTEN BY READING, NOT ONLY BY SIGNING IN
 *
 * The regression these pin: the column was stamped in exactly one place,
 * `POST /sessions`. Sessions last weeks, so a member who stays signed in and
 * reads the app daily kept a `last_seen_at` from whenever they last typed a
 * password — or none at all. Two jobs read it and both quietly degraded: the
 * daily digest starts its window at `max(last_seen_at, last_digest_at,
 * now - 24h)`, so it fell back to "everything in the last 24 hours" and mailed
 * people posts they had already read, and the push path's recently-active
 * skip (removed in OSO-842) never once fired.
 */
describe("users.last_seen_at", () => {
  const lastSeenOf = async (userId: number): Promise<Date | null> => {
    const rows = await admin<{ last_seen_at: Date | null }[]>`
      SELECT last_seen_at FROM users WHERE id = ${userId}`;
    return rows[0]?.last_seen_at ?? null;
  };

  const setLastSeen = async (userId: number, sql: string): Promise<void> => {
    await admin`UPDATE users SET last_seen_at = ${admin.unsafe(sql)}
                 WHERE id = ${userId}`;
  };

  it("is stamped by an authenticated read, not just by a sign-in", async () => {
    const user = await seedAccount();
    const { cookie } = await seedSession(user.id);
    await setLastSeen(user.id, "now() - interval '3 days'");

    const res = await call({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);

    const seen = await lastSeenOf(user.id);
    expect(seen).not.toBeNull();
    expect(Date.now() - seen!.getTime()).toBeLessThan(60_000);
  });

  it("is stamped when the account has never carried one", async () => {
    const user = await seedAccount();
    const { cookie } = await seedSession(user.id);
    await setLastSeen(user.id, "NULL");

    await call({ method: "GET", url: "/api/v1/me", headers: { cookie } });

    expect(await lastSeenOf(user.id)).not.toBeNull();
  });

  /**
   * The throttle: a fresh value is left alone, so a member clicking around the
   * app pays for one UPDATE a minute, not one per request.
   */
  it("is left alone while it is fresh", async () => {
    const user = await seedAccount();
    const { cookie } = await seedSession(user.id);
    await setLastSeen(user.id, "now() - interval '5 seconds'");
    const before = await lastSeenOf(user.id);

    await call({ method: "GET", url: "/api/v1/me", headers: { cookie } });

    expect(await lastSeenOf(user.id)).toEqual(before);
  });

  /**
   * The service worker reads `/me` for the app badge when a push ARRIVES,
   * nobody at the screen. The email job drops what the member has been seen
   * since, so this read counting would cancel the email behind every push.
   */
  it("is not stamped by the service worker's badge read", async () => {
    const user = await seedAccount();
    const { cookie } = await seedSession(user.id);
    await setLastSeen(user.id, "now() - interval '3 days'");
    const before = await lastSeenOf(user.id);

    const res = await call({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie, "x-theta-client": "theta-web-sw/0.8.0" },
    });
    expect(res.statusCode).toBe(200);

    expect(await lastSeenOf(user.id)).toEqual(before);
  });
});

describe("a suspended account", () => {
  it("is refused at sign-in, with no session row and no cookie", async () => {
    const user = await seedAccount();
    await suspend(user.id, "30 days");

    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json<{ error: { code: string } }>().error.code).toBe(
      "invalidCredentials",
    );
    expect(res.cookies.find((c) => c.name === "_t" && c.value !== "")).toBeUndefined();
    expect(await sessionCount(user.id)).toBe(0);
  });

  /**
   * Two legacy-surface tests stood here. Step 4 retired one and moved the other.
   *
   * "is refused on the LEGACY surface in the legacy error shape" asserted that
   * `POST /session` answered `403 invalid_credentials` rather than the
   * `401 bad_request` the legacy funnel used to stamp on a `Problem` it had no
   * branch for. Both the route and the funnel are gone; the CLAIM — a
   * suspended account cannot mint a session — is the first test in this
   * describe, against `POST /api/v1/sessions`, and it counts the session rows
   * as well as reading the status. RETIRED with the wire format it was about.
   *
   * "cannot activate into a session either, and the link is not spent" was
   * about `PUT /theta/activate/:token`, whose v1 twin is
   * `POST /api/v1/registrations/activate`. The account-state half already had
   * a v1 test ("cannot be signed in by activating, and stays inactive"); the
   * ROLLBACK half — the throw inside `request.data` rolls the confirmation
   * back, so the link still works the day the suspension lifts — did not, and
   * has been MOVED onto that test rather than lost.
   */

  /**
   * THE REFUSAL STAYS BEHIND THE CORRECT PASSWORD. A suspended account and an
   * active one answer a WRONG password byte-identically, so the endpoint never
   * becomes an oracle for "this account is suspended".
   */
  it("looks exactly like any other account to a wrong password", async () => {
    const suspended = await seedAccount();
    await suspend(suspended.id, "30 days");
    const active = await seedAccount();

    const a = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: suspended.email, password: "helt-forkert-kode-1" },
    });
    const b = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: active.email, password: "helt-forkert-kode-1" },
    });

    expect(a.statusCode).toBe(401);
    expect(strip(a.body)).toBe(strip(b.body));
  });

  it("cannot be signed in by redeeming a password reset, and nothing is spent", async () => {
    const user = await seedAccount();
    await suspend(user.id, "30 days");
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "password_reset",
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });

    expect(res.statusCode).toBe(401);
    expect(await sessionCount(user.id)).toBe(0);
    // The whole transaction rolled back: the token is unspent and the old
    // password still stands.
    const spent = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM email_tokens
      WHERE user_id = ${user.id} AND confirmed_at IS NOT NULL`;
    expect(spent[0]!.n).toBe(0);
  });

  it("cannot be signed in by activating, and stays inactive", async () => {
    const user = await seedAccount({ active: false });
    await suspend(user.id, "30 days");
    const token = await createEmailToken({
      userId: user.id,
      email: user.email,
      scope: "signup",
    });

    const res = await call({
      method: "POST",
      url: "/api/v1/registrations/activate",
      payload: { token },
    });

    expect(res.statusCode).toBe(401);
    expect(await sessionCount(user.id)).toBe(0);
    expect((await passwordRow(user.id)).active).toBe(false);

    /**
     * MOVED HERE BY STEP 4, from the `/theta/activate/:token` test that used to
     * sit in the block above. `startSession` throws INSIDE `request.data`, so
     * the transaction — and with it `confirmEmailToken`'s single-use UPDATE —
     * rolls back. The link is therefore still spendable the day the suspension
     * lifts, which is the difference between "you were refused" and "your
     * activation link was consumed by a refusal".
     */
    const unspent = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM email_tokens
      WHERE user_id = ${user.id} AND confirmed_at IS NULL`;
    expect(unspent[0]!.n).toBe(1);
  });

  /**
   * THE TWO PREDICATES ARE THE SAME SET, INCLUDING THE CLOCK. `findSessionUser`
   * admits an account whose suspension has EXPIRED, so the mint path must too —
   * otherwise the fix trades a login loop for a permanent lockout.
   */
  it("signs in again once the suspension has expired", async () => {
    const user = await seedAccount();
    await admin`
      UPDATE users SET suspended_till = now() - interval '1 minute'
      WHERE id = ${user.id}`;

    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(201);

    const token = res.json<{ data: { token: string } }>().data.token;
    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${token}` },
    });
    // The credential the 201 handed out actually authenticates. That is the
    // whole claim a 201 on this operation makes.
    expect(me.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);
  });
});

/**
 * D11 — `can.administerSite` MEANS THE SAME THING THE /admin ROUTES ENFORCE
 *
 * `buildMe` published `user.admin || user.moderator` while every `/admin/*`
 * handler enforces `canAdministerSite` = `users.admin` (ruling O-20). A site
 * moderator was therefore told TRUE and got a 403 on every click.
 */

describe("can.administerSite", () => {
  async function meFor(userId: number): Promise<{
    administerSite: boolean;
    status: number;
  }> {
    const cookie = await signIn(userId);
    const me = await call({ method: "GET", url: "/api/v1/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const stats = await call({
      method: "GET",
      url: "/api/v1/admin/stats",
      headers: { cookie },
    });
    return {
      administerSite: me.json<{ data: { can: { administerSite: boolean } } }>().data.can
        .administerSite,
      status: stats.statusCode,
    };
  }

  it("agrees with the /admin gate for an admin, a MODERATOR and a plain user", async () => {
    const siteAdmin = await seedAccount({ admin: true });
    const moderator = await seedAccount();
    await admin`UPDATE users SET moderator = true WHERE id = ${moderator.id}`;
    const plain = await seedAccount();

    for (const [user, expected] of [
      [siteAdmin, true],
      [moderator, false],
      [plain, false],
    ] as const) {
      const seen = await meFor(user.id);
      expect(seen.administerSite, `administerSite for user ${user.id}`).toBe(expected);
      expect(seen.status, `GET /admin/stats for user ${user.id}`).toBe(
        expected ? 200 : 403,
      );
    }
  });
});

/**
 * THE TRUST BOUNDARY — WHICH ADDRESS IS `request.ip`
 *
 * D19's per-ORIGIN bucket exists to catch the one pattern a per-account
 * counter never sees: one client, three guesses each at a hundred thousand
 * accounts. It keys on `request.ip`, and with `trustProxy: true` that was the
 * LEFTMOST `X-Forwarded-For` entry — which the CLIENT writes. Caddy and the
 * Next.js `/api/v1/:path*` rewrite both preserve what arrives and append (or,
 * in Next's case, pass through), so the attacker's own value is the one that
 * survives at the far left, and a new header value is a new bucket.
 *
 * The fix is the trust boundary, not the bucket: only our own edge is trusted,
 * so `request.ip` is the address our edge OBSERVED — the rightmost entry no
 * trusted hop put there. Both halves are asserted below, because getting this
 * wrong in the other direction (logging the proxy's address for every real
 * user) is its own bug.
 */

describe("the trust boundary (D19)", () => {
  /** What the chain looks like at the backend: client value, then Caddy's. */
  const CHAIN = (spoofed: string): string => `${spoofed}, 198.51.100.9`;

  it("records the address our edge observed, not the one the client claimed", async () => {
    const user = await seedAccount();
    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
      headers: { "x-forwarded-for": CHAIN("203.0.113.7") },
    });
    expect(res.statusCode).toBe(201);

    const rows = await admin<{ ip_address: string | null }[]>`
      SELECT ip_address FROM sessions
      WHERE id = ${res.json<{ data: { sessionId: number } }>().data.sessionId}`;
    // Stored truncated to the /24 (auth/ip.ts) — still the OBSERVED address's
    // network, not the spoofed 203.0.113.x one.
    expect(rows[0]!.ip_address).toBe("198.51.100.0");
  });

  describe("with the limiter on", () => {
    beforeAll(() => {
      process.env.RATE_LIMIT_ENABLED = "1";
      resetConfig();
    });
    afterAll(() => {
      delete process.env.RATE_LIMIT_ENABLED;
      resetConfig();
    });

    /**
     * 70 attempts at 70 different accounts from ONE client, each with a
     * different client-written `X-Forwarded-For`. The per-SUBJECT bucket never
     * fires (each address is guessed once); the per-ORIGIN bucket (60/15min)
     * must.
     */
    it("a spoofed X-Forwarded-For does not buy a fresh origin bucket", async () => {
      resetAuthRateLimits();
      let refused = 0;
      for (let i = 0; i < 70; i += 1) {
        const res = await call({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { login: `ghost-${i}-${uniq("x")}@example.test`, password: "forkert-kode-123" },
          headers: { "x-forwarded-for": CHAIN(`203.0.113.${i + 1}`) },
        });
        if (res.statusCode === 429) refused += 1;
        else expect(res.statusCode).toBe(401);
      }
      expect(refused).toBeGreaterThan(0);
    });
  });
});

/**
 * The timing oracle at the corpus's own cost.
 *
 * `sign-in timing` above seeds an argon2id account, so it never exercises the
 * arm that 100% of migrated accounts are on. Measured on this host, best of
 * seven: argon2id verify 47-57 ms, PBKDF2-HMAC-SHA256 at the corpus's real
 * 600,000 iterations 82 ms. Until `holdUntilFloor` landed, the miss path ran
 * argon2id and a registered-but-never-since-signed-in address therefore sat
 * RELIABLY above an unregistered one — an existence oracle over essentially
 * the whole user table, widest on the day the surface goes live.
 *
 * ITERATIONS IS THE PRODUCTION NUMBER HERE, deliberately, unlike the legacy
 * suite above which uses 1,000 to exercise the code path cheaply. The whole
 * point of this test is the COST.
 */

describe("sign-in timing, legacy arm", () => {
  const SALT = "ba12d62c9b91a3ae37a3963a42f9b7d1";
  const PRODUCTION_ITERATIONS = 600_000;
  const SAMPLES = 5;

  async function fastestRefusal(payload: {
    login: string;
    password: string;
  }): Promise<number> {
    let best = Infinity;
    for (let i = 0; i < SAMPLES; i += 1) {
      resetAuthRateLimits();
      const started = process.hrtime.bigint();
      const res = await call({ method: "POST", url: "/api/v1/sessions", payload });
      expect(res.statusCode).toBe(401);
      best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
    }
    return best;
  }

  it("a migrated PBKDF2 account is not distinguishable from an unknown address", async () => {
    const legacy = await createUser({
      active: true,
      passwordAlgorithm: "pbkdf2_sha256",
      passwordHash: await legacyPbkdf2Hash(PASSWORD, SALT, PRODUCTION_ITERATIONS),
      legacyPasswordSalt: SALT,
      legacyPasswordIterations: PRODUCTION_ITERATIONS,
    });

    const registered = await fastestRefusal({
      login: legacy.email,
      password: "forkert-kode-123",
    });
    const unknown = await fastestRefusal({
      login: `${uniq("ghost")}@example.test`,
      password: "forkert-kode-123",
    });

    // Both arms are released at the same age, so the ratio is ~1. Without the
    // floor the unknown address comes back at roughly 0.6 of the registered
    // one, every time, in the same direction.
    expect(unknown / registered).toBeGreaterThan(0.85);
    expect(unknown / registered).toBeLessThan(1.15);
  });
});

/**
 * The origin bucket and the shared address.
 *
 * An office, a school or a mobile carrier behind one egress address is ONE
 * origin bucket. Every attempt used to spend a unit of it whether or not it
 * succeeded, so a room full of people signing in normally could exhaust the
 * allowance and refuse a colleague holding a CORRECT password. A successful
 * sign-in now refunds its own unit — failures are what accumulate.
 */

describe("the origin bucket does not punish an address for signing in", () => {
  beforeAll(() => {
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
  });
  afterAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
  });

  it("lets a correct credential through after the allowance is nearly spent", async () => {
    const user = await seedAccount();
    resetAuthRateLimits();

    // One unit short of the per-origin ceiling, all of it wasted by somebody
    // else at the same address.
    for (let i = 0; i < AUTH_LIMITS.signIn.perOriginFailure - 1; i += 1) {
      const res = await call({
        method: "POST",
        url: "/api/v1/sessions",
        payload: {
          login: `${uniq("ghost")}@example.test`,
          password: "forkert-kode-123",
        },
      });
      expect(res.statusCode).toBe(401);
    }

    // Two real sign-ins from that same address. Without the refund the second
    // one is a 429 for a person whose password is right.
    for (const attempt of [1, 2]) {
      const res = await call({
        method: "POST",
        url: "/api/v1/sessions",
        payload: { login: user.email, password: PASSWORD },
      });
      expect(res.statusCode, `sign-in #${attempt}`).toBe(201);
    }
  });
});

/**
 * The parsing of `TRUST_PROXY` itself. The value that must NOT be spellable is
 * the interesting one: `trustProxy: true` is what made `request.ip` a string
 * the caller writes, and an operator setting it back by hand — "it says trust
 * the proxy, and there is a proxy" — is exactly how it comes back.
 */
describe("TRUST_PROXY", () => {
  it("takes presets and lists, and refuses 'trust everything' and hop counts", () => {
    expect(parseTrustProxy("loopback")).toEqual(["loopback"]);
    expect(parseTrustProxy("10.0.0.0/8, 172.18.0.1")).toEqual([
      "10.0.0.0/8",
      "172.18.0.1",
    ]);
    // Fastify 5.12 fails a numeric trustProxy closed, so a hop count would
    // silently make request.ip the proxy's address. Refused at boot instead.
    expect(() => parseTrustProxy("hops:2")).toThrow(/hop count/);
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("off")).toBe(false);
    for (const everything of ["true", "1", "all", "*", "on"]) {
      expect(() => parseTrustProxy(everything), everything).toThrow(/TRUST_PROXY/);
    }
  });

  it("is what the running server is configured with", () => {
    // The default, and the correct one for this deployment: Caddy and Next.js
    // both proxy from this host, so the only hop that may speak for the client
    // is loopback.
    expect(config().trustProxy).toEqual(["loopback"]);
  });
});

/**
 * The origin bucket bounds success, not only failure.
 *
 * The refund that stops a shared address being punished for signing in also
 * removed the ceiling on signing in: a success charged one unit and got it
 * straight back, so the counter oscillated 0<->1 and one valid credential
 * bought unlimited session minting — and unlimited argon2id, which is
 * deliberately expensive — from one address. MEASURED before the second
 * counter existed: 180 consecutive correct sign-ins, 180 x 201, 180 rows in
 * `sessions`, against a per-origin allowance of 60.
 *
 * Two counters now: `perOriginFailure` is refunded, `perOriginTotal` is not.
 * Both tests below have to hold at once — this one, and "does not punish an
 * address for signing in" above.
 */

describe("the origin bucket bounds SUCCESSFUL sign-ins too", () => {
  beforeAll(() => {
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
  });
  afterAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
  });

  it("stops minting sessions from one address at the total ceiling", async () => {
    const user = await seedAccount();
    resetAuthRateLimits();

    const ceiling = AUTH_LIMITS.signIn.perOriginTotal;
    let minted = 0;
    let refused: Awaited<ReturnType<typeof call>> | null = null;

    for (let i = 0; i < ceiling + 5; i += 1) {
      const res = await call({
        method: "POST",
        url: "/api/v1/sessions",
        payload: { login: user.email, password: PASSWORD },
      });
      if (res.statusCode === 429) {
        refused = res;
        break;
      }
      expect(res.statusCode, `sign-in #${i + 1}`).toBe(201);
      minted += 1;
    }

    expect(minted).toBe(ceiling);
    expect(refused).not.toBeNull();
    expect(refused!.json<{ error: { code: string } }>().error.code).toBe("rateLimited");

    // The ceiling is on the WRITE as well as on the answer: one address cannot
    // fill `sessions` with rows that live SESSION_TTL_DAYS = 365.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM sessions WHERE user_id = ${user.id}`;
    expect(rows[0]!.n).toBe(ceiling);
  });
});

/**
 * A claimed address buys buckets, not budget.
 *
 * The residual the trust boundary cannot close, and what bounds it instead.
 *
 * Through Caddy the chain that arrives here has one or two entries; straight
 * to Next.js it has zero or one. A single-entry `X-Forwarded-For` from one
 * socket is therefore BYTE-IDENTICAL whether our own edge wrote it or an
 * attacker did, and no `TRUST_PROXY` value can separate them — MEASURED
 * against the fixed server: 70 sign-ins carrying a single-entry header from
 * one socket, 0 x 429, one fresh per-origin bucket per request. The closing
 * move is deployment (bind Next to loopback, or firewall it), and it is with
 * the humans.
 *
 * What the CODE can do is make the rotation worthless: every address that came
 * out of a header rather than off the socket is charged against ONE SHARED
 * ceiling as well as its own. The per-address bucket is kept as well, because
 * a single shared bucket would hold every honest visitor too and the first
 * flood would refuse everybody's password.
 *
 * The last four cases share one failure and differ only in where they aim it.
 * `chargeAuthAttempt` used to charge the caller's own two counters BEFORE
 * consulting the roof, so an attempt the roof was about to refuse had already
 * inserted two fresh keys; the capacity sweep then dropped the oldest quarter
 * in insertion order — where the roof, created on the window's first claimed
 * request, always sat. Filling the store handed the roof back.
 */

describe("a claimed address does not buy budget", () => {
  beforeAll(() => {
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
  });
  afterAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
  });

  /** What `chargeAuthAttempt` reads: the resolved address, the peer, the viewer. */
  const from = (ip: string, peer = "127.0.0.1") =>
    ({
      ip,
      socket: { remoteAddress: peer },
      viewer: { id: null },
    }) as unknown as Parameters<typeof chargeAuthAttempt>[0];

  it("tells an address off the socket from one out of a header", () => {
    expect(addressProvenance({ ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } })).toBe(
      "observed",
    );
    // The honest Caddy chain is a CLAIM too — that is the point. What makes it
    // true is a property of the deployment, not of the request.
    expect(addressProvenance({ ip: "198.51.100.9", socket: { remoteAddress: "127.0.0.1" } })).toBe(
      "claimed",
    );
    expect(addressProvenance({ ip: "203.0.113.7", socket: { remoteAddress: "::ffff:203.0.113.7" } })).toBe(
      "observed",
    );
    // No socket to compare against is not an observation.
    expect(addressProvenance({ ip: "203.0.113.7" })).toBe("claimed");
  });

  /**
   * A fresh address AND a fresh account on every attempt, so neither the
   * per-origin nor the per-subject bucket ever fires. Before the shared
   * ceiling existed this loop never ended.
   */
  it("runs a rotating X-Forwarded-For into the shared ceiling", () => {
    resetAuthRateLimits();
    const roof = AUTH_LIMITS.signIn.perOriginFailure * PROXIED_FANOUT;

    let charged = 0;
    let refusedAt: number | null = null;
    for (let i = 0; i < roof + 50; i += 1) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      try {
        chargeAuthAttempt(from(ip), "signIn", `ghost-${i}@example.test`);
        charged += 1;
      } catch {
        refusedAt = charged;
        break;
      }
    }

    expect(refusedAt).toBe(roof);
  });

  it("leaves an OBSERVED address out of the shared ceiling", async () => {
    const user = await seedAccount();
    resetAuthRateLimits();

    // Spend the whole shared ceiling on claimed addresses...
    const roof = AUTH_LIMITS.signIn.perOriginFailure * PROXIED_FANOUT;
    for (let i = 0; i < roof; i += 1) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      chargeAuthAttempt(from(ip), "signIn", `ghost-${i}@example.test`);
    }

    // ...and a request carrying a header nobody has used yet is refused, even
    // though its own per-address bucket is untouched. This is the wiring: the
    // route reaches the same ceiling the loop above did.
    const spoofed = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
      headers: { "x-forwarded-for": "203.0.113.201" },
    });
    expect(spoofed.statusCode).toBe(429);

    // A request whose address this process OBSERVED on its own socket is not
    // in that bucket at all and still signs in.
    const observed = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(observed.statusCode).toBe(201);
  });

  /**
   * The roof survives the store filling up.
   *
   * The test above stops at `roof + 50`, which never reaches `MAX_ENTRIES`, so
   * it proved the ceiling exists and not that it HOLDS. This drives the same
   * attack far enough to fill the store several times over.
   */
  it("keeps the shared ceiling a ceiling past the store's capacity", () => {
    resetAuthRateLimits();
    const roof = AUTH_LIMITS.signIn.perOriginFailure * PROXIED_FANOUT;

    let charged = 0;
    for (let i = 0; i < 60_000; i += 1) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      try {
        chargeAuthAttempt(from(ip), "signIn", `ghost-${i}@example.test`);
        charged += 1;
      } catch {
        /* refused, as it should be */
      }
    }

    expect(charged).toBe(roof);
  });

  /**
   * And so does the per-account ceiling (D19): the victim's subject counter is
   * created once, so it sits in the oldest quarter for the whole window.
   */
  it("keeps the per-subject ceiling a ceiling past the store's capacity", () => {
    resetAuthRateLimits();

    let guesses = 0;
    for (let i = 0; i < 60_000; i += 1) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      try {
        chargeAuthAttempt(from(ip), "signIn", "victim@theta.dk");
        guesses += 1;
      } catch {
        /* refused */
      }
    }

    expect(guesses).toBe(AUTH_LIMITS.signIn.perSubject);
  });

  /**
   * A refused attempt costs nothing — the ordering, asserted as a number.
   *
   * The property that replaces the old charge-then-check is exact and
   * countable: keys can only be created by an attempt that was ALLOWED, three
   * per allowed sign-in attempt (origin total, origin failure, subject), and
   * the roof's own two live in the store with no capacity policy. 60,000
   * requests, 1,500 of them allowed, therefore leaves 4,500 entries and not
   * one more.
   */
  it("creates no counter for an attempt it refuses", () => {
    resetAuthRateLimits();
    const roof = AUTH_LIMITS.signIn.perOriginFailure * PROXIED_FANOUT;

    let allowed = 0;
    for (let i = 0; i < 60_000; i += 1) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      try {
        chargeAuthAttempt(from(ip), "signIn", `ghost-${i}@example.test`);
        allowed += 1;
      } catch {
        /* refused, and must leave nothing behind */
      }
    }

    expect(allowed).toBe(roof);
    const sizes = authRateLimitStoreSizes();
    // Three caller-chosen keys per ALLOWED attempt, and none for the other
    // 58,500 requests.
    expect(sizes.elastic).toBe(roof * 3);
    // The two roofs for this bucket, and nothing else: `xo:` overflow counters
    // are only created when the elastic store saturates, which this cannot do.
    expect(sizes.fixed).toBe(2);
  });

  /**
   * The same property, with the store actually full.
   *
   * The two tests above no longer reach the capacity path, because the fix
   * that keeps the roof also stopped refused attempts from creating keys — so
   * they prove the ceiling and not the store. This one fills the elastic store
   * past `MAX_ELASTIC_ENTRIES` with counters an attacker legitimately owns
   * (OBSERVED addresses, which carry no roof), and then asks the roof again.
   *
   * What must hold: the roof is in the fixed store, so no amount of caller-
   * chosen keys can delete it; the elastic store never grows past its cap; and
   * a caller who cannot be given a counter of their own is refused, not waved
   * through.
   */
  it("keeps the roof, and its bound, with the elastic store saturated", () => {
    resetAuthRateLimits();
    const roof = AUTH_LIMITS.signIn.perOriginFailure * PROXIED_FANOUT;

    // Spend the whole shared ceiling on claimed addresses.
    for (let i = 0; i < roof; i += 1) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      chargeAuthAttempt(from(ip), "signIn", `ghost-${i}@example.test`);
    }
    expect(() => chargeAuthAttempt(from("203.0.113.201"), "signIn", "x@example.test")).toThrow();

    // Now flood the caller-chosen key space. Two keys an attempt, no roof to
    // stop it, no subject: the previous shape of this file swept the oldest
    // quarter here and handed the roof back.
    for (let i = 0; i < MAX_ELASTIC_ENTRIES; i += 1) {
      const ip = `172.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      try {
        chargeAuthAttempt(from(ip, ip), "signIn", null);
      } catch {
        /* the overflow counter refusing, which is the point */
      }
    }

    const sizes = authRateLimitStoreSizes();
    expect(sizes.elastic).toBeGreaterThanOrEqual(MAX_ELASTIC_ENTRIES);
    // Bounded memory, and the fixed store is bounded by the code alone:
    // five counters per bucket, whatever any caller sends.
    expect(sizes.elastic).toBeLessThanOrEqual(MAX_ELASTIC_ENTRIES + 2);
    expect(sizes.fixed).toBeLessThanOrEqual(5 * Object.keys(AUTH_LIMITS).length);

    // The roof survived the flood.
    expect(() => chargeAuthAttempt(from("203.0.113.202"), "signIn", "y@example.test")).toThrow();
  });
});

/**
 * THE JWKS CACHE IS BOUNDED BY THIS FILE, NOT BY ITS CALLERS
 * `fetchJwks` keys a module-level Map on a domain. Both call sites pass
 * `mitidConfig().domain`, which is an environment variable, so the real
 * cardinality is one — but "one, because every caller passes a constant" is a
 * property of the callers and the next caller is the one that breaks it.
 */
describe("the JWKS cache", () => {
  it("caps its key space and still verifies past the cap", async () => {
    clearJwksCache();
    const keys = { keys: [{ kty: "RSA", n: "x", e: "AQAB" }] };
    let fetches = 0;
    const stub = (async () => {
      fetches += 1;
      return {
        ok: true,
        json: async () => keys,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    // Far more distinct domains than the cap.
    for (let i = 0; i < 200; i += 1) {
      expect(await fetchJwks(`d${i}.example.test`, stub)).toEqual(keys);
    }
    expect(fetches).toBe(200);

    // A domain fetched past the cap is still served — it just was not cached,
    // so it costs a round trip. Overflow must never mean "cannot verify".
    const before = fetches;
    expect(await fetchJwks("d199.example.test", stub)).toEqual(keys);
    expect(fetches).toBe(before + 1);

    // And the one that got in first is still cached: no round trip.
    expect(await fetchJwks("d0.example.test", stub)).toEqual(keys);
    expect(fetches).toBe(before + 1);

    clearJwksCache();
  });
});

/**
 * OSO-1616 #17 — password work is bounded (src/auth/password-work.ts), and a
 * full queue is refused at the door.
 */
describe("password work has no room", () => {
  /** Take every slot and every place in the queue with work that only ends when told to. */
  function fill(): () => Promise<void> {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const jobs = Array.from({ length: passwordWork.concurrency + passwordWork.queue }, () =>
      passwordWork.run(() => held),
    );
    return async () => {
      release();
      await Promise.all(jobs);
    };
  }

  it("refuses a sign-in BEFORE the account is looked up, the same for a known and an unknown address", async () => {
    const user = await seedAccount();
    const lookup = vi.spyOn(usersRepo, "findLoginCandidate");
    const empty = fill();
    try {
      const signInAs = (login: string) =>
        call({ method: "POST", url: "/api/v1/sessions", payload: { login, password: PASSWORD } });
      const known = await signInAs(user.email);
      const unknown = await signInAs(`${uniq("ghost")}@example.test`);

      expect(known.statusCode).toBe(429);
      expect(Number(known.headers["retry-after"])).toBeGreaterThan(0);
      expect(unknown.statusCode).toBe(429);
      expect(unknown.headers["retry-after"]).toBe(known.headers["retry-after"]);
      expect(strip(unknown.body)).toBe(strip(known.body));
      expect(known.cookies.some((c) => c.name === "_t")).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      await empty();
      lookup.mockRestore();
    }
    // Room again: the same sign-in goes through.
    const res = await call({
      method: "POST",
      url: "/api/v1/sessions",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(201);
  });

  it("refuses every other route that hashes or verifies, and changes nothing", async () => {
    const user = await seedAccount();
    const session = await seedSession(user.id);
    const reset = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
    const fresh = await createUser({ active: false, name: "Uden Kode" });
    const signup = await createEmailToken({ userId: fresh.id, email: fresh.email, scope: "signup" });
    const before = await passwordRow(user.id);

    const empty = fill();
    try {
      const refused = [
        await call({ method: "POST", url: "/api/v1/password-resets/redeem", payload: { token: reset, password: NEW_PASSWORD } }),
        await call({
          method: "POST",
          url: "/api/v1/me/password",
          headers: { cookie: session.cookie },
          payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        }),
        await call({
          method: "POST",
          url: "/api/v1/registrations",
          payload: { firstName: "Nyt", lastName: "Menneske", email: `${uniq("ny")}@example.test`, password: PASSWORD },
        }),
        await call({ method: "POST", url: "/api/v1/registrations/activate", payload: { token: signup, password: NEW_PASSWORD } }),
      ];
      expect(refused.map((res) => res.statusCode)).toEqual([429, 429, 429, 429]);
      for (const res of refused) expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    } finally {
      await empty();
    }
    expect(await passwordRow(user.id)).toEqual(before);
    expect((await passwordRow(fresh.id)).active).toBe(false);
    // Nothing was spent by a refusal: the reset link still works.
    const res = await call({ method: "POST", url: "/api/v1/password-resets/redeem", payload: { token: reset, password: NEW_PASSWORD } });
    expect(res.statusCode, res.body).toBe(200);
  });
});

/**
 * OSO-1616 #17, review round 1. The door RESERVES a place for the request, and
 * the place has to come back however the request ends: a leak here is a
 * limiter that slowly closes for good.
 */
describe("a request's place in the password work limiter", () => {
  const empty = () => vi.waitFor(() => expect(passwordWork.occupied).toBe(0));
  const signInAs = (login: string, password: string) =>
    call({ method: "POST", url: "/api/v1/sessions", payload: { login, password } });

  it("is given back after a sign-in, a wrong password, an unknown address and a refusal before any work", async () => {
    const user = await seedAccount();
    await empty();

    expect((await signInAs(user.email, PASSWORD)).statusCode).toBe(201);
    await empty();
    expect((await signInAs(user.email, "forkert-adgangskode")).statusCode).toBe(401);
    await empty();
    expect((await signInAs(`${uniq("ghost")}@example.test`, PASSWORD)).statusCode).toBe(401);
    await empty();

    // Admitted, then refused by the rate limiter before anything ran.
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
    try {
      let limited = 0;
      for (let i = 0; i < 14 && limited === 0; i++) {
        if ((await signInAs(user.email, "forkert-adgangskode")).statusCode === 429) limited++;
      }
      expect(limited).toBe(1);
    } finally {
      delete process.env.RATE_LIMIT_ENABLED;
      resetConfig();
      resetAuthRateLimits();
    }
    await empty();

    // Admitted, hashed, then refused by the route (no invitation).
    const signup = await call({
      method: "POST",
      url: "/api/v1/registrations",
      payload: { firstName: "Nyt", lastName: "Menneske", email: `${uniq("ny")}@example.test`, password: PASSWORD },
    });
    expect(signup.statusCode).toBe(403);
    await empty();

    // Two pieces of work on one place: the old password's check, the new one's hash.
    const owner = await seedAccount();
    const session = await seedSession(owner.id);
    const changed = await call({
      method: "POST",
      url: "/api/v1/me/password",
      headers: { cookie: session.cookie },
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(changed.statusCode, changed.body).toBe(204);
    await empty();
  });

  it("a legacy account's upgrade to argon2id runs on the sign-in's own place, with no other room", async () => {
    const SALT = "ba12d62c9b91a3ae37a3963a42f9b7d1";
    const user = await createUser({
      active: true,
      passwordAlgorithm: "pbkdf2_sha256",
      passwordHash: await legacyPbkdf2Hash(PASSWORD, SALT, 1_000),
      legacyPasswordSalt: SALT,
      legacyPasswordIterations: 1_000,
    });
    await empty();
    // Every place but one is reserved by requests that are doing something
    // else: no slot is busy, and there is room for exactly this sign-in.
    const others = Array.from({ length: passwordWork.concurrency + passwordWork.queue - 1 }, () => passwordWork.admit());
    try {
      const res = await signInAs(user.email, PASSWORD);
      expect(res.statusCode, res.body).toBe(201);
    } finally {
      for (const ticket of others) ticket.release();
    }
    // Verified AND upgraded: two pieces of work, one place.
    expect((await passwordRow(user.id)).password_algorithm).toBe("argon2id");
    await empty();
  });

  it("activation that needs no hash is not refused when there is no room", async () => {
    const withPassword = await seedAccount({ active: false });
    const token = await createEmailToken({ userId: withPassword.id, email: withPassword.email, scope: "signup" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const jobs = Array.from({ length: passwordWork.concurrency + passwordWork.queue }, () =>
      passwordWork.run(() => held),
    );
    try {
      const res = await call({
        method: "POST",
        url: "/api/v1/registrations/activate",
        payload: { token, password: NEW_PASSWORD },
      });
      expect(res.statusCode, res.body).toBe(200);
    } finally {
      release();
      await Promise.all(jobs);
    }
  });
});

/**
 * OSO-1616 #17 — activation hashes with no transaction open, and looks the
 * token up again when it writes.
 */
describe("activation that sets a first password", () => {
  it("hashes outside the write, and commits nothing when the token is spent in between", async () => {
    const user = await createUser({ active: false, name: "Uden Kode" });
    const token = await createEmailToken({ userId: user.id, email: user.email, scope: "signup" });

    // While the route is hashing: spend the token from another connection.
    // NOWAIT, so a transaction still holding the row is an error here, not a hang.
    let spendError: unknown = null;
    const realHash = passwords.hashPassword;
    const hashing = vi.spyOn(passwords, "hashPassword").mockImplementation(async (plaintext) => {
      try {
        await admin.begin(async (sql) => {
          await sql`SELECT 1 FROM email_tokens WHERE token_hash = ${hashToken(token)} FOR UPDATE NOWAIT`;
          await sql`UPDATE email_tokens SET confirmed_at = now() WHERE token_hash = ${hashToken(token)}`;
        });
      } catch (error) {
        spendError = error;
      }
      return realHash(plaintext);
    });
    try {
      const res = await call({
        method: "POST",
        url: "/api/v1/registrations/activate",
        payload: { token, password: NEW_PASSWORD },
      });
      expect(spendError).toBeNull();
      expect(hashing).toHaveBeenCalledTimes(1);
      expect(res.statusCode, res.body).toBe(410);
      expect(res.cookies.some((c) => c.name === "_t")).toBe(false);
    } finally {
      hashing.mockRestore();
    }
    const row = await passwordRow(user.id);
    expect(row.active).toBe(false);
    expect(row.password_hash).toBeNull();
  });

  it("hashes nothing for an account that already has a password, or for a token that cannot be spent", async () => {
    const withPassword = await seedAccount({ active: false });
    const live = await createEmailToken({ userId: withPassword.id, email: withPassword.email, scope: "signup" });
    const stored = (await passwordRow(withPassword.id)).password_hash;
    const hashing = vi.spyOn(passwords, "hashPassword");
    try {
      const unknown = await call({
        method: "POST",
        url: "/api/v1/registrations/activate",
        payload: { token: "a".repeat(64), password: NEW_PASSWORD },
      });
      expect(unknown.statusCode).toBe(410);
      const ok = await call({
        method: "POST",
        url: "/api/v1/registrations/activate",
        payload: { token: live, password: NEW_PASSWORD },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(hashing).not.toHaveBeenCalled();
    } finally {
      hashing.mockRestore();
    }
    // The password it had is the one it has.
    expect((await passwordRow(withPassword.id)).password_hash).toBe(stored);
  });
});
