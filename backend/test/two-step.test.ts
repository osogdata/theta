import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { AUTH_LIMITS, resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { clearSessionCache } from "../src/auth/session-cache.ts";
import { config, resetConfig } from "../src/config.ts";
import { withData } from "../src/data/index.ts";
import { twoStepLive } from "../src/modules/two-step/policy.ts";
import { normalizeRecoveryCode } from "../src/modules/two-step/recovery-codes.ts";
import { openEnrolment, signEnrolment } from "../src/modules/two-step/service.ts";
import { hotp, matchTotp, openTotpSecret, totpStep } from "../src/modules/two-step/totp.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createGroup, createMembership, createUser, uniq, type SeededUser } from "./factories.ts";
import { BROWSER, createEmailToken } from "./auth-helpers.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

// The real `openTotpSecret`, watched: a capped account must not reach the key provider.
vi.mock("../src/modules/two-step/totp.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/modules/two-step/totp.ts")>();
  return { ...real, openTotpSecret: vi.fn(real.openTotpSecret) };
});

/**
 * TOTRINSBEKRÆFTELSE, THE BACKEND CORE (OSO-2223).
 *
 * What is proved here, beyond "the routes work":
 *  1. EVERY WAY TO MINT A SESSION lands a two-step account in the pending
 *     state, and a pending session reaches nothing but the allowed routes.
 *  2. THE STAFF GATE masks admin and moderator from `THETA_TWO_STEP_FROM` on,
 *     in the route guard and in the database's own staff test.
 *  3. A code is good once (replay), ten wrong ones close the door for a day,
 *     and the destructive acts ask again after 15 minutes.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const PASSWORD = "hemmeligt-og-langt-123";
const PAST = "2020-01-01";

let app: FastifyInstance;
let outbox: MailOutbox;

function twoStepFrom(date: string | null): void {
  if (date == null) delete process.env.THETA_TWO_STEP_FROM;
  else process.env.THETA_TWO_STEP_FROM = date;
  resetConfig();
}

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;

function call(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  opts: {
    cookie?: string | undefined;
    bearer?: string;
    payload?: unknown;
    client?: string;
    headers?: Record<string, string> | undefined;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {
    "x-theta-client": opts.client ?? CLIENT["x-theta-client"],
    ...opts.headers,
  };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (method !== "GET") headers["idempotency-key"] = randomBytes(16).toString("hex");
  if (opts.payload !== undefined) headers["content-type"] = "application/json";
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(opts.payload === undefined ? {} : { payload: opts.payload as object }),
  });
}

const errorOf = (res: Res) => res.json<{ error?: { code?: string; message?: string; fields?: { path: string; message: string }[] } }>().error;
const cookieOf = (res: Res) => `_t=${res.cookies.find((c) => c.name === "_t")!.value}`;

async function account(opts: { admin?: boolean } = {}): Promise<SeededUser & { cookie: string }> {
  const user = await createUser({
    name: "To Trin",
    admin: opts.admin ?? false,
    passwordAlgorithm: "argon2id",
    passwordHash: await hashPassword(PASSWORD),
    active: true,
  });
  return { ...user, cookie: await signIn(user.id) };
}

/** Turn it on through the routes: returns the secret, so codes can be made. */
async function enrol(user: { id: number; cookie: string }) {
  const start = await call("POST", "/me/two-step/totp", { cookie: user.cookie });
  expect(start.statusCode, start.body).toBe(201);
  const { enrolment, otpauthUri } = start.json<{ data: { enrolment: string; otpauthUri: string } }>().data;
  expect(otpauthUri).toMatch(/^otpauth:\/\/totp\/Theta%3A.*issuer=Theta/);
  const secret = await openTotpSecret(openEnrolment(user.id, enrolment)!);
  const confirm = await call("POST", "/me/two-step/totp/confirm", {
    cookie: user.cookie,
    payload: { enrolment, code: hotp(secret, totpStep(Date.now())), currentPassword: PASSWORD },
  });
  expect(confirm.statusCode, confirm.body).toBe(201);
  const { recoveryCodes } = confirm.json<{ data: { recoveryCodes: string[] } }>().data;
  const on = await call("POST", "/me/two-step/activate", { cookie: user.cookie });
  expect(on.statusCode, on.body).toBe(200);
  return { secret, recoveryCodes };
}

/** The sessions signed in 20 minutes ago: turning two-step on asks the account's proof. */
async function signedInLongAgo(userId: number): Promise<void> {
  await admin`UPDATE sessions SET created_at = now() - interval '20 minutes' WHERE user_id = ${userId}`;
  clearSessionCache();
}

/** A code the factor has not used: its replay guard is reset first. */
async function freshCode(userId: number, secret: Buffer): Promise<string> {
  await admin`UPDATE two_step_factors SET last_used_step = NULL WHERE user_id = ${userId}`;
  return hotp(secret, totpStep(Date.now()));
}

/** A factor straight into the table, for the sign-in paths, which never verify it. */
async function withFactor(userId: number): Promise<void> {
  await admin`
    INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
    VALUES (${userId}, 'totp', 'App', 'local:v1:unused')`;
}

async function stamp(userId: number, ago: string | null): Promise<void> {
  if (ago === null) await admin`UPDATE sessions SET two_step_at = NULL WHERE user_id = ${userId}`;
  else await admin`UPDATE sessions SET two_step_at = now() - ${ago}::interval WHERE user_id = ${userId}`;
  clearSessionCache();
}

const events = async (userId: number) =>
  (await admin<{ kind: string; actor_id: string | null }[]>`
    SELECT kind, actor_id FROM security_events WHERE user_id = ${userId} ORDER BY id`).map((e) => ({
    kind: e.kind,
    actorId: e.actor_id === null ? null : Number(e.actor_id),
  }));

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  twoStepFrom(null);
  restoreMailOutbox();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  outbox.clear();
  resetAuthRateLimits();
  clearSessionCache();
  twoStepFrom(PAST);
});

