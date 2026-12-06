import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { ANONYMOUS, withData } from "../src/data/context.ts";
import { callsRepo, notificationsRepo } from "../src/data/index.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * SUSPENDING AN ACCOUNT — OSO-1596. Theta's site admins suspend a person
 * until they lift it: every session ends, no sign-in mints a new one, push
 * stops, and the person is mailed once. Nobody else may, and a site admin
 * cannot be suspended.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const PASSWORD = "hemmeligt-og-langt-123";

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
let otherStaff: SeededUser;
let siteModerator: SeededUser;
let groupAdmin: SeededUser;
let passwordHash: string;
const cookies: Record<number, string> = {};

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  passwordHash = await hashPassword(PASSWORD);
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  otherStaff = await createUser({ name: "Staff Søren", admin: true });
  siteModerator = await createUser({ name: "Site Moderator" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  for (const u of [staff, otherStaff, siteModerator, groupAdmin]) cookies[u.id] = await signIn(u.id);
});

beforeEach(() => {
  outbox.clear();
  resetAuthRateLimits();
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

const person = () => createUser({ name: "Anmeldt Person", active: true, passwordAlgorithm: "argon2id", passwordHash });

function req(method: "GET" | "POST" | "PUT", url: string, cookie: string | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(cookie ? { cookie } : {}), "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const suspend = (target: SeededUser, suspended: boolean, by: SeededUser = staff) =>
  req("PUT", `/admin/users/${target.id}/suspended`, cookies[by.id]!, { suspended });

const me = async (headers: Record<string, string>) =>
  (await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, ...headers } })).json<{ data: unknown }>().data;

const passwordSignIn = (user: SeededUser) =>
  app.inject({
    method: "POST",
    url: "/api/v1/sessions",
    headers: { ...CLIENT, "content-type": "application/json" },
    payload: { login: user.email, password: PASSWORD },
  });

async function codeSignIn(user: SeededUser) {
  await app.inject({ method: "POST", url: "/api/v1/login-codes", headers: CLIENT, payload: { email: user.email } });
  const code = /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1]!;
  return app.inject({
    method: "POST",
    url: "/api/v1/login-codes/redeem",
    headers: CLIENT,
    payload: { email: user.email, code },
  });
}

