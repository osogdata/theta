import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { clearSessionCache } from "../src/auth/session-cache.ts";
import { resetConfig } from "../src/config.ts";
import { OFFER_AGAIN_AFTER_MS, twoStepOffered } from "../src/modules/two-step/policy.ts";
import { openEnrolment } from "../src/modules/two-step/service.ts";
import { hotp, openTotpSecret, totpStep } from "../src/modules/two-step/totp.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * THE SETUP WIZARD AND THE OFFER AFTER SIGN-IN (drizzle/0205).
 *
 *  1. `Me.twoStepOffer`: live, no two-step, MitID, "Ikke nu" at most once and
 *     30 days ago; false for a session waiting for two-step.
 *  2. "Er det dig?" only for a session that signed in more than 15 minutes ago.
 *  3. The first factor is stored WAITING: it gates nothing, signs nobody in and
 *     passes nothing until `POST /me/two-step/activate` from its session.
 *  4. A new setup drops what an abandoned one left.
 */

const CLIENT = "theta-test/1.0";
const PASSWORD = "hemmeligt-og-langt-123";

let app: FastifyInstance;
let outbox: MailOutbox;

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;

function call(method: "GET" | "POST" | "DELETE", url: string, opts: { cookie?: string; payload?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = { "x-theta-client": CLIENT };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (method !== "GET") headers["idempotency-key"] = randomBytes(16).toString("hex");
  if (opts.payload !== undefined) headers["content-type"] = "application/json";
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(opts.payload === undefined ? {} : { payload: opts.payload as object }),
  });
}

const errorOf = (res: Res) => res.json<{ error?: { code?: string; message?: string; fields?: { path: string }[] } }>().error;

async function account(opts: { mitid?: boolean; admin?: boolean } = {}): Promise<SeededUser & { cookie: string }> {
  const user = await createUser({
    name: "Ny Opsætning",
    admin: opts.admin ?? false,
    passwordAlgorithm: "argon2id",
    passwordHash: await hashPassword(PASSWORD),
    active: true,
  });
  if (opts.mitid) {
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${user.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
  }
  return { ...user, cookie: await signIn(user.id) };
}

async function signedInLongAgo(userId: number): Promise<void> {
  await admin`UPDATE sessions SET created_at = now() - interval '20 minutes' WHERE user_id = ${userId}`;
  clearSessionCache();
}

/** The authenticator app as the first factor, with no proof (a fresh session): stored waiting. */
async function storeApp(user: { id: number; cookie: string }, payload: Record<string, unknown> = {}) {
  const start = await call("POST", "/me/two-step/totp", { cookie: user.cookie });
  expect(start.statusCode, start.body).toBe(201);
  const { enrolment } = start.json<{ data: { enrolment: string } }>().data;
  const secret = await openTotpSecret(openEnrolment(user.id, enrolment)!);
  const res = await call("POST", "/me/two-step/totp/confirm", {
    cookie: user.cookie,
    payload: { enrolment, code: hotp(secret, totpStep(Date.now())), ...payload },
  });
  return { res, secret };
}

const me = async (cookie: string) => (await call("GET", "/me", { cookie })).json().data;
const twoStep = async (cookie: string) => (await call("GET", "/me/two-step", { cookie })).json().data;
const rows = async (userId: number) => ({
  factors: await admin<{ setup_session_id: string | null }[]>`
    SELECT setup_session_id FROM two_step_factors WHERE user_id = ${userId}`,
  codes: (await admin`SELECT 1 FROM two_step_recovery_codes WHERE user_id = ${userId}`).length,
});
const events = async (userId: number) =>
  (await admin<{ kind: string }[]>`SELECT kind FROM security_events WHERE user_id = ${userId} ORDER BY id`).map(
    (e) => e.kind,
  );

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  delete process.env.THETA_TWO_STEP_FROM;
  delete process.env.THETA_PASSKEYS;
  resetConfig();
  restoreMailOutbox();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  process.env.THETA_TWO_STEP_FROM = "2020-01-01";
  // Most of this file makes passkeys too; the switch itself is tested below.
  process.env.THETA_PASSKEYS = "1";
  resetConfig();
  outbox.clear();
  resetAuthRateLimits();
  clearSessionCache();
});

