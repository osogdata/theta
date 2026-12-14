import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  joinAs,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { enablePushForSuite } from "./vapid-helpers.ts";
import { api, createUpload, signIn, updateGroupRow } from "./groups-factories.ts";

/**
 * OPT-IN GROUP CHATS, ON THE WIRE (drizzle/0193). An active member who has
 * not joined their group's chat PREVIEWS it — reads it, writes nothing — and
 * joins or leaves it with one call each, silently. Nobody outside the group
 * sees it, a public group's included.
 */

let app: FastifyInstance;

// The bodies are read loosely: each test asserts the fields it is about.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = { data: any; error: { code: string } };
const req = async (opts: Parameters<typeof api>[1]) => {
  const res = await api(app, opts);
  return { statusCode: res.statusCode, json: () => res.json<Body>() };
};

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

interface World {
  boss: SeededUser;
  m: SeededUser;
  s: SeededUser;
  group: SeededGroup;
  chatId: number;
  messageId: number;
  postId: number;
  cookie: Record<"boss" | "m" | "s", string>;
}

/**
 * A public group with a chat its admin turned on (and so sits in), one
 * message from the admin carrying a reaction and an image, and a post's card.
 * `m` is an active member without a seat; `s` a signed-in stranger.
 */
async function world(): Promise<World> {
  const boss = await createUser({ name: "Bo Boss" });
  const m = await createUser({ name: "Mia Medlem" });
  const s = await createUser({ name: "Sune Fremmed" });
  const cookie = { boss: await signIn(boss.id), m: await signIn(m.id), s: await signIn(s.id) };
  const group = await createGroup({ privacyLevel: "public_group" });
  await createMembership(boss.id, group.id, { role: "admin" });
  await createMembership(m.id, group.id);

  const chat = await req({ method: "PUT", url: `/api/v1/groups/${group.id}/chat`, cookie: cookie.boss });
  expect(chat.statusCode).toBe(200);
  const chatId = chat.json().data.conversationId as number;

  const uploadId = await createUpload();
  await admin`
    UPDATE uploads SET user_id = ${boss.id}, scope_type = 'conversation', scope_id = ${chatId},
                       content_type = 'image/jpeg'
     WHERE id = ${uploadId}`;
  const sent = await req({
    method: "POST",
    url: `/api/v1/conversations/${chatId}/messages`,
    cookie: cookie.boss,
    payload: { bodyMarkdown: "Velkommen i chatten", attachments: [{ uploadId, kind: "image" }] },
  });
  expect(sent.statusCode).toBe(201);
  const messageId = sent.json().data.id as number;
  const reacted = await req({
    method: "PUT",
    url: `/api/v1/messages/${messageId}/reactions/${encodeURIComponent("👍")}`,
    cookie: cookie.boss,
  });
  expect(reacted.statusCode).toBeLessThan(300);

  await updateGroupRow(group.id, { share_posts_in_chat: true });
  const posted = await req({
    method: "POST",
    url: `/api/v1/groups/${group.id}/posts`,
    cookie: cookie.boss,
    payload: { bodyMarkdown: "Arbejdsdag i haven på lørdag" },
  });
  expect(posted.statusCode).toBe(201);
  const postId = posted.json().data.id as number;

  return { boss, m, s, group, chatId, messageId, postId, cookie };
}

const get = (url: string, cookie: string) => req({ method: "GET", url: `/api/v1${url}`, cookie });
const post = (url: string, cookie: string, payload?: unknown) =>
  req({ method: "POST", url: `/api/v1${url}`, cookie, ...(payload === undefined ? {} : { payload }) });

async function seatOf(conversationId: number, userId: number) {
  const [row] = await admin<{ state: string }[]>`
    SELECT state FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${userId}`;
  return row ?? null;
}

/** What a write must not have moved: the chat's rows, its seats, and every notification. */
async function footprint(conversationId: number) {
  const [row] = await admin<{ messages: number; reactions: number; seats: string; notifications: number }[]>`
    SELECT (SELECT count(*)::int FROM messages WHERE conversation_id = ${conversationId}) AS messages,
           (SELECT count(*)::int FROM message_reactions r JOIN messages x ON x.id = r.message_id
             WHERE x.conversation_id = ${conversationId}) AS reactions,
           (SELECT string_agg(user_id || ':' || state || ':' || muted || ':' || coalesce(last_read_message_id::text, '-'), ','
                              ORDER BY user_id)
              FROM conversation_participants WHERE conversation_id = ${conversationId}) AS seats,
           (SELECT count(*)::int FROM notifications) AS notifications`;
  return row!;
}

