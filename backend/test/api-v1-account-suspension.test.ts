import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
 * WHAT A STAFF SUSPENSION STOPS BESIDES SIGN-IN (OSO-1596). The route and the
 * sessions are pinned in api-v1-admin-users.test.ts; here: the person is
 * mailed that they are suspended and until when, push and VoIP rings stop
 * while it lasts, and a reported group's admins are listed on /admin/reports
 * so staff can open them on /admin/brugere. The App API, OIDC and the
 * notification mails are pinned in their own files.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
let otherStaff: SeededUser;
let staffCookie: string;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  otherStaff = await createUser({ name: "Staff Søren", admin: true });
  staffCookie = await signIn(staff.id);
});

beforeEach(() => outbox.clear());

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "POST" | "PUT" | "DELETE", url: string, cookie: string, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie, "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const person = () => createUser({ name: "Anmeldt Person" });
const suspend = (target: SeededUser, length: "7d" | "30d" | "untilLifted") =>
  req("PUT", `/admin/users/${target.id}/suspension`, staffCookie, { length });
const lift = (target: SeededUser) => req("DELETE", `/admin/users/${target.id}/suspension`, staffCookie);

describe("the mail to the suspended person", () => {
  it("says they are suspended and until when, and goes again only when the end changes", async () => {
    const target = await person();
    expect((await suspend(target, "7d")).statusCode).toBe(200);
    let mails = outbox.ofKind("account_suspended");
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(target.email);
    expect(mails[0]!.subject).toBe("Din konto på Theta er suspenderet");
    expect(mails[0]!.text).toMatch(/Suspenderingen varer til \d+\. \w+/);
    expect(mails[0]!.text).toContain("svar på denne mail");
    expect(mails[0]!.text).not.toContain("—");

    // A new end is news to them.
    expect((await suspend(target, "untilLifted")).statusCode).toBe(200);
    mails = outbox.ofKind("account_suspended");
    expect(mails).toHaveLength(2);
    expect(mails[1]!.text).toContain("Suspenderingen varer, til Thetas team ophæver den.");

    // The same end again is not.
    expect((await suspend(target, "untilLifted")).statusCode).toBe(200);
    expect(outbox.ofKind("account_suspended")).toHaveLength(2);

    // Lifting mails nothing; the person just signs in.
    expect((await lift(target)).statusCode).toBe(200);
    expect(outbox.ofKind("account_suspended")).toHaveLength(2);
  });

  it("is not sent when the suspension is refused", async () => {
    expect((await suspend(otherStaff, "7d")).statusCode).toBe(409);
    expect(outbox.all).toEqual([]);
  });
});

describe("push and VoIP while suspended", () => {
  it("are silent, and the registrations are kept for after", async () => {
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

    await suspend(target, "30d");
    expect(await targets()).toMatchObject({ web: [], expo: [] });
    expect(await voip()).toEqual([]);

    await lift(target);
    const back = await targets();
    expect(back.web).toHaveLength(1);
    expect(back.expo).toHaveLength(1);
    expect(await voip()).toHaveLength(1);
  });
});

describe("a reported group's admins on /admin/reports", () => {
  it("are listed with the report, and not a plain member", async () => {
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

    const list = await req("GET", "/admin/group-reports", staffCookie);
    expect(list.statusCode, list.body).toBe(200);
    const row = list
      .json<{ data: { group: { id: number } | null; admins: { id: number; name: string }[] }[] }>()
      .data.find((r) => r.group?.id === group.id);
    expect(row?.admins.map((a) => a.id).sort()).toEqual([owner.id, otherStaff.id].sort());
    expect(row?.admins.every((a) => typeof a.name === "string")).toBe(true);
  });
});

describe("sign-in mails while suspended", () => {
  it("sends no login code and no password reset, and answers 202 as for any address", async () => {
    const target = await person();
    expect((await suspend(target, "7d")).statusCode).toBe(200);
    outbox.clear();

    const code = await req("POST", "/login-codes", "", { email: target.email });
    const reset = await req("POST", "/password-resets", "", { login: target.email });
    expect(code.statusCode).toBe(202);
    expect(reset.statusCode).toBe(202);
    expect(outbox.to(target.email)).toHaveLength(0);

    expect((await lift(target)).statusCode).toBe(200);
    expect((await req("POST", "/login-codes", "", { email: target.email })).statusCode).toBe(202);
    expect(outbox.to(target.email).length).toBeGreaterThan(0);
  });
});