describe("TOTP (RFC 6238)", () => {
  // Appendix B, SHA-1, eight digits.
  const seed = Buffer.from("12345678901234567890");
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("answers the RFC's vector at %i", (seconds, expected) => {
    expect(hotp(seed, totpStep(seconds * 1000), 8)).toBe(expected);
  });

  it("takes one step of drift either way, not two, and never a step it has used", () => {
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    expect(matchTotp(seed, hotp(seed, step - 1), now, null)).toBe(step - 1);
    expect(matchTotp(seed, hotp(seed, step + 1), now, null)).toBe(step + 1);
    expect(matchTotp(seed, hotp(seed, step + 2), now, null)).toBeNull();
    expect(matchTotp(seed, hotp(seed, step), now, step)).toBeNull();
    expect(matchTotp(seed, hotp(seed, step + 1), now, step)).toBe(step + 1);
    expect(matchTotp(seed, ` ${hotp(seed, step).slice(0, 3)} ${hotp(seed, step).slice(3)} `, now, null)).toBe(step);
  });

  it("reads a recovery code however it is typed", () => {
    expect(normalizeRecoveryCode("ABCDE-FGHJK")).toBe("abcdefghjk");
    expect(normalizeRecoveryCode("abcde fghjk")).toBe("abcdefghjk");
    expect(normalizeRecoveryCode("0o1il-22222")).toBe("0011122222");
    expect(normalizeRecoveryCode("abcde-fghj")).toBeNull();
  });

  it("binds an enrolment token to its account and its 15 minutes", () => {
    const token = signEnrolment(7, "local:v1:x", 1_000);
    expect(openEnrolment(7, token, 2_000)).toBe("local:v1:x");
    expect(openEnrolment(8, token, 2_000)).toBeNull();
    expect(openEnrolment(7, token, 1_000 + 15 * 60_000 + 1)).toBeNull();
    expect(openEnrolment(7, `${token.slice(0, -2)}xx`, 2_000)).toBeNull();
  });
});

describe("THETA_TWO_STEP_FROM", () => {
  it("starts at midnight in Denmark and refuses to boot on what is not a date", () => {
    twoStepFrom("2027-01-15");
    expect(twoStepLive(Date.parse("2027-01-14T22:59:59Z"))).toBe(false);
    expect(twoStepLive(Date.parse("2027-01-14T23:00:00Z"))).toBe(true);
    twoStepFrom("snart");
    expect(() => config()).toThrow(/THETA_TWO_STEP_FROM/);
    twoStepFrom(null);
    expect(twoStepLive()).toBe(false);
  });

  it("before the date, lets staff set it up and nobody else, and locks no staff member", async () => {
    twoStepFrom("2999-01-01");
    const member = await account();
    const staff = await account({ admin: true });
    expect(errorOf(await call("POST", "/me/two-step/totp", { cookie: member.cookie }))?.code).toBe("forbidden");
    const me = await call("GET", "/me", { cookie: staff.cookie });
    expect(me.json().data.staffLocked).toBeNull();
    expect(me.json().data.can.administerSite).toBe(true);
    await enrol(staff);
    expect((await call("GET", "/me/two-step", { cookie: staff.cookie })).json().data).toMatchObject({
      enabled: true,
      pending: false,
      mayEnrol: true,
      live: false,
      recoveryCodesLeft: 10,
    });
    expect((await call("GET", "/me/two-step", { cookie: member.cookie })).json().data).toMatchObject({
      mayEnrol: false,
      live: false,
    });
  });
});

describe("turning it on", () => {
  it("proves the account, answers ten codes once, mails, logs, and makes the other sessions pending", async () => {
    const user = await account();
    const other = await signIn(user.id);
    const { recoveryCodes } = await enrol(user);
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const code of recoveryCodes) expect(code).toMatch(/^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$/);
    const stored = await admin<{ code_hash: string }[]>`SELECT code_hash FROM two_step_recovery_codes WHERE user_id = ${user.id}`;
    expect(stored.map((r) => r.code_hash)).not.toContain(recoveryCodes[0]);

    expect(outbox.ofKind("two_step_changed").map((m) => m.to)).toEqual([user.email]);
    expect(await events(user.id)).toEqual([{ kind: "two_step_enabled", actorId: user.id }]);

    // This session proved it; the other one has not.
    expect((await call("GET", "/me", { cookie: user.cookie })).statusCode).toBe(200);
    const blocked = await call("GET", "/me", { cookie: other });
    expect(blocked.statusCode).toBe(403);
    expect(errorOf(blocked)?.code).toBe("twoStepRequired");
  });

  it("refuses without the account's proof and with a wrong first code", async () => {
    const user = await account();
    await signedInLongAgo(user.id);
    const start = (await call("POST", "/me/two-step/totp", { cookie: user.cookie })).json().data;
    const secret = await openTotpSecret(openEnrolment(user.id, start.enrolment)!);
    const code = hotp(secret, totpStep(Date.now()));
    const noProof = await call("POST", "/me/two-step/totp/confirm", {
      cookie: user.cookie,
      payload: { enrolment: start.enrolment, code },
    });
    expect(errorOf(noProof)?.fields?.[0]?.path).toBe("currentPassword");
    const wrong = await call("POST", "/me/two-step/totp/confirm", {
      cookie: user.cookie,
      payload: { enrolment: start.enrolment, code: code === "000000" ? "111111" : "000000", currentPassword: PASSWORD },
    });
    expect(errorOf(wrong)?.fields?.[0]?.path).toBe("code");
    // Another account's token is not this one's.
    const stranger = await account();
    const stolen = await call("POST", "/me/two-step/totp/confirm", {
      cookie: stranger.cookie,
      payload: { enrolment: start.enrolment, code, currentPassword: PASSWORD },
    });
    expect(errorOf(stolen)?.fields?.[0]?.path).toBe("enrolment");
    expect(await admin`SELECT 1 FROM two_step_factors WHERE user_id IN (${user.id}, ${stranger.id})`).toHaveLength(0);
  });
});