describe("the offer after sign-in (Me.twoStepOffer)", () => {
  it("is for a MitID account without two-step, once two-step is open to members", () => {
    const now = Date.now();
    const none = { enabled: false, dismissals: 0, dismissedAt: null };
    expect(twoStepOffered(none, "mitid", now)).toBe(true);
    expect(twoStepOffered(none, "theta", now)).toBe(false);
    expect(twoStepOffered(none, null, now)).toBe(false);
    expect(twoStepOffered({ ...none, enabled: true }, "mitid", now)).toBe(false);
    const once = (ago: number) => ({ enabled: false, dismissals: 1, dismissedAt: new Date(now - ago) });
    expect(twoStepOffered(once(OFFER_AGAIN_AFTER_MS - 60_000), "mitid", now)).toBe(false);
    expect(twoStepOffered(once(OFFER_AGAIN_AFTER_MS), "mitid", now)).toBe(true);
    expect(twoStepOffered({ ...once(OFFER_AGAIN_AFTER_MS * 10), dismissals: 2 }, "mitid", now)).toBe(false);
    process.env.THETA_TWO_STEP_FROM = "2999-01-01";
    resetConfig();
    expect(twoStepOffered(none, "mitid", now)).toBe(false);
  });

  it("goes for 30 days with \"Ikke nu\", counts one sign-in once, and never comes back after two", async () => {
    const user = await account({ mitid: true });
    expect((await me(user.cookie)).twoStepOffer).toBe(true);
    // Not verified with MitID: nothing to get back in with.
    expect((await me((await account()).cookie)).twoStepOffer).toBe(false);

    expect((await call("POST", "/me/two-step/offer/dismiss", { cookie: user.cookie })).statusCode).toBe(204);
    // The other client answering the same sign-in: counted once.
    expect((await call("POST", "/me/two-step/offer/dismiss", { cookie: user.cookie })).statusCode).toBe(204);
    const [first] = await admin<{ n: number }[]>`SELECT two_step_offer_dismissals AS n FROM users WHERE id = ${user.id}`;
    expect(first!.n).toBe(1);
    expect((await me(user.cookie)).twoStepOffer).toBe(false);

    await admin`UPDATE users SET two_step_offer_dismissed_at = now() - interval '29 days' WHERE id = ${user.id}`;
    expect((await me(user.cookie)).twoStepOffer).toBe(false);
    await admin`UPDATE users SET two_step_offer_dismissed_at = now() - interval '31 days' WHERE id = ${user.id}`;
    expect((await me(user.cookie)).twoStepOffer).toBe(true);

    expect((await call("POST", "/me/two-step/offer/dismiss", { cookie: user.cookie })).statusCode).toBe(204);
    await admin`UPDATE users SET two_step_offer_dismissed_at = now() - interval '400 days' WHERE id = ${user.id}`;
    expect((await me(user.cookie)).twoStepOffer).toBe(false);
    await call("POST", "/me/two-step/offer/dismiss", { cookie: user.cookie });
    const [last] = await admin<{ n: number }[]>`SELECT two_step_offer_dismissals AS n FROM users WHERE id = ${user.id}`;
    expect(last!.n).toBe(2);
  });

  it("is not made once two-step is on, nor to a session waiting for it", async () => {
    const user = await account({ mitid: true });
    expect((await storeApp(user)).res.statusCode).toBe(201);
    // Only waiting: still offered (it is not on).
    expect((await me(user.cookie)).twoStepOffer).toBe(true);
    expect((await call("POST", "/me/two-step/activate", { cookie: user.cookie })).statusCode).toBe(200);
    expect((await me(user.cookie)).twoStepOffer).toBe(false);

    const signedIn = await call("POST", "/sessions", { payload: { login: user.email, password: PASSWORD } });
    expect(signedIn.json().data.twoStepRequired).toBe(true);
    expect(signedIn.json().data.user.twoStepOffer).toBe(false);
  });
});

