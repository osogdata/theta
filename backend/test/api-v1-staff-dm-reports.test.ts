import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { messagingVerdict, type UserRelationship } from "../src/modules/users/capabilities.ts";
import { hashPassword } from "../src/auth/password.ts";
import { buildServer } from "../src/server.ts";
import { openStoredSnapshotTexts } from "./dm-crypto-helpers.ts";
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
import { PASSWORD } from "./auth-helpers.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * DM REPORTS WHERE NO GROUP IS SHARED GO TO THETA'S STAFF — OSO-1341, lane B.
 *
 * A report used to need a shared group to route to; with none it could not be
 * filed. Now it goes to the staff queue on site /admin (`dm_reports.group_id`
 * NULL), with the same frozen snapshot, duplicate rule and evidence rule, and
 * a notification to each site admin and site moderator. From that queue a site admin can mark it handled
 * and switch off the reported person's right to write to people they share no
 * group with ("Må ikke skrive til fremmede").
 *
 * Most conversations here are started while the two share a group, which is
 * then left: the report path only asks whether a group is shared NOW, so a
 * thread that began between strangers is the same case.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
let staffA: SeededUser;
let staffB: SeededUser;
let siteModerator: SeededUser;
let member: SeededUser;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  staffA = await createUser({ name: "Staff Anna", admin: true });
  staffB = await createUser({ name: "Staff Bo", admin: true });
  siteModerator = await createUser({ name: "Site Moderator" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  member = await createUser({ name: "Pia Plain" });
  for (const u of [staffA, staffB, siteModerator, member]) cookies[u.id] = await signIn(u.id);
});

