import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { resetConfig } from "../src/config.ts";
import { runOperatorDigestJob } from "../src/modules/notifications/operator-digest.ts";
import { buildServer } from "../src/server.ts";
import { withViewer } from "../src/db/rls.ts";
import { groupReportsRepo, withData } from "../src/data/index.ts";
import { notifyGroupReportResolved } from "../src/modules/notifications/producers.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * ANMELD GRUPPE — OSO-1527. A group is reported to Theta's site admins, never
 * to its own admins; one open report per person per group; the staff close it
 * with a note, and the reporter then gets a bell row. The operator's morning
 * mail counts them per reason (OSO-1721); a person may file ten a day (OSO-2216).
 */

const OPERATOR = "operator@theta.test";
const configured = process.env.THETA_FEEDBACK_NOTIFY_TO;

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
let siteModerator: SeededUser;
let groupAdmin: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let group: SeededGroup;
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
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  member = await createUser({ name: "Medlem Mette" });
  stranger = await createUser({ name: "Fremmed Frede" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("anmeldt") });
  await createMembership(groupAdmin.id, group.id, { role: "admin" });
  await createMembership(member.id, group.id);
  for (const u of [staff, siteModerator, groupAdmin, member, stranger]) cookies[u.id] = await signIn(u.id);
});

afterAll(async () => {
  restoreMailOutbox();
  if (configured === undefined) delete process.env.THETA_FEEDBACK_NOTIFY_TO;
  else process.env.THETA_FEEDBACK_NOTIFY_TO = configured;
  resetConfig();
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "POST" | "PATCH", url: string, who: SeededUser | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who.id]! } : {}), "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;
const report = (who: SeededUser | null, g: SeededGroup = group, body: unknown = { reason: "spam", text: "Svindel" }) =>
  req("POST", `/groups/${g.id}/reports`, who, body);