describe("\"Er det dig?\" (setupProofRequired)", () => {
  it("is asked only of a session that signed in more than 15 minutes ago", async () => {
    const user = await account();
    expect((await twoStep(user.cookie)).setupProofRequired).toBe(false);
    await admin`UPDATE sessions SET created_at = now() - interval '14 minutes' WHERE user_id = ${user.id}`;
    expect((await twoStep(user.cookie)).setupProofRequired).toBe(false);
    await signedInLongAgo(user.id);
    expect((await twoStep(user.cookie)).setupProofRequired).toBe(true);

    const refused = (await storeApp(user)).res;
    expect(errorOf(refused)?.fields?.[0]?.path).toBe("currentPassword");
    expect(errorOf(await call("POST", "/me/two-step/passkeys/options", { cookie: user.cookie, payload: {} }))?.fields?.[0]?.path).toBe(
      "currentPassword",
    );
    expect((await rows(user.id)).factors).toHaveLength(0);
    const proven = (await storeApp(user, { currentPassword: PASSWORD })).res;
    expect(proven.statusCode, proven.body).toBe(201);
  });

  it("lets one accepted proof cover this session's setup calls for 15 minutes, and nothing else does", async () => {
    // An account with no password, on an old session: the mailed code, spent once.
    const user = await createUser({ name: "Uden Kode", active: true });
    const cookie = await signIn(user.id);
    const elsewhere = await signIn(user.id);
    await signedInLongAgo(user.id);
    expect((await twoStep(cookie)).setupProofRequired).toBe(true);
    const options = (payload: unknown) => call("POST", "/me/two-step/passkeys/options", { cookie, payload });

    // A missing or wrong proof proves nothing.
    expect(errorOf(await options({}))?.fields?.[0]?.path).toBe("emailCode");
    expect((await call("POST", "/me/account-code", { cookie })).statusCode).toBeLessThan(300);
    const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1]!;
    const wrong = ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");
    expect(errorOf(await options({ emailCode: wrong }))?.fields?.[0]?.path).toBe("emailCode");
    expect((await twoStep(cookie)).setupProofRequired).toBe(true);

    expect((await options({ emailCode: code })).statusCode).toBe(200);
    expect((await twoStep(cookie)).setupProofRequired).toBe(false);
    // The wizard's next calls send {}: options again, then the app instead.
    expect((await options({})).statusCode).toBe(200);
    const { res } = await storeApp({ id: user.id, cookie });
    expect(res.statusCode, res.body).toBe(201);
    // Bound to this session: the account's other session still has to prove it.
    expect((await twoStep(elsewhere)).setupProofRequired).toBe(true);

    await admin`UPDATE sessions SET setup_proven_at = now() - interval '16 minutes' WHERE user_id = ${user.id}`;
    expect((await twoStep(cookie)).setupProofRequired).toBe(true);
  });

  it("takes {} on a fresh session, for the app and for a passkey's options", async () => {
    const user = await account();
    const { res } = await storeApp(user);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().data.recoveryCodes).toHaveLength(10);
    const other = await account();
    const options = await call("POST", "/me/two-step/passkeys/options", { cookie: other.cookie, payload: {} });
    expect(options.statusCode, options.body).toBe(200);
  });

  it("is false while two-step is on: adding a factor asks a step-up instead", async () => {
    const user = await account();
    await storeApp(user);
    await call("POST", "/me/two-step/activate", { cookie: user.cookie });
    await signedInLongAgo(user.id);
    expect((await twoStep(user.cookie)).setupProofRequired).toBe(false);
  });
});

