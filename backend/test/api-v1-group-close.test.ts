import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notificationsRepo } from "../src/data/index.ts";
import { unreadBadgeFor } from "../src/modules/notifications/badge-sync.ts";
import { notifyDirectMessage } from "../src/modules/notifications/producers.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  joinAs,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { api, signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * LUK GRUPPEN — OSO-1722. Theta's staff close a reported group from the
 * queue: for everybody else it is a group that does not exist, its own
 * members and admins included, and nothing is deleted; reopening brings it
 * back as it was. drizzle/0223 says why one column does that.
 *
 * Every name and body here carries a `zq` canary, so "the closed group does
 * not show" is asserted as "no canary in the response", on every read.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
let siteModerator: SeededUser;
let groupAdmin: SeededUser;
let member: SeededUser;
let subMember: SeededUser;
let stranger: SeededUser;
let group: SeededGroup;
let sub: SeededGroup;
let postId: number;
let eventId: number;
let chatId: number;
const cookies = new Map<number, string>();

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  siteModerator = await createUser({ name: "Site Moderator" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  member = await createUser({ name: "Medlem Mette" });
  subMember = await createUser({ name: "Under Ulla" });
  stranger = await createUser({ name: "Fremmed Frede" });

  group = await createGroup({ name: "zqlukketgruppe", privacyLevel: "public_group" });
  sub = await createGroup({ name: "zqlukketunder", privacyLevel: "public_group", parentId: group.id, audience: "members_only" });
  await createMembership(groupAdmin.id, group.id, { role: "admin" });
  await createMembership(member.id, group.id);
  await createMembership(subMember.id, group.id);
  await createMembership(subMember.id, sub.id);
  postId = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: "zqlukketopslag" });
  const [ev] = await admin<{ id: number }[]>`
    INSERT INTO events (author_id, title, description, location, starts_at, is_private)
    VALUES (${member.id}, 'zqlukketevent', '', '', now() + interval '7 days', false)
    RETURNING id`;
  eventId = Number(ev!.id);
  await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${group.id})`;
  await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${eventId}, ${stranger.id}, 'going')`;

  for (const u of [staff, siteModerator, groupAdmin, member, subMember, stranger]) cookies.set(u.id, await signIn(u.id));
  const chat = await api(app, { method: "PUT", url: `/api/v1/groups/${group.id}/chat`, cookie: cookies.get(groupAdmin.id) });
  expect(chat.statusCode).toBeLessThan(300);
  const [c] = await admin<{ id: number }[]>`SELECT id FROM conversations WHERE group_id = ${group.id}`;
  chatId = Number(c!.id);
  // The chat is opt-in since drizzle/0193: the two members take their seats.
  await joinAs(member, chatId);
  await joinAs(subMember, chatId);
  const sent = await api(app, {
    method: "POST",
    url: `/api/v1/conversations/${chatId}/messages`,
    cookie: cookies.get(groupAdmin.id),
    payload: { bodyMarkdown: "Hej alle" },
  });
  expect(sent.statusCode).toBe(201);
  // An invite-only list and a follow: both must survive a close and a reopen.
  await admin`UPDATE events SET invite_only = true WHERE id = ${eventId}`;
  await admin`INSERT INTO event_invitees (event_id, email) VALUES (${eventId}, 'gaest@example.org')`;
  await admin`INSERT INTO group_follows (user_id, group_id) VALUES (${siteModerator.id}, ${group.id})`;
});