describe("filing", () => {
  it("refuses somebody signed out", async () => {
    expect((await report(null)).statusCode).toBe(401);
  });

  it("refuses a reason outside the fixed four", async () => {
    expect((await report(stranger, group, { reason: "boring" })).statusCode).toBe(422);
  });

  it("takes a report from a non-member and from a member, one open each", async () => {
    const res = await report(stranger);
    expect(res.statusCode).toBe(201);
    expect(dataOf(res)).toMatchObject({ status: "pending" });
    // A second while the first is open is the duplicate.
    expect((await report(stranger)).statusCode).toBe(409);
    expect((await report(member, group, { reason: "impersonation" })).statusCode).toBe(201);
  });

  // Review round 1: RLS lets the reporter file and read their own report, not close or delete it.
  it("does not let the reporter change or delete their report under RLS", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("rls") });
    expect((await report(stranger, g)).statusCode).toBe(201);
    const changed = await withViewer(stranger.id, (tx) =>
      tx.execute(sql`UPDATE group_reports SET status = 'dismissed' WHERE group_id = ${g.id} RETURNING id`),
    );
    expect([...(changed as unknown as unknown[])]).toHaveLength(0);
    const deleted = await withViewer(stranger.id, (tx) =>
      tx.execute(sql`DELETE FROM group_reports WHERE group_id = ${g.id} RETURNING id`),
    );
    expect([...(deleted as unknown as unknown[])]).toHaveLength(0);
    const seen = await withViewer(stranger.id, (tx) =>
      tx.execute(sql`SELECT status FROM group_reports WHERE group_id = ${g.id}`),
    );
    expect([...(seen as unknown as { status: string }[])].map((r) => r.status)).toEqual(["pending"]);
  });

  it("caps a person at ten a day, closed reports counted too, and nobody else (OSO-2216)", async () => {
    const reporter = await createUser({ name: uniq("Ivrig") });
    const other = await createUser({ name: uniq("Anden") });
    for (const u of [reporter, other]) cookies[u.id] = await signIn(u.id);
    const groups = await Promise.all(
      Array.from({ length: 11 }, () => createGroup({ privacyLevel: "public_group", slug: uniq("loft") })),
    );
    for (const g of groups.slice(0, 10)) expect((await report(reporter, g)).statusCode).toBe(201);
    await admin`UPDATE group_reports SET status = 'dismissed' WHERE reported_by_id = ${reporter.id}`;

    const refused = await report(reporter, groups[10]!);
    expect(refused.statusCode).toBe(429);
    expect(JSON.parse(refused.body).error).toMatchObject({
      code: "rateLimited",
      message: "Du kan højst sende 10 anmeldelser i døgnet. Prøv igen senere.",
    });
    expect((await report(other, groups[10]!)).statusCode).toBe(201);

    // A day later the allowance is back.
    await admin`UPDATE group_reports SET created_at = now() - interval '25 hours' WHERE reported_by_id = ${reporter.id}`;
    expect((await report(reporter, groups[10]!)).statusCode).toBe(201);
  });

  it("holds the cap against reports sent at the same time (OSO-2216)", async () => {
    const reporter = await createUser({ name: uniq("Samtidig") });
    cookies[reporter.id] = await signIn(reporter.id);
    const groups = await Promise.all(
      Array.from({ length: 12 }, () => createGroup({ privacyLevel: "public_group", slug: uniq("samtidig") })),
    );
    for (const g of groups.slice(0, 9)) {
      await admin`INSERT INTO group_reports (group_id, reported_by_id, reason) VALUES (${g.id}, ${reporter.id}, 'spam')`;
    }
    const results = await Promise.all(groups.slice(9).map((g) => report(reporter, g)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 429, 429]);
  });

  it("is a 404 for a group the reporter cannot open", async () => {
    const gone = await createGroup({ privacyLevel: "public_group", slug: uniq("slettet") });
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${gone.id}`;
    expect((await report(stranger, gone)).statusCode).toBe(404);
  });
});

describe("a group the reporter cannot see", () => {
  it("is a 404 for a live members-only sub-group outside the reporter's reach", async () => {
    const parent = await createGroup({ privacyLevel: "public_group", slug: uniq("forælder") });
    const sub = await createGroup({ privacyLevel: "public_group", slug: uniq("lukket-under"), parentId: parent.id, audience: "members_only" });
    expect((await report(stranger, sub)).statusCode).toBe(404);
  });
});

describe("the group's admins are never told", () => {
  it("gives them no bell row, and no way into the queue", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("tavs") });
    await createMembership(groupAdmin.id, g.id, { role: "admin" });
    expect((await report(stranger, g)).statusCode).toBe(201);

    const [counted] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${groupAdmin.id} AND group_id = ${g.id}`;
    expect(counted?.n).toBe(0);
    expect((await req("GET", "/admin/group-reports", groupAdmin)).statusCode).toBe(403);
    expect((await req("GET", "/admin/group-reports/counts", groupAdmin)).statusCode).toBe(403);
  });
});