// The 30-a-day conversation cap is real and this file is not a person.
beforeEach(async () => {
  await admin`UPDATE conversations SET created_at = now() - interval '2 days'`;
  outbox.clear();
  await admin`DELETE FROM notifications WHERE notification_type = 1044`;
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, who: SeededUser, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: cookies[who.id]!, "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

/** What the bell holds of the staff's report notifications (`staffReport`, 1044) for one person. */
const staffRows = (who: SeededUser) => admin<{ data: Record<string, unknown>; actor_id: string | null }[]>`
  SELECT data, actor_id FROM notifications WHERE user_id = ${who.id} AND notification_type = 1044 ORDER BY id`;

interface Fixture {
  conversationId: number;
  spammer: SeededUser;
  victim: SeededUser;
  group: SeededGroup;
  names: string[];
}

/** A message request from somebody the victim no longer shares a group with. */
async function strangerRequest(): Promise<Fixture> {
  const group = await createGroup({ privacyLevel: "public_group", slug: uniq("fremmed") });
  const names = [uniq("Spammer"), uniq("Offer")];
  const spammer = await createUser({ name: names[0]! });
  const victim = await createUser({ name: names[1]! });
  for (const u of [spammer, victim]) {
    await createMembership(u.id, group.id);
    cookies[u.id] = await signIn(u.id);
  }
  const res = await req("POST", "/conversations", spammer, {
    recipientUserIds: [victim.id],
    bodyMarkdown: "Køb mine ting",
  });
  expect(res.statusCode).toBe(201);
  const conversationId = dataOf(res).id as number;
  await admin`DELETE FROM memberships WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
  return { conversationId, spammer, victim, group, names };
}

const fileStaffReport = (f: Fixture, extra: Record<string, unknown> = {}) =>
  req("POST", `/conversations/${f.conversationId}/reports`, f.victim, {
    userId: f.spammer.id,
    reason: "Spam",
    ...extra,
  });

describe("filing a report with no shared group", () => {
  it("offers Theta's staff as the target, and the report can be filed", async () => {
    const f = await strangerRequest();
    const res = await req("GET", `/conversations/${f.conversationId}/report-targets`, f.victim);
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ groups: [], toStaff: true, alreadyReported: false, can: { report: true } });
  });

  it("stores it for staff with the frozen snapshot, and notifies admins and site moderators without the text", async () => {
    const f = await strangerRequest();
    const res = await fileStaffReport(f);
    expect(res.statusCode).toBe(201);
    expect(dataOf(res)).toEqual({ blocked: false, declined: false });

    const [row] = await admin<{ group_id: string | null; reason: string; status: string }[]>`
      SELECT group_id, reason, status FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    expect(row).toMatchObject({ group_id: null, reason: "Spam", status: "pending" });
    expect(await openStoredSnapshotTexts(f.conversationId)).toEqual(["Køb mine ting"]);

    for (const staff of [staffA, staffB, siteModerator]) {
      const rows = await staffRows(staff);
      expect(rows, staff.email).toHaveLength(1);
      // Only the kind: no names, no text, nobody as the actor.
      expect(rows[0]).toEqual({ data: { subject: "messages" }, actor_id: null });
      expect(outbox.to(staff.email)).toEqual([]);
    }
    const [bell] = dataOf(await req("GET", "/notifications", siteModerator));
    expect(bell).toMatchObject({
      notificationType: "staff_report",
      text: "Ny anmeldelse til Theta: beskeder",
      href: "/admin/reports",
      app: { name: "Theta" },
      actor: null,
    });
    expect(await staffRows(member)).toEqual([]);
    expect(outbox.to(member.email)).toEqual([]);
    expect(outbox.to(f.victim.email)).toEqual([]);
  });

  /**
   * The dedupe key is (conversation, reporter, reported), so the same pair can
   * be reported again from another conversation: the row is kept, and
   * the staff are told of every report (a group's moderators are not, quirk D8).
   */
  it("records a second report of the pair from another conversation, and tells the staff of that one too", async () => {
    const f = await strangerRequest();
    const third = await createUser({ name: uniq("Tredje") });
    await createMembership(third.id, f.group.id);
    await createMembership(f.victim.id, f.group.id);
    const room = await req("POST", "/conversations", f.spammer, {
      recipientUserIds: [f.victim.id, third.id],
      bodyMarkdown: "Køb også her",
    });
    expect(room.statusCode).toBe(201);
    await admin`DELETE FROM memberships WHERE group_id = ${f.group.id} AND user_id = ${f.victim.id}`;

    expect((await fileStaffReport(f)).statusCode).toBe(201);
    expect(await staffRows(staffA)).toHaveLength(1);

    const second = await req("POST", `/conversations/${dataOf(room).id}/reports`, f.victim, { userId: f.spammer.id });
    expect(second.statusCode).toBe(201);
    const rows = await admin<{ group_id: string | null }[]>`
      SELECT group_id FROM dm_reports WHERE reported_by_id = ${f.victim.id} AND reported_user_id = ${f.spammer.id}`;
    expect(rows.map((r) => r.group_id)).toEqual([null, null]);
    expect(await staffRows(staffA)).toHaveLength(2);
  });

  it("refuses a duplicate, and says so on the targets", async () => {
    const f = await strangerRequest();
    expect((await fileStaffReport(f)).statusCode).toBe(201);
    const again = await fileStaffReport(f);
    expect(again.statusCode).toBe(409);
    const targets = dataOf(await req("GET", `/conversations/${f.conversationId}/report-targets`, f.victim));
    expect(targets).toMatchObject({ alreadyReported: true, can: { report: false } });
  });

  it("keeps a shared group's report with its admins: no group there is a 422", async () => {
    const f = await strangerRequest();
    await createMembership(f.victim.id, f.group.id);
    const targets = dataOf(await req("GET", `/conversations/${f.conversationId}/report-targets`, f.victim));
    expect(targets).toMatchObject({ toStaff: false, can: { report: true } });
    expect(targets.groups.map((g: { id: number }) => g.id)).toEqual([f.group.id]);

    const res = await fileStaffReport(f);
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.message).toBe("Vælg en af de grupper, I deler");
    const [count] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    expect(count!.n).toBe(0);

    // With the group it is filed there, as before, and the staff are not told.
    expect((await fileStaffReport(f, { groupId: f.group.id })).statusCode).toBe(201);
    expect(await staffRows(staffA)).toEqual([]);
  });

  it("tells nobody who switched it off, and not a staff member who reports or is reported", async () => {
    expect((await req("PATCH", "/me/notification-preferences", siteModerator, { staffReports: false })).statusCode).toBe(200);
    const f = await strangerRequest();
    await admin`UPDATE users SET moderator = true WHERE id IN (${f.victim.id}, ${f.spammer.id})`;
    try {
      expect((await fileStaffReport(f)).statusCode).toBe(201);
      expect(await staffRows(siteModerator)).toEqual([]);
      expect(await staffRows(f.victim)).toEqual([]);
      expect(await staffRows(f.spammer)).toEqual([]);
      expect(await staffRows(staffA)).toHaveLength(1);
    } finally {
      await admin`UPDATE users SET moderator = false WHERE id IN (${f.victim.id}, ${f.spammer.id})`;
      await req("PATCH", "/me/notification-preferences", siteModerator, { staffReports: true });
    }
  });

  it("still refuses an evidence-free report from a thread the reporter opened", async () => {
    const f = await strangerRequest();
    // The spammer reports the victim, who has written nothing.
    const targets = dataOf(
      await req("GET", `/conversations/${f.conversationId}/report-targets?userId=${f.victim.id}`, f.spammer),
    );
    expect(targets).toMatchObject({ toStaff: true, can: { report: false } });
    const res = await req("POST", `/conversations/${f.conversationId}/reports`, f.spammer, { userId: f.victim.id });
    expect(res.statusCode).toBe(422);
  });
});

