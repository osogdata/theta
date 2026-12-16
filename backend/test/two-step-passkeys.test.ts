import {
  createHash,
  createHmac,
  createSign,
  generateKeyPairSync,
  randomBytes,
  sign,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";
import type { FastifyInstance } from "fastify";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { clearSessionCache } from "../src/auth/session-cache.ts";
import { resetConfig } from "../src/config.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { relyingParty } from "../src/modules/two-step/passkeys.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * TOTRINSBEKRÆFTELSE 2/4 (OSO-2224): passkeys as a factor and as a whole
 * sign-in, the MitID reset and the admin reset.
 *
 * The passkeys are a SOFTWARE AUTHENTICATOR below: a P-256 key, `none`
 * attestation, WebAuthn's byte layouts written out by hand, so the server's
 * real verification (`@simplewebauthn/server`) runs end to end. Idura is a
 * stubbed `fetch` with a JWKS and a token endpoint that checks PKCE, as in
 * test/mitid-app-flow.test.ts.
 */

const PASSWORD = "hemmeligt-og-langt-123";
const b64u = (bytes: Uint8Array | Buffer | string): string => Buffer.from(bytes).toString("base64url");
const sha256 = (data: Buffer | string): Buffer => createHash("sha256").update(data).digest();

interface CreationOptions {
  challenge: string;
  user: { id: string };
  excludeCredentials?: { id: string }[];
}
interface RequestOptions {
  challenge: string;
  allowCredentials?: { id: string }[];
}

class SoftAuthenticator {
  readonly credentialId = randomBytes(16);
  private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  counter = 0;
  userHandle: string | null = null;

  private readonly origin: string;
  private readonly rpId = relyingParty().rpId;

  constructor(origin = relyingParty().origins[0]!) {
    this.origin = origin;
  }

  get id(): string {
    return b64u(this.credentialId);
  }

  private coseKey(): Uint8Array {
    const jwk = this.keys.publicKey.export({ format: "jwk" }) as JsonWebKey;
    return isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(Buffer.from(jwk.x!, "base64url"))],
        [-3, new Uint8Array(Buffer.from(jwk.y!, "base64url"))],
      ]),
    );
  }

  private authData(flags: number, counter: number, attested: boolean): Buffer {
    const head = Buffer.alloc(37);
    sha256(this.rpId).copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(counter, 33);
    if (!attested) return head;
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credentialId.length);
    return Buffer.concat([head, Buffer.alloc(16), len, this.credentialId, Buffer.from(this.coseKey())]);
  }

  create(options: CreationOptions) {
    this.userHandle = options.user.id;
    const clientData = JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: this.origin });
    const attestation = isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", new Uint8Array(this.authData(0x45, 0, true))],
      ]) as never,
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestation), transports: ["internal"] },
      clientExtensionResults: {},
    };
  }

  get(
    options: RequestOptions,
    opts: { uv?: boolean; counter?: number; origin?: string; userHandle?: string | null } = {},
  ) {
    const counter = opts.counter ?? (this.counter += 1);
    const clientData = JSON.stringify({
      type: "webauthn.get",
      challenge: options.challenge,
      origin: opts.origin ?? this.origin,
    });
    const authData = this.authData(opts.uv === false ? 0x01 : 0x05, counter, false);
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.keys.privateKey as KeyObject);
    const userHandle = opts.userHandle === undefined ? this.userHandle : opts.userHandle;
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      response: {
        clientDataJSON: b64u(clientData),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
        ...(userHandle ? { userHandle } : {}),
      },
      clientExtensionResults: {},
    };
  }
}

/* Idura, stubbed */

const DOMAIN = "theta-2fa-test.criipto.id";
const CLIENT_ID = "urn:theta:2fa-test";
const CPR_SECRET = "test-cpr-hmac-secret-2fa";
const KID = "2fa-key-1";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(rsa.publicKey.export({ format: "jwk" }) as JsonWebKey), kid: KID, use: "sig", alg: "RS256" }],
};
const cprHashOf = (sub: string) => createHmac("sha256", CPR_SECRET).update(sub).digest("hex");

function idToken(claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: KID }));
  const body = b64u(JSON.stringify({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", exp: now + 300, iat: now, ...claims }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(rsa.privateKey).toString("base64url")}`;
}

/** Codes the stubbed broker "issued": the PKCE challenge and nonce of the authorize URL, and whose MitID. */
const issued = new Map<string, { challenge: string; nonce: string; sub: string }>();

let app: FastifyInstance;
let outbox: MailOutbox;
let realFetch: typeof fetch;

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;

function call(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  opts: { cookie?: string; bearer?: string; payload?: unknown; client?: string; origin?: string; from?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = { "x-theta-client": opts.client ?? "theta-test/1.0" };
  // The address our edge saw (a claimed one: header-derived, as in production).
  if (opts.from) headers["x-forwarded-for"] = opts.from;
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.origin) {
    headers.origin = opts.origin;
    headers.host = new URL(opts.origin).host;
  }
  if (method !== "GET") headers["idempotency-key"] = randomBytes(16).toString("hex");
  if (opts.payload !== undefined) headers["content-type"] = "application/json";
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(opts.payload === undefined ? {} : { payload: opts.payload as object }),
  });
}