const badgeOf = (who: SeededUser) => notificationsRepo.withSystemData((ctx) => unreadBadgeFor(ctx, who.id));
const chatMailRows = async (who: SeededUser) =>
  Number(
    (
      await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
         WHERE user_id = ${who.id} AND notification_type = ${NOTIFICATION_TYPES.directMessage}
           AND data->>'conversation_id' = ${String(chatId)}`
    )[0]!.n,
  );
const kept = async () =>
  (
    await admin<{ invitees: number; follows: number }[]>`
      SELECT (SELECT count(*)::int FROM event_invitees WHERE event_id = ${eventId}) AS invitees,
             (SELECT count(*)::int FROM group_follows WHERE group_id = ${group.id}) AS follows`
  )[0];

beforeEach(() => outbox.clear());

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function call(method: "GET" | "POST", url: string, who: SeededUser | null, payload?: unknown) {
  return api(app, { method, url: `/api/v1${url}`, cookie: who ? cookies.get(who.id) : undefined, payload });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

async function fileReport(who: SeededUser, g: SeededGroup): Promise<number> {
  const res = await call("POST", `/groups/${g.id}/reports`, who, { reason: "spam" });
  expect(res.statusCode).toBe(201);
  return dataOf(res).id;
}

/** Every read a member reaches the group by. 404s or no canary. */
const READS = () => [
  `/groups/${group.id}`,
  `/groups/${group.id}/posts`,
  `/groups/${sub.id}`,
  `/posts/${postId}`,
  `/events/${eventId}`,
  `/conversations/${chatId}`,
  "/groups?q=zqlukket",
  "/groups?member=me",
  `/groups?parent=${group.id}`,
  "/search?q=zqlukketopslag",
  "/search?q=zqlukketgruppe",
  "/feed",
  "/events",
  "/conversations",
  "/notifications",
];

async function visibleTo(who: SeededUser): Promise<string[]> {
  const seen: string[] = [];
  for (const url of READS()) {
    const res = await call("GET", url, who);
    if (res.statusCode === 200 && res.body.includes("zqlukket")) seen.push(url);
  }
  return seen;
}

describe("who may close", () => {
  it("refuses the group's own admin, a member and a site moderator", async () => {
    const id = await fileReport(stranger, group);
    for (const who of [groupAdmin, member, siteModerator]) {
      const res = await call("POST", `/admin/group-reports/${id}/close-group`, who, { note: "Svindel" });
      expect(res.statusCode).toBe(403);
    }
    expect((await call("GET", `/groups/${group.id}`, member)).statusCode).toBe(200);
  });

  it("wants a note", async () => {
    const [r] = await admin<{ id: number }[]>`SELECT id FROM group_reports WHERE group_id = ${group.id} LIMIT 1`;
    const res = await call("POST", `/admin/group-reports/${r!.id}/close-group`, staff, { note: "  " });
    expect(res.statusCode).toBe(422);
  });
});

describe("closing and reopening", () => {
  it("before: every read shows it to a member, so the scan below can see a leak", async () => {
    expect(await visibleTo(member)).toEqual(READS().filter((url) => url !== "/notifications"));
    expect(await visibleTo(stranger)).toEqual(expect.arrayContaining([`/groups/${group.id}`, `/events/${eventId}`]));
    expect(await badgeOf(member)).toBe(1);
    expect(await chatMailRows(member)).toBe(1);
  });

  it("closes the group with its sub-group, resolves every pending report and mails the admins", async () => {
    const [onGroup] = await admin<{ id: number }[]>`
      SELECT id FROM group_reports WHERE group_id = ${group.id} AND status = 'pending' LIMIT 1`;
    const onSub = await fileReport(subMember, sub);
    await admin`INSERT INTO notifications (user_id, notification_type, group_id, data)
                VALUES (${member.id}, 1, ${group.id}, '{"group": "zqlukketgruppe"}')`;

    const res = await call("POST", `/admin/group-reports/${onGroup!.id}/close-group`, staff, {
      note: "Gruppen bruges til svindel.",
    });
    expect(res.statusCode).toBe(200);
    const row = dataOf(res);
    expect(row).toMatchObject({
      status: "handled",
      note: "Gruppen bruges til svindel.",
      group: { id: group.id, name: "zqlukketgruppe" },
      can: { closeGroup: false, reopenGroup: true },
    });
    expect(row.groupClosedAt).not.toBeNull();

    const reports = await admin<{ id: number; status: string; handled_by_id: number }[]>`
      SELECT id, status, handled_by_id FROM group_reports WHERE id IN (${onGroup!.id}, ${onSub})`;
    expect(reports.map((r) => [r.status, Number(r.handled_by_id)])).toEqual([
      ["handled", staff.id],
      ["handled", staff.id],
    ]);
    const [gone] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${member.id} AND group_id = ${group.id}`;
    expect(gone!.n).toBe(0);
    const bells = await admin<{ user_id: number }[]>`
      SELECT user_id FROM notifications WHERE notification_type = ${NOTIFICATION_TYPES.groupReportResolved}`;
    expect(bells.map((b) => Number(b.user_id))).toEqual(expect.arrayContaining([stranger.id, subMember.id]));

    const mails = outbox.ofKind("group_closed");
    expect(mails.map((m) => m.to)).toEqual([groupAdmin.email]);
    expect(mails[0]!.text).toContain("Gruppen bruges til svindel.");
    expect(mails[0]!.text).toContain("svar på denne e-mail");
    expect(mails[0]!.text).not.toContain("\u2014");
    expect(mails[0]!.text).toContain("Det gælder også dens undergrupper.");

    const [state] = await admin<{ deleted_by_id: number }[]>`SELECT deleted_by_id FROM groups WHERE id = ${sub.id}`;
    expect(Number(state!.deleted_by_id)).toBe(staff.id);
  });

  it("is gone for the member, its admin, the sub-group's member, the attendee and a stranger", async () => {
    for (const who of [member, groupAdmin]) {
      expect({ who: who.id, seen: await visibleTo(who) }).toEqual({ who: who.id, seen: [] });
    }
    // The two reporters: only their bell row "Thetas team har kigget på din
    // anmeldelse af …" names it, with the name they reported.
    for (const who of [subMember, stranger]) {
      expect({ who: who.id, seen: await visibleTo(who) }).toEqual({ who: who.id, seen: ["/notifications"] });
      const bell = (await call("GET", "/notifications", who)).body;
      expect(bell.match(/zqlukket\w*/g)?.every((name) => name === "zqlukketgruppe" || name === "zqlukketunder")).toBe(true);
      expect(bell).toContain("anmeldelse af zqlukket");
    }
    for (const url of [`/groups/${group.id}`, `/groups/${group.id}/posts`, `/posts/${postId}`, `/events/${eventId}`]) {
      expect((await call("GET", url, member)).statusCode).toBe(404);
    }
    expect((await call("GET", `/conversations/${chatId}`, member)).statusCode).toBe(404);
    expect((await call("GET", `/groups/${group.id}`, null)).statusCode).toBe(404);
  });

  it("leaves no unread chat on the badge, no chat message for the mail bundle, and a send is a 404", async () => {
    expect(await badgeOf(member)).toBe(0);
    expect(await chatMailRows(member)).toBe(0);
    const send = await call("POST", `/conversations/${chatId}/messages`, member, { bodyMarkdown: "Er der nogen?" });
    expect(send.statusCode).toBe(404);
  });

  it("notifies nobody of a chat message the transcode job publishes after the close", async () => {
    await notificationsRepo.withSystemData((ctx) =>
      notifyDirectMessage(ctx, { conversationId: chatId, messageId: 1, authorId: groupAdmin.id, bodyRaw: "zqsent" }),
    );
    expect(await chatMailRows(member)).toBe(0);
  });

  it("keeps the invite-only list through the nightly purge, and the follows", async () => {
    await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.deleteExpiredEventInviteesForJob(ctx, new Date(), 1000),
    );
    expect(await kept()).toEqual({ invitees: 1, follows: 1 });
  });

  it("stops the group's admin hard-deleting a parent whose sub-group is closed", async () => {
    const parent = await createGroup({ name: "zqforaelder", privacyLevel: "public_group" });
    const child = await createGroup({ name: "zqbarn", privacyLevel: "public_group", parentId: parent.id });
    await createMembership(groupAdmin.id, parent.id, { role: "admin" });
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${child.id}`;
    const del = () => api(app, { method: "DELETE", url: `/api/v1/groups/${parent.id}`, cookie: cookies.get(groupAdmin.id) });
    const res = await del();
    expect(res.statusCode).toBe(422);
    // Not "delete the sub-groups first": the admin cannot see the closed one.
    expect(res.body).toContain("lukket af Thetas team");

    await createGroup({ name: "zqbarn2", privacyLevel: "public_group", parentId: parent.id });
    const withOpen = await del();
    expect(withOpen.statusCode).toBe(422);
    expect(withOpen.body).not.toContain("lukket af Thetas team");
  });

  it("keeps everything: rows, memberships (the members-only sweep spared them) and the chat's seats", async () => {
    const [kept] = await admin<{ posts: number; subs: number; seats: number }[]>`
      SELECT (SELECT count(*)::int FROM posts WHERE id = ${postId}) AS posts,
             (SELECT count(*)::int FROM memberships WHERE group_id = ${sub.id} AND status = 'active') AS subs,
             (SELECT count(*)::int FROM conversation_participants WHERE conversation_id = ${chatId}) AS seats`;
    expect(kept).toEqual({ posts: 1, subs: 1, seats: 3 });
  });

  it("still shows in the staff queue, named and closed", async () => {
    const res = await call("GET", "/admin/group-reports?status=handled", staff);
    const rows = dataOf(res) as { group: { name: string } | null; groupClosedAt: string | null; can: { reopenGroup: boolean } }[];
    const named = rows.filter((r) => r.group?.name === "zqlukketgruppe");
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((r) => r.groupClosedAt != null && r.can.reopenGroup)).toBe(true);
    const subRow = rows.find((r) => r.group?.name === "zqlukketunder");
    expect(subRow?.can.reopenGroup).toBe(false);
  });

  it("shows it named and closed to a site moderator too, who may neither close nor reopen (drizzle/0218)", async () => {
    const res = await call("GET", "/admin/group-reports?status=handled", siteModerator);
    expect(res.statusCode).toBe(200);
    const rows = dataOf(res) as { group: { name: string } | null; groupClosedAt: string | null; can: { reopenGroup: boolean; closeGroup: boolean } }[];
    const named = rows.filter((r) => r.group?.name === "zqlukketgruppe");
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((r) => r.groupClosedAt != null && !r.can.reopenGroup && !r.can.closeGroup)).toBe(true);
  });

  it("refuses closing it twice, and reopening the sub-group before its parent", async () => {
    const [r] = await admin<{ id: number }[]>`SELECT id FROM group_reports WHERE group_id = ${group.id} LIMIT 1`;
    expect((await call("POST", `/admin/group-reports/${r!.id}/close-group`, staff, { note: "Igen" })).statusCode).toBe(409);
    const [s] = await admin<{ id: number }[]>`SELECT id FROM group_reports WHERE group_id = ${sub.id} LIMIT 1`;
    expect((await call("POST", `/admin/group-reports/${s!.id}/reopen-group`, staff)).statusCode).toBe(409);
    expect((await call("POST", `/admin/group-reports/${r!.id}/reopen-group`, groupAdmin)).statusCode).toBe(403);
  });

  it("reopens as it was, for everybody, and tells nobody", async () => {
    const [r] = await admin<{ id: number }[]>`SELECT id FROM group_reports WHERE group_id = ${group.id} LIMIT 1`;
    const res = await call("POST", `/admin/group-reports/${r!.id}/reopen-group`, staff);
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ groupClosedAt: null, can: { closeGroup: true, reopenGroup: false } });
    expect(outbox.all).toEqual([]);

    expect(await visibleTo(member)).toEqual(
      expect.arrayContaining([`/groups/${group.id}`, `/posts/${postId}`, `/events/${eventId}`, `/conversations/${chatId}`, "/feed"]),
    );
    expect(await visibleTo(subMember)).toContain(`/groups/${sub.id}`);
    expect((await call("GET", `/groups/${group.id}`, stranger)).statusCode).toBe(200);
    expect(await kept()).toEqual({ invitees: 1, follows: 1 });
    expect((await call("POST", `/admin/group-reports/${r!.id}/reopen-group`, staff)).statusCode).toBe(409);
  });
});

describe("closing a sub-group alone", () => {
  it("leaves its parent and an event another live group co-hosts", async () => {
    const other = await createGroup({ name: "zqandengruppe", privacyLevel: "public_group" });
    const [ev] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, description, location, starts_at, is_private)
      VALUES (${member.id}, 'zqfaelles', '', '', now() + interval '7 days', false) RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${ev!.id}, ${sub.id}), (${ev!.id}, ${other.id})`;
    const id = await fileReport(subMember, sub);
    expect((await call("POST", `/admin/group-reports/${id}/close-group`, staff, { note: "Kun undergruppen" })).statusCode).toBe(200);
    expect(outbox.ofKind("group_closed").every((mail) => !mail.text.includes("undergrupper"))).toBe(true);
    expect((await call("GET", `/groups/${sub.id}`, subMember)).statusCode).toBe(404);
    expect((await call("GET", `/groups/${group.id}`, subMember)).statusCode).toBe(200);
    const [kept] = await admin<{ deleted_at: Date | null }[]>`SELECT deleted_at FROM events WHERE id = ${ev!.id}`;
    expect(kept!.deleted_at).toBeNull();
    expect((await call("POST", `/admin/group-reports/${id}/reopen-group`, staff)).statusCode).toBe(200);
  });
});