describe("the pending gate", () => {
  it("lets a pending session reach only the routes that say so", () => {
    const allowed = app.routeTable
      .filter((r) => r.config.thetaTwoStepPending === "allowed" && r.method !== "HEAD")
      .map((r) => `${r.method} ${r.url}`)
      .sort();
    expect(allowed).toEqual([
      "DELETE /api/v1/me/push-subscriptions/:id",
      "DELETE /api/v1/sessions/current",
      "GET /api/v1/me/two-step",
      // OSO-2224: its own passkey challenge and the MitID reset.
      "POST /api/v1/two-step/mitid-reset",
      "POST /api/v1/two-step/mitid-reset/app-flow",
      "POST /api/v1/two-step/mitid-reset/app-flow/complete",
      "POST /api/v1/two-step/mitid-reset/start",
      "POST /api/v1/two-step/passkey-options",
      "POST /api/v1/two-step/verify",
    ]);
    // Signing in again, as nobody (a safe PUBLIC read is nobody without saying so).
    const anonymous = app.routeTable
      .filter((r) => r.config.thetaTwoStepPending === "anonymous" && r.method !== "HEAD")
      .map((r) => `${r.method} ${r.url}`)
      .sort();
    expect(anonymous).toEqual([
      "POST /api/v1/login-codes",
      "POST /api/v1/login-codes/redeem",
      "POST /api/v1/sessions",
      // OSO-2224: the passkey sign-in, a new sign-in like the others.
      "POST /api/v1/sessions/passkey",
      "POST /api/v1/sessions/passkey/options",
    ]);
  });

  it("answers a pending session's public reads as nobody, lets it sign in again, and refuses the rest", async () => {
    const user = await account();
    await withFactor(user.id);
    const cookie = cookieOf(await paths["POST /sessions"]!(user));
    expect((await call("GET", "/meta", { cookie })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/health", headers: { cookie } })).statusCode).toBe(200);
    const groups = await call("GET", "/groups", { cookie });
    expect(groups.statusCode, groups.body).toBe(200);
    expect(errorOf(await call("GET", "/me", { cookie }))?.code).toBe("twoStepRequired");
    expect(errorOf(await call("GET", "/me/notification-preferences", { cookie }))?.code).toBe("twoStepRequired");
    // Asking for a login code and redeeming it is signing in again: a new pending session.
    expect((await call("POST", "/login-codes", { cookie, payload: { email: user.email } })).statusCode).toBe(202);
    const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1];
    const again = await call("POST", "/login-codes/redeem", { cookie, payload: { email: user.email, code } });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().data.twoStepRequired).toBe(true);
    expect(cookieOf(again)).not.toBe(cookie);
  });

  /** Each route that calls `startSession`, for an existing account with a factor. */
  const paths: Record<string, (user: SeededUser) => Promise<Res>> = {
    "POST /sessions": (user) => call("POST", "/sessions", { payload: { login: user.email, password: PASSWORD } }),
    "POST /login-codes/redeem": async (user) => {
      await call("POST", "/login-codes", { payload: { email: user.email } });
      const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1];
      return call("POST", "/login-codes/redeem", { payload: { email: user.email, code } });
    },
    "POST /password-resets/redeem": async (user) => {
      const token = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
      return call("POST", "/password-resets/redeem", { payload: { token, password: "endnu-mere-hemmeligt-456" } });
    },
    "POST /registrations/activate": async (user) => {
      await admin`UPDATE users SET active = false WHERE id = ${user.id}`;
      const token = await createEmailToken({ userId: user.id, email: user.email, scope: "signup" });
      return call("POST", "/registrations/activate", { payload: { token } });
    },
    "POST /signup-requests/redeem-code": async (user) => {
      const email = user.email.toLowerCase();
      const submitted = await call("POST", "/signup-requests", {
        payload: { firstName: "Mette", lastName: "Hansen", email, password: PASSWORD },
      });
      const request = submitted.json().data.request as string;
      const code = /^(\d{6})$/m.exec(outbox.to(email).at(-1)!.text)![1];
      return call("POST", "/signup-requests/redeem-code", { payload: { email, code, request } });
    },
  };

  const groupForm = (email: string) => ({
    email,
    firstName: "Mette",
    lastName: "Hansen",
    groupName: uniq("Familien"),
    groupDescription: "Hele familien.",
    privacyLevel: "secret_group",
  });

  it.each(Object.keys(paths))("%s signs a two-step account in as pending", async (name) => {
    const user = await account();
    await withFactor(user.id);
    const res = await paths[name]!(user);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(res.json().data.twoStepRequired).toBe(true);
    // The answer's person is the identity only: nothing read as a half-signed-in viewer.
    expect(res.json().data.user.id).toBe(user.id);

    const cookie = cookieOf(res);
    const me = await call("GET", "/me", { cookie });
    expect(me.statusCode).toBe(403);
    expect(errorOf(me)?.code).toBe("twoStepRequired");
    const state = await call("GET", "/me/two-step", { cookie });
    expect(state.statusCode).toBe(200);
    expect(state.json().data).toMatchObject({
      enabled: true,
      pending: true,
      factors: [],
      recoveryCodesLeft: null,
      methods: { totp: true, passkey: false },
      live: true,
    });
  });

  /**
   * THE REDEEMS THAT ACT (a group made, a sign-up applied): on a pending
   * session they act on nothing and spend nothing; the same token or code,
   * sent again once the session has passed, acts once.
   */
  const acting: Record<
    string,
    (user: SeededUser) => Promise<{ redeem: (cookie?: string, headers?: Record<string, string>) => Promise<Res>; acted: () => Promise<number> }>
  > = {
    "POST /group-creation-requests/redeem-code": async (user) => {
      const email = user.email.toLowerCase();
      const form = groupForm(email);
      await call("POST", "/group-creation-requests", { payload: form });
      const code = /^(\d{6})$/m.exec(outbox.to(email).at(-1)!.text)![1];
      return {
        redeem: (cookie, headers) =>
          call("POST", "/group-creation-requests/redeem-code", { cookie, headers, payload: { email, code } }),
        acted: async () => (await admin`SELECT 1 FROM groups WHERE name = ${form.groupName}`).length,
      };
    },
    "POST /group-creation-requests/redeem": async (user) => {
      const email = user.email.toLowerCase();
      const form = groupForm(email);
      await call("POST", "/group-creation-requests", { payload: form });
      const token = /\/opret-faellesskab\/bekraeft\/(\S+)/.exec(outbox.to(email).at(-1)!.text)![1];
      return {
        redeem: (cookie, headers) => call("POST", "/group-creation-requests/redeem", { cookie, headers, payload: { token } }),
        acted: async () => (await admin`SELECT 1 FROM groups WHERE name = ${form.groupName}`).length,
      };
    },
    "POST /event-signups/redeem": async (user) => {
      const host = await account();
      const group = await createGroup({ privacyLevel: "private_group", slug: uniq("trin") });
      await createMembership(host.id, group.id, { role: "admin" });
      const event = await call("POST", "/events", {
        cookie: host.cookie,
        payload: {
          title: uniq("tilmelding"),
          startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          groupIds: [group.id],
          isPublic: true,
          openSignup: true,
          signupGroupId: group.id,
        },
      });
      expect(event.statusCode, event.body).toBe(201);
      const eventId = event.json().data.id as number;
      await call("POST", `/events/${eventId}/signups`, {
        payload: { email: user.email, firstName: "Ny", lastName: "Deltager", joinGroup: true },
      });
      const token = /\/tilmelding\/(k[0-9]+\.[a-f0-9]+)/.exec(outbox.to(user.email).at(-1)!.text)![1];
      return {
        redeem: (cookie, headers) => call("POST", "/event-signups/redeem", { cookie, headers, payload: { token } }),
        acted: async () =>
          (await admin`SELECT 1 FROM event_rsvps WHERE event_id = ${eventId} AND user_id = ${user.id}`).length +
          (await admin`SELECT 1 FROM memberships WHERE group_id = ${group.id} AND user_id = ${user.id}`).length +
          (await admin`SELECT 1 FROM held_joins WHERE user_id = ${user.id}`).length,
      };
    },
  };

  it.each(Object.keys(acting))("%s acts on nothing while pending, and once after the second factor", async (name) => {
    const user = await account();
    const { secret } = await enrol(user);
    const flow = await acting[name]!(user);

    const pending = await flow.redeem();
    expect(pending.statusCode, pending.body).toBe(403);
    expect(errorOf(pending)?.code).toBe("twoStepRequired");
    const cookie = cookieOf(pending);
    expect(await flow.acted()).toBe(0);
    expect(errorOf(await call("GET", "/me", { cookie }))?.code).toBe("twoStepRequired");

    const code = await freshCode(user.id, secret);
    expect((await call("POST", "/two-step/verify", { cookie, payload: { method: "totp", code } })).statusCode).toBe(200);
    const done = await flow.redeem(cookie);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().data.twoStepRequired).toBe(false);
    expect(await flow.acted()).toBeGreaterThan(0);
    const once = await flow.acted();
    // Spent now: a third press acts no more.
    expect((await flow.redeem(cookieOf(done))).statusCode).toBeGreaterThanOrEqual(400);
    expect(await flow.acted()).toBe(once);
  });

  /**
   * WHOSE STAMP A REDEEM CARRIES OVER (`startSession`'s `carryTwoStep`): only
   * a full session of the SAME account, of the SAME kind. The account's own
   * web session, sent from the browser, carries it (the control); another
   * account's full session, or the account's web session sent without an
   * `Origin` (the app's kind), does not.
   */
  it.each(Object.keys(acting))("%s carries the stamp of the account's own web session", async (name) => {
    const user = await account();
    await enrol(user);
    const flow = await acting[name]!(user);
    const res = await flow.redeem(user.cookie, BROWSER);
    expect(res.statusCode, res.body).toBe(200);
    expect(await flow.acted()).toBeGreaterThan(0);
  });

  it.each(Object.keys(acting))("%s carries no stamp from another account's full session", async (name) => {
    const user = await account();
    await enrol(user);
    const other = await account();
    await enrol(other);
    const flow = await acting[name]!(user);
    const res = await flow.redeem(other.cookie, BROWSER);
    expect(errorOf(res)?.code, res.body).toBe("twoStepRequired");
    expect(await flow.acted()).toBe(0);
  });

  it.each(Object.keys(acting))("%s carries no stamp from a web session to the app's kind", async (name) => {
    const user = await account();
    await enrol(user);
    const flow = await acting[name]!(user);
    const res = await flow.redeem(user.cookie);
    expect(errorOf(res)?.code, res.body).toBe("twoStepRequired");
    expect(await flow.acted()).toBe(0);
  });

  it("lets a pending session unregister its own device as it signs out, and nobody else's", async () => {
    const user = await account();
    await withFactor(user.id);
    const other = await account();
    const row = async (userId: number) =>
      Number(
        (await admin<{ id: string }[]>`
          INSERT INTO expo_push_subscriptions (user_id, expo_token)
          VALUES (${userId}, ${`ExponentPushToken[${uniq("t")}]`}) RETURNING id`)[0]!.id,
      );
    const mine = await row(user.id);
    const theirs = await row(other.id);
    const cookie = cookieOf(await paths["POST /sessions"]!(user));

    expect((await call("DELETE", `/me/push-subscriptions/expo_${mine}`, { cookie })).statusCode).toBe(204);
    expect((await call("DELETE", `/me/push-subscriptions/expo_${theirs}`, { cookie })).statusCode).toBe(204);
    const left = await admin<{ id: string }[]>`
      SELECT id FROM expo_push_subscriptions WHERE id IN (${mine}, ${theirs})`;
    expect(left.map((r) => Number(r.id))).toEqual([theirs]);
    // Still pending for everything else.
    expect(errorOf(await call("GET", "/me", { cookie }))?.code).toBe("twoStepRequired");
    expect(errorOf(await call("GET", "/me/push-subscriptions", { cookie }))?.code).toBe("twoStepRequired");
  });

  it("signs an account without two-step in as before", async () => {
    const user = await account();
    const res = await paths["POST /sessions"]!(user);
    expect(res.json().data.twoStepRequired).toBe(false);
    expect((await call("GET", "/me", { cookie: cookieOf(res) })).statusCode).toBe(200);
  });

  it("refuses an installed app that cannot ask for the code, and spends nothing", async () => {
    const user = await account();
    await withFactor(user.id);
    const before = await admin`SELECT 1 FROM sessions WHERE user_id = ${user.id}`;
    const old = await call("POST", "/sessions", {
      client: "theta-mobile/1",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(old.statusCode).toBe(403);
    expect(errorOf(old)).toMatchObject({ code: "appUpdateRequired", message: "Opdater Theta-appen for at logge ind." });
    expect(await admin`SELECT 1 FROM sessions WHERE user_id = ${user.id}`).toHaveLength(before.length);
    const updated = await call("POST", "/sessions", {
      client: "theta-mobile/2",
      payload: { login: user.email, password: PASSWORD },
    });
    expect(updated.statusCode, updated.body).toBe(201);
    expect(updated.json().data.twoStepRequired).toBe(true);
  });

  it("passes with the app's code, once: the same code is refused the second time", async () => {
    const user = await account();
    const { secret } = await enrol(user);
    const signedIn = await paths["POST /sessions"]!(user);
    const bearer = signedIn.json().data.token as string;
    const code = await freshCode(user.id, secret);
    const passed = await call("POST", "/two-step/verify", { bearer, payload: { method: "totp", code } });
    expect(passed.statusCode, passed.body).toBe(200);
    expect(passed.json().data).toMatchObject({ pending: false, enabled: true });
    expect((await call("GET", "/me", { bearer })).statusCode).toBe(200);

    // Another session, the same code in the same 30 seconds: refused.
    const second = (await paths["POST /sessions"]!(user)).json().data.token as string;
    const replay = await call("POST", "/two-step/verify", { bearer: second, payload: { method: "totp", code } });
    expect(replay.statusCode).toBe(422);
    expect(errorOf(replay)?.fields?.[0]?.path).toBe("code");
  });

  it("passes with a recovery code, spends it, and mails how many are left", async () => {
    const user = await account();
    const { recoveryCodes } = await enrol(user);
    outbox.clear();
    const cookie = cookieOf(await paths["POST /sessions"]!(user));
    const code = recoveryCodes[3]!.toUpperCase().replace("-", " ");
    const passed = await call("POST", "/two-step/verify", { cookie, payload: { method: "recoveryCode", code } });
    expect(passed.statusCode, passed.body).toBe(200);
    expect(passed.json().data.recoveryCodesLeft).toBe(9);
    expect(outbox.ofKind("two_step_changed")).toHaveLength(1);
    expect(outbox.ofKind("two_step_changed")[0]!.text).toContain("9");

    const again = cookieOf(await paths["POST /sessions"]!(user));
    const spent = await call("POST", "/two-step/verify", { cookie: again, payload: { method: "recoveryCode", code } });
    expect(spent.statusCode).toBe(422);
  });

  it("lets one of two concurrent spends of the same recovery code win", async () => {
    const user = await account();
    const { recoveryCodes } = await enrol(user);
    const [a, b] = [
      cookieOf(await paths["POST /sessions"]!(user)),
      cookieOf(await paths["POST /sessions"]!(user)),
    ];
    const code = recoveryCodes[0]!;
    const answers = await Promise.all(
      [a, b].map((cookie) => call("POST", "/two-step/verify", { cookie, payload: { method: "recoveryCode", code } })),
    );
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 422]);
    expect((await call("GET", "/me/two-step", { cookie: user.cookie })).json().data.recoveryCodesLeft).toBe(9);
  });

  // Passkeys themselves: test/two-step-passkeys.test.ts (OSO-2224).
  it("refuses the passkey method without a credential", async () => {
    const user = await account();
    await withFactor(user.id);
    const cookie = cookieOf(await paths["POST /sessions"]!(user));
    const res = await call("POST", "/two-step/verify", { cookie, payload: { method: "passkey" } });
    expect(errorOf(res)?.fields?.[0]?.path).toBe("credential");
  });

  it("refuses codes for a day after ten wrong ones, the right one too, and logs it once", async () => {
    const user = await account();
    const { secret } = await enrol(user);
    const cookie = cookieOf(await paths["POST /sessions"]!(user));
    const right = hotp(secret, totpStep(Date.now()) + 1);
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < 10; i += 1) {
      const res = await call("POST", "/two-step/verify", { cookie, payload: { method: "totp", code: wrong } });
      expect(res.statusCode, res.body).toBe(422);
    }
    vi.mocked(openTotpSecret).mockClear();
    const capped = await call("POST", "/two-step/verify", { cookie, payload: { method: "totp", code: right } });
    expect(capped.statusCode).toBe(422);
    // Refused before the key provider was asked to open the secret.
    expect(openTotpSecret).not.toHaveBeenCalled();
    expect(errorOf(capped)?.fields?.[0]?.message).not.toBe(errorOf(await call("GET", "/me", { cookie }))?.message);
    expect((await events(user.id)).filter((e) => e.kind === "two_step_failure_cap_hit")).toHaveLength(1);
    // The window passes.
    await admin`UPDATE two_step_failures SET window_started_at = now() - interval '25 hours' WHERE user_id = ${user.id}`;
    const later = await call("POST", "/two-step/verify", { cookie, payload: { method: "totp", code: await freshCode(user.id, secret) } });
    expect(later.statusCode, later.body).toBe(200);
  });

  /**
   * SIGNING IN NEVER CARRIES A STAMP OVER (review round 2): only the redeems
   * that act ask for it. Holding a full session of the account does not let
   * a password, a reset link or a login code skip the second factor.
   */
  it("asks the second factor of a password reset made while holding a full session", async () => {
    const user = await account();
    await enrol(user);
    const reset = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
    // From the browser: the same kind as the web session held, so only the
    // missing `carryTwoStep` keeps the stamp from carrying over.
    const byReset = await call("POST", "/password-resets/redeem", {
      cookie: user.cookie,
      headers: BROWSER,
      payload: { token: reset, password: "endnu-mere-hemmeligt-456" },
    });
    expect(byReset.statusCode, byReset.body).toBe(200);
    expect(byReset.json().data.twoStepRequired).toBe(true);
    expect((await call("GET", "/me/two-step", { cookie: cookieOf(byReset) })).json().data.pending).toBe(true);
  });

  it("asks the second factor of a login code redeemed while holding a full session", async () => {
    const user = await account();
    await enrol(user);
    await call("POST", "/login-codes", { cookie: user.cookie, payload: { email: user.email } });
    const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1];
    const byCode = await call("POST", "/login-codes/redeem", {
      cookie: user.cookie,
      headers: BROWSER,
      payload: { email: user.email, code },
    });
    expect(byCode.statusCode, byCode.body).toBe(200);
    expect(byCode.json().data.twoStepRequired).toBe(true);
    expect((await call("GET", "/me/two-step", { cookie: cookieOf(byCode) })).json().data.pending).toBe(true);
  });

  it("signs out everywhere else and keeps this session, never for a pending one", async () => {
    const user = await account();
    const other = await signIn(user.id);
    const res = await call("DELETE", "/sessions?scope=others", { cookie: user.cookie });
    expect(res.statusCode, res.body).toBe(204);
    expect((await call("GET", "/me", { cookie: user.cookie })).json().data.id).toBe(user.id);
    expect((await call("GET", "/me", { cookie: other })).json().data).toBeNull();

    await withFactor(user.id);
    const pending = cookieOf(await paths["POST /sessions"]!(user));
    expect(errorOf(await call("DELETE", "/sessions?scope=others", { cookie: pending }))?.code).toBe("twoStepRequired");
    // Signing out is always allowed.
    expect((await call("DELETE", "/sessions/current", { cookie: pending })).statusCode).toBe(204);
  });
});