const errorOf = (res: Res) =>
  res.json<{ error?: { code?: string; message?: string; fields?: { path: string }[] } }>().error;
const cookieOf = (res: Res) => `_t=${res.cookies.find((c) => c.name === "_t")!.value}`;

async function account(opts: { admin?: boolean; sub?: string } = {}): Promise<SeededUser & { cookie: string }> {
  const user = await createUser({
    name: "Nøgle Bruger",
    admin: opts.admin ?? false,
    passwordAlgorithm: "argon2id",
    passwordHash: await hashPassword(PASSWORD),
    active: true,
  });
  if (opts.sub) {
    await admin`
      INSERT INTO user_profiles (user_id, mitid_cpr_hash, verified_at) VALUES (${user.id}, ${cprHashOf(opts.sub)}, now())
      ON CONFLICT (user_id) DO UPDATE SET mitid_cpr_hash = EXCLUDED.mitid_cpr_hash, verified_at = now()`;
  }
  return { ...user, cookie: await signIn(user.id) };
}

/** The limiter is off in the suite; read per call by `chargeAuthAttempt`. */
async function withRateLimits(fn: () => Promise<void>): Promise<void> {
  process.env.RATE_LIMIT_ENABLED = "1";
  resetConfig();
  resetAuthRateLimits();
  try {
    await fn();
  } finally {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
    resetAuthRateLimits();
  }
}

/** Calls until the first refusal: how many were answered, and the refusal's status. */
async function untilRefused(ask: () => Promise<Res>, most: number): Promise<{ answered: number; status: number }> {
  for (let i = 0; i < most; i += 1) {
    const res = await ask();
    if (res.statusCode !== 200) return { answered: i, status: res.statusCode };
  }
  return { answered: most, status: 200 };
}

/** Creation options; the proof is the password, which only a FIRST factor asks for. */
const askCreate = (cookie: string, payload: unknown = { currentPassword: PASSWORD }) =>
  call("POST", "/me/two-step/passkeys/options", { cookie, payload });

/** A passkey as the first factor, through the routes, and two-step turned on with it. */
async function addPasskey(user: { cookie: string }, key = new SoftAuthenticator()) {
  const options = await askCreate(user.cookie);
  expect(options.statusCode, options.body).toBe(200);
  const res = await call("POST", "/me/two-step/passkeys", {
    cookie: user.cookie,
    payload: { credential: key.create(options.json().data), name: "Testnøgle" },
  });
  if (res.statusCode === 201) await activate(user.cookie);
  return { key, res };
}

async function activate(cookie: string): Promise<void> {
  const on = await call("POST", "/me/two-step/activate", { cookie });
  expect(on.statusCode, on.body).toBe(200);
}

/** The account's sessions signed in 20 minutes ago: turning two-step on asks the account's proof. */
async function signedInLongAgo(userId: number): Promise<void> {
  await admin`UPDATE sessions SET created_at = now() - interval '20 minutes' WHERE user_id = ${userId}`;
  clearSessionCache();
}

async function pendingCookie(user: SeededUser): Promise<string> {
  const res = await call("POST", "/sessions", { payload: { login: user.email, password: PASSWORD } });
  expect(res.json().data.twoStepRequired).toBe(true);
  return cookieOf(res);
}

const events = async (userId: number) =>
  (await admin<{ kind: string; actor_id: string | null }[]>`
    SELECT kind, actor_id FROM security_events WHERE user_id = ${userId} ORDER BY id`).map((e) => ({
    kind: e.kind,
    actorId: e.actor_id === null ? null : Number(e.actor_id),
  }));

const liveSessions = async (userId: number) =>
  Number(
    (await admin<{ n: string }[]>`SELECT count(*) AS n FROM sessions WHERE user_id = ${userId} AND revoked_at IS NULL`)[0]!.n,
  );

beforeAll(async () => {
  process.env.THETA_PASSKEYS = "1";
  process.env.THETA_TWO_STEP_FROM = "2020-01-01";
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = CPR_SECRET;
  resetConfig();
  resetAuthEnv();
  clearJwksCache();
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === `https://${DOMAIN}/.well-known/jwks.json`) return Response.json(JWKS);
    if (url === `https://${DOMAIN}/oauth2/token`) {
      const form = new URLSearchParams(String(init?.body));
      const grant = issued.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      if (!grant || createHash("sha256").update(verifier).digest("base64url") !== grant.challenge) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({ id_token: idToken({ sub: grant.sub, nonce: grant.nonce }) });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const name of ["THETA_PASSKEYS", "THETA_TWO_STEP_FROM", "IDURA_DOMAIN", "IDURA_CLIENT_ID", "IDURA_CPR_HMAC_SECRET"]) {
    delete process.env[name];
  }
  resetConfig();
  resetAuthEnv();
  restoreMailOutbox();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  outbox.clear();
  resetAuthRateLimits();
  clearSessionCache();
});

