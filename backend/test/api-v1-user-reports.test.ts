import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { buildServer } from "../src/server.ts";
import { resetConfig } from "../src/config.ts";
import { withViewer } from "../src/db/rls.ts";
import { userReportsRepo, withData } from "../src/data/index.ts";
import { runOperatorDigestJob } from "../src/modules/notifications/operator-digest.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * ANMELD EN PERSON: from a profile, to Theta's site admins only. One open
 * report per reporter per person, 20 a day; the staff close every open report
 * on a person with one verdict. The operator's morning mail counts them per
 * reason, and names nobody.
 */

const OPERATOR = "operator@theta.test";
const configured = process.env.THETA_FEEDBACK_NOTIFY_TO;
let outbox: MailOutbox;

let app: FastifyInstance;
let staff: SeededUser;
let siteModerator: SeededUser;
let reporter: SeededUser;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  process.env.THETA_FEEDBACK_NOTIFY_TO = OPERATOR;
  resetConfig();
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  siteModerator = await createUser({ name: "Site Moderator" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  reporter = await createUser({ name: "Anmelder Anne" });
  for (const u of [staff, siteModerator, reporter]) cookies[u.id] = await signIn(u.id);
});

afterAll(async () => {
  restoreMailOutbox();
  if (configured === undefined) delete process.env.THETA_FEEDBACK_NOTIFY_TO;
  else process.env.THETA_FEEDBACK_NOTIFY_TO = configured;
  resetConfig();
  await app.close();
  await closeFactories();
});

async function person(name = "Anmeldt Anders"): Promise<SeededUser> {
  const u = await createUser({ name });
  cookies[u.id] = await signIn(u.id);
  return u;
}

function req(method: "GET" | "POST" | "PATCH", url: string, who: SeededUser | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who.id]! } : {}), "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;
const report = (who: SeededUser | null, subject: { id: number }, body: unknown = { reason: "impersonation", text: "Falsk profil" }) =>
  req("POST", `/users/${subject.id}/reports`, who, body);
const idsOf = async (subject: { id: number }) =>
  (await admin<{ id: string }[]>`SELECT id FROM user_reports WHERE reported_user_id = ${subject.id} ORDER BY created_at, id`).map(
    (r) => Number(r.id),
  );