describe("the first factor, waiting", () => {
  it("gates nothing, signs nobody in, passes nothing, and is neither listed nor mailed", async () => {
    const user = await account();
    const other = await signIn(user.id);
    const { res, secret } = await storeApp(user);
    expect(res.statusCode, res.body).toBe(201);
    const codes: string[] = res.json().data.recoveryCodes;
    expect((await rows(user.id)).factors).toEqual([{ setup_session_id: expect.any(String) }]);

    expect(await twoStep(user.cookie)).toMatchObject({ enabled: false, factors: [], recoveryCodesLeft: 0 });
    expect(outbox.ofKind("two_step_changed")).toHaveLength(0);
    expect(await events(user.id)).toEqual([]);
    // No session is pending, and signing in asks no second step.
    expect((await call("GET", "/me", { cookie: other })).statusCode).toBe(200);
    const signedIn = await call("POST", "/sessions", { payload: { login: user.email, password: PASSWORD } });
    expect(signedIn.json().data.twoStepRequired).toBe(false);
    // The app's code and a recovery code pass nothing.
    const verify = (payload: unknown) => call("POST", "/two-step/verify", { cookie: user.cookie, payload });
    expect((await verify({ method: "totp", code: hotp(secret, totpStep(Date.now()) + 1) })).statusCode).toBe(409);
    expect((await verify({ method: "recoveryCode", code: codes[0] })).statusCode).toBe(409);
    expect((await call("POST", "/two-step/passkey-options", { cookie: user.cookie })).statusCode).toBe(409);
    // It cannot be renamed, removed or turned off as if it were on.
    const [factor] = await admin<{ id: string }[]>`SELECT id FROM two_step_factors WHERE user_id = ${user.id}`;
    expect((await call("DELETE", `/me/two-step/factors/${factor!.id}`, { cookie: user.cookie })).statusCode).toBe(404);
    expect((await call("DELETE", "/me/two-step", { cookie: user.cookie })).statusCode).toBe(204);
    expect(outbox.ofKind("two_step_changed")).toHaveLength(0);
  });

  it("keeps a staff member's powers locked until it is turned on", async () => {
    const staff = await account({ admin: true });
    await storeApp(staff);
    expect((await me(staff.cookie)).staffLocked).toBe("enrol");
    expect((await call("POST", "/me/two-step/activate", { cookie: staff.cookie })).statusCode).toBe(200);
    expect((await me(staff.cookie)).staffLocked).toBeNull();
  });
});