describe("the staff queue", () => {
  it("is a site moderator's too: list, count and close (drizzle/0218)", async () => {
    const g = await createGroup({ privacyLevel: "secret_group", slug: uniq("moderator") });
    // A reporter of its own: closing the report leaves them a notification.
    const reporter = await createUser({ name: "Anmelder Asta" });
    cookies[reporter.id] = await signIn(reporter.id);
    await createMembership(reporter.id, g.id);
    expect((await report(reporter, g, { reason: "spam" })).statusCode).toBe(201);
    const list = await req("GET", "/admin/group-reports", siteModerator);
    expect(list.statusCode).toBe(200);
    const row = JSON.parse(list.body).data.find((r: { group: { id: number } | null }) => r.group?.id === g.id);
    expect(row).toBeDefined();
    expect(JSON.parse((await req("GET", "/admin/group-reports/counts", siteModerator)).body).data.pending).toBeGreaterThan(0);
    const closed = await req("PATCH", `/admin/group-reports/${row.id}`, siteModerator, { status: "dismissed" });
    expect(closed.statusCode).toBe(200);
    expect(JSON.parse(closed.body).data.handledBy.id).toBe(siteModerator.id);
  });

  it("lists a report with its group, reason, text and reporter, and counts it", async () => {
    const g = await createGroup({ privacyLevel: "secret_group", slug: uniq("skjult") });
    await createMembership(member.id, g.id);
    expect((await report(member, g, { reason: "hateful", text: "  Grimt  " })).statusCode).toBe(201);

    const list = await req("GET", "/admin/group-reports", staff);
    expect(list.statusCode).toBe(200);
    const row = JSON.parse(list.body).data.find((r: { group: { id: number } | null }) => r.group?.id === g.id);
    expect(row).toMatchObject({
      reason: "hateful",
      text: "Grimt",
      status: "pending",
      reportedBy: { id: member.id },
      handledBy: null,
      can: { resolve: true },
    });

    const counts = await req("GET", "/admin/group-reports/counts", staff);
    expect(dataOf(counts).pending).toBeGreaterThanOrEqual(1);
  });

  it("closes a report with a note, tells the reporter in the bell, and lets them report again", async () => {
    const g = await createGroup({ privacyLevel: "public_group", name: uniq("Lukket"), slug: uniq("lukket") });
    expect((await report(stranger, g)).statusCode).toBe(201);
    const [filed] = await admin<{ id: string }[]>`
      SELECT id FROM group_reports WHERE group_id = ${g.id} AND reported_by_id = ${stranger.id}`;
    const id = filed!.id;

    // Not accepted: `pending` is no way back.
    expect((await req("PATCH", `/admin/group-reports/${id}`, staff, { status: "pending" })).statusCode).toBe(422);
    expect((await req("PATCH", `/admin/group-reports/${id}`, member, { status: "handled" })).statusCode).toBe(403);

    const res = await req("PATCH", `/admin/group-reports/${id}`, staff, { status: "dismissed", note: "Ikke noget" });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ status: "dismissed", note: "Ikke noget", handledBy: { id: staff.id }, can: { resolve: false } });
    // Closed stays closed.
    expect((await req("PATCH", `/admin/group-reports/${id}`, staff, { status: "handled" })).statusCode).toBe(409);

    const bell = await req("GET", "/notifications", stranger);
    const row = JSON.parse(bell.body).data.find((n: { notificationType: string }) => n.notificationType === "group_report_resolved");
    expect(row).toBeDefined();
    expect(row.text).toBe(`Thetas team har set på din anmeldelse af ${g.name}`);
    expect(row.href).toBe(`/grupper/${g.id}`);
    // Neither who closed it nor what they wrote.
    expect(row.text).not.toContain("Ikke noget");
    expect(row.actor ?? null).toBeNull();

    // Closed, the same person may report the group again.
    expect((await report(stranger, g)).statusCode).toBe(201);
  });

  it("sends a dismissal's reply to the reporter, never the note, and keeps it on the report", async () => {
    const g = await createGroup({ privacyLevel: "public_group", name: uniq("Svar"), slug: uniq("svar") });
    const reporter = await createUser({ name: "Anmelder Bodil" });
    cookies[reporter.id] = await signIn(reporter.id);
    expect((await report(reporter, g)).statusCode).toBe(201);
    const [filed] = await admin<{ id: string }[]>`SELECT id FROM group_reports WHERE group_id = ${g.id}`;
    const url = `/admin/group-reports/${filed!.id}`;
    // Only with a dismissal.
    expect((await req("PATCH", url, staff, { status: "handled", reply: "Tak" })).statusCode).toBe(422);
    const res = await req("PATCH", url, staff, { status: "dismissed", note: "Kun internt", reply: "  Gruppen er i orden.  " });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data).toMatchObject({ note: "Kun internt", reply: "Gruppen er i orden." });
    const bell = await req("GET", "/notifications", reporter);
    const row = JSON.parse(bell.body).data.find((n: { notificationType: string }) => n.notificationType === "group_report_resolved");
    expect(row.text).toBe(`Thetas team har set på din anmeldelse af ${g.name}. Svar fra Theta: Gruppen er i orden.`);
    expect(bell.body).not.toContain("Kun internt");
  });

  // Review round 1: the receipt is Theta's, not the group's, so muting the group does not swallow it.
  it("reaches a reporter who has muted the group", async () => {
    const g = await createGroup({ privacyLevel: "public_group", name: uniq("Lydløs"), slug: uniq("lydloes") });
    await createMembership(member.id, g.id);
    await admin`INSERT INTO group_notification_overrides (user_id, group_id, muted, push_override) VALUES (${member.id}, ${g.id}, true, false)`;
    expect((await report(member, g)).statusCode).toBe(201);
    const [filed] = await admin<{ id: string }[]>`SELECT id FROM group_reports WHERE group_id = ${g.id}`;
    expect((await req("PATCH", `/admin/group-reports/${filed!.id}`, staff, { status: "handled" })).statusCode).toBe(200);
    const rows = await admin<{ group_id: string; in_bell: boolean }[]>`
      SELECT group_id, in_bell FROM notifications WHERE user_id = ${member.id} AND notification_type = 1033`;
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.group_id)).toBe(g.id);
    const bell = await req("GET", "/notifications", member);
    expect(JSON.parse(bell.body).data.some((n: { notificationType: string; text: string }) =>
      n.notificationType === "group_report_resolved" && n.text.includes(g.name))).toBe(true);
  });

  // Review rounds 1-2: two staff closing it at once. A closes and holds its transaction open; B's
  // close then waits on the row lock, and once A commits it finds nothing pending.
  it("lets only one of two simultaneous closes through", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("dobbelt") });
    expect((await report(stranger, g)).statusCode).toBe(201);
    const [filed] = await admin<{ id: string }[]>`SELECT id FROM group_reports WHERE group_id = ${g.id}`;
    const id = Number(filed!.id);
    const staff2 = await createUser({ name: "Staff Søren", admin: true });

    let commitA!: () => void;
    const held = new Promise<void>((resolve) => (commitA = resolve));
    let closedA!: () => void;
    const aClosed = new Promise<void>((resolve) => (closedA = resolve));
    const a = withData({ id: staff.id, isStaff: true }, async (ctx) => {
      const ok = await groupReportsRepo.resolveReport(ctx, id, staff.id, "handled", null, null);
      closedA();
      await held;
      return ok;
    });
    await aClosed;
    const b = withData({ id: staff2.id, isStaff: true }, (ctx) =>
      groupReportsRepo.resolveReport(ctx, id, staff2.id, "dismissed", null, null),
    );
    // B is now waiting on A's row lock (or starts after A commits: the answer is the same).
    await new Promise((resolve) => setTimeout(resolve, 100));
    commitA();
    expect(await a).toBe(true);
    expect(await b).toBe(false);
    const [row] = await admin<{ status: string; handled_by_id: string }[]>`
      SELECT status, handled_by_id FROM group_reports WHERE id = ${id}`;
    expect(row).toMatchObject({ status: "handled" });
    expect(Number(row!.handled_by_id)).toBe(staff.id);
  });

  // Review round 3: the same race over HTTP. A has closed the report (and told the reporter)
  // and holds its transaction; the PATCH waits on the row, then finds it closed: 409, no second row.
  it("answers the losing PATCH 409 and writes no second bell row", async () => {
    const g = await createGroup({ privacyLevel: "public_group", name: uniq("Kapløb"), slug: uniq("kaploeb") });
    expect((await report(stranger, g)).statusCode).toBe(201);
    const [filed] = await admin<{ id: string }[]>`SELECT id FROM group_reports WHERE group_id = ${g.id}`;
    const id = Number(filed!.id);
    const staff2 = await createUser({ name: "Staff Sanne", admin: true });
    cookies[staff2.id] = await signIn(staff2.id);

    let commitA!: () => void;
    const held = new Promise<void>((resolve) => (commitA = resolve));
    let closedA!: () => void;
    const aClosed = new Promise<void>((resolve) => (closedA = resolve));
    const a = withData({ id: staff.id, isStaff: true }, async (ctx) => {
      const ok = await groupReportsRepo.resolveReport(ctx, id, staff.id, "handled", null, null);
      await notifyGroupReportResolved(ctx, { userId: stranger.id, groupId: g.id, groupName: g.name, reply: null });
      closedA();
      await held;
      return ok;
    });
    // An early failure in A fails the test at once rather than hanging on `aClosed`.
    await Promise.race([aClosed, a.then(() => Promise.reject(new Error("A finished without holding")))]);
    const patch = req("PATCH", `/admin/group-reports/${id}`, staff2, { status: "dismissed" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    commitA();
    expect(await a).toBe(true);
    expect((await patch).statusCode).toBe(409);
    const [counted] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${stranger.id} AND group_id = ${g.id} AND notification_type = 1033`;
    expect(counted?.n).toBe(1);
  });

  it("is a 404 for a report id that does not exist", async () => {
    expect((await req("PATCH", "/admin/group-reports/123456789012345", staff, { status: "handled" })).statusCode).toBe(404);
  });
});

describe("the operator's morning mail (OSO-1721)", () => {
  it("counts the open reports per reason, and never names the group, who reported or what they wrote", async () => {
    // Everything the tests above filed is old news.
    await runOperatorDigestJob();
    outbox.clear();

    // Anybody can name a group with a phishing line and report it themselves.
    const bait = await createGroup({ privacyLevel: "public_group", name: uniq("Gratis iPhone på phish.example"), slug: uniq("lokkemad") });
    const other = await createGroup({ privacyLevel: "public_group", slug: uniq("hadsk") });
    expect((await report(stranger, bait, { reason: "spam", text: "Hemmelig forklaring" })).statusCode).toBe(201);
    expect((await report(member, bait, { reason: "spam" })).statusCode).toBe(201);
    expect((await report(stranger, other, { reason: "hateful" })).statusCode).toBe(201);
    // One the staff closed before the morning is stamped and left out.
    expect((await report(member, other, { reason: "other" })).statusCode).toBe(201);
    await admin`UPDATE group_reports SET status = 'dismissed', handled_at = now()
      WHERE group_id = ${other.id} AND reported_by_id = ${member.id}`;

    const run = await runOperatorDigestJob();
    expect(run).toEqual({ feedback: 0, verificationRequests: 0, illegalReports: 0, groupReports: 3, userReports: 0, sent: true });
    const mails = outbox.ofKind("operator_digest");
    expect(mails).toHaveLength(1);
    const mail = mails[0]!;
    expect(mail.to).toBe(OPERATOR);
    expect(mail.subject).toBe("Theta: 3 anmeldelser af grupper");
    expect(mail.text).toContain("Spam eller svindel: 2 anmeldelser\nHadefuldt eller ulovligt indhold: 1 anmeldelse");
    expect(mail.text).toContain("/admin/reports");
    for (const part of [mail.subject, mail.text, mail.html]) {
      expect(part).not.toContain("phish.example");
      expect(part).not.toContain("Hemmelig forklaring");
      expect(part).not.toContain("Fremmed Frede");
      expect(part).not.toContain("Medlem Mette");
      expect(part).not.toContain("Andet");
      expect(part).not.toContain("—");
    }
    expect(await admin`SELECT 1 FROM group_reports WHERE operator_alerted_at IS NULL`).toHaveLength(0);
    // The next morning has nothing new.
    expect(await runOperatorDigestJob()).toMatchObject({ groupReports: 0, userReports: 0, sent: false });
  });
});
