import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * SUSPEND OR BAN AN ACCOUNT FROM /admin (drizzle/0183).
 *
 * A suspension is for some days and ends by itself; a ban is for good. Both
 * sign the person out everywhere and refuse a new sign-in, and the person is
 * emailed the end (or the ban) and the reason. Staff only; not yourself, not
 * another administrator. The MitID side of a ban is in api-v1-auth.test.ts.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  staff = await createUser({ name: "Staff Sigrid", admin: true });
});

beforeEach(() => outbox.clear());

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

async function as(who: SeededUser, method: "GET" | "POST" | "DELETE", url: string, payload?: object) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: await signIn(who.id) },
    ...(payload ? { payload } : {}),
  });
}

const suspensionOf = async (who: SeededUser) =>
  (await as(staff, "GET", `/admin/users/lookup?q=${who.id}`)).json<{ data: { suspension: Record<string, unknown> | null } }>().data
    .suspension;

describe("Suspendér", () => {
  it("shuts the account out for the days given, signs it out, emails the end and the reason", async () => {
    const person = await createUser({ name: "Knud Kunde" });
    const cookie = await signIn(person.id);
    expect((await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie } })).json().data).not.toBeNull();

    const res = await as(staff, "POST", `/admin/users/${person.id}/suspension`, {
      kind: "suspension",
      days: 7,
      reason: "Hadtale i Vitser",
    });
    expect(res.statusCode).toBe(200);
    const suspension = res.json<{ data: { suspension: { kind: string; till: string; reason: string } } }>().data.suspension;
    expect(suspension).toMatchObject({ kind: "suspension", reason: "Hadtale i Vitser" });
    const days = (Date.parse(suspension.till) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    // The session they held no longer works, and a new one cannot be had.
    expect((await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie } })).json().data).toBeNull();
    await expect(signIn(person.id)).resolves.toBeDefined();
    const again = await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie: await signIn(person.id) } });
    expect(again.json().data).toBeNull();

    const mail = outbox.ofKind("account_suspended");
    expect(mail.map((m) => m.to)).toEqual([person.email]);
    expect(mail[0]!.subject).toBe("Din konto på Theta er suspenderet");
    expect(mail[0]!.text).toContain("Hadtale i Vitser");
    expect(mail[0]!.text).toContain("indtil");
  });

  it("ends by itself", async () => {
    const person = await createUser();
    await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "suspension", days: 1, reason: "Spam" });
    await admin`UPDATE users SET suspended_till = now() - interval '1 minute' WHERE id = ${person.id}`;
    expect(await suspensionOf(person)).toBeNull();
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie: await signIn(person.id) } });
    expect(me.json().data).not.toBeNull();
  });
});

describe("Udeluk", () => {
  it("is for good, replaces a suspension, and says so in the email", async () => {
    const person = await createUser();
    await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "suspension", days: 3, reason: "Spam" });
    outbox.clear();
    const res = await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "ban", reason: "Trusler" });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { suspension: { kind: string; till: string } } }>().data.suspension).toMatchObject({
      kind: "ban",
      till: "9999-12-31T00:00:00.000Z",
    });
    const rows = await admin<{ kind: string; lifted: boolean }[]>`
      SELECT kind, lifted_at IS NOT NULL AS lifted FROM account_suspensions WHERE user_id = ${person.id} ORDER BY created_at`;
    expect(rows).toEqual([
      { kind: "suspension", lifted: true },
      { kind: "ban", lifted: false },
    ]);
    const [mail] = outbox.ofKind("account_suspended");
    expect(mail!.subject).toBe("Du er udelukket fra Theta");
    expect(mail!.text).toContain("Trusler");
  });
});

describe("Ophæv", () => {
  it("lets them sign in again, emails nobody, and is a 409 when nothing is in force", async () => {
    const person = await createUser();
    await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "ban", reason: "Trusler" });
    outbox.clear();
    const res = await as(staff, "DELETE", `/admin/users/${person.id}/suspension`);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { suspension: unknown } }>().data.suspension).toBeNull();
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie: await signIn(person.id) } });
    expect(me.json().data).not.toBeNull();
    expect(outbox.ofKind("account_suspended")).toHaveLength(0);
    expect((await as(staff, "DELETE", `/admin/users/${person.id}/suspension`)).statusCode).toBe(409);
  });

  it("shows a suspension set by hand before the record, as a ban when it runs to 9999", async () => {
    const person = await createUser();
    await admin`UPDATE users SET suspended_till = '9999-12-31' WHERE id = ${person.id}`;
    expect(await suspensionOf(person)).toMatchObject({ kind: "ban", reason: null, since: null });
    expect((await as(staff, "DELETE", `/admin/users/${person.id}/suspension`)).statusCode).toBe(200);
  });
});

describe("who and whom", () => {
  it("is the staff's alone, and refuses yourself and another administrator", async () => {
    const person = await createUser();
    const other = await createUser();
    const otherStaff = await createUser({ admin: true });
    const body = { kind: "suspension", days: 1, reason: "x" };
    expect((await as(other, "POST", `/admin/users/${person.id}/suspension`, body)).statusCode).toBe(403);
    expect((await as(staff, "POST", `/admin/users/${staff.id}/suspension`, body)).statusCode).toBe(409);
    expect((await as(staff, "POST", `/admin/users/${otherStaff.id}/suspension`, body)).statusCode).toBe(409);
    expect((await as(staff, "POST", `/admin/users/999999999/suspension`, body)).statusCode).toBe(404);
  });

  it("wants days for a suspension and a reason for both", async () => {
    const person = await createUser();
    expect((await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "suspension", reason: "x" })).statusCode).toBe(422);
    expect((await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "ban", reason: " " })).statusCode).toBe(422);
    expect((await as(staff, "POST", `/admin/users/${person.id}/suspension`, { kind: "suspension", days: 400, reason: "x" })).statusCode).toBe(422);
  });
});