describe("a passkey as a factor", () => {
  it("turns two-step on with a verified passkey: ten codes, the mail, the log, the other sessions pending", async () => {
    const user = await account();
    const other = await signIn(user.id);
    const { key, res } = await addPasskey(user);
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json().data;
    expect(data.factor).toMatchObject({ kind: "passkey", name: "Testnøgle" });
    expect(data.recoveryCodes).toHaveLength(10);
    // The user handle is the account id; the key is discoverable with user verification.
    expect(Buffer.from(key.userHandle!, "base64url").toString()).toBe(String(user.id));
    const [row] = await admin<{ credential_id: Buffer; sign_count: string; transports: string[] }[]>`
      SELECT credential_id, sign_count, transports FROM two_step_factors WHERE user_id = ${user.id}`;
    expect(Buffer.compare(row!.credential_id, key.credentialId)).toBe(0);
    expect(row!.transports).toEqual(["internal"]);
    expect(await events(user.id)).toEqual([{ kind: "two_step_enabled", actorId: user.id }]);
    expect(outbox.ofKind("two_step_changed").map((m) => m.to)).toEqual([user.email]);
    expect((await call("GET", "/me", { cookie: user.cookie })).statusCode).toBe(200);
    expect(errorOf(await call("GET", "/me", { cookie: other }))?.code).toBe("twoStepRequired");
  });

  it("signs nobody in and passes no step while it waits, and does from its activation", async () => {
    const user = await account();
    const key = new SoftAuthenticator();
    const options = await askCreate(user.cookie, {});
    expect(options.statusCode, options.body).toBe(200);
    const res = await call("POST", "/me/two-step/passkeys", {
      cookie: user.cookie,
      payload: { credential: key.create(options.json().data) },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().data.recoveryCodes).toHaveLength(10);
    expect(await events(user.id)).toEqual([]);
    const signInWith = async () =>
      call("POST", "/sessions/passkey", {
        payload: { credential: key.get((await call("POST", "/sessions/passkey/options", {})).json().data) },
      });
    expect((await signInWith()).statusCode).toBe(401);
    expect((await call("POST", "/two-step/passkey-options", { cookie: user.cookie })).statusCode).toBe(409);

    await activate(user.cookie);
    expect(await events(user.id)).toEqual(["two_step_enabled"].map((kind) => ({ kind, actorId: user.id })));
    expect((await signInWith()).statusCode).toBe(201);
  });

  it("asks for the creation options as WebAuthn wants them", async () => {
    const user = await account();
    const options = (await askCreate(user.cookie)).json().data;
    expect(options.rp).toEqual({ id: relyingParty().rpId, name: "Theta" });
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect(options.user.name).toBe(user.email);
  });

  it("refuses a credential for another origin, a spent challenge, an expired one and another session's", async () => {
    const user = await account();
    const options = (await askCreate(user.cookie)).json().data;
    const foreign = new SoftAuthenticator("https://evil.example.org").create(options);
    const res = await call("POST", "/me/two-step/passkeys", {
      cookie: user.cookie,
      payload: { credential: foreign },
    });
    expect(res.statusCode).toBe(422);
    expect(errorOf(res)?.fields?.[0]?.path).toBe("credential");
    // That try spent the challenge: the right credential for it is refused too.
    const spent = await call("POST", "/me/two-step/passkeys", {
      cookie: user.cookie,
      payload: { credential: new SoftAuthenticator().create(options) },
    });
    expect(spent.statusCode).toBe(422);

    const late = (await askCreate(user.cookie)).json().data;
    await admin`UPDATE two_step_challenges SET expires_at = now() - interval '1 second' WHERE challenge = ${late.challenge}`;
    const expired = await call("POST", "/me/two-step/passkeys", {
      cookie: user.cookie,
      payload: { credential: new SoftAuthenticator().create(late) },
    });
    expect(expired.statusCode).toBe(422);

    const elsewhere = (await askCreate(user.cookie)).json().data;
    const otherSession = await signIn(user.id);
    const moved = await call("POST", "/me/two-step/passkeys", {
      cookie: otherSession,
      payload: { credential: new SoftAuthenticator().create(elsewhere) },
    });
    expect(moved.statusCode).toBe(422);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(0);
  });

  it("asks the account's proof BEFORE the device makes the first passkey, and a step-up for the next", async () => {
    const user = await account();
    await signedInLongAgo(user.id);
    const challenges = async () =>
      (await admin<{ purpose: string }[]>`SELECT purpose FROM two_step_challenges WHERE user_id = ${user.id}`).map(
        (r) => r.purpose,
      );
    // No proof, or a wrong one: no options, so the device never makes a passkey.
    expect(errorOf(await askCreate(user.cookie, {}))?.fields?.[0]?.path).toBe(
      "currentPassword",
    );
    const wrong = await askCreate(user.cookie, { currentPassword: "forkert-forkert-forkert" });
    expect(errorOf(wrong)?.fields?.[0]?.path).toBe("currentPassword");
    expect(await challenges()).toEqual([]);

    expect((await addPasskey(user)).res.statusCode).toBe(201);
    // While two-step is on, the options need no proof (a fresh session) and the next passkey adds no codes.
    const next = await askCreate(user.cookie, {});
    expect(next.statusCode, next.body).toBe(200);
    expect(await challenges()).toEqual(["register"]);
    const second = await call("POST", "/me/two-step/passkeys", {
      cookie: user.cookie,
      payload: { credential: new SoftAuthenticator().create(next.json().data) },
    });
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json().data.recoveryCodes).toBeNull();

    await admin`UPDATE sessions SET two_step_at = now() - interval '20 minutes' WHERE user_id = ${user.id}`;
    clearSessionCache();
    expect(errorOf(await call("POST", "/me/two-step/passkeys/options", { cookie: user.cookie, payload: {} }))?.code).toBe(
      "twoStepStepUpRequired",
    );
  });

  it("turns two-step on only with a challenge whose options took the proof", async () => {
    const user = await account();
    expect((await addPasskey(user)).res.statusCode).toBe(201);
    // Asked while two-step was on: a step-up challenge, not a proven one.
    const next = (await askCreate(user.cookie, {})).json().data;
    expect((await call("DELETE", "/me/two-step", { cookie: user.cookie })).statusCode).toBe(204);
    const res = await call("POST", "/me/two-step/passkeys", {
      cookie: user.cookie,
      payload: { credential: new SoftAuthenticator().create(next) },
    });
    expect(res.statusCode).toBe(422);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(0);
  });

  it("takes a mailed code as the proof of an account with no password, and spends it", async () => {
    const user = await createUser({ name: "Uden Kode", active: true });
    const cookie = await signIn(user.id);
    await signedInLongAgo(user.id);
    expect((await call("POST", "/me/account-code", { cookie })).statusCode).toBeLessThan(300);
    const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1]!;
    const wrong = ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");
    expect(errorOf(await askCreate(cookie, { emailCode: wrong }))?.fields?.[0]?.path).toBe("emailCode");

    const options = await askCreate(cookie, { emailCode: code });
    expect(options.statusCode, options.body).toBe(200);
    const res = await call("POST", "/me/two-step/passkeys", {
      cookie,
      payload: { credential: new SoftAuthenticator().create(options.json().data) },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().data.recoveryCodes).toHaveLength(10);
    // Spent: the same code proves nothing again, once the proof's 15 minutes are over.
    await admin`DELETE FROM two_step_factors WHERE user_id = ${user.id}`;
    await admin`UPDATE sessions SET setup_proven_at = now() - interval '16 minutes' WHERE user_id = ${user.id}`;
    clearSessionCache();
    expect(errorOf(await askCreate(cookie, { emailCode: code }))?.fields?.[0]?.path).toBe("emailCode");
  });

  it("takes a passkey made by the app on Android only when its signing key is listed", async () => {
    const ANDROID = `android:apk-key-hash:${b64u(randomBytes(32))}`;
    const register = async (user: { cookie: string }) =>
      call("POST", "/me/two-step/passkeys", {
        cookie: user.cookie,
        payload: { credential: new SoftAuthenticator(ANDROID).create((await askCreate(user.cookie)).json().data) },
      });
    const refused = await account();
    expect(errorOf(await register(refused))?.fields?.[0]?.path).toBe("credential");

    process.env.THETA_PASSKEY_ANDROID_ORIGINS = ANDROID;
    resetConfig();
    try {
      const user = await account();
      const res = await register(user);
      expect(res.statusCode, res.body).toBe(201);
      // ...and signs in with it from the app.
      const key = new SoftAuthenticator(ANDROID);
      const other = await account();
      await addPasskey(other, key);
      const options = (await call("POST", "/sessions/passkey/options", {})).json().data;
      expect((await call("POST", "/sessions/passkey", { payload: { credential: key.get(options) } })).statusCode).toBe(201);
    } finally {
      delete process.env.THETA_PASSKEY_ANDROID_ORIGINS;
      resetConfig();
    }
    const unlisted = await account();
    // Registered from the website's origin, asserted from the unlisted app: refused.
    const options = (await askCreate(unlisted.cookie)).json().data;
    const web = new SoftAuthenticator();
    await call("POST", "/me/two-step/passkeys", { cookie: unlisted.cookie, payload: { credential: web.create(options) } });
    await activate(unlisted.cookie);
    const signIn = (await call("POST", "/sessions/passkey/options", {})).json().data;
    const fromApp = await call("POST", "/sessions/passkey", {
      payload: { credential: web.get(signIn, { origin: ANDROID }) },
    });
    expect(fromApp.statusCode).toBe(401);
  });
});