describe("step-up", () => {
  it("asks again after 15 minutes before a factor goes, and turning off makes the others full", async () => {
    const user = await account();
    const { secret } = await enrol(user);
    const other = cookieOf(await call("POST", "/sessions", { payload: { login: user.email, password: PASSWORD } }));
    const [factor] = await admin<{ id: string }[]>`SELECT id FROM two_step_factors WHERE user_id = ${user.id}`;

    await admin`UPDATE sessions SET two_step_at = now() - interval '16 minutes' WHERE user_id = ${user.id} AND two_step_at IS NOT NULL`;
    clearSessionCache();
    const stale = await call("DELETE", `/me/two-step/factors/${factor!.id}`, { cookie: user.cookie });
    expect(errorOf(stale)?.code).toBe("twoStepStepUpRequired");
    expect((await call("POST", "/me/two-step/recovery-codes", { cookie: user.cookie })).statusCode).toBe(403);
    expect((await call("DELETE", "/me/two-step", { cookie: user.cookie })).statusCode).toBe(403);

    const code = await freshCode(user.id, secret);
    expect((await call("POST", "/two-step/verify", { cookie: user.cookie, payload: { method: "totp", code } })).statusCode).toBe(200);
    const renamed = await call("PATCH", `/me/two-step/factors/${factor!.id}`, { cookie: user.cookie, payload: { name: "Telefon" } });
    expect(renamed.json().data.name).toBe("Telefon");
    const regenerated = await call("POST", "/me/two-step/recovery-codes", { cookie: user.cookie });
    expect(regenerated.json().data.recoveryCodes).toHaveLength(10);
    outbox.clear();
    expect((await call("DELETE", `/me/two-step/factors/${factor!.id}`, { cookie: user.cookie })).statusCode).toBe(204);

    // The last factor: two-step is off, the codes are gone, the other session is full.
    expect(await admin`SELECT 1 FROM two_step_recovery_codes WHERE user_id = ${user.id}`).toHaveLength(0);
    expect((await call("GET", "/me", { cookie: other })).statusCode).toBe(200);
    expect(outbox.ofKind("two_step_changed")).toHaveLength(1);
    expect((await events(user.id)).map((e) => e.kind)).toEqual([
      "two_step_enabled",
      "recovery_codes_regenerated",
      "two_step_disabled",
    ]);
  });

  it("guards the staff acts, and logs them on the person they were done to", async () => {
    const staff = await account({ admin: true });
    const target = await account();
    const { secret } = await enrol(staff);
    await admin`UPDATE sessions SET two_step_at = now() - interval '20 minutes' WHERE user_id = ${staff.id}`;
    clearSessionCache();

    const put = () => call("PUT", `/admin/users/${target.id}/suspension`, { cookie: staff.cookie, payload: { length: "7d" } });
    expect(errorOf(await put())?.code).toBe("twoStepStepUpRequired");
    expect(errorOf(await call("DELETE", `/admin/users/${target.id}/suspension`, { cookie: staff.cookie }))?.code).toBe(
      "twoStepStepUpRequired",
    );
    expect(errorOf(await call("DELETE", `/admin/users/${target.id}`, { cookie: staff.cookie }))?.code).toBe(
      "twoStepStepUpRequired",
    );
    expect(
      errorOf(await call("PUT", `/admin/users/${target.id}/theta-verification`, { cookie: staff.cookie, payload: { note: "Testkonto" } }))?.code,
    ).toBe("twoStepStepUpRequired");
    expect(errorOf(await call("DELETE", `/admin/users/${target.id}/theta-verification`, { cookie: staff.cookie }))?.code).toBe(
      "twoStepStepUpRequired",
    );
    const review = () =>
      call("PUT", `/admin/users/${target.id}/review-account`, { cookie: staff.cookie, payload: { enabled: true } });
    expect(errorOf(await review())?.code).toBe("twoStepStepUpRequired");

    const code = await freshCode(staff.id, secret);
    expect((await call("POST", "/two-step/verify", { cookie: staff.cookie, payload: { method: "totp", code } })).statusCode).toBe(200);
    expect((await put()).statusCode).toBe(200);
    expect((await call("DELETE", `/admin/users/${target.id}/suspension`, { cookie: staff.cookie })).statusCode).toBe(200);
    expect((await call("PUT", `/admin/users/${target.id}/theta-verification`, { cookie: staff.cookie, payload: { note: "Testkonto", confirmedAdult: true } })).statusCode).toBe(200);
    expect((await call("DELETE", `/admin/users/${target.id}/theta-verification`, { cookie: staff.cookie })).statusCode).toBe(200);
    expect((await review()).statusCode).toBe(200);

    expect(await events(target.id)).toEqual([
      { kind: "user_suspended", actorId: staff.id },
      { kind: "user_unsuspended", actorId: staff.id },
      { kind: "theta_verification_granted", actorId: staff.id },
      { kind: "theta_verification_revoked", actorId: staff.id },
      { kind: "review_account_set", actorId: staff.id },
    ]);
    const log = await call("GET", `/admin/users/${target.id}/security-events?limit=2`, { cookie: staff.cookie });
    expect(log.statusCode, log.body).toBe(200);
    expect(log.json().data.map((e: { kind: string }) => e.kind)).toEqual(["review_account_set", "theta_verification_revoked"]);
    expect(log.json().page.nextCursor).toBeTruthy();
    // Not a member's to read.
    const member = await account();
    expect((await call("GET", `/admin/users/${target.id}/security-events`, { cookie: member.cookie })).statusCode).toBe(403);

    // Deleting keeps the line, without the account.
    expect((await call("DELETE", `/admin/users/${target.id}`, { cookie: staff.cookie })).statusCode).toBe(204);
    const [kept] = await admin<{ user_id: string | null }[]>`
      SELECT user_id FROM security_events WHERE kind = 'user_deleted' AND actor_id = ${staff.id} ORDER BY id DESC LIMIT 1`;
    expect(kept).toEqual({ user_id: null });
  });

  it("guards verified names' support acts too, and logs them on the person", async () => {
    const staff = await account({ admin: true });
    const target = await account();
    const { secret } = await enrol(staff);
    // A MitID on the target for support to free (drizzle/0198-0201).
    const hash = `step-up-${target.id}`;
    await admin`INSERT INTO mitid_bindings (cpr_hash, user_id) VALUES (${hash}, ${target.id})`;
    await admin`UPDATE sessions SET two_step_at = now() - interval '20 minutes' WHERE user_id = ${staff.id}`;
    clearSessionCache();

    const nameChange = () => call("POST", `/admin/users/${target.id}/name-changes`, { cookie: staff.cookie, payload: {} });
    const release = () => call("POST", `/admin/users/${target.id}/mitid-release`, { cookie: staff.cookie, payload: {} });
    const legalName = () =>
      call("PUT", `/admin/users/${target.id}/verified-name`, { cookie: staff.cookie, payload: { legalName: "To Mellem Trin" } });
    for (const act of [nameChange, release, legalName]) expect(errorOf(await act())?.code).toBe("twoStepStepUpRequired");

    const code = await freshCode(staff.id, secret);
    expect((await call("POST", "/two-step/verify", { cookie: staff.cookie, payload: { method: "totp", code } })).statusCode).toBe(200);
    for (const act of [nameChange, release]) {
      const res = await act();
      expect(res.statusCode, res.body).toBeLessThan(300);
    }
    const grant = await call("PUT", `/admin/users/${target.id}/theta-verification`, {
      cookie: staff.cookie,
      payload: { note: "Testkonto", confirmedAdult: true },
    });
    expect(grant.statusCode, grant.body).toBe(200);
    const named = await legalName();
    expect(named.statusCode, named.body).toBe(200);

    expect(await events(target.id)).toEqual([
      { kind: "name_change_granted", actorId: staff.id },
      { kind: "mitid_released", actorId: staff.id },
      { kind: "theta_verification_granted", actorId: staff.id },
      { kind: "verified_name_set", actorId: staff.id },
    ]);
  });
});

