import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../../../src/server.ts";
import { runMessengerImportJob, allocateFreeIds, allocateIds, timeOrderedIdAt } from "../../../src/modules/notifications/messenger-import.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  joinAs,
  setGroupFeature,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "../../factories.ts";
import { api, signIn } from "../../groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "../../mail-helpers.ts";
import { openStoredMessage } from "../../dm-crypto-helpers.ts";
import { withData } from "../../../src/data/context.ts";
import { messengerImportRepo } from "../../../src/data/index.ts";

/**
 * ============================================================================
 * A GROUP'S CHAT, SEEDED FROM A MESSENGER EXPORT — OSO-1016
 * ============================================================================
 *
 * One group, followed through the whole life of the experiment: the chat is
 * created and seats the members, membership keeps the seats in step, a thread
 * is staged and committed silently with its history intact, a name is
 * claimed through its link and another re-mapped by an admin, and the import
 * is undone without taking a message written since.
 */

let app: FastifyInstance;
let owner: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let staff: SeededUser;
let latecomer: SeededUser;
let group: SeededGroup;
const cookie: Record<string, string> = {};

const T0 = Date.UTC(2019, 4, 17, 18, 30);
let outbox: MailOutbox;

beforeAll(async () => {
  outbox = installMailOutbox();
  app = await buildServer();
  await app.ready();
  owner = await createUser({ name: "Ejer Admin" });
  member = await createUser({ name: "Mette Medlem" });
  stranger = await createUser({ name: "Frede Fremmed" });
  latecomer = await createUser({ name: "Lone Senere" });
  staff = await createUser({ name: "Site Admin", admin: true });
  for (const [k, u] of Object.entries({ owner, member, stranger, latecomer, staff })) cookie[k] = await signIn(u.id);
  group = await createGroup({ privacyLevel: "private_group", slug: uniq("messenger") });
  await createMembership(owner.id, group.id, { role: "admin" });
  await createMembership(member.id, group.id);
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

// The bodies are read loosely: each test asserts the fields it is about.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = { data: any };
const call = async (who: string | undefined, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) => {
  const res = await api(app, { method, url: `/api/v1${url}`, cookie: who ? cookie[who] : undefined, payload });
  return { statusCode: res.statusCode, json: () => res.json<Body>() };
};

async function seats(conversationId: number): Promise<number[]> {
  const rows = await admin<{ user_id: string }[]>`
    SELECT user_id FROM conversation_participants WHERE conversation_id = ${conversationId} ORDER BY user_id`;
  return rows.map((r) => Number(r.user_id));
}

async function chatUpload(userId: number, conversationId: number, status = "ready"): Promise<number> {
  const name = `${uniq("img")}.jpg`;
  const [row] = await admin<{ id: string }[]>`
    INSERT INTO uploads (sha1, original_filename, url, extension, content_type, filesize, user_id, scope_type, scope_id, status)
    VALUES (${uniq("sha")}, ${name}, ${`/uploads/${name}`}, 'jpg', 'image/jpeg', 2048, ${userId}, 'conversation', ${conversationId}, ${status})
    RETURNING id`;
  return Number(row!.id);
}

let chatId: number;
let importId: number;
let liveId: number;

describe("the group's chat", () => {
  it("is off until an admin turns it on — any group, no experiment", async () => {
    const res = await call("owner", "GET", `/groups/${group.id}/chat`);
    expect(res.json().data).toEqual({ conversationId: null, joined: false, messageCount: null, can: { create: true } });
  });

  it("is created by an admin, not a member, and seats its creator only", async () => {
    expect((await call("member", "GET", `/groups/${group.id}/chat`)).json().data.can).toEqual({ create: false });
    expect((await call("member", "PUT", `/groups/${group.id}/chat`)).statusCode).toBe(403);
    const res = await call("owner", "PUT", `/groups/${group.id}/chat`);
    expect(res.statusCode).toBe(200);
    chatId = res.json().data.conversationId;
    expect(res.json().data.joined).toBe(true);
    expect(await seats(chatId)).toEqual([owner.id]);
    // The member previews it, unseated.
    expect((await call("member", "GET", `/groups/${group.id}/chat`)).json().data).toMatchObject({
      conversationId: chatId,
      joined: false,
    });
    // Idempotent.
    expect((await call("owner", "PUT", `/groups/${group.id}/chat`)).json().data.conversationId).toBe(chatId);
    expect(await seats(chatId)).toEqual([owner.id]);
    // The member joins; the tests below are about a seated member.
    await joinAs(member, chatId);
    expect((await call("member", "GET", `/groups/${group.id}/chat`)).json().data.conversationId).toBe(chatId);
    expect((await call("owner", "GET", `/groups/${group.id}/chat`)).json().data.can).toEqual({ create: false });
  });

  it("sends a big group's chat with the first seats only, and counts them all (OSO-1029)", async () => {
    const big = await createGroup({ privacyLevel: "private_group", slug: uniq("stor") });
    await createMembership(owner.id, big.id, { role: "admin" });
    const others: SeededUser[] = [];
    for (let i = 0; i < 24; i++) others.push(await createUser({ name: `Medlem ${i}` }));
    for (const u of others) await createMembership(u.id, big.id);
    await createMembership(member.id, big.id);
    const id = (await call("owner", "PUT", `/groups/${big.id}/chat`)).json().data.conversationId;
    for (const u of [...others, member]) await joinAs(u, id);
    const conv = (await call("member", "GET", `/conversations/${id}`)).json().data;
    expect(conv.participantCount).toBe(26);
    // Twenty, and the viewer besides when their seat is not among them.
    const selfIn20 = conv.participants.slice(0, 20).some((p: { isSelf: boolean }) => p.isSelf);
    expect(conv.participants).toHaveLength(selfIn20 ? 20 : 21);
    expect(conv.participants.find((p: { isSelf: boolean }) => p.isSelf)?.user.id).toBe(member.id);
    expect(conv.sharedGroups).toEqual([]);
    const inbox = (await call("member", "GET", `/conversations`)).json().data;
    expect(inbox.find((c: { id: number }) => c.id === id)).toMatchObject({ participantCount: 26 });
  });

  it("is joined, not given: joining the group seats nobody, losing it unseats you", async () => {
    await createMembership(latecomer.id, group.id);
    expect(await seats(chatId)).not.toContain(latecomer.id);
    await joinAs(latecomer, chatId);
    expect(await seats(chatId)).toContain(latecomer.id);
    await admin`UPDATE memberships SET status = 'banned' WHERE user_id = ${latecomer.id} AND group_id = ${group.id}`;
    expect(await seats(chatId)).not.toContain(latecomer.id);
    expect((await call("latecomer", "GET", `/conversations/${chatId}`)).statusCode).toBe(404);
    await admin`DELETE FROM memberships WHERE user_id = ${latecomer.id} AND group_id = ${group.id}`;
  });

  it("can be left, and joined again — but not added to or renamed", async () => {
    const conv = (await call("member", "GET", `/conversations/${chatId}`)).json().data;
    expect(conv.can).toMatchObject({ leave: true, addParticipants: false, rename: false, mute: true });
    const left = await call("member", "POST", `/conversations/${chatId}/leave`);
    expect(left.statusCode).toBe(200);
    // Still a member of the group, so what is left is a preview of the chat.
    expect(left.json().data).toMatchObject({ preview: true, can: { join: true } });
    expect(await seats(chatId)).not.toContain(member.id);
    const back = await call("member", "POST", `/conversations/${chatId}/join`);
    expect(back.json().data).toMatchObject({ preview: false, state: "accepted" });
    expect(await seats(chatId)).toContain(member.id);
  });

  it("is called what the group is called, wears its cover, and is a group even with one other seat", async () => {
    const conv = (await call("member", "GET", `/conversations/${chatId}`)).json().data;
    expect(conv).toMatchObject({ name: group.name, isGroup: true, group: { id: group.id, name: group.name } });
    // No cover: the group's initial, not a member's face.
    expect(conv.avatar.small).not.toContain(`/media/${owner.id}`);
    const cover = await chatUpload(owner.id, chatId);
    await admin`UPDATE groups SET cover_image_id = ${cover} WHERE id = ${group.id}`;
    const covered = (await call("member", "GET", `/conversations/${chatId}`)).json().data;
    // Signed: the group is closed.
    // The group's square crop, as its rows draw it (OSO-1633).
    expect(covered.avatar.small).toMatch(new RegExp(`/media/${cover}/sq96\\?exp=\\d+&sig=`));
    expect(covered.avatar.large).toMatch(new RegExp(`/media/${cover}/sq192\\?exp=\\d+&sig=`));
    await admin`UPDATE groups SET cover_image_id = NULL WHERE id = ${group.id}`;
    const inbox = (await call("member", "GET", `/conversations`)).json().data;
    expect(inbox.find((c: { id: number }) => c.id === chatId)).toMatchObject({ name: group.name, isGroup: true });
  });
});

describe("a Messenger import", () => {
  const authors = ["Ejer på FB", "Mette M", "Esther Udenfor", "Bo Udenfor"].map((name) => ({ name, userId: null }));
  const items = [
    { idx: 0, sender: "Esther Udenfor", sentAt: T0, text: "Hej alle sammen 👋", media: [], reactions: [{ actor: "Mette M", emoji: "❤️" }] },
    { idx: 1, sender: "Mette M", sentAt: T0 + 60_000, text: "Hej Esther!", media: [], reactions: [] },
    { idx: 2, sender: "Ejer på FB", sentAt: T0 + 60_000, text: null, media: [{ path: "inbox/x/photos/1.jpg", kind: "image" }], reactions: [{ actor: "Esther Udenfor", emoji: "😂" }] },
    { idx: 3, sender: "Bo Udenfor", sentAt: T0 + 86_400_000, text: "Ses i morgen", media: [{ path: "inbox/x/photos/missing.jpg", kind: "image" }], reactions: [] },
    // Its only file never arrives: nothing would be left to show, so it is not imported.
    { idx: 4, sender: "Bo Udenfor", sentAt: T0 + 86_500_000, text: null, media: [{ path: "inbox/x/photos/gone.jpg", kind: "image" }], reactions: [] },
  ];

  it("is the group admins' alone, and only with the experiment on", async () => {
    expect((await call("owner", "GET", `/groups/${group.id}/messenger-import`)).statusCode).toBe(404);
    await setGroupFeature(group.id, "messenger_import");
    expect((await call("member", "GET", `/groups/${group.id}/messenger-import`)).statusCode).toBe(403);
    expect((await call("owner", "GET", `/groups/${group.id}/messenger-import`)).json().data).toBeNull();
  });

  it("starts as a draft, and the same thread resumes it", async () => {
    const body = { source: "facebook", threadKey: "inbox/x", title: "Familien", messageCount: items.length, authors };
    // Created already mapped — but never onto somebody outside the group.
    const stranger_ = authors.map((a) => (a.name === "Mette M" ? { ...a, userId: stranger.id } : a));
    expect((await call("owner", "POST", `/groups/${group.id}/messenger-import`, { ...body, authors: stranger_ })).statusCode).toBe(422);
    const res = await call("owner", "POST", `/groups/${group.id}/messenger-import`, body);
    expect(res.statusCode).toBe(201);
    importId = res.json().data.id;
    expect(res.json().data).toMatchObject({ status: "draft", receivedCount: 0, authors: expect.any(Array) });
    expect((await call("owner", "POST", `/groups/${group.id}/messenger-import`, body)).json().data.id).toBe(importId);
    const other = await call("owner", "POST", `/groups/${group.id}/messenger-import`, { ...body, threadKey: "inbox/y" });
    expect(other.statusCode).toBe(409);
    expect((await call("member", "PUT", `/messenger-imports/${importId}/items`, { items })).statusCode).toBe(404);
    // The site's staff see the row (RLS), but have no seat in the chat: the
    // id is no way round the group page's 403.
    expect((await call("staff", "GET", `/groups/${group.id}/messenger-import`)).statusCode).toBe(403);
    expect((await call("staff", "PUT", `/messenger-imports/${importId}/items`, { items })).statusCode).toBe(403);
    expect((await call("staff", "DELETE", `/messenger-imports/${importId}`)).statusCode).toBe(403);
  });

  it("takes messages in batches, refusing a name it does not know", async () => {
    const bad = await call("owner", "PUT", `/messenger-imports/${importId}/items`, {
      items: [{ ...items[0], sender: "Ukendt" }],
    });
    expect(bad.statusCode).toBe(422);
    // An id is made from the instant, so the instant has to be a real one.
    for (const sentAt of [Date.now() + 7 * 86_400_000, 1_700_000_000_000_000]) {
      const future = await call("owner", "PUT", `/messenger-imports/${importId}/items`, { items: [{ ...items[0], sentAt }] });
      expect(future.statusCode).toBe(422);
    }
    const twice = await call("owner", "PUT", `/messenger-imports/${importId}/items`, { items: [items[0], items[0]] });
    expect(twice.statusCode).toBe(422);
    await call("owner", "PUT", `/messenger-imports/${importId}/items`, { items: items.slice(0, 2) });
    // A draft still being sent lives a week from its last send, not its first.
    await admin`UPDATE messenger_imports SET expires_at = now() + interval '1 hour' WHERE id = ${importId}`;
    const res = await call("owner", "PUT", `/messenger-imports/${importId}/items`, { items: items.slice(1) });
    expect(res.json().data.receivedCount).toBe(5);
    // DM text from the start: staged sealed under the chat's key (OSO-935).
    const [staged] = await admin<{ body: string }[]>`
      SELECT body FROM messenger_import_items WHERE import_id = ${importId} AND idx = 0`;
    expect(staged!.body).toMatch(/^dm1\./);
    const [row] = await admin<{ days: number }[]>`
      SELECT extract(epoch FROM expires_at - now()) / 86400 AS days FROM messenger_imports WHERE id = ${importId}`;
    expect(Number(row!.days)).toBeGreaterThan(6.9);
  });

  it("records uploaded files by path, only the chat's own and only paths in the thread", async () => {
    const elsewhere = await chatUpload(owner.id, 1);
    expect(
      (await call("owner", "PUT", `/messenger-imports/${importId}/media`, { path: "inbox/x/photos/1.jpg", uploadId: elsewhere })).statusCode,
    ).toBe(422);
    const upload = await chatUpload(owner.id, chatId);
    expect(
      (await call("owner", "PUT", `/messenger-imports/${importId}/media`, { path: "inbox/x/not-used.jpg", uploadId: upload })).statusCode,
    ).toBe(422);
    const res = await call("owner", "PUT", `/messenger-imports/${importId}/media`, { path: "inbox/x/photos/1.jpg", uploadId: upload });
    expect(res.statusCode).toBe(200);
    // The totals, not the import: a big thread's path list is not sent per file.
    expect(res.json().data).toEqual({ uploadedCount: 1, mediaBytes: 2048, processingCount: 0 });
    // Three files carried (one never arrives, one will be refused), one up.
    expect((await call("owner", "GET", `/groups/${group.id}/messenger-import`)).json().data).toMatchObject({
      uploadedPaths: ["inbox/x/photos/1.jpg"],
      fileCount: 3,
      uploadedFileCount: 1,
    });

    // Unticked on a later send: remembered (no second upload if ticked again),
    // but no longer counted against the cap or waited for.
    const without = items.map((i) => (i.idx === 2 ? { ...i, media: [] } : i));
    await call("owner", "PUT", `/messenger-imports/${importId}/items`, { items: without });
    const after = (await call("owner", "GET", `/groups/${group.id}/messenger-import`)).json().data;
    expect(after).toMatchObject({ uploadedPaths: ["inbox/x/photos/1.jpg"], mediaBytes: 0 });
    await call("owner", "PUT", `/messenger-imports/${importId}/items`, { items });
  });

  it("maps names to members — never to a stranger", async () => {
    const draft = (await call("owner", "GET", `/groups/${group.id}/messenger-import`)).json().data;
    const id = (name: string) => draft.authors.find((a: { name: string }) => a.name === name).id;
    expect(
      (await call("owner", "PUT", `/messenger-imports/${importId}/authors/${id("Mette M")}`, { userId: stranger.id })).statusCode,
    ).toBe(422);
    await call("owner", "PUT", `/messenger-imports/${importId}/authors/${id("Mette M")}`, { userId: member.id });
    // Mapped while a member, gone by the commit: the job gives the name a link instead.
    await createMembership(latecomer.id, group.id);
    await call("owner", "PUT", `/messenger-imports/${importId}/authors/${id("Bo Udenfor")}`, { userId: latecomer.id });
    await admin`DELETE FROM memberships WHERE user_id = ${latecomer.id} AND group_id = ${group.id}`;
    const res = await call("owner", "PUT", `/messenger-imports/${importId}/authors/${id("Ejer på FB")}`, { userId: owner.id });
    expect(res.json().data.can.commit).toBe(true);
  });

  it("needs consent, then lands the thread silently with its history intact", async () => {
    expect((await call("owner", "POST", `/messenger-imports/${importId}/commit`, { consent: false })).statusCode).toBe(422);
    const res = await call("owner", "POST", `/messenger-imports/${importId}/commit`, { consent: true });
    expect(res.json().data.status).toBe("committing");
    const notificationsBefore = await admin`SELECT count(*)::int AS n FROM notifications`;
    expect(await runMessengerImportJob({ importId })).toEqual({ status: "done" });
    const notificationsAfter = await admin`SELECT count(*)::int AS n FROM notifications`;
    expect(notificationsAfter[0]!.n).toBe(notificationsBefore[0]!.n);

    const thread = (await call("member", "GET", `/conversations/${chatId}/messages?limit=50`)).json().data;
    expect(thread.map((m: { createdAt: string }) => m.createdAt)).toEqual([
      new Date(T0).toISOString(),
      new Date(T0 + 60_000).toISOString(),
      new Date(T0 + 60_000).toISOString(),
      new Date(T0 + 86_400_000).toISOString(),
    ]);
    const [esther, mette, ejer, bo] = thread;
    // DM TEXT AT REST (OSO-935): stored sealed under the chat's key, served
    // in the clear — the staged text as well as the message it became.
    const [stored] = await admin<{ body_raw: string }[]>`SELECT body_raw FROM messages WHERE id = ${esther.id}`;
    expect(stored!.body_raw).toMatch(/^dm1\./);
    expect((await openStoredMessage(esther.id)).bodyRaw).toBe("Hej alle sammen 👋");
    // The staged text was sealed too (see the batches), and is gone now that
    // it is a message: kept, it would outlive a deleted message.
    const [staged] = await admin<{ body: string | null }[]>`
      SELECT body FROM messenger_import_items WHERE import_id = ${importId} AND idx = 0`;
    expect(staged!.body).toBeNull();
    // The group's chat has no name of its own to seal: its group titles it.
    const [chatRow] = await admin<{ name: string | null }[]>`SELECT name FROM conversations WHERE id = ${chatId}`;
    expect(chatRow!.name).toBeNull();
    expect(esther).toMatchObject({ author: null, importedAuthorName: "Esther Udenfor" });
    expect(esther.reactions).toEqual([expect.objectContaining({ emoji: "❤️", count: 1, mine: true })]);
    expect(mette).toMatchObject({ author: { id: member.id }, isMine: true, importedAuthorName: "Mette M" });
    expect(ejer.attachments).toHaveLength(1);
    // A reaction by somebody without an account waits for them in the staged item.
    expect(ejer.reactions).toEqual([]);
    // A file that never arrived leaves the message, without it.
    expect(bo).toMatchObject({ author: null, attachments: [], importedAuthorName: "Bo Udenfor" });
    expect(thread).toHaveLength(4);
    expect(thread.map((m: { id: number }) => m.id)).toEqual([...thread.map((m: { id: number }) => m.id)].sort((a, b) => a - b));

    // Read up to the last message, but unread as a chat — and at the top of
    // the inbox, though its newest message is from a day after T0.
    const conv = (await call("member", "GET", `/conversations/${chatId}`)).json().data;
    expect(conv.unreadCount).toBe(0);
    expect(conv.hasUnseenActivity).toBe(true);
    expect(Date.parse(conv.lastMessageAt)).toBeGreaterThan(T0 + 86_400_000);

    // A reply quotes an unclaimed name by its Messenger name, as the bubble does.
    const reply = await call("member", "POST", `/conversations/${chatId}/messages`, {
      bodyMarkdown: "Svar", replyToMessageId: esther.id,
    });
    expect(reply.json().data.replyTo).toMatchObject({ author: null, importedAuthorName: "Esther Udenfor" });
    await call("member", "DELETE", `/messages/${reply.json().data.id}`);
  });

  it("is one import per chat at a time", async () => {
    const res = await call("owner", "POST", `/groups/${group.id}/messenger-import`, {
      source: "facebook", threadKey: "inbox/z", title: "Igen", messageCount: 1, authors: [{ name: "A", userId: null }],
    });
    expect(res.statusCode).toBe(409);
  });

  it("answers null, not a failed transaction, to the import that loses the race for the chat (OSO-1484)", async () => {
    // Past the route's own check, as the second of two simultaneous starts is:
    // the chat already has a live import, and only the unique index says so.
    const lost = withData({ id: owner.id, isStaff: false }, (ctx) =>
      messengerImportRepo.createImport(ctx, {
        groupId: group.id, conversationId: chatId, createdById: owner.id, source: "facebook",
        threadKey: "inbox/race", title: "Kapløb", messageCount: 1, authors: [{ name: "A", userId: null }],
      }),
    );
    await expect(lost).resolves.toBeNull();
  });

  it("gives an unmapped name a single-use link that joins the group and claims its words", async () => {
    const done = (await call("owner", "GET", `/groups/${group.id}/messenger-import`)).json().data;
    // Five staged, four landed: the one with nothing left to show was left out.
    expect(done).toMatchObject({ messageCount: 5, importedCount: 4 });
    const esther = done.authors.find((a: { name: string }) => a.name === "Esther Udenfor");
    // Mapped to the latecomer, who left before the commit: a link, not their messages.
    expect(done.authors.find((a: { name: string }) => a.name === "Bo Udenfor")).toMatchObject({ user: null, hasClaimLink: true });
    expect(esther).toMatchObject({ user: null, hasClaimLink: true, messageCount: 1 });
    const mette = done.authors.find((a: { name: string }) => a.name === "Mette M");
    expect(mette.hasClaimLink).toBe(false);
    expect((await call("owner", "POST", `/messenger-imports/${importId}/authors/${mette.id}/link`)).statusCode).toBe(409);

    const { url } = (await call("owner", "POST", `/messenger-imports/${importId}/authors/${esther.id}/link`)).json().data;
    const token = url.split("/").pop();
    const info = await call(undefined, "GET", `/messenger-claims/${token}`);
    expect(info.json().data).toMatchObject({ groupName: group.name, authorName: "Esther Udenfor", messageCount: 1 });
    expect((await call(undefined, "POST", `/messenger-claims/${token}`)).statusCode).toBe(401);

    // Signed out, the link is an invitation like a group's open link: an
    // account through it, whose activation comes back here to claim.
    const register = (email: string) =>
      call(undefined, "POST", `/messenger-claims/${token}/registrations`, { firstName: "Esther", lastName: "Udenfor", email });
    const newcomer = `${uniq("esther")}@example.com`;
    expect((await register(newcomer)).statusCode).toBe(202);
    const [activation] = outbox.to(newcomer);
    expect(activation).toMatchObject({ kind: "group_link_activation", subject: expect.stringContaining(group.name) });
    expect(activation!.text).toContain(`?next=${encodeURIComponent(`/invitationer/messenger/${token}`)}`);
    // Nothing is claimed or joined by the form — whoever holds the link fills it in.
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = ${newcomer}`;
    expect(row!.n).toBe(0);
    // An address with an account is mailed the link itself.
    expect((await register(latecomer.email)).statusCode).toBe(202);
    const [existing] = outbox.to(latecomer.email);
    expect(existing).toMatchObject({ kind: "group_link_existing_user" });
    expect(existing!.text).toContain(`/invitationer/messenger/${token}`);
    expect((await call(undefined, "POST", `/messenger-claims/nope/registrations`, { firstName: "A", lastName: "B", email: newcomer })).statusCode).toBe(404);

    // Expelled is refused like banned: a forwarded link must not undo it.
    await createMembership(latecomer.id, group.id);
    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${latecomer.id} AND group_id = ${group.id}`;
    expect((await call("latecomer", "POST", `/messenger-claims/${token}`)).statusCode).toBe(403);
    expect(await seats(chatId)).not.toContain(latecomer.id);
    await admin`DELETE FROM memberships WHERE user_id = ${latecomer.id} AND group_id = ${group.id}`;

    const claimed = await call("stranger", "POST", `/messenger-claims/${token}`);
    expect(claimed.json().data).toEqual({ groupId: group.id, conversationId: chatId });
    // The claim seats its claimant (`app_messenger_claim` joins them, drizzle/0193):
    // a seat, accepted, not merely a preview by membership.
    const [claimSeat] = await admin<{ state: string }[]>`
      SELECT state FROM conversation_participants WHERE conversation_id = ${chatId} AND user_id = ${stranger.id}`;
    expect(claimSeat).toEqual({ state: "accepted" });
    expect((await call("stranger", "GET", `/conversations/${chatId}`)).json().data).toMatchObject({ preview: false });
    const thread = (await call("stranger", "GET", `/conversations/${chatId}/messages?limit=50`)).json().data;
    expect(thread[0]).toMatchObject({ author: { id: stranger.id }, isMine: true });
    expect(thread[2].reactions).toEqual([expect.objectContaining({ emoji: "😂", mine: true })]);
    expect((await call("latecomer", "POST", `/messenger-claims/${token}`)).statusCode).toBe(404);

    // Un-mapped again, the name gets a NEW link — the claimed one stays dead.
    const unmapped = await call("owner", "PUT", `/messenger-imports/${importId}/authors/${esther.id}`, { userId: null });
    expect(unmapped.json().data.authors.find((a: { id: number }) => a.id === esther.id)).toMatchObject({
      user: null,
      hasClaimLink: true,
      claimedAt: null,
    });
    const again = (await call("owner", "POST", `/messenger-imports/${importId}/authors/${esther.id}/link`)).json().data.url;
    expect(again).not.toBe(url);
    expect((await call(undefined, "GET", `/messenger-claims/${token}`)).statusCode).toBe(404);
    expect((await call(undefined, "GET", `/messenger-claims/${again.split("/").pop()}`)).statusCode).toBe(200);
    await call("owner", "PUT", `/messenger-imports/${importId}/authors/${esther.id}`, { userId: stranger.id });
  });

  it("lets an admin re-map a name after the fact", async () => {
    const done = (await call("owner", "GET", `/groups/${group.id}/messenger-import`)).json().data;
    const mette = done.authors.find((a: { name: string }) => a.name === "Mette M");
    const res = await call("owner", "PUT", `/messenger-imports/${importId}/authors/${mette.id}`, { userId: null });
    expect(res.json().data.authors.find((a: { id: number }) => a.id === mette.id)).toMatchObject({ user: null, hasClaimLink: true });
    const thread = (await call("member", "GET", `/conversations/${chatId}/messages?limit=50`)).json().data;
    expect(thread[1]).toMatchObject({ author: null, importedAuthorName: "Mette M" });
    expect(thread[0].reactions).toEqual([]);
  });

  it("undoes exactly the import — a message written since stays", async () => {
    const live = await call("member", "POST", `/conversations/${chatId}/messages`, { bodyMarkdown: "Skrevet bagefter" });
    expect(live.statusCode).toBe(201);
    const res = await call("owner", "DELETE", `/messenger-imports/${importId}`);
    expect(res.json().data.status).toBe("undone");
    // The commit's unread dot goes with the messages.
    expect((await call("owner", "GET", `/conversations/${chatId}`)).json().data.hasUnseenActivity).toBe(false);
    const thread = (await call("member", "GET", `/conversations/${chatId}/messages?limit=50`)).json().data;
    expect(thread.map((m: { bodyMarkdown: string | null; importedAuthorName: string | null }) => m.importedAuthorName)).toEqual([null]);
    liveId = live.json().data.id;
  });

  it("lands in a chat already written in, among its messages, and undoes without losing anybody's place", async () => {
    // The owner has read the chat's one message; the thread runs from before it to after it.
    await admin`UPDATE conversation_participants SET last_read_message_id = ${liveId}
                 WHERE conversation_id = ${chatId} AND user_id = ${owner.id}`;
    const body = { source: "facebook", threadKey: "inbox/w", title: "Igen", messageCount: 2, authors: [{ name: "A", userId: null }] };
    const res = await call("owner", "POST", `/groups/${group.id}/messenger-import`, body);
    expect(res.statusCode).toBe(201);
    const id = res.json().data.id;
    const later = Date.now() + 60_000;
    await call("owner", "PUT", `/messenger-imports/${id}/items`, {
      items: [
        { idx: 0, sender: "A", sentAt: T0, text: "Før", media: [], reactions: [] },
        { idx: 1, sender: "A", sentAt: later, text: "Efter", media: [], reactions: [] },
      ],
    });
    await call("owner", "POST", `/messenger-imports/${id}/commit`, { consent: true });
    expect(await runMessengerImportJob({ importId: id })).toEqual({ status: "done" });

    const thread = (await call("owner", "GET", `/conversations/${chatId}/messages?limit=50`)).json().data;
    expect(thread.map((m: { createdAt: string }) => Date.parse(m.createdAt))).toEqual(
      [T0, Date.parse(thread[1].createdAt), later],
    );
    expect(thread[1].id).toBe(liveId);
    // `seq` in the same order as the ids — what unread counts and the inbox compare.
    const rows = await admin<{ id: string }[]>`SELECT id FROM messages WHERE conversation_id = ${chatId} ORDER BY seq`;
    expect(rows.map((r) => Number(r.id))).toEqual([...rows.map((r) => Number(r.id))].sort((a, b) => a - b));
    expect((await call("owner", "GET", `/conversations/${chatId}`)).json().data.unreadCount).toBe(0);

    // Read up to "Efter" now; undone, the owner is back at the message that stays, not at the start.
    await call("owner", "DELETE", `/messenger-imports/${id}`);
    const [seat] = await admin<{ last_read_message_id: string | null }[]>`
      SELECT last_read_message_id FROM conversation_participants WHERE conversation_id = ${chatId} AND user_id = ${owner.id}`;
    expect(Number(seat!.last_read_message_id)).toBe(liveId);
    expect((await call("owner", "GET", `/conversations/${chatId}`)).json().data.unreadCount).toBe(0);
  });
});

describe("historic message ids", () => {
  it("are the time-ordered id of their instant, rising strictly, stepping past taken ones", () => {
    const t = Date.UTC(2020, 0, 1);
    expect(allocateIds([t, t, t + 1])).toEqual([timeOrderedIdAt(t), timeOrderedIdAt(t) + 1, timeOrderedIdAt(t + 1)]);
    expect(allocateIds([t, t], new Set([timeOrderedIdAt(t)]))).toEqual([timeOrderedIdAt(t) + 1, timeOrderedIdAt(t) + 2]);
  });

  it("settle when the same thread is already in two other groups", async () => {
    const t = Date.UTC(2020, 0, 1);
    // Two earlier imports hold the instant's id and the one after it.
    const table = new Set([timeOrderedIdAt(t), timeOrderedIdAt(t) + 1]);
    const ids = await allocateFreeIds([t], async (batch) => batch.filter((id) => table.has(id)));
    expect(ids).toEqual([timeOrderedIdAt(t) + 2]);
  });
});