const NO_CAN = {
  reply: false,
  accept: false,
  decline: false,
  leave: false,
  mute: false,
  markRead: false,
  markUnread: false,
  addParticipants: false,
  startGroup: false,
  inviteLink: false,
  removeParticipants: false,
  rename: false,
  report: false,
  call: false,
};

describe("previewing a group's chat", () => {
  it("a member previews the chat read-only", async () => {
    const w = await world();
    const res = await get(`/conversations/${w.chatId}`, w.cookie.m);
    expect(res.statusCode).toBe(200);
    const conv = res.json().data;
    expect(conv).toMatchObject({
      id: w.chatId,
      preview: true,
      state: "left",
      isRequest: false,
      muted: false,
      postCardPush: null,
      unreadCount: 0,
      group: { id: w.group.id },
    });
    expect(conv.can).toEqual({ ...NO_CAN, join: true });
    // The roster is the seated: the admin, not the previewer.
    expect(conv.participants.map((p: { user: { id: number } }) => p.user.id)).toEqual([w.boss.id]);
    expect(conv.lastMessage).not.toBeNull();

    // The seated admin's own view says it is no preview.
    const seated = (await get(`/conversations/${w.chatId}`, w.cookie.boss)).json().data;
    expect(seated).toMatchObject({ preview: false, state: "accepted" });
    expect(seated.can).toMatchObject({ join: false, leave: true, reply: true });
  });

  it("the preview renders like a seat", async () => {
    const w = await world();
    const url = `/conversations/${w.chatId}/messages?limit=50&kinds=post_card`;
    const asMember = await get(url, w.cookie.m);
    expect(asMember.statusCode).toBe(200);
    const asAdmin = await get(url, w.cookie.boss);
    const mine = asMember.json().data as Record<string, unknown>[];
    const theirs = asAdmin.json().data as Record<string, unknown>[];
    expect(mine.map((x) => x.id)).toEqual(theirs.map((x) => x.id));

    const message = mine.find((x) => x.id === w.messageId)!;
    expect(message.reactions).toEqual([expect.objectContaining({ emoji: "👍", count: 1, mine: false })]);
    expect(message.attachments).toHaveLength(1);
    expect(message.can).toEqual({ react: false, quote: false, delete: false, edit: false });
    const card = mine.find((x) => x.kind === "post_card");
    expect(card).toMatchObject({ post: { id: w.postId } });

    // The same payload as the admin's, apart from what is the viewer's own.
    // Signed media URLs carry their own expiry; compare without the query.
    const unsigned = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/\?exp=\d+&sig=[^"]+/g, ""));
    const viewerFree = (x: Record<string, unknown>) => {
      const { can: _can, isMine: _isMine, bodyMarkdown: _md, post, ...rest } = x;
      const reactions = (rest.reactions as { mine: boolean }[]).map(({ mine: _m, ...r }) => r);
      return unsigned({ ...rest, reactions, post: post == null ? null : { id: (post as { id: number }).id } });
    };
    expect(mine.map(viewerFree)).toEqual(theirs.map(viewerFree));
  });

  it("a stranger cannot preview a public group's chat", async () => {
    const w = await world();
    expect((await get(`/conversations/${w.chatId}`, w.cookie.s)).statusCode).toBe(404);
    expect((await get(`/conversations/${w.chatId}/messages`, w.cookie.s)).statusCode).toBe(404);
    const chat = await get(`/groups/${w.group.id}/chat`, w.cookie.s);
    expect(chat.statusCode).toBe(200);
    expect(chat.json().data).toMatchObject({ conversationId: null, joined: false });
    // Nor may they join it.
    expect((await post(`/conversations/${w.chatId}/join`, w.cookie.s)).statusCode).toBe(404);
  });

  it("a previewer cannot write", async () => {
    const w = await world();
    // A post with no card in the chat yet, so `share-in-chat` is refused for the seat alone.
    const fresh = await req({
      method: "POST",
      url: `/api/v1/groups/${w.group.id}/posts`,
      cookie: w.cookie.m,
      payload: { bodyMarkdown: "Mit eget opslag" },
    });
    expect(fresh.statusCode).toBe(201);
    await admin`DELETE FROM messages WHERE post_id = ${fresh.json().data.id as number}`;
    const before = await footprint(w.chatId);

    const refusals = [
      await post(`/conversations/${w.chatId}/messages`, w.cookie.m, { bodyMarkdown: "Hej" }),
      await req({
        method: "PUT",
        url: `/api/v1/messages/${w.messageId}/reactions/${encodeURIComponent("❤️")}`,
        cookie: w.cookie.m,
      }),
      await post(`/conversations/${w.chatId}/read`, w.cookie.m, {}),
      await post(`/conversations/${w.chatId}/unread`, w.cookie.m, {}),
      await req({
        method: "PATCH",
        url: `/api/v1/conversations/${w.chatId}/participation`,
        cookie: w.cookie.m,
        payload: { muted: true },
      }),
      await post(`/conversations/${w.chatId}/leave`, w.cookie.m),
      await post(`/conversations/${w.chatId}/accept`, w.cookie.m),
      await post(`/posts/${fresh.json().data.id as number}/share-in-chat`, w.cookie.m, {}),
    ];
    for (const res of refusals) expect([403, 404]).toContain(res.statusCode);
    expect(await footprint(w.chatId)).toEqual(before);
    expect(await seatOf(w.chatId, w.m.id)).toBeNull();
  });

  it("the preview is not in the inbox", async () => {
    const w = await world();
    const inbox = await get(`/conversations`, w.cookie.m);
    expect(inbox.statusCode).toBe(200);
    expect(inbox.json().data.map((c: { id: number }) => c.id)).not.toContain(w.chatId);
    const chat = await get(`/groups/${w.group.id}/chat`, w.cookie.m);
    expect(chat.json().data).toMatchObject({ conversationId: w.chatId, joined: false });
  });
});

describe("joining and leaving a group's chat", () => {
  it("joining makes it a seat, silently", async () => {
    const w = await world();
    const before = await footprint(w.chatId);
    const res = await post(`/conversations/${w.chatId}/join`, w.cookie.m);
    expect(res.statusCode).toBe(200);
    const conv = res.json().data;
    expect(conv).toMatchObject({ id: w.chatId, preview: false, state: "accepted", unreadCount: 0 });
    expect(conv.can).toMatchObject({ reply: true, leave: true, join: false });
    const after = await footprint(w.chatId);
    expect(after.messages).toBe(before.messages);
    expect(after.notifications).toBe(before.notifications);
    expect(await seatOf(w.chatId, w.m.id)).toEqual({ state: "accepted" });
    const chat = await get(`/groups/${w.group.id}/chat`, w.cookie.m);
    expect(chat.json().data).toMatchObject({ conversationId: w.chatId, joined: true });
    // Idempotent: a second join answers the seat as it is.
    const again = await post(`/conversations/${w.chatId}/join`, w.cookie.m);
    expect(again.statusCode).toBe(200);
    expect(again.json().data).toMatchObject({ preview: false, state: "accepted" });
    // In the inbox now.
    const inbox = (await get(`/conversations`, w.cookie.m)).json().data;
    expect(inbox.map((c: { id: number }) => c.id)).toContain(w.chatId);
  });

  it("a suspended member may join but not write", async () => {
    const w = await world();
    const ban = await post(`/groups/${w.group.id}/members/${w.m.id}/ban`, w.cookie.boss, {
      reason: "Gentagne personangreb",
      untilDays: 3,
    });
    expect(ban.statusCode).toBe(200);
    const res = await post(`/conversations/${w.chatId}/join`, w.cookie.m);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.can).toMatchObject({ reply: false, leave: true });
    expect((await post(`/conversations/${w.chatId}/messages`, w.cookie.m, { bodyMarkdown: "Hej" })).statusCode).toBe(
      403,
    );
  });

  it("leaving a group chat is silent and leaves a preview", async () => {
    const w = await world();
    expect((await post(`/conversations/${w.chatId}/join`, w.cookie.m)).statusCode).toBe(200);
    const before = await footprint(w.chatId);
    const res = await post(`/conversations/${w.chatId}/leave`, w.cookie.m);
    expect(res.statusCode).toBe(200);
    const conv = res.json().data;
    expect(conv).toMatchObject({ id: w.chatId, preview: true, state: "left", unreadCount: 0 });
    expect(conv.can).toEqual({ ...NO_CAN, join: true });
    // The seat is gone, not `left`: joining again must find no dead seat in the way.
    expect(await seatOf(w.chatId, w.m.id)).toBeNull();
    const after = await footprint(w.chatId);
    expect(after.messages).toBe(before.messages);
    expect(after.notifications).toBe(before.notifications);
    const lines = await admin`
      SELECT 1 FROM messages WHERE conversation_id = ${w.chatId} AND action_code = 'user_left'`;
    expect(lines).toHaveLength(0);
    expect((await get(`/groups/${w.group.id}/chat`, w.cookie.m)).json().data).toMatchObject({ joined: false });

    // And back in.
    const back = await post(`/conversations/${w.chatId}/join`, w.cookie.m);
    expect(back.json().data).toMatchObject({ preview: false, state: "accepted" });
  });

  it("a plain DM cannot be joined", async () => {
    const w = await world();
    const dm = await post(`/conversations`, w.cookie.boss, {
      recipientUserIds: [w.m.id],
      bodyMarkdown: "Hej Mia",
    });
    expect(dm.statusCode).toBe(201);
    const dmId = dm.json().data.id as number;
    const res = await post(`/conversations/${dmId}/join`, w.cookie.m);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    // Somebody not in it learns nothing.
    expect((await post(`/conversations/${dmId}/join`, w.cookie.s)).statusCode).toBe(404);
  });

  it("a group DM is not a group's chat: no join, and leaving it keeps the seat (OSO-1713)", async () => {
    const w = await world();
    const started = await post(`/conversations`, w.cookie.boss, {
      recipientUserIds: [w.m.id, w.s.id],
      bodyMarkdown: "Hej begge",
      startAsGroup: true,
    });
    expect(started.statusCode).toBe(201);
    const id = started.json().data.id as number;
    expect(started.json().data).toMatchObject({ isGroup: true, group: null, preview: false });
    expect(started.json().data.can.join).toBe(false);
    expect((await post(`/conversations/${id}/join`, w.cookie.boss)).statusCode).toBe(422);
    // Main's leave, not the group chat's: the seat stays `left`, with its line.
    expect((await post(`/conversations/${id}/leave`, w.cookie.boss)).statusCode).toBe(200);
    expect(await seatOf(id, w.boss.id)).toMatchObject({ state: "left" });
    const lines = await admin`
      SELECT 1 FROM messages WHERE conversation_id = ${id} AND action_code = 'user_left'`;
    expect(lines).toHaveLength(1);
  });

  it("an expelled member neither previews nor joins", async () => {
    const w = await world();
    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${w.m.id} AND group_id = ${w.group.id}`;
    expect((await get(`/conversations/${w.chatId}`, w.cookie.m)).statusCode).toBe(404);
    expect((await post(`/conversations/${w.chatId}/join`, w.cookie.m)).statusCode).toBe(404);
  });
});

describe("notifications follow the seat", () => {
  const queue = new RecordingQueue();
  let restorePush: () => void;
  beforeAll(() => {
    restorePush = enablePushForSuite();
    setJobQueue(queue);
  });
  afterAll(() => restorePush());

  /** Who was notified of `type`, restricted to the rows `where` picks, and who was pushed. */
  async function notified(type: number, key: "message_id" | "post_id", id: number) {
    const rows = await admin<{ id: string; user_id: string }[]>`
      SELECT id, user_id FROM notifications
       WHERE notification_type = ${type}
         AND (data->>${key})::bigint = ${id}`;
    const pushedIds = new Set(queue.for(QUEUES.push).map((j) => Number(j.notificationId)));
    return {
      users: rows.map((r) => Number(r.user_id)).sort(),
      pushed: rows.filter((r) => pushedIds.has(Number(r.id))).map((r) => Number(r.user_id)).sort(),
    };
  }

  it("a message notifies joined members only", async () => {
    const w = await world();
    await joinAs(w.m, w.chatId);
    const other = await createUser({ name: "Ida Ikkemed" });
    await createMembership(other.id, w.group.id);
    queue.clear();
    const sent = await post(`/conversations/${w.chatId}/messages`, w.cookie.boss, { bodyMarkdown: "Husk mødet" });
    expect(sent.statusCode).toBe(201);
    const got = await notified(NOTIFICATION_TYPES.directMessage, "message_id", sent.json().data.id);
    expect(got.users).toEqual([w.m.id]);
    expect(got.pushed).toEqual([w.m.id]);
  });

  /**
   * Leaving dismisses, as leaving any other thread does (OSO-444): the hour's
   * e-mail (`runEmailJob`) drops a row that is `read`, and mails one that is
   * not — about a chat the member just left.
   */
  it("leaving marks the chat's message notifications read, so no e-mail is owed", async () => {
    const w = await world();
    await joinAs(w.m, w.chatId);
    for (const text of ["Husk mødet", "Og kaffen"]) {
      expect((await post(`/conversations/${w.chatId}/messages`, w.cookie.boss, { bodyMarkdown: text })).statusCode).toBe(
        201,
      );
    }
    const unread = async () => {
      const [row] = await admin<{ n: string }[]>`
        SELECT count(*) AS n FROM notifications
         WHERE user_id = ${w.m.id} AND notification_type = ${NOTIFICATION_TYPES.directMessage}
           AND read = false AND data->>'conversation_id' = ${String(w.chatId)}`;
      return Number(row!.n);
    };
    expect(await unread()).toBe(2);
    expect((await post(`/conversations/${w.chatId}/leave`, w.cookie.m)).statusCode).toBe(200);
    expect(await unread()).toBe(0);
  });

  it("a post card pushes to joined members only", async () => {
    const w = await world();
    const other = await createUser({ name: "Ida Ikkemed" });
    await createMembership(other.id, w.group.id);
    await joinAs(other, w.chatId);
    queue.clear();
    const posted = await post(`/groups/${w.group.id}/posts`, w.cookie.boss, { bodyMarkdown: "Nyt fra haven" });
    expect(posted.statusCode).toBe(201);
    const pushes = await admin<{ user_id: string }[]>`
      SELECT user_id FROM notifications
       WHERE id = ANY(${queue.for(QUEUES.push).map((j) => Number(j.notificationId))}::bigint[])
         AND notification_type = ${NOTIFICATION_TYPES.postCreated}
         AND post_id = ${posted.json().data.id}`;
    const users = pushes.map((r) => Number(r.user_id));
    expect(users).toContain(other.id);
    expect(users).not.toContain(w.m.id);
  });

  it("a reaction to a joined member's message notifies them", async () => {
    const w = await world();
    await joinAs(w.m, w.chatId);
    const sent = await post(`/conversations/${w.chatId}/messages`, w.cookie.m, { bodyMarkdown: "Er der kaffe?" });
    expect(sent.statusCode).toBe(201);
    const messageId = sent.json().data.id as number;
    queue.clear();
    const reacted = await req({
      method: "PUT",
      url: `/api/v1/messages/${messageId}/reactions/${encodeURIComponent("❤️")}`,
      cookie: w.cookie.boss,
    });
    expect(reacted.statusCode).toBeLessThan(300);
    const rows = await admin<{ user_id: string }[]>`
      SELECT user_id FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.directMessage}
         AND (data->>'message_id')::bigint = ${messageId} AND data->>'reaction' IS NOT NULL`;
    expect(rows.map((r) => Number(r.user_id))).toEqual([w.m.id]);
  });
});

describe("a seat in a group's chat", () => {
  it("is no contact: a first message from somebody else in the chat is still a request", async () => {
    const w = await world();
    expect((await post(`/conversations/${w.chatId}/join`, w.cookie.m)).statusCode).toBe(200);
    expect((await post(`/conversations/${w.chatId}/messages`, w.cookie.m, { bodyMarkdown: "Hej alle" })).statusCode).toBe(201);
    expect((await seatOf(w.chatId, w.m.id))!.state).toBe("accepted");

    const asked = await get(`/users/${w.m.id}/messaging`, w.cookie.boss);
    expect(asked.json().data.firstMessageIsRequest).toBe(true);
    const sent = await post("/conversations", w.cookie.boss, { recipientUserIds: [w.m.id], bodyMarkdown: "Hej Mia" });
    expect(sent.statusCode).toBe(201);
    expect((await seatOf(sent.json().data.id as number, w.m.id))!.state).toBe("pending");
  });
});