describe("POST /me/two-step/activate", () => {
  it("turns it on: this session passed, every other pending, the mail and the log", async () => {
    const user = await account();
    const other = await signIn(user.id);
    await storeApp(user);
    // Only the session that made it can turn it on.
    expect(errorOf(await call("POST", "/me/two-step/activate", { cookie: other }))?.code).toBe("conflict");

    const on = await call("POST", "/me/two-step/activate", { cookie: user.cookie });
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json().data).toMatchObject({ enabled: true, pending: false, recoveryCodesLeft: 10 });
    expect(on.json().data.verifiedAt).not.toBeNull();
    expect(on.json().data.factors).toHaveLength(1);
    expect((await rows(user.id)).factors).toEqual([{ setup_session_id: null }]);

    expect((await call("GET", "/me", { cookie: user.cookie })).statusCode).toBe(200);
    expect(errorOf(await call("GET", "/me", { cookie: other }))?.code).toBe("twoStepRequired");
    expect(outbox.ofKind("two_step_changed").map((m) => m.to)).toEqual([user.email]);
    expect(await events(user.id)).toEqual(["two_step_enabled"]);
    // Once: there is nothing left to turn on.
    expect((await call("POST", "/me/two-step/activate", { cookie: user.cookie })).statusCode).toBe(409);
  });

  it("turns on nothing made more than 15 minutes ago, and drops it: no stamp, no mail", async () => {
    const user = await account();
    await storeApp(user);
    await admin`UPDATE two_step_factors SET created_at = now() - interval '16 minutes' WHERE user_id = ${user.id}`;
    const late = await call("POST", "/me/two-step/activate", { cookie: user.cookie });
    expect(late.statusCode).toBe(409);
    expect(await rows(user.id)).toEqual({ factors: [], codes: 0 });
    const [session] = await admin<{ at: Date | null }[]>`SELECT two_step_at AS at FROM sessions WHERE user_id = ${user.id}`;
    expect(session!.at).toBeNull();
    expect(outbox.ofKind("two_step_changed")).toHaveLength(0);
    expect(await events(user.id)).toEqual([]);
    expect((await twoStep(user.cookie)).enabled).toBe(false);
  });

  it("refuses once two-step is on from another session: no second mail, nobody made pending", async () => {
    const user = await account();
    await storeApp(user);
    expect((await call("POST", "/me/two-step/activate", { cookie: user.cookie })).statusCode).toBe(200);
    // What a race could leave: another session's waiting factor beside the active one.
    const other = await signIn(user.id);
    await admin`UPDATE sessions SET two_step_at = now() WHERE user_id = ${user.id}`;
    clearSessionCache();
    const [session] = await admin<{ id: string }[]>`
      SELECT id FROM sessions WHERE user_id = ${user.id} ORDER BY created_at DESC, id DESC LIMIT 1`;
    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, credential_id, public_key, setup_session_id)
      VALUES (${user.id}, 'passkey', 'Nøgle', ${randomBytes(16)}, ${randomBytes(32)}, ${session!.id})`;
    outbox.clear();
    expect((await call("POST", "/me/two-step/activate", { cookie: other })).statusCode).toBe(409);
    expect(outbox.ofKind("two_step_changed")).toHaveLength(0);
    expect(await events(user.id)).toEqual(["two_step_enabled"]);
    expect((await call("GET", "/me", { cookie: user.cookie })).statusCode).toBe(200);
  });

  it("answers 409 with no setup", async () => {
    const user = await account();
    expect((await call("POST", "/me/two-step/activate", { cookie: user.cookie })).statusCode).toBe(409);
  });
});

describe("an abandoned setup", () => {
  it("is dropped by the next start, with its codes", async () => {
    const user = await account();
    await storeApp(user);
    expect(await rows(user.id)).toMatchObject({ factors: [expect.anything()], codes: 10 });
    // Starting the app again (Trin 1 once more): the waiting app and its codes go.
    expect((await call("POST", "/me/two-step/totp", { cookie: user.cookie })).statusCode).toBe(201);
    expect(await rows(user.id)).toEqual({ factors: [], codes: 0 });

    // Asking for a passkey's options instead drops it too.
    await storeApp(user);
    expect((await call("POST", "/me/two-step/passkeys/options", { cookie: user.cookie, payload: {} })).statusCode).toBe(200);
    expect(await rows(user.id)).toEqual({ factors: [], codes: 0 });

    // A setup from another session replaces this one's: it has nothing left to turn on.
    await storeApp(user);
    const second = { id: user.id, cookie: await signIn(user.id) };
    const { res } = await storeApp(second);
    expect(res.statusCode, res.body).toBe(201);
    expect(await rows(user.id)).toMatchObject({ factors: [expect.anything()], codes: 10 });
    expect((await call("POST", "/me/two-step/activate", { cookie: user.cookie })).statusCode).toBe(409);
    expect((await call("POST", "/me/two-step/activate", { cookie: second.cookie })).statusCode).toBe(200);
  });

  it("goes with its session", async () => {
    const user = await account();
    await storeApp(user);
    await admin`DELETE FROM sessions WHERE user_id = ${user.id}`;
    expect((await rows(user.id)).factors).toHaveLength(0);
  });

  it("is left alone while two-step is on", async () => {
    const user = await account();
    await storeApp(user);
    await call("POST", "/me/two-step/activate", { cookie: user.cookie });
    expect((await call("POST", "/me/two-step/passkeys/options", { cookie: user.cookie, payload: {} })).statusCode).toBe(200);
    expect(await rows(user.id)).toMatchObject({ factors: [{ setup_session_id: null }], codes: 10 });
  });
});

describe("passkeys switched off (THETA_PASSKEYS unset: v1 is the authenticator app only)", () => {
  it("answers every passkey route 404 passkeysOff, and does not offer a passkey already on the account", async () => {
    delete process.env.THETA_PASSKEYS;
    resetConfig();
    const user = await account();
    await storeApp(user);
    expect((await call("POST", "/me/two-step/activate", { cookie: user.cookie })).statusCode).toBe(200);
    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, credential_id, public_key)
      VALUES (${user.id}, 'passkey', 'Nøgle', ${randomBytes(16)}, ${randomBytes(32)})`;
    clearSessionCache();

    // No challenge is handed out, so no passkey can be made or used.
    for (const url of ["/me/two-step/passkeys/options", "/two-step/passkey-options", "/sessions/passkey/options"]) {
      const res = await call("POST", url, { cookie: user.cookie, payload: {} });
      expect(res.statusCode, url).toBe(404);
      expect(errorOf(res)?.message, url).toBe("Adgangsnøgler er ikke slået til på Theta.");
    }
    // The two that take a credential read their body first; they refuse either way.
    for (const url of ["/me/two-step/passkeys", "/sessions/passkey"]) {
      expect((await call("POST", url, { cookie: user.cookie, payload: {} })).statusCode, url).toBeGreaterThanOrEqual(400);
    }
    const status = await twoStep(user.cookie);
    expect(status.methods).toMatchObject({ totp: true, passkey: false });
  });
});