describe("the staff queue on /admin", () => {
  it("is the staff's only: 403 for a member", async () => {
    expect((await req("GET", "/admin/dm-reports", member)).statusCode).toBe(403);
    expect((await req("GET", "/admin/dm-reports/counts", member)).statusCode).toBe(403);
    expect((await req("PATCH", "/admin/dm-reports/1", member, { status: "handled" })).statusCode).toBe(403);
  });

  it("is a site moderator's too, snapshot and all, but not the switch (drizzle/0218)", async () => {
    const f = await strangerRequest();
    const filed = await fileStaffReport(f);
    expect(filed.statusCode).toBe(201);
    const list = await req("GET", "/admin/dm-reports", siteModerator);
    expect(list.statusCode).toBe(200);
    const row = dataOf(list)[0];
    expect(row.messages.length).toBeGreaterThan(0);
    expect((await req("GET", "/admin/dm-reports/counts", siteModerator)).statusCode).toBe(200);
    expect((await req("PATCH", `/admin/dm-reports/${row.id}`, siteModerator, { status: "handled" })).statusCode).toBe(200);
    // Its answer is the whole admin lookup (email, verification): a site admin's.
    for (const who of [member, siteModerator]) {
      expect(
        (await req("PUT", `/admin/users/${member.id}/dm-strangers-revoked`, who, { revoked: true })).statusCode,
      ).toBe(403);
    }
  });

  it("lists the report with its snapshot, counts it, and closes it once", async () => {
    const before = dataOf(await req("GET", "/admin/dm-reports/counts", staffA)).pending as number;
    const f = await strangerRequest();
    expect((await fileStaffReport(f)).statusCode).toBe(201);
    expect(dataOf(await req("GET", "/admin/dm-reports/counts", staffA)).pending).toBe(before + 1);

    const list = await req("GET", "/admin/dm-reports?limit=100", staffA);
    expect(list.statusCode).toBe(200);
    const item = (dataOf(list) as { id: number; reportedUser: { id: number } }[]).find(
      (r) => r.reportedUser.id === f.spammer.id,
    );
    expect(item).toMatchObject({
      status: "pending",
      reason: "Spam",
      messages: [{ text: "Køb mine ting" }],
      reportedBy: { id: f.victim.id },
      reportedUserStrangersRevoked: false,
      can: { resolve: true },
    });

    // A group's queue never shows it: no group's admins may read it.
    const groupQueue = await req("GET", `/groups/${f.group.slug}/dm-reports?status=all`, staffA);
    expect((dataOf(groupQueue) as { id: number }[]).map((r) => r.id)).not.toContain(item!.id);

    const done = await req("PATCH", `/admin/dm-reports/${item!.id}`, staffA, { status: "handled", note: "Set" });
    expect(done.statusCode).toBe(200);
    expect(dataOf(done)).toMatchObject({ status: "handled", note: "Set", handledBy: { id: staffA.id }, can: { resolve: false } });
    expect((await req("PATCH", `/admin/dm-reports/${item!.id}`, staffA, { status: "dismissed" })).statusCode).toBe(409);
    expect(dataOf(await req("GET", "/admin/dm-reports/counts", staffA)).pending).toBe(before);
  });

  it("404s a group report's id: it is not in this queue", async () => {
    const f = await strangerRequest();
    await createMembership(f.victim.id, f.group.id);
    expect((await fileStaffReport(f, { groupId: f.group.id })).statusCode).toBe(201);
    const [row] = await admin<{ id: string }[]>`
      SELECT id FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    expect((await req("PATCH", `/admin/dm-reports/${row!.id}`, staffA, { status: "handled" })).statusCode).toBe(404);
  });

  it("never shows a site admin a report about themself", async () => {
    const f = await strangerRequest();
    // staffB is the one reported here.
    await createMembership(staffB.id, f.group.id);
    await createMembership(f.victim.id, f.group.id);
    const conv = await req("POST", "/conversations", staffB, { recipientUserIds: [f.victim.id], bodyMarkdown: "Hej" });
    expect(conv.statusCode).toBe(201);
    await admin`DELETE FROM memberships WHERE group_id = ${f.group.id} AND user_id = ${f.victim.id}`;
    const res = await req("POST", `/conversations/${dataOf(conv).id}/reports`, f.victim, { userId: staffB.id });
    expect(res.statusCode).toBe(201);
    // Nor mailed about it.
    expect(outbox.to(staffB.email)).toEqual([]);

    const theirs = dataOf(await req("GET", "/admin/dm-reports?status=all&limit=100", staffB)) as {
      reportedUser: { id: number };
    }[];
    expect(theirs.map((r) => r.reportedUser.id)).not.toContain(staffB.id);
    const others = dataOf(await req("GET", "/admin/dm-reports?status=all&limit=100", staffA)) as {
      reportedUser: { id: number };
    }[];
    expect(others.map((r) => r.reportedUser.id)).toContain(staffB.id);
  });
});

/**
 * OSO-1614: a report used to cascade away with either account, so somebody
 * reported for something illegal could delete the case by deleting their
 * account. Each deletion here is the real one, `DELETE /me`.
 */
describe("a report outlives the accounts it names", () => {
  async function deleteAccount(who: SeededUser) {
    await admin`
      UPDATE users SET password_algorithm = 'argon2id', password_hash = ${await hashPassword(PASSWORD)}
       WHERE id = ${who.id}`;
    const res = await req("DELETE", "/me", who, { currentPassword: PASSWORD });
    expect(res.statusCode, res.body).toBe(204);
    expect(await admin`SELECT 1 FROM users WHERE id = ${who.id}`).toHaveLength(0);
  }

  type Listed = { id: number; reportedUser: { id: number } | null; reportedBy: { id: number } | null };
  const staffQueue = async () => dataOf(await req("GET", "/admin/dm-reports?limit=100", staffA)) as Listed[];
  const reportId = async (f: Fixture) =>
    Number((await admin<{ id: string }[]>`SELECT id FROM dm_reports WHERE conversation_id = ${f.conversationId}`)[0]!.id);

  it("stays in the staff queue, readable, when the reported person deletes their account", async () => {
    const f = await strangerRequest();
    expect((await fileStaffReport(f)).statusCode).toBe(201);
    const id = await reportId(f);
    const before = dataOf(await req("GET", "/admin/dm-reports/counts", staffA)).pending as number;

    await deleteAccount(f.spammer);

    expect(dataOf(await req("GET", "/admin/dm-reports/counts", staffA)).pending).toBe(before);
    // The reporter is still in the conversation, so its key is, and the snapshot opens.
    expect((await staffQueue()).find((r) => r.id === id)).toMatchObject({
      reportedUser: null,
      reportedBy: { id: f.victim.id },
      reportedUserStrangersRevoked: false,
      messages: [{ text: "Køb mine ting" }],
      can: { resolve: true },
    });
    const done = await req("PATCH", `/admin/dm-reports/${id}`, staffA, { status: "handled" });
    expect(done.statusCode).toBe(200);
    expect(dataOf(done)).toMatchObject({ status: "handled", reportedUser: null });
  });

  it("stays in the staff queue, readable, when the reporter deletes their account", async () => {
    const f = await strangerRequest();
    expect((await fileStaffReport(f)).statusCode).toBe(201);
    const id = await reportId(f);

    await deleteAccount(f.victim);

    expect((await staffQueue()).find((r) => r.id === id)).toMatchObject({
      reportedUser: { id: f.spammer.id },
      reportedBy: null,
      messages: [{ text: "Køb mine ting" }],
    });
  });

  it("stays in a group's queue and its count", async () => {
    const f = await strangerRequest();
    await createMembership(f.victim.id, f.group.id);
    expect((await fileStaffReport(f, { groupId: f.group.id })).statusCode).toBe(201);
    const id = await reportId(f);
    const groupAdmin = await createUser({ name: uniq("Admin") });
    await createMembership(groupAdmin.id, f.group.id, { role: "admin" });
    cookies[groupAdmin.id] = await signIn(groupAdmin.id);

    await deleteAccount(f.spammer);

    const queue = dataOf(await req("GET", `/groups/${f.group.slug}/dm-reports`, groupAdmin)) as Listed[];
    expect(queue.find((r) => r.id === id)).toMatchObject({
      reportedUser: null,
      reportedBy: { id: f.victim.id },
      messages: [{ text: "Køb mine ting" }],
    });
    const group = dataOf(await req("GET", `/groups/${f.group.slug}`, groupAdmin));
    expect(group.pendingCounts.spamReports).toBe(1);
  });

  it("cannot be opened once both have deleted their accounts: the key is gone", async () => {
    const f = await strangerRequest();
    expect((await fileStaffReport(f)).statusCode).toBe(201);
    const id = await reportId(f);

    await deleteAccount(f.spammer);
    await deleteAccount(f.victim);

    const item = (await staffQueue()).find((r) => r.id === id) as (Listed & { messages: { text: string }[] }) | undefined;
    expect(item).toMatchObject({ reportedUser: null, reportedBy: null });
    // Empty, not a line that failed to open: nothing is left to page anybody about.
    expect(item!.messages).toEqual([]);
  });
});

describe("Må ikke skrive til fremmede", () => {
  it("is stored and shown on the queue, and 404s an unknown user", async () => {
    const f = await strangerRequest();
    expect((await fileStaffReport(f)).statusCode).toBe(201);

    const on = await req("PUT", `/admin/users/${f.spammer.id}/dm-strangers-revoked`, staffA, { revoked: true });
    expect(on.statusCode).toBe(200);
    expect(dataOf(on)).toMatchObject({ id: f.spammer.id, dmStrangersRevoked: true });
    // The person card on /admin shows it too, so it can be undone without a report.
    expect(dataOf(await req("GET", `/admin/users/lookup?q=${f.spammer.id}`, staffA))).toMatchObject({
      dmStrangersRevoked: true,
    });
    const [row] = await admin<{ dm_strangers_revoked: boolean }[]>`
      SELECT dm_strangers_revoked FROM users WHERE id = ${f.spammer.id}`;
    expect(row!.dm_strangers_revoked).toBe(true);
    const item = (dataOf(await req("GET", "/admin/dm-reports?limit=100", staffA)) as {
      reportedUser: { id: number };
      reportedUserStrangersRevoked: boolean;
    }[]).find((r) => r.reportedUser.id === f.spammer.id);
    expect(item?.reportedUserStrangersRevoked).toBe(true);

    const off = await req("PUT", `/admin/users/${f.spammer.id}/dm-strangers-revoked`, staffA, { revoked: false });
    expect(dataOf(off)).toMatchObject({ dmStrangersRevoked: false });
    expect((await req("PUT", "/admin/users/987654321/dm-strangers-revoked", staffA, { revoked: true })).statusCode).toBe(404);
  });

  /**
   * Since OSO-1341 a 1:1 reaches somebody you share no group with. The switch
   * takes that back for one sender: strangers are refused with
   * `no_shared_group` (button and route alike), people they share a group
   * with are not, and switching it off gives strangers back.
   */
  it("keeps a revoked sender to the shared-group rule", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("ven") });
    const sender = await createUser({ name: uniq("Afsender") });
    const friend = await createUser({ name: uniq("Ven") });
    const stranger = await createUser({ name: uniq("Fremmed") });
    for (const u of [sender, friend]) await createMembership(u.id, group.id);
    for (const u of [sender, friend, stranger]) cookies[u.id] = await signIn(u.id);
    const write = (to: SeededUser) =>
      req("POST", "/conversations", sender, { recipientUserIds: [to.id], bodyMarkdown: "Hej" });

    expect((await req("PUT", `/admin/users/${sender.id}/dm-strangers-revoked`, staffA, { revoked: true })).statusCode).toBe(200);

    expect(dataOf(await req("GET", `/users/${stranger.id}/messaging`, sender))).toMatchObject({
      canMessage: false,
      reason: "no_shared_group",
    });
    expect(dataOf(await req("GET", `/users/${stranger.id}`, sender)).can.message).toBe(false);
    expect((await write(stranger)).statusCode).toBe(403);

    // Somebody they share a group with: as before.
    expect(dataOf(await req("GET", `/users/${friend.id}/messaging`, sender))).toMatchObject({ canMessage: true, reason: null });
    expect((await write(friend)).statusCode).toBe(201);

    // Switched off, the stranger is reachable again (as a request).
    await req("PUT", `/admin/users/${sender.id}/dm-strangers-revoked`, staffA, { revoked: false });
    expect(dataOf(await req("GET", `/users/${stranger.id}/messaging`, sender))).toMatchObject({ canMessage: true, reason: null });
    expect(dataOf(await req("GET", `/users/${stranger.id}`, sender)).can.message).toBe(true);
    expect((await write(stranger)).statusCode).toBe(201);
  });
});

describe("messagingVerdict with the switch on", () => {
  const rel = (over: Partial<UserRelationship>): UserRelationship => ({
    subjectId: 2,
    viewerId: 1,
    sharesGroup: false,
    subjectWritable: true,
    subjectWhoCanMessage: "everyone",
    isContact: false,
    viewerIsReviewAccount: false,
    subjectIsReviewAccount: false,
    isBlockedByViewer: false,
    viewerStrangersRevoked: true,
    eitherIsOrganisation: false,
    vouchedApart: false,
    eitherVouchedOnly: false,
    ...over,
  });

  it("refuses a stranger with no_shared_group", () => {
    expect(messagingVerdict(rel({}))).toEqual({ canMessage: false, reason: "no_shared_group" });
  });

  it("is the only thing refusing that stranger: off, the 1:1 is allowed", () => {
    expect(messagingVerdict(rel({ viewerStrangersRevoked: false }))).toEqual({ canMessage: true, reason: null });
  });

  it("allows somebody they share a group with, and a note to self", () => {
    expect(messagingVerdict(rel({ sharesGroup: true }))).toEqual({ canMessage: true, reason: null });
    expect(messagingVerdict(rel({ subjectId: 1 }))).toEqual({ canMessage: true, reason: null });
  });
});