describe("filing", () => {
  it("refuses somebody signed out", async () => {
    expect((await report(null, await person())).statusCode).toBe(401);
  });

  it("refuses a reason outside the fixed four", async () => {
    expect((await report(reporter, await person(), { reason: "boring" })).statusCode).toBe(422);
  });

  it("takes a report, one open per reporter per person", async () => {
    const subject = await person();
    const res = await report(reporter, subject);
    expect(res.statusCode).toBe(201);
    expect(dataOf(res)).toMatchObject({ status: "pending" });
    const dup = await report(reporter, subject, { reason: "spam" });
    expect(dup.statusCode).toBe(409);
    expect(JSON.parse(dup.body).error.message).toBe("Du har allerede anmeldt personen. Thetas team kigger på det.");
    // Somebody else may report the same person.
    expect((await report(await person("Anden Anmelder"), subject, { reason: "hateful" })).statusCode).toBe(201);
  });

  it("refuses reporting yourself", async () => {
    const res = await report(reporter, reporter);
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.message).toBe("Du kan ikke anmelde dig selv.");
  });

  it("is a 404 for a person the reporter cannot see: missing, erased or a staged invite", async () => {
    expect((await report(reporter, { id: 123456789012345 })).statusCode).toBe(404);
    const erased = await person();
    await admin`UPDATE users SET deleted_at = now() WHERE id = ${erased.id}`;
    expect((await report(reporter, erased)).statusCode).toBe(404);
    const staged = await person();
    await admin`UPDATE users SET staged = true WHERE id = ${staged.id}`;
    expect((await report(reporter, staged)).statusCode).toBe(404);
  });

  it("caps a reporter at 20 a day", async () => {
    const busy = await person("Travl Trine");
    const subjects = await Promise.all(Array.from({ length: 19 }, () => createUser({ name: "Nogen" })));
    await admin`
      INSERT INTO user_reports (reported_user_id, reported_by_id, reason)
      SELECT unnest(${subjects.map((s) => s.id)}::bigint[]), ${busy.id}, 'spam'`;
    expect((await report(busy, await person())).statusCode).toBe(201);
    const capped = await report(busy, await person());
    expect(capped.statusCode).toBe(429);
    expect(JSON.parse(capped.body).error.code).toBe("rateLimited");
  });

  it("is open to an unverified account once verification is required, as a group report", async () => {
    process.env.THETA_VERIFICATION_REQUIRED_FROM = "2020-01-01";
    resetConfig();
    try {
      expect((await report(reporter, await person())).statusCode).toBe(201);
    } finally {
      delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
      resetConfig();
    }
  });

  it("does not let the reporter change or delete their report under RLS, nor the person reported read it", async () => {
    const subject = await person();
    expect((await report(reporter, subject)).statusCode).toBe(201);
    const changed = await withViewer(reporter.id, (tx) =>
      tx.execute(sql`UPDATE user_reports SET status = 'dismissed' WHERE reported_user_id = ${subject.id} RETURNING id`),
    );
    expect([...(changed as unknown as unknown[])]).toHaveLength(0);
    const deleted = await withViewer(reporter.id, (tx) =>
      tx.execute(sql`DELETE FROM user_reports WHERE reported_user_id = ${subject.id} RETURNING id`),
    );
    expect([...(deleted as unknown as unknown[])]).toHaveLength(0);
    const seen = await withViewer(reporter.id, (tx) =>
      tx.execute(sql`SELECT status FROM user_reports WHERE reported_user_id = ${subject.id}`),
    );
    expect([...(seen as unknown as { status: string }[])].map((r) => r.status)).toEqual(["pending"]);
    const bySubject = await withViewer(subject.id, (tx) =>
      tx.execute(sql`SELECT id FROM user_reports WHERE reported_user_id = ${subject.id}`),
    );
    expect([...(bySubject as unknown as unknown[])]).toHaveLength(0);
  });

  it("tells the person reported nothing", async () => {
    const subject = await person();
    expect((await report(reporter, subject)).statusCode).toBe(201);
    const [counted] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${subject.id}`;
    expect(counted?.n).toBe(0);
  });
});

describe("the staff queue", () => {
  it("is site admins only", async () => {
    for (const who of [reporter, siteModerator]) {
      expect((await req("GET", "/admin/user-reports", who)).statusCode).toBe(403);
      expect((await req("GET", "/admin/user-reports/counts", who)).statusCode).toBe(403);
    }
    const subject = await person();
    expect((await report(reporter, subject)).statusCode).toBe(201);
    const [id] = await idsOf(subject);
    expect((await req("PATCH", `/admin/user-reports/${id}`, reporter, { status: "handled" })).statusCode).toBe(403);
  });

  it("lists a report with the person, reason, text and reporter, and counts people", async () => {
    const subject = await person("Falsk Frederik");
    expect((await report(reporter, subject, { reason: "hateful", text: "  Grimt  " })).statusCode).toBe(201);
    expect((await report(await person(), subject, { reason: "spam" })).statusCode).toBe(201);

    const list = await req("GET", "/admin/user-reports", staff);
    expect(list.statusCode).toBe(200);
    const rows = JSON.parse(list.body).data.filter((r: { reportedUser: { id: number } | null }) => r.reportedUser?.id === subject.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      reason: "hateful",
      text: "Grimt",
      status: "pending",
      reportedUser: { id: subject.id, name: "Falsk Frederik" },
      reportedBy: { id: reporter.id },
      handledBy: null,
      can: { resolve: true },
    });

    const counts = await req("GET", "/admin/user-reports/counts", staff);
    const [pending] = await admin<{ n: number }[]>`
      SELECT count(DISTINCT reported_user_id)::int AS n FROM user_reports WHERE status = 'pending'`;
    expect(dataOf(counts).pending).toBe(pending!.n);
  });

  it("closes every open report on the person with one verdict, and lets them report again", async () => {
    const subject = await person();
    const other = await person();
    expect((await report(reporter, subject)).statusCode).toBe(201);
    expect((await report(other, subject, { reason: "spam" })).statusCode).toBe(201);
    const [first, second] = await idsOf(subject);

    // Not accepted: `pending` is no way back.
    expect((await req("PATCH", `/admin/user-reports/${first}`, staff, { status: "pending" })).statusCode).toBe(422);

    const res = await req("PATCH", `/admin/user-reports/${first}`, staff, { status: "handled", note: "Konto lukket" });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ id: first, status: "handled", note: "Konto lukket", handledBy: { id: staff.id }, can: { resolve: false } });
    const rows = await admin<{ status: string; note: string; handled_by_id: string }[]>`
      SELECT status, note, handled_by_id FROM user_reports WHERE reported_user_id = ${subject.id}`;
    expect(rows.map((r) => [r.status, r.note, Number(r.handled_by_id)])).toEqual([
      ["handled", "Konto lukket", staff.id],
      ["handled", "Konto lukket", staff.id],
    ]);
    // Closed stays closed, the other report with it.
    expect((await req("PATCH", `/admin/user-reports/${second}`, staff, { status: "dismissed" })).statusCode).toBe(409);
    // Nobody hears about it.
    const [counted] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id IN (${subject.id}, ${reporter.id}, ${other.id})`;
    expect(counted?.n).toBe(0);
    // Closed, the same person may report again.
    expect((await report(reporter, subject)).statusCode).toBe(201);
  });

  // Two staff ruling on two reports of one person at once: A has locked and closed both and holds its
  // transaction; B's PATCH waits on the lock, then finds its report closed: one 200, one 409.
  it("lets only one of two simultaneous verdicts on one person through", async () => {
    const subject = await person();
    expect((await report(reporter, subject)).statusCode).toBe(201);
    expect((await report(await person(), subject, { reason: "spam" })).statusCode).toBe(201);
    const [first, second] = await idsOf(subject);
    const staff2 = await createUser({ name: "Staff Søren", admin: true });
    cookies[staff2.id] = await signIn(staff2.id);

    let commitA!: () => void;
    const held = new Promise<void>((resolve) => (commitA = resolve));
    let closedA!: () => void;
    const aClosed = new Promise<void>((resolve) => (closedA = resolve));
    const a = withData({ id: staff.id, isStaff: true }, async (ctx) => {
      const ok = await userReportsRepo.resolvePendingFor(ctx, { id: first!, reportedUserId: subject.id }, staff.id, "handled", null);
      closedA();
      await held;
      return ok;
    });
    await Promise.race([aClosed, a.then(() => Promise.reject(new Error("A finished without holding")))]);
    const patch = req("PATCH", `/admin/user-reports/${second}`, staff2, { status: "dismissed" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    commitA();
    expect(await a).toBe(true);
    expect((await patch).statusCode).toBe(409);
    const rows = await admin<{ status: string; handled_by_id: string }[]>`
      SELECT status, handled_by_id FROM user_reports WHERE reported_user_id = ${subject.id}`;
    expect(rows.every((r) => r.status === "handled" && Number(r.handled_by_id) === staff.id)).toBe(true);
  });

  it("is a 404 for a report id that does not exist", async () => {
    expect((await req("PATCH", "/admin/user-reports/123456789012345", staff, { status: "handled" })).statusCode).toBe(404);
  });
});

describe("the operator's morning mail", () => {
  it("counts the open reports per reason, and never names who was reported, who reported or what they wrote", async () => {
    // Everything the tests above filed is old news.
    await runOperatorDigestJob();
    outbox.clear();

    const fake = await person("Falsk Fiona");
    const other = await person("Grov Gustav");
    const second = await person("Anden Albert");
    expect((await report(reporter, fake, { reason: "impersonation", text: "Hemmelig forklaring" })).statusCode).toBe(201);
    expect((await report(second, fake, { reason: "impersonation" })).statusCode).toBe(201);
    expect((await report(reporter, other, { reason: "hateful" })).statusCode).toBe(201);
    // One the staff closed before the morning is stamped and left out.
    expect((await report(second, other, { reason: "other" })).statusCode).toBe(201);
    await admin`UPDATE user_reports SET status = 'dismissed', handled_at = now()
      WHERE reported_user_id = ${other.id} AND reported_by_id = ${second.id}`;

    const run = await runOperatorDigestJob();
    expect(run).toMatchObject({ userReports: 3, sent: true });
    const mails = outbox.ofKind("operator_digest");
    expect(mails).toHaveLength(1);
    const mail = mails[0]!;
    expect(mail.to).toBe(OPERATOR);
    expect(mail.subject).toContain("3 anmeldelser af personer");
    expect(mail.text).toContain(
      "Falsk profil, eller udgiver sig for at være en anden: 2 anmeldelser\nHadefuld eller chikanerende: 1 anmeldelse",
    );
    expect(mail.text).toContain("/admin/reports");
    for (const part of [mail.subject, mail.text, mail.html]) {
      for (const name of ["Falsk Fiona", "Grov Gustav", "Anden Albert", "Anmelder Anne", "Hemmelig forklaring", "Andet"]) {
        expect(part).not.toContain(name);
      }
      expect(part).not.toContain("—");
    }
    expect(await admin`SELECT 1 FROM user_reports WHERE operator_alerted_at IS NULL`).toHaveLength(0);
    // The next morning has nothing new.
    expect(await runOperatorDigestJob()).toMatchObject({ userReports: 0, sent: false });
  });
});