describe("the enrolment start's own limit", () => {
  beforeAll(() => {
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
  });
  afterAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
  });

  it("charges every start, ten in 15 minutes, then 429", async () => {
    const user = await account();
    const limit = AUTH_LIMITS.twoStepEnrol.perSubject;
    for (let i = 0; i < limit; i += 1) {
      expect((await call("POST", "/me/two-step/totp", { cookie: user.cookie })).statusCode).toBe(201);
    }
    expect((await call("POST", "/me/two-step/totp", { cookie: user.cookie })).statusCode).toBe(429);
  });

  it("leaves the password guesses alone: the eleventh wrong one is still refused", async () => {
    const user = await account();
    const wrongGuess = () =>
      call("POST", "/me/password", {
        cookie: user.cookie,
        payload: { currentPassword: "helt-forkert-kode-1", newPassword: "endnu-mere-hemmeligt-456" },
      });
    for (let i = 0; i < AUTH_LIMITS.passwordChange.perSubject; i += 1) {
      expect((await call("POST", "/me/two-step/totp", { cookie: user.cookie })).statusCode).toBe(201);
      const res = await wrongGuess();
      expect(res.statusCode, res.body).not.toBe(429);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    }
    expect((await wrongGuess()).statusCode).toBe(429);
  });
});