describe("a passkey as the second step", () => {
  it("passes a pending session, counts, and refuses a replay, a stale counter and no user verification", async () => {
    const user = await account();
    const { key } = await addPasskey(user);
    const pending = await pendingCookie(user);

    const ask = async () => {
      const res = await call("POST", "/two-step/passkey-options", { cookie: pending });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().data;
    };
    const verify = (credential: unknown) =>
      call("POST", "/two-step/verify", { cookie: pending, payload: { method: "passkey", credential } });

    const noUv = await verify(key.get(await ask(), { uv: false }));
    expect(errorOf(noUv)?.fields?.[0]?.path).toBe("credential");

    const options = await ask();
    expect(options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([key.id]);
    const assertion = key.get(options, { counter: 5 });
    const passed = await verify(assertion);
    expect(passed.statusCode, passed.body).toBe(200);
    expect(passed.json().data).toMatchObject({ pending: false, enabled: true });
    expect((await call("GET", "/me", { cookie: pending })).statusCode).toBe(200);
    const [row] = await admin<{ sign_count: string; last_used_at: Date | null }[]>`
      SELECT sign_count, last_used_at FROM two_step_factors WHERE user_id = ${user.id}`;
    expect(Number(row!.sign_count)).toBe(5);
    expect(row!.last_used_at).not.toBeNull();

    // The same assertion again: its challenge is spent.
    expect((await verify(assertion)).statusCode).toBe(422);
    // A counter that went back (a cloned key) is refused, as a step-up too.
    expect((await verify(key.get(await ask(), { counter: 3 }))).statusCode).toBe(422);
    expect((await verify(key.get(await ask(), { counter: 6 }))).statusCode).toBe(200);
    // Not counted against the code cap.
    expect(await admin`SELECT 1 FROM two_step_failures WHERE user_id = ${user.id} AND failures > 0`).toHaveLength(0);
  });

  it("limits how many passkey challenges one account asks for", async () => {
    const user = await account();
    await addPasskey(user);
    const pending = await pendingCookie(user);
    // A second passkey is asked for on a full session, with no proof to charge (`{}`).
    const other = await account();
    await addPasskey(other);
    await withRateLimits(async () => {
      const verifyOptions = () => call("POST", "/two-step/passkey-options", { cookie: pending });
      expect(await untilRefused(verifyOptions, 601)).toEqual({ answered: 600, status: 429 });

      const createOptions = () => askCreate(other.cookie, {});
      expect(await untilRefused(createOptions, 601)).toEqual({ answered: 600, status: 429 });
    });
  });

  it("answers 409 for an account without a passkey", async () => {
    const user = await account();
    expect((await call("POST", "/two-step/passkey-options", { cookie: user.cookie })).statusCode).toBe(409);
  });
});

describe("signing in with a passkey from the email field (D3)", () => {
  it("is a whole sign-in: no address asked, the session has passed two-step", async () => {
    const user = await account();
    const { key } = await addPasskey(user);
    const options = await call("POST", "/sessions/passkey/options", {});
    expect(options.statusCode, options.body).toBe(200);
    expect(options.json().data.allowCredentials).toBeUndefined();
    expect(options.json().data.userVerification).toBe("required");

    const res = await call("POST", "/sessions/passkey", { payload: { credential: key.get(options.json().data) } });
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json().data;
    expect(data.twoStepRequired).toBe(false);
    expect(data.user.id).toBe(user.id);
    expect(typeof data.token).toBe("string");
    const me = await call("GET", "/me", { bearer: data.token });
    expect(me.statusCode).toBe(200);
    const [session] = await admin<{ two_step_at: Date | null }[]>`SELECT two_step_at FROM sessions WHERE id = ${data.sessionId}`;
    expect(session!.two_step_at).not.toBeNull();

    // A browser gets the cookie and no token.
    const web = await call("POST", "/sessions/passkey", {
      // Same-origin, as the browser behind the Next proxy sends it.
      origin: "https://theta.test",
      payload: { credential: key.get((await call("POST", "/sessions/passkey/options", {})).json().data) },
    });
    expect(web.statusCode).toBe(201);
    expect(web.json().data.token).toBeUndefined();
    expect((await call("GET", "/me", { cookie: cookieOf(web) })).statusCode).toBe(200);
  });

  it("clears expired sign-in challenges as it adds one, and limits how many one origin asks for", async () => {
    const stale = `stale-${randomBytes(8).toString("hex")}`;
    await admin`
      INSERT INTO two_step_challenges (challenge, purpose, expires_at)
      VALUES (${stale}, 'sign-in', now() - interval '1 minute')`;
    expect((await call("POST", "/sessions/passkey/options", {})).statusCode).toBe(200);
    expect(await admin`SELECT 1 FROM two_step_challenges WHERE challenge = ${stale}`).toHaveLength(0);

    await withRateLimits(async () => {
      const ask = (from: string) => () => call("POST", "/sessions/passkey/options", { from });
      // 600 loads in 15 minutes from one address all get options; the 601st is refused.
      expect(await untilRefused(ask("203.0.113.40"), 601)).toEqual({ answered: 600, status: 429 });
      // No roof shared by every claimed address: the next address is unaffected.
      expect((await ask("203.0.113.41")()).statusCode).toBe(200);
    });
  });

  it("refuses a suspended account, a forged user handle and a spent challenge, all the same way", async () => {
    const user = await account();
    const { key } = await addPasskey(user);
    const stranger = await account();
    const ask = async () => (await call("POST", "/sessions/passkey/options", {})).json().data;

    const forged = await call("POST", "/sessions/passkey", {
      payload: { credential: key.get(await ask(), { userHandle: b64u(String(stranger.id)) }) },
    });
    expect(forged.statusCode).toBe(401);
    expect(errorOf(forged)?.code).toBe("invalidCredentials");

    const options = await ask();
    const assertion = key.get(options, { counter: 40 });
    await admin`UPDATE users SET suspended_till = now() + interval '7 days' WHERE id = ${user.id}`;
    clearSessionCache();
    const suspended = await call("POST", "/sessions/passkey", { payload: { credential: assertion } });
    expect(suspended.statusCode).toBe(401);
    expect(errorOf(suspended)?.code).toBe("invalidCredentials");
    // Nothing was spent but the challenge: the counter did not move.
    const [row] = await admin<{ sign_count: string }[]>`SELECT sign_count FROM two_step_factors WHERE user_id = ${user.id}`;
    expect(Number(row!.sign_count)).toBeLessThan(40);
    expect(await liveSessions(user.id)).toBe(1);

    await admin`UPDATE users SET suspended_till = NULL WHERE id = ${user.id}`;
    const spent = await call("POST", "/sessions/passkey", { payload: { credential: assertion } });
    expect(spent.statusCode).toBe(401);

    // Not yet activated: refused as `POST /sessions` refuses it.
    await admin`UPDATE users SET active = false WHERE id = ${user.id}`;
    const inactive = await call("POST", "/sessions/passkey", { payload: { credential: key.get(await ask(), { counter: 50 }) } });
    expect(inactive.statusCode).toBe(401);
    expect(await liveSessions(user.id)).toBe(1);
  });

  it("refuses an app too old for two-step", async () => {
    const user = await account();
    const { key } = await addPasskey(user);
    const options = (await call("POST", "/sessions/passkey/options", {})).json().data;
    const res = await call("POST", "/sessions/passkey", {
      client: "theta-mobile/1",
      payload: { credential: key.get(options) },
    });
    expect(errorOf(res)?.code).toBe("appUpdateRequired");
  });
});

describe("the MitID reset (D7.2)", () => {
  const SUB = () => `sub-${randomBytes(6).toString("hex")}`;
  /** The website's flow: the nonce `/start` gives this session, in the id token Idura signs. */
  const webReset = async (cookie: string, sub: string) => {
    const start = await call("POST", "/two-step/mitid-reset/start", { cookie });
    expect(start.statusCode, start.body).toBe(200);
    return call("POST", "/two-step/mitid-reset", {
      cookie,
      payload: { idToken: idToken({ sub, nonce: start.json().data.nonce }) },
    });
  };

  it("takes every factor, signs out every other session and leaves this one full", async () => {
    const sub = SUB();
    const user = await account({ sub });
    await addPasskey(user);
    const pending = await pendingCookie(user);
    const elsewhere = await signIn(user.id);
    outbox.clear();

    // A token without this session's nonce (or another session's) is refused.
    const bare = await call("POST", "/two-step/mitid-reset", { cookie: pending, payload: { idToken: idToken({ sub }) } });
    expect(bare.statusCode).toBe(422);
    const otherNonce = (await call("POST", "/two-step/mitid-reset/start", { cookie: elsewhere })).json().data.nonce;
    expect(otherNonce).toBeDefined();
    const foreign = await call("POST", "/two-step/mitid-reset", {
      cookie: pending,
      payload: { idToken: idToken({ sub, nonce: otherNonce }) },
    });
    expect(foreign.statusCode).toBe(422);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(1);

    const res = await webReset(pending, sub);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ enabled: false, pending: false });
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM two_step_recovery_codes WHERE user_id = ${user.id}`).toHaveLength(0);
    expect((await call("GET", "/me", { cookie: pending })).statusCode).toBe(200);
    // Signed out: `GET /me` answers nobody.
    expect((await call("GET", "/me", { cookie: elsewhere })).json().data).toBeNull();
    expect((await call("GET", "/me", { cookie: user.cookie })).json().data).toBeNull();
    expect(await liveSessions(user.id)).toBe(1);
    expect((await events(user.id)).at(-1)).toEqual({ kind: "two_step_reset_mitid", actorId: user.id });
    expect(outbox.ofKind("two_step_changed").map((m) => m.to)).toEqual([user.email]);
    // MitID verification itself is untouched.
    const [profile] = await admin<{ mitid_cpr_hash: string }[]>`SELECT mitid_cpr_hash FROM user_profiles WHERE user_id = ${user.id}`;
    expect(profile!.mitid_cpr_hash).toBe(cprHashOf(sub));
  });

  /** OSO-2333: the same levels identity verification accepts. */
  it("resets only with a token issued at substantial or high", async () => {
    const sub = SUB();
    const user = await account({ sub });
    await addPasskey(user);
    const pending = await pendingCookie(user);
    const withLevel = async (level: Record<string, unknown>) => {
      const { nonce } = (await call("POST", "/two-step/mitid-reset/start", { cookie: pending })).json().data;
      return call("POST", "/two-step/mitid-reset", { cookie: pending, payload: { idToken: idToken({ sub, nonce, ...level }) } });
    };

    for (const level of [
      { authenticationtype: "urn:grn:authn:dk:mitid:low" },
      { authenticationtype: undefined },
      { acr: "urn:grn:authn:dk:mitid:low" },
    ]) {
      const refused = await withLevel(level);
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error.code).toBe("validationFailed");
    }
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(1);

    const res = await withLevel({ authenticationtype: "urn:grn:authn:dk:mitid:high" });
    expect(res.statusCode, res.body).toBe(200);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(0);
  });

  it("changes nothing for another MitID, and refuses an account without one", async () => {
    const user = await account({ sub: SUB() });
    await addPasskey(user);
    const pending = await pendingCookie(user);
    const methods = (await call("GET", "/me/two-step", { cookie: pending })).json().data.methods;
    expect(methods).toMatchObject({ passkey: true, mitid: true });

    const wrong = await webReset(pending, SUB());
    expect(wrong.statusCode).toBe(422);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(1);
    expect(errorOf(await call("GET", "/me", { cookie: pending }))?.code).toBe("twoStepRequired");

    const unverified = await account();
    await addPasskey(unverified);
    const theirs = await pendingCookie(unverified);
    expect((await call("GET", "/me/two-step", { cookie: theirs })).json().data.methods.mitid).toBe(false);
    const refused = await call("POST", "/two-step/mitid-reset", { cookie: theirs, payload: { idToken: idToken({ sub: SUB() }) } });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused)?.message).toMatch(/Kontakt os/);
    expect((await call("POST", "/two-step/mitid-reset/app-flow", { cookie: theirs })).statusCode).toBe(409);
    expect((await call("POST", "/two-step/mitid-reset/start", { cookie: theirs })).statusCode).toBe(409);
  });

  it("runs from the app, and a verification flow's code cannot finish a reset", async () => {
    const sub = SUB();
    const user = await account({ sub, admin: true });
    await addPasskey(user);
    const colleague = await account({ admin: true });
    const pending = await pendingCookie(user);
    outbox.clear();

    const start = async () => {
      const res = await call("POST", "/two-step/mitid-reset/app-flow", { cookie: pending });
      expect(res.statusCode, res.body).toBe(201);
      const { authorizeUrl, state } = res.json().data;
      const url = new URL(authorizeUrl);
      const code = randomBytes(12).toString("hex");
      issued.set(code, { challenge: url.searchParams.get("code_challenge")!, nonce: url.searchParams.get("nonce")!, sub });
      return { code, state };
    };

    // A code issued for the VERIFICATION flow (its own verifier) is refused by the broker.
    const verifyFlow = await call("POST", "/me/identity-verification/app-flow", { cookie: user.cookie });
    const vUrl = new URL(verifyFlow.json().data.authorizeUrl);
    issued.set("verify-code", { challenge: vUrl.searchParams.get("code_challenge")!, nonce: vUrl.searchParams.get("nonce")!, sub });
    const crossed = await call("POST", "/two-step/mitid-reset/app-flow/complete", {
      cookie: pending,
      payload: { code: "verify-code", state: verifyFlow.json().data.state },
    });
    expect(crossed.statusCode).toBe(422);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${user.id}`).toHaveLength(1);

    const done = await call("POST", "/two-step/mitid-reset/app-flow/complete", { cookie: pending, payload: await start() });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().data.enabled).toBe(false);
    // A staff account: every site admin hears of it.
    const notices = outbox.ofKind("two_step_changed").filter((m) => m.subject.includes("nulstillet for"));
    expect(notices.map((m) => m.to)).toContain(colleague.email);
    expect(outbox.to(user.email).length).toBeGreaterThan(0);
    // ...and it is staff-locked until it sets two-step up again.
    expect((await call("GET", "/me", { cookie: pending })).json().data.staffLocked).toBe("enrol");
  });
});