describe("PUT /admin/users/:id/suspended", () => {
  it("is for site admins only", async () => {
    const target = await person();
    expect((await req("PUT", `/admin/users/${target.id}/suspended`, null, { suspended: true })).statusCode).toBe(401);
    for (const who of [siteModerator, groupAdmin]) {
      expect((await suspend(target, true, who)).statusCode).toBe(403);
    }
    expect((await admin`SELECT suspended_till FROM users WHERE id = ${target.id}`)[0]!.suspended_till).toBeNull();
  });

  it("refuses a site admin, the caller included, and an unknown user", async () => {
    expect((await suspend(otherStaff, true)).statusCode).toBe(409);
    expect((await suspend(staff, true)).statusCode).toBe(409);
    expect((await req("PUT", "/admin/users/999999999/suspended", cookies[staff.id]!, { suspended: true })).statusCode).toBe(404);
    expect(outbox.all).toEqual([]);
  });

  it("ends every session, web and app, mails the person once, and says so in the lookup", async () => {
    const target = await person();
    const cookie = await signIn(target.id);
    const app2 = await passwordSignIn(target);
    const bearer = app2.json<{ data: { token: string } }>().data.token;
    expect(await me({ cookie })).not.toBeNull();
    expect(await me({ authorization: `Bearer ${bearer}` })).not.toBeNull();

    const res = await suspend(target, true);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ id: target.id, suspended: true, siteAdmin: false });

    expect(await me({ cookie })).toBeNull();
    expect(await me({ authorization: `Bearer ${bearer}` })).toBeNull();
    const live = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM sessions WHERE user_id = ${target.id} AND revoked_at IS NULL`;
    expect(live[0]!.n).toBe(0);

    const mails = outbox.ofKind("account_suspended");
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(target.email);
    expect(mails[0]!.text).toContain("svar på denne mail");
    expect(mails[0]!.text).not.toContain("—");

    // Again: nothing changes and nobody is mailed twice.
    expect((await suspend(target, true)).statusCode).toBe(200);
    expect(outbox.ofKind("account_suspended")).toHaveLength(1);

    const lookup = await req("GET", `/admin/users/lookup?q=${target.id}`, cookies[staff.id]!);
    expect(lookup.json().data).toMatchObject({ suspended: true, siteAdmin: false });
  });

  it("refuses every sign-in while suspended, and lifting it lets them in again", async () => {
    const target = await person();
    await suspend(target, true);

    expect((await passwordSignIn(target)).statusCode).toBe(401);
    expect((await codeSignIn(target)).statusCode).toBe(401);
    // Signing up again with the same address lands on the same account, which may not sign in.
    const signup = await app.inject({
      method: "POST",
      url: "/api/v1/signup-requests",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { firstName: "Ny", lastName: "Konto", email: target.email, password: PASSWORD },
    });
    expect(signup.statusCode).toBe(202);
    const code = /^(\d{6})$/m.exec(outbox.to(target.email).at(-1)!.text)![1]!;
    const redeemed = await app.inject({
      method: "POST",
      url: "/api/v1/signup-requests/redeem-code",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { email: target.email, code, request: signup.json().data.request },
    });
    expect(redeemed.statusCode).toBe(401);
    expect((await admin`SELECT count(*)::int AS n FROM users WHERE lower(email) = lower(${target.email})`)[0]!.n).toBe(1);
    expect((await admin`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${target.id} AND revoked_at IS NULL`)[0]!.n).toBe(0);

    outbox.clear();
    const lifted = await suspend(target, false);
    expect(lifted.json().data.suspended).toBe(false);
    // Lifting mails nothing; the person just signs in.
    expect(outbox.ofKind("account_suspended")).toEqual([]);
    expect((await passwordSignIn(target)).statusCode).toBe(201);
    expect((await codeSignIn(target)).statusCode).toBe(200);
  });

  it("silences push and VoIP rings while suspended and keeps the registrations for after", async () => {
    const target = await person();
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
      VALUES (${target.id}, ${`ExponentPushToken[${uniq("t")}]`}, 'ios')`;
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
      VALUES (${target.id}, ${`https://push.example.test/${uniq("e")}`}, 'p', 'a')`;
    await admin`
      INSERT INTO apns_voip_tokens (user_id, token, env)
      VALUES (${target.id}, ${uniq("voip")}, 'sandbox')`;
    const targets = () => withData(ANONYMOUS, (ctx) => notificationsRepo.pushTargetsForJob(ctx, target.id));
    const voip = () => withData(ANONYMOUS, (ctx) => callsRepo.voipTokensForJob(ctx, target.id));

    await suspend(target, true);
    expect(await targets()).toMatchObject({ web: [], expo: [] });
    expect(await voip()).toEqual([]);

    await suspend(target, false);
    const back = await targets();
    expect(back.web).toHaveLength(1);
    expect(back.expo).toHaveLength(1);
    expect(await voip()).toHaveLength(1);
  });
});

describe("a reported group's admins on /admin/reports", () => {
  it("lists them with whether each is suspended or a site admin", async () => {
    const group = await createGroup({ privacyLevel: "secret_group", slug: uniq("suspend") });
    const owner = await person();
    const member = await person();
    const reporter = await person();
    await createMembership(owner.id, group.id, { role: "admin" });
    await createMembership(otherStaff.id, group.id, { role: "admin" });
    await createMembership(member.id, group.id);
    await createMembership(reporter.id, group.id);
    const filed = await req("POST", `/groups/${group.id}/reports`, await signIn(reporter.id), { reason: "spam" });
    expect(filed.statusCode, filed.body).toBe(201);
    await suspend(owner, true);

    const list = await req("GET", "/admin/group-reports", cookies[staff.id]!);
    const row = list.json<{ data: { group: { id: number } | null; admins: unknown[] }[] }>().data.find(
      (r) => r.group?.id === group.id,
    );
    expect(row?.admins).toHaveLength(2);
    expect(row?.admins).toEqual(
      expect.arrayContaining([
        { user: expect.objectContaining({ id: owner.id }), suspended: true, siteAdmin: false },
        { user: expect.objectContaining({ id: otherStaff.id }), suspended: false, siteAdmin: true },
      ]),
    );
  });
});