describe("the staff gate (D5)", () => {
  it("masks a staff member without two-step, in the route guard and in the database", async () => {
    const staff = await account({ admin: true });
    const me = (await call("GET", "/me", { cookie: staff.cookie })).json().data;
    expect(me.staffLocked).toBe("enrol");
    expect(me.can.administerSite).toBe(false);
    expect((await call("GET", "/admin/stats", { cookie: staff.cookie })).statusCode).toBe(403);
    expect((await call("GET", "/admin/settings", { cookie: staff.cookie })).statusCode).toBe(403);
    expect((await call("PUT", "/admin/settings", {
      cookie: staff.cookie, payload: { searchProvider: "shadow" },
    })).statusCode).toBe(403);
    // They may still set it up.
    await enrol(staff);
    const after = (await call("GET", "/me", { cookie: staff.cookie })).json().data;
    expect(after.staffLocked).toBeNull();
    expect(after.can.administerSite).toBe(true);
    expect((await call("GET", "/admin/stats", { cookie: staff.cookie })).statusCode).toBe(200);
  });

  it("lasts 7 days on the web and 30 in the app", async () => {
    const staff = await account({ admin: true });
    await enrol(staff);
    const bearer = (await call("POST", "/sessions", { payload: { login: staff.email, password: PASSWORD } })).json().data
      .token as string;
    await stamp(staff.id, "8 days");
    expect((await call("GET", "/me", { cookie: staff.cookie })).json().data.staffLocked).toBe("verify");
    expect((await call("GET", "/me", { bearer })).json().data.staffLocked).toBeNull();
    await stamp(staff.id, "31 days");
    expect((await call("GET", "/me", { bearer })).json().data.staffLocked).toBe("verify");
  });

  it("gives a staff-locked web session's holder no staff session by signing in as the app", async () => {
    const staff = await account({ admin: true });
    await enrol(staff);
    await stamp(staff.id, "8 days");
    expect((await call("GET", "/me", { cookie: staff.cookie })).json().data.staffLocked).toBe("verify");
    // The password, no Origin (an app's sign-in), with the locked web cookie along.
    const res = await call("POST", "/sessions", {
      cookie: staff.cookie,
      payload: { login: staff.email, password: PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().data.twoStepRequired).toBe(true);
    const bearer = res.json().data.token as string;
    expect(errorOf(await call("GET", "/me", { bearer }))?.code).toBe("twoStepRequired");
    expect((await call("GET", "/admin/stats", { bearer })).statusCode).toBe(403);
  });

  it("refuses a masked admin what only staff may read, in the database too", async () => {
    const staff = await account({ admin: true });
    // A members-only sub-group they are not in: only its members, its parent's
    // and platform staff may open it, and the staff arm is `app_is_staff()` in SQL.
    const parent = await createGroup({ privacyLevel: "private_group", slug: uniq("forælder") });
    const secret = await createGroup({
      privacyLevel: "private_group",
      slug: uniq("lukket"),
      parentId: parent.id,
      audience: "members_only",
    });
    // Masked (no two-step from the date on): it is not there.
    expect((await call("GET", `/groups/${secret.id}`, { cookie: staff.cookie })).statusCode).toBe(404);
    // Unmasked (before the date): staff see it.
    twoStepFrom("2999-01-01");
    clearSessionCache();
    expect((await call("GET", `/groups/${secret.id}`, { cookie: staff.cookie })).statusCode).toBe(200);
  });

  it("goes by where the session was minted, not by the carrier a request uses", async () => {
    const staff = await account({ admin: true });
    await enrol(staff);
    // A browser's sign-in: the cookie only, a web session.
    const web = await call("POST", "/sessions", { headers: BROWSER, payload: { login: staff.email, password: PASSWORD } });
    expect(web.statusCode, web.body).toBe(201);
    expect(web.json().data.token).toBeUndefined();
    const webToken = web.cookies.find((c) => c.name === "_t")!.value;
    await stamp(staff.id, "8 days");
    expect((await call("GET", "/me", { bearer: webToken })).json().data.staffLocked).toBe("verify");
  });

  it("is what the database's staff test reads, for the masked request viewer and no other", async () => {
    const staff = await account({ admin: true });
    const isStaff = (viewer: { isStaff: boolean; staffMasked?: boolean }) =>
      withData({ id: staff.id, ...viewer }, async (ctx) =>
        (await ctx.tx.execute<{ s: boolean }>(sql`SELECT app_is_staff() AS s`))[0]!.s,
      );
    // A request whose staff flags were masked: the database masks them too.
    expect(await isStaff({ isStaff: false, staffMasked: true })).toBe(false);
    // A job running as the person (no mask on its viewer) reads the flags, as before 0206.
    expect(await isStaff({ isStaff: false })).toBe(true);
    expect(await isStaff({ isStaff: true })).toBe(true);
  });
});