describe("the admin reset (D7.3)", () => {
  async function siteAdmin() {
    const staff = await account({ admin: true });
    expect((await addPasskey(staff)).res.statusCode).toBe(201);
    return staff;
  }

  it("needs a site admin with a fresh second step, then takes it all and logs who", async () => {
    const staff = await siteAdmin();
    const member = await account();
    await addPasskey(member);
    const memberSession = await signIn(member.id);
    const lookup = await call("GET", `/admin/users/lookup?q=${member.id}`, { cookie: staff.cookie });
    expect(lookup.json().data.twoStep).toBe(true);

    expect((await call("POST", `/admin/users/${member.id}/two-step-reset`, { cookie: member.cookie })).statusCode).toBe(403);
    await admin`UPDATE sessions SET two_step_at = now() - interval '20 minutes' WHERE user_id = ${staff.id}`;
    clearSessionCache();
    expect(errorOf(await call("POST", `/admin/users/${member.id}/two-step-reset`, { cookie: staff.cookie }))?.code).toBe(
      "twoStepStepUpRequired",
    );
    await admin`UPDATE sessions SET two_step_at = now() WHERE user_id = ${staff.id}`;
    clearSessionCache();
    outbox.clear();

    const res = await call("POST", `/admin/users/${member.id}/two-step-reset`, { cookie: staff.cookie });
    expect(res.statusCode, res.body).toBe(204);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${member.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM two_step_recovery_codes WHERE user_id = ${member.id}`).toHaveLength(0);
    expect(await liveSessions(member.id)).toBe(0);
    expect((await call("GET", "/me", { cookie: memberSession })).json().data).toBeNull();
    expect((await events(member.id)).at(-1)).toEqual({ kind: "two_step_reset_by_admin", actorId: staff.id });
    expect(outbox.ofKind("two_step_changed").map((m) => m.to)).toEqual([member.email]);
    expect((await call("GET", `/admin/users/lookup?q=${member.id}`, { cookie: staff.cookie })).json().data.twoStep).toBe(false);

    expect((await call("POST", `/admin/users/${member.id}/two-step-reset`, { cookie: staff.cookie })).statusCode).toBe(409);
    expect((await call("POST", `/admin/users/${staff.id}/two-step-reset`, { cookie: staff.cookie })).statusCode).toBe(409);
  });

  it("refuses in the database too: the definer checks for a site admin", async () => {
    const member = await account();
    await addPasskey(member);
    const other = await account();
    await expect(
      admin.begin(async (tx) => {
        await tx`SELECT set_config('app.user_id', ${String(other.id)}, true)`;
        await tx`SELECT app_admin_reset_two_step(${member.id}::bigint)`;
      }),
    ).rejects.toThrow(/not a site admin/);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${member.id}`).toHaveLength(1);

    // A site admin whose staff powers are masked (no recent two-step) is no admin here either.
    const staff = await account({ admin: true });
    await expect(
      admin.begin(async (tx) => {
        await tx`SELECT set_config('app.user_id', ${String(staff.id)}, true), set_config('app.viewer_staff', 'off', true)`;
        await tx`SELECT app_admin_reset_two_step(${member.id}::bigint)`;
      }),
    ).rejects.toThrow(/not a site admin/);
    // Nor on the admin's own account.
    await addPasskey(staff);
    await expect(
      admin.begin(async (tx) => {
        await tx`SELECT set_config('app.user_id', ${String(staff.id)}, true)`;
        await tx`SELECT app_admin_reset_two_step(${staff.id}::bigint)`;
      }),
    ).rejects.toThrow(/own account/);
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id IN (${member.id}, ${staff.id})`).toHaveLength(2);

    // An account without two-step keeps every row, recovery codes included.
    const bare = await account();
    await admin`INSERT INTO two_step_recovery_codes (user_id, code_hash) VALUES (${bare.id}, ${"x".repeat(64)})`;
    const [n] = await admin.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${String(staff.id)}, true)`;
      return tx<{ n: number }[]>`SELECT app_admin_reset_two_step(${bare.id}::bigint) AS n`;
    });
    expect(n!.n).toBe(0);
    expect(await admin`SELECT 1 FROM two_step_recovery_codes WHERE user_id = ${bare.id}`).toHaveLength(1);
  });
});
