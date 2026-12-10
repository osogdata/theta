import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import { sharePostInGroupChat } from "../src/modules/dms/post-cards.ts";
import { resetBroadcastDispatcher, runBroadcastFanout, setBroadcastDispatcher } from "../src/modules/discovery/broadcast-job.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  joinAs,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn, updateGroupRow } from "./groups-factories.ts";
import {
  DEFAULT_PREFERENCES,
  shouldSendPush,
  shouldShowInApp,
  type OverrideValues,
} from "../src/modules/notifications/policy.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { buildPushPayload } from "../src/modules/notifications/payload.ts";
import { notificationsRepo } from "../src/data/index.ts";
import { enablePushForSuite } from "./vapid-helpers.ts";

/**
 * POSTS AND EVENTS AS CARDS IN THE GROUP CHAT — OSO-1610 / OSO-1611
 * theta-internal/plans/superpowers/specs/2026-11-25-post-cards-in-group-chat.md
 *
 * Shared fixtures for the whole feature: one group with a chat, its admin, a
 * writer and a reader, signed in. Each `describe` is one step of the spec's
 * "Backend" section.
 */

let app: FastifyInstance;
let boss: SeededUser;
let writer: SeededUser;
let reader: SeededUser;
let outsider: SeededUser;
let group: SeededGroup;
let chatId: number;
const cookies: Record<string, string> = {};

const CLIENT = { "x-theta-client": "theta-test/1.0" };

const get = (url: string, user: SeededUser, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { cookie: cookies[user.id]!, ...headers } });

const send = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  user: SeededUser,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    headers: { ...CLIENT, cookie: cookies[user.id]!, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

/**
 * A group with a chat, `boss` its admin, and the given members seated. Both
 * switches on (off by default since OSO-1634): the cards are what is tested.
 * `share: false` leaves them as a new group has them.
 */
async function groupWithChat(
  members: SeededUser[],
  name = uniq("have"),
  opts: { share?: boolean } = {},
): Promise<{ group: SeededGroup; chatId: number }> {
  const g = await createGroup({ privacyLevel: "private_group", name });
  await createMembership(boss.id, g.id, { role: "admin" });
  for (const m of members) await createMembership(m.id, g.id);
  const res = await send("PUT", `/api/v1/groups/${g.id}/chat`, boss);
  expect(res.statusCode).toBe(200);
  const chatId = res.json().data.conversationId as number;
  // Seats are opt-in (drizzle/0193): each member joins.
  for (const m of members) await joinAs(m, chatId);
  if (opts.share !== false) {
    await updateGroupRow(g.id, { share_posts_in_chat: true, share_events_in_chat: true });
  }
  return { group: g, chatId };
}

async function post(g: SeededGroup, author: SeededUser, body: Record<string, unknown> = {}): Promise<number> {
  const res = await send("POST", `/api/v1/groups/${g.id}/posts`, author, {
    bodyMarkdown: "Arbejdsdag i haven på lørdag",
    ...body,
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

interface CardRow {
  id: number;
  conversationId: number;
  seq: number;
  authorId: number | null;
  published: boolean;
}

async function cardsOf(postId: number): Promise<CardRow[]> {
  const rows = await admin<
    { id: string; conversation_id: string; seq: number; author_id: string | null; published_at: Date | null; kind: string; body_raw: string | null }[]
  >`SELECT id, conversation_id, seq, author_id, published_at, kind, body_raw
      FROM messages WHERE post_id = ${postId} ORDER BY id`;
  // In the table a card is a bare system line that points at a post, and
  // copies nothing from it: no text, no author.
  for (const r of rows) {
    expect(r.kind).toBe("system");
    expect(r.body_raw).toBeNull();
    expect(r.author_id).toBeNull();
  }
  return rows.map((r) => ({
    id: Number(r.id),
    conversationId: Number(r.conversation_id),
    seq: r.seq,
    authorId: r.author_id == null ? null : Number(r.author_id),
    published: r.published_at != null,
  }));
}

async function chatClock(id: number): Promise<{ count: number; lastMessageAt: string }> {
  const [row] = await admin<{ message_count: number; last_message_at: string }[]>`
    SELECT message_count, last_message_at::text FROM conversations WHERE id = ${id}`;
  return { count: row!.message_count, lastMessageAt: row!.last_message_at };
}

interface WireConversation {
  unreadCount: number;
  lastMessage: { id: number; excerpt: string; author: unknown; isMine: boolean } | null;
  postCardPush?: boolean | null;
}

async function conversation(id: number, user: SeededUser): Promise<WireConversation> {
  const res = await get(`/api/v1/conversations/${id}`, user);
  expect(res.statusCode).toBe(200);
  return res.json().data as WireConversation;
}

/** The thread as the user reads it, oldest first. `query` is the opt-in arm. */
async function thread(id: number, user: SeededUser, query = ""): Promise<Record<string, any>[]> {
  const res = await get(`/api/v1/conversations/${id}/messages?limit=100${query}`, user);
  expect(res.statusCode).toBe(200);
  return res.json().data as Record<string, any>[];
}

/** The two polls' tokens: the inbox's and the thread's. */
async function tokens(id: number, user: SeededUser): Promise<{ inbox: string; thread: string }> {
  const inbox = await get("/api/v1/conversations", user);
  const messages = await get(`/api/v1/conversations/${id}/messages`, user);
  return { inbox: inbox.json().meta.state as string, thread: messages.json().meta.state as string };
}

/** The group header's bell for one member: the per-group tri-states. */
async function setBell(user: SeededUser, g: SeededGroup, values: { posts?: boolean | null; events?: boolean | null; muted?: boolean }) {
  await admin`
    INSERT INTO group_notification_overrides (user_id, group_id, posts_override, events_override, muted)
    VALUES (${user.id}, ${g.id}, ${values.posts ?? null}, ${values.events ?? null}, ${values.muted ?? false})
    ON CONFLICT (user_id, group_id) DO UPDATE
      SET posts_override = excluded.posts_override, events_override = excluded.events_override,
          muted = excluded.muted, updated_at = now()`;
}

const clearBell = (user: SeededUser, g: SeededGroup) =>
  admin`DELETE FROM group_notification_overrides WHERE user_id = ${user.id} AND group_id = ${g.id}`;

const markRead = async (id: number, user: SeededUser) =>
  expect((await send("POST", `/api/v1/conversations/${id}/read`, user, {})).statusCode).toBe(200);

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  boss = await createUser({ name: "Bodil Bestyrer" });
  writer = await createUser({ name: "Peter Skriver" });
  reader = await createUser({ name: "Rie Læser" });
  outsider = await createUser({ name: "Ulla Udenfor" });
  for (const user of [boss, writer, reader, outsider]) cookies[user.id] = await signIn(user.id);
  ({ group, chatId } = await groupWithChat([writer, reader], "Fælleshaven"));
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("writing a card", () => {
  it("writes one card when a post is published, authored by the post's author, and lifts the chat", async () => {
    const before = await chatClock(chatId);
    const postId = await post(group, writer);

    const cards = await cardsOf(postId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ conversationId: chatId, authorId: null, published: true });
    // No new kind in the database: the build serving during a deploy has a closed one.
    const [kinds] = await admin<{ kinds: string }[]>`SELECT enum_range(NULL::message_kind)::text AS kinds`;
    expect(kinds!.kinds).toBe("{regular,system}");

    const after = await chatClock(chatId);
    expect(after.count).toBe(before.count + 1);
    expect(cards[0]!.seq).toBe(after.count);
    expect(after.lastMessageAt > before.lastMessageAt).toBe(true);
  });

  it("is idempotent: a second call writes nothing and spends no seq", async () => {
    const postId = await post(group, writer);
    const before = await chatClock(chatId);
    const again = await withData({ id: writer.id, isStaff: false }, (ctx) => sharePostInGroupChat(ctx, postId));
    expect(again).toBeNull();
    expect(await cardsOf(postId)).toHaveLength(1);
    expect((await chatClock(chatId)).count).toBe(before.count);
  });

  it("writes no card for a comment", async () => {
    const postId = await post(group, writer);
    const before = await chatClock(chatId);
    const res = await send("POST", `/api/v1/posts/${postId}/comments`, reader, { bodyMarkdown: "Jeg kommer" });
    expect(res.statusCode).toBe(201);
    expect(await cardsOf(res.json().data.id as number)).toHaveLength(0);
    expect((await chatClock(chatId)).count).toBe(before.count);
  });

  it("writes no card in a group without a chat, or with sharing switched off", async () => {
    const plain = await createGroup({ privacyLevel: "private_group" });
    await createMembership(writer.id, plain.id);
    expect(await cardsOf(await post(plain, writer))).toHaveLength(0);

    const quiet = await groupWithChat([writer]);
    await updateGroupRow(quiet.group.id, { share_posts_in_chat: false });
    expect(await cardsOf(await post(quiet.group, writer))).toHaveLength(0);
    // Switched back on, new posts get cards again; the one from before does not.
    await updateGroupRow(quiet.group.id, { share_posts_in_chat: true });
    expect(await cardsOf(await post(quiet.group, writer))).toHaveLength(1);
  });

  it("writes the card of a held post without lifting the chat", async () => {
    const held = await groupWithChat([writer]);
    await updateGroupRow(held.group.id, { moderation_mode: "approval_mode" });
    const before = await chatClock(held.chatId);
    const postId = await post(held.group, writer);
    const [row] = await admin<{ hidden_at: Date | null }[]>`
      SELECT hidden_at FROM posts WHERE id = ${postId}`;
    expect(row!.hidden_at).not.toBeNull();

    expect(await cardsOf(postId)).toHaveLength(1);
    const after = await chatClock(held.chatId);
    expect(after.count).toBe(before.count + 1);
    expect(after.lastMessageAt).toBe(before.lastMessageAt);
  });

  it("does not need the writer to hold a seat", async () => {
    // A post published by somebody with no seat in the chat (an inherited
    // parent admin, a connected app, a job): the card is still written.
    const postId = await createPost({ groupId: group.id, authorId: writer.id, bodyRaw: "Fra en uden plads" });
    const id = await withData({ id: outsider.id, isStaff: false }, (ctx) => sharePostInGroupChat(ctx, postId));
    expect(id).not.toBeNull();
    expect(await cardsOf(postId)).toHaveLength(1);
  });

  it("writes no card for a broadcast's copies in the sub-groups' chats", async () => {
    const parent = await createGroup({ privacyLevel: "private_group" });
    await createMembership(boss.id, parent.id, { role: "admin" });
    const sub = await createGroup({ privacyLevel: "private_group", parentId: parent.id });
    await createMembership(boss.id, sub.id, { role: "admin" });
    expect((await send("PUT", `/api/v1/groups/${sub.id}/chat`, boss)).statusCode).toBe(200);

    // The fan-out is a job; run it inline, as test/api-v1-broadcasts.test.ts does.
    setBroadcastDispatcher(runBroadcastFanout);
    const res = await send("POST", `/api/v1/groups/${parent.id}/broadcasts`, boss, {
      bodyMarkdown: "Til alle undergrupper",
      targetGroupIds: [sub.id],
    });
    resetBroadcastDispatcher();
    expect(res.statusCode).toBe(202);
    const copies = await admin<{ id: string }[]>`
      SELECT id FROM posts WHERE group_id = ${sub.id} AND broadcast_id IS NOT NULL`;
    expect(copies).toHaveLength(1);
    expect(await cardsOf(Number(copies[0]!.id))).toHaveLength(0);
  });

  it("writes one card per group chat for a new event, and one for a group added later", async () => {
    const second = await groupWithChat([writer]);
    const third = await groupWithChat([writer]);
    const created = await send("POST", "/api/v1/events", writer, {
      title: "Sommerfest",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [group.id, second.group.id],
    });
    expect(created.statusCode).toBe(201);
    const eventId = created.json().data.id as number;

    const eventCards = async () =>
      (
        await admin<{ conversation_id: string }[]>`
          SELECT m.conversation_id FROM messages m JOIN posts p ON p.id = m.post_id
           WHERE p.event_id = ${eventId} ORDER BY m.conversation_id`
      ).map((r) => Number(r.conversation_id));
    expect(await eventCards()).toEqual([chatId, second.chatId].sort((a, b) => a - b));

    const edited = await send("PATCH", `/api/v1/events/${eventId}`, writer, {
      groupIds: [group.id, second.group.id, third.group.id],
    });
    expect(edited.statusCode).toBe(200);
    expect(await eventCards()).toEqual([chatId, second.chatId, third.chatId].sort((a, b) => a - b));
  });
});

describe("who a card counts for", () => {
  it("is unread for a member without the bell, silent for a bell member, and never the author's", async () => {
    const bell = await createUser({ name: "Klokke Karen" });
    cookies[bell.id] = await signIn(bell.id);
    const { group: g, chatId: chat } = await groupWithChat([writer, reader, bell]);
    await setBell(bell, g, { posts: true });

    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);

    expect((await conversation(chat, reader)).unreadCount).toBe(1);
    expect((await conversation(chat, bell)).unreadCount).toBe(0);
    expect((await conversation(chat, writer)).unreadCount).toBe(0);

    // In everybody's thread, and the last message for the bell member too.
    for (const user of [reader, bell, writer]) {
      expect((await thread(chat, user)).map((m) => m.id)).toContain(card!.id);
      expect((await conversation(chat, user)).lastMessage?.id).toBe(card!.id);
    }

    // The header badge and "only unread" count the same rows.
    const me = async (user: SeededUser) => (await get("/api/v1/me", user)).json().data;
    expect(JSON.stringify(await me(reader))).toMatch(/"unreadMessageCount":[1-9]/);
    const unreadOnly = async (user: SeededUser) =>
      ((await get("/api/v1/conversations?unreadOnly=true", user)).json().data as { id: number }[]).map((c) => c.id);
    expect(await unreadOnly(reader)).toContain(chat);
    expect(await unreadOnly(bell)).not.toContain(chat);

    // Turning the bell on later makes the old card stop counting, and off again counts it.
    await setBell(reader, g, { posts: true });
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
    await clearBell(reader, g);
    expect((await conversation(chat, reader)).unreadCount).toBe(1);

    // "Mark as unread" lands on the card for the member it counts for, and has
    // nothing to land on for the bell member.
    await markRead(chat, reader);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
    expect((await send("POST", `/api/v1/conversations/${chat}/unread`, reader, {})).statusCode).toBe(200);
    expect((await conversation(chat, reader)).unreadCount).toBe(1);
  });

  it("an event's card answers to the events bell, not the posts bell", async () => {
    const bell = await createUser({ name: "Event Erik" });
    cookies[bell.id] = await signIn(bell.id);
    const { group: g, chatId: chat } = await groupWithChat([writer, reader, bell]);
    await setBell(bell, g, { events: true });
    await setBell(reader, g, { posts: true });

    const res = await send("POST", "/api/v1/events", writer, {
      title: "Høstfest",
      startsAt: "2031-10-01T17:00:00Z",
      groupIds: [g.id],
    });
    expect(res.statusCode).toBe(201);

    expect((await conversation(chat, bell)).unreadCount).toBe(0);
    // The posts bell does not cover an event: for this member the card counts.
    expect((await conversation(chat, reader)).unreadCount).toBe(1);
  });

  it("app_wants_post_notification is the policy's in-app-or-push answer, case by case", async () => {
    const who = await createUser({ name: "Matrix" });
    const g = await createGroup({ privacyLevel: "private_group" });
    const tri = [null, true, false];
    const prefRows: ({ pushPosts: boolean; inAppPosts: boolean } | null)[] = [
      null,
      { pushPosts: false, inAppPosts: false },
      { pushPosts: true, inAppPosts: false },
      { pushPosts: false, inAppPosts: true },
    ];
    const mismatches: string[] = [];
    for (const prefs of prefRows) {
      await admin`DELETE FROM notification_preferences WHERE user_id = ${who.id}`;
      if (prefs) {
        await admin`INSERT INTO notification_preferences (user_id, push_posts, in_app_posts)
                    VALUES (${who.id}, ${prefs.pushPosts}, ${prefs.inAppPosts})`;
      }
      const overrides: (OverrideValues | null)[] = [null];
      for (const muted of [false, true])
        for (const postsOverride of tri)
          for (const eventsOverride of tri)
            for (const pushOverride of tri)
              overrides.push({
                muted, postsOverride, eventsOverride, pushOverride,
                emailOverride: null, commentsOverride: null, digestOverride: null, aboutMeOverride: null,
              });
      for (const override of overrides) {
        await admin`DELETE FROM group_notification_overrides WHERE user_id = ${who.id}`;
        if (override) {
          await admin`
            INSERT INTO group_notification_overrides
              (user_id, group_id, muted, posts_override, events_override, push_override)
            VALUES (${who.id}, ${g.id}, ${override.muted}, ${override.postsOverride},
                    ${override.eventsOverride}, ${override.pushOverride})`;
        }
        const [row] = await admin<{ post: boolean; event: boolean }[]>`
          SELECT app_wants_post_notification(${who.id}, ${g.id}, false) AS post,
                 app_wants_post_notification(${who.id}, ${g.id}, true) AS event`;
        for (const [isEvent, got] of [[false, row!.post], [true, row!.event]] as const) {
          const input = {
            notificationType: isEvent ? NOTIFICATION_TYPES.eventCreated : NOTIFICATION_TYPES.postCreated,
            preferences: prefs ? { ...DEFAULT_PREFERENCES, ...prefs } : null,
            override,
          };
          const want = shouldShowInApp(input) || shouldSendPush(input);
          if (got !== want) mismatches.push(JSON.stringify({ isEvent, prefs, override, got, want }));
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});

describe("a hidden or deleted post", () => {
  it("takes its card out of the thread, the count and the inbox row, and moves both polls", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const hello = await send("POST", `/api/v1/conversations/${chat}/messages`, writer, { bodyMarkdown: "Hej alle" });
    expect(hello.statusCode).toBe(201);
    const helloId = hello.json().data.id as number;
    await markRead(chat, reader);

    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);
    expect((await conversation(chat, reader)).unreadCount).toBe(1);
    const shown = await tokens(chat, reader);
    // Nothing happened: the tokens hold still.
    expect(await tokens(chat, reader)).toEqual(shown);

    // A moderator hides the post.
    expect((await send("POST", `/api/v1/posts/${postId}/hide`, boss, {})).statusCode).toBe(200);
    const hidden = await tokens(chat, reader);
    expect(hidden.inbox).not.toBe(shown.inbox);
    expect(hidden.thread).not.toBe(shown.thread);
    expect((await thread(chat, reader)).map((m) => m.id)).not.toContain(card!.id);
    const row = await conversation(chat, reader);
    expect(row.unreadCount).toBe(0);
    expect(row.lastMessage?.id).toBe(helloId);
    // Its author and the moderator still see where it went.
    expect((await thread(chat, writer)).map((m) => m.id)).toContain(card!.id);
    expect((await thread(chat, boss)).map((m) => m.id)).toContain(card!.id);

    // Shown again: back at its place, and unread again.
    expect((await send("POST", `/api/v1/posts/${postId}/unhide`, boss, {})).statusCode).toBe(200);
    const back = await tokens(chat, reader);
    expect(back.inbox).not.toBe(hidden.inbox);
    expect(back.thread).not.toBe(hidden.thread);
    expect((await thread(chat, reader)).map((m) => m.id)).toContain(card!.id);
    expect((await conversation(chat, reader)).unreadCount).toBe(1);

    // Deleted: gone for everyone, the author included.
    expect((await send("DELETE", `/api/v1/posts/${postId}`, writer)).statusCode).toBe(204);
    const gone = await tokens(chat, reader);
    expect(gone.inbox).not.toBe(back.inbox);
    expect(gone.thread).not.toBe(back.thread);
    for (const user of [reader, writer, boss]) {
      expect((await thread(chat, user)).map((m) => m.id)).not.toContain(card!.id);
    }
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
    expect((await conversation(chat, reader)).lastMessage?.id).toBe(helloId);
  });

  it("a held post's card shows only to its author and the moderators until it is let through", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    await updateGroupRow(g.id, { moderation_mode: "approval_mode" });
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);

    expect((await thread(chat, reader)).map((m) => m.id)).not.toContain(card!.id);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
    expect((await conversation(chat, reader)).lastMessage).toBeNull();
    expect((await thread(chat, writer)).map((m) => m.id)).toContain(card!.id);

    await admin`UPDATE posts SET hidden_at = NULL, hidden_reason = NULL WHERE id = ${postId}`;
    expect((await thread(chat, reader)).map((m) => m.id)).toContain(card!.id);
  });

  it("a hard-deleted post steps the seats parked on its card back one message, not to nothing", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const hello = await send("POST", `/api/v1/conversations/${chat}/messages`, writer, { bodyMarkdown: "Hej alle" });
    const helloId = hello.json().data.id as number;
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);
    await markRead(chat, reader);
    const lastRead = async () =>
      (await get(`/api/v1/conversations/${chat}`, reader)).json().data.lastReadMessageId as number | null;
    expect(await lastRead()).toBe(card!.id);

    await admin`DELETE FROM posts WHERE id = ${postId}`;
    expect(await lastRead()).toBe(helloId);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
  });

  it("a hard-deleted post takes its card with it", async () => {
    const postId = await post(group, writer);
    expect(await cardsOf(postId)).toHaveLength(1);
    await admin`DELETE FROM posts WHERE id = ${postId}`;
    expect(await cardsOf(postId)).toHaveLength(0);
  });
});

describe("on the wire", () => {
  const CARDS = "&kinds=post_card";
  const allFalse = (can: Record<string, boolean>) => Object.values(can).every((v) => v === false);

  it("a client that asks gets the card with the post inside and nothing of the message's own", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);

    for (const user of [reader, writer]) {
      const message = (await thread(chat, user, CARDS)).find((m) => m.id === card!.id)!;
      expect(message).toMatchObject({
        kind: "post_card",
        author: null,
        bodyHtml: null,
        bodyBlocks: null,
        bodyMarkdown: null,
        reactions: [],
        attachments: [],
        replyTo: null,
        replyToMessageId: null,
        isMine: false,
      });
      expect(allFalse(message.can)).toBe(true);
      // The post is the feed's own card, read as this viewer.
      expect(message.post).toMatchObject({ id: postId, group: { id: g.id }, author: { id: writer.id }, isAnonymous: false });
      expect(message.post.can.edit).toBe(user.id === writer.id);
    }
    // Every other message says `post: null`.
    const hello = await send("POST", `/api/v1/conversations/${chat}/messages`, writer, { bodyMarkdown: "Hej" });
    expect(hello.json().data.post).toBeNull();
  });

  it("a client that does not ask gets a regular message: a line of text and the post's link", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader], "Fælleshaven Nord");
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);

    const message = (await thread(chat, reader)).find((m) => m.id === card!.id)!;
    expect(message).toMatchObject({ kind: "regular", post: null, author: null, isMine: false, reactions: [], bodyMarkdown: null });
    expect(allFalse(message.can)).toBe(true);
    expect(message.bodyHtml).toContain("Nyt opslag i Fælleshaven Nord");
    expect(message.bodyHtml).toContain(`/grupper/${g.id}/opslag/${postId}`);
    expect(JSON.stringify(message.bodyBlocks)).toContain(`/grupper/${g.id}/opslag/${postId}`);
    expect(JSON.stringify(message)).not.toContain("Skriver");

    // In the reader's language.
    const english = await get(`/api/v1/conversations/${chat}/messages?limit=100`, reader, {
      cookie: `${cookies[reader.id]}; theta_locale=en`,
    });
    const en = (english.json().data as Record<string, any>[]).find((m) => m.id === card!.id)!;
    expect(en.bodyHtml).toContain("New post in Fælleshaven Nord");

    // The author cannot edit, delete or react to the card through the message routes.
    expect((await send("DELETE", `/api/v1/messages/${card!.id}`, writer)).statusCode).toBe(404);
    expect((await send("PATCH", `/api/v1/messages/${card!.id}`, writer, { bodyMarkdown: "x" })).statusCode).toBe(404);
    expect((await send("PUT", `/api/v1/messages/${card!.id}/reactions/${encodeURIComponent("👍")}`, reader)).statusCode).toBe(404);
  });

  it("an event's card carries the event, and its fallback links to the event", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const res = await send("POST", "/api/v1/events", writer, {
      title: "Sankthans",
      startsAt: "2031-06-23T17:00:00Z",
      groupIds: [g.id],
    });
    const eventId = res.json().data.id as number;

    const [asCard] = (await thread(chat, reader, CARDS)).filter((m) => m.kind === "post_card");
    expect(asCard!.post.event).toMatchObject({ id: eventId, title: "Sankthans" });
    const [asText] = (await thread(chat, reader)).filter((m) => m.id === asCard!.id);
    expect(asText!.kind).toBe("regular");
    expect(asText!.bodyHtml).toContain(`Ny begivenhed i ${g.name}`);
    expect(asText!.bodyHtml).toContain(`/begivenheder/${eventId}`);

    expect((await conversation(chat, reader)).lastMessage).toMatchObject({
      id: asCard!.id,
      excerpt: "Ny begivenhed: Sankthans",
      author: null,
      isMine: false,
    });
  });

  it("the inbox line is the server's sentence, in the reader's language", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    await post(g, writer, { bodyMarkdown: "Arbejdsdag i **haven** på lørdag" });

    for (const user of [reader, writer]) {
      expect((await conversation(chat, user)).lastMessage).toMatchObject({
        excerpt: "Peter Skriver lavede et opslag: Arbejdsdag i haven på lørdag",
        author: null,
        isMine: false,
      });
    }
    const english = await get(`/api/v1/conversations/${chat}`, reader, {
      cookie: `${cookies[reader.id]}; theta_locale=en`,
    });
    expect(english.json().data.lastMessage.excerpt).toBe("Peter Skriver made a post: Arbejdsdag i haven på lørdag");
    // The inbox list says the same.
    const inbox = (await get("/api/v1/conversations?kinds=post_card", reader)).json().data as { id: number; lastMessage: { excerpt: string } }[];
    expect(inbox.find((c) => c.id === chat)!.lastMessage.excerpt).toBe(
      "Peter Skriver lavede et opslag: Arbejdsdag i haven på lørdag",
    );
  });

  it("an anonymous post's author is nowhere: not on the card, in the fallback, or in the inbox line", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    await updateGroupRow(g.id, { allow_anonymous_posts: true });
    const postId = await post(g, writer, { bodyMarkdown: "En hemmelig tanke", isAnonymous: true });
    const [card] = await cardsOf(postId);
    // Not the author's own unread, though the row does not say who wrote it.
    expect(card!.authorId).toBeNull();
    expect((await conversation(chat, writer)).unreadCount).toBe(0);

    const leaks = (value: unknown) => {
      const text = JSON.stringify(value);
      return text.includes("Peter Skriver") || text.includes("Skriver") || text.includes(String(writer.id));
    };
    const asCard = (await thread(chat, reader, CARDS)).find((m) => m.id === card!.id)!;
    expect(asCard.author).toBeNull();
    expect(asCard.post).toMatchObject({ id: postId, author: null, isAnonymous: true });
    expect(leaks(asCard)).toBe(false);

    const asText = (await thread(chat, reader)).find((m) => m.id === card!.id)!;
    expect(leaks(asText)).toBe(false);

    const row = await conversation(chat, reader);
    expect(row.lastMessage).toMatchObject({ excerpt: "Nyt opslag: En hemmelig tanke", author: null, isMine: false });
    expect(leaks(row.lastMessage)).toBe(false);
  });

  it("takes the arm on all three reads and refuses a kind it does not know", async () => {
    expect((await get(`/api/v1/conversations/${chatId}?kinds=post_card`, reader)).statusCode).toBe(200);
    expect((await get("/api/v1/conversations?kinds=post_card", reader)).statusCode).toBe(200);
    expect((await get(`/api/v1/conversations/${chatId}/messages?kinds=post_card`, reader)).statusCode).toBe(200);
    expect((await get(`/api/v1/conversations/${chatId}/messages?kinds=poll`, reader)).statusCode).toBe(400);
  });
});

describe("the card's push", () => {
  const queue = new RecordingQueue();
  let restorePush: () => void;
  let plain: SeededUser;
  let bell: SeededUser;
  let mutedSeat: SeededUser;
  let switchedOff: SeededUser;
  let noMessages: SeededUser;
  let blocker: SeededUser;
  let groupMuted: SeededUser;
  let g: SeededGroup;
  let chat: number;

  interface PushRow {
    id: number;
    userId: number;
    type: number;
    inBell: boolean;
    actorId: number | null;
    rootPostId: number | null;
    postId: number | null;
    groupId: number | null;
    data: Record<string, unknown>;
  }

  /** The notification rows behind the pushes queued since the last `queue.clear()`. */
  async function pushed(): Promise<PushRow[]> {
    const ids = queue.for(QUEUES.push).map((j) => j.notificationId as number);
    if (ids.length === 0) return [];
    const rows = await admin<
      { id: string; user_id: string; notification_type: number; in_bell: boolean; actor_id: string | null;
        root_post_id: string | null; post_id: string | null; group_id: string | null; data: Record<string, unknown> }[]
    >`SELECT id, user_id, notification_type, in_bell, actor_id, root_post_id, post_id, group_id, data
        FROM notifications WHERE id IN ${admin(ids)}`;
    return rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      type: r.notification_type,
      inBell: r.in_bell,
      actorId: r.actor_id == null ? null : Number(r.actor_id),
      rootPostId: r.root_post_id == null ? null : Number(r.root_post_id),
      postId: r.post_id == null ? null : Number(r.post_id),
      groupId: r.group_id == null ? null : Number(r.group_id),
      data: r.data,
    }));
  }
  const payloadOf = (row: PushRow) =>
    buildPushPayload({
      id: row.id,
      notificationType: row.type,
      rootPostId: row.rootPostId,
      postId: row.postId,
      groupId: row.groupId,
      data: row.data,
      inBell: row.inBell,
    });
  const to = (rows: PushRow[], user: SeededUser) => rows.filter((r) => r.userId === user.id);

  beforeAll(async () => {
    restorePush = enablePushForSuite();
    setJobQueue(queue);
    plain = await createUser({ name: "Pia Almindelig" });
    bell = await createUser({ name: "Karen Klokke" });
    mutedSeat = await createUser({ name: "Mads Lydløs" });
    switchedOff = await createUser({ name: "Sara Slukket" });
    noMessages = await createUser({ name: "Nina Ingenbeskeder" });
    blocker = await createUser({ name: "Bo Blokerer" });
    groupMuted = await createUser({ name: "Gry Gruppelydløs" });
    for (const user of [plain, bell, mutedSeat, switchedOff, noMessages, blocker, groupMuted]) cookies[user.id] = await signIn(user.id);
    ({ group: g, chatId: chat } = await groupWithChat([writer, plain, bell, mutedSeat, switchedOff, noMessages, blocker, groupMuted], "Pushhaven"));
    await setBell(groupMuted, g, { muted: true });
    await setBell(bell, g, { posts: true });
    await admin`UPDATE conversation_participants SET muted = true WHERE conversation_id = ${chat} AND user_id = ${mutedSeat.id}`;
    await admin`UPDATE conversation_participants SET post_card_push = false WHERE conversation_id = ${chat} AND user_id = ${switchedOff.id}`;
    await admin`INSERT INTO notification_preferences (user_id, push_messages) VALUES (${noMessages.id}, false)`;
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${writer.id})`;
  });

  afterAll(() => restorePush());

  it("counts a seat whose timed mute has ended as unmuted (OSO-1640)", async () => {
    const until = (value: string | null) =>
      admin`UPDATE conversation_participants SET muted_until = ${value}::timestamptz
             WHERE conversation_id = ${chat} AND user_id = ${mutedSeat.id}`;
    try {
      await until(new Date(Date.now() + 3_600_000).toISOString());
      queue.clear();
      await post(g, writer);
      expect(to(await pushed(), mutedSeat)).toEqual([]);

      await until(new Date(Date.now() - 60_000).toISOString());
      queue.clear();
      await post(g, writer);
      expect(to(await pushed(), mutedSeat)).toHaveLength(1);
    } finally {
      await until(null);
    }
  });

  it("goes to a member without the bell, as the post's own push, once; and to nobody the rules leave out", async () => {
    queue.clear();
    const postId = await post(g, writer);
    const rows = await pushed();

    // One push each for the member without the bell and the bell member; none
    // for the author, the muted seat, the switch off, messages off, a blocker,
    // or a member who muted the group's notifications.
    expect(rows.map((r) => r.userId).sort()).toEqual([plain.id, bell.id, boss.id].sort());

    const [card] = to(rows, plain);
    const [own] = to(rows, bell);
    expect(card).toMatchObject({
      type: NOTIFICATION_TYPES.postCreated,
      inBell: false,
      actorId: writer.id,
      rootPostId: postId,
      postId,
      groupId: g.id,
    });
    // The same push a bell member gets: text, tag and link to the post.
    const mine = payloadOf(card!);
    const theirs = payloadOf(own!);
    expect(mine.title).toBe(theirs.title);
    expect(mine.body).toBe(theirs.body);
    expect(mine.tag).toBe(theirs.tag);
    expect(mine.data.url).toBe(theirs.data.url);
    expect(mine.data.url).toContain(`/opslag/${postId}`);
    expect(mine.data.url).not.toContain("/beskeder/");
    expect(own!.inBell).toBe(true);

    // Not in the bell, and never mailed.
    const bellList = (await get("/api/v1/notifications", plain)).json().data as { id: number }[];
    expect(bellList.map((n) => n.id)).not.toContain(card!.id);
    const mails = await admin`SELECT 1 FROM pending_notification_emails WHERE notification_id = ${card!.id}`;
    expect(mails).toHaveLength(0);

    // The switch off is still unread and still lifted: only the push is gone.
    expect((await conversation(chat, switchedOff)).unreadCount).toBeGreaterThanOrEqual(1);
    // So is a muted group: muting it never makes more pushes, and the card still counts.
    expect((await conversation(chat, groupMuted)).unreadCount).toBeGreaterThanOrEqual(1);
  });

  it("says no more about an anonymous author than the post's own push does", async () => {
    await updateGroupRow(g.id, { allow_anonymous_posts: true });
    queue.clear();
    await post(g, writer, { bodyMarkdown: "Anonymt herfra", isAnonymous: true });
    const rows = await pushed();
    const [card] = to(rows, plain);
    const [own] = to(rows, bell);
    expect(card!.actorId).toBeNull();
    expect(card!.data).toEqual(own!.data);
    expect(JSON.stringify(card)).not.toContain("Skriver");
    expect(JSON.stringify(payloadOf(card!))).not.toContain("Skriver");
    // Blocks are not consulted: leaving out exactly those who blocked the
    // author would tell them who wrote it.
    expect(to(rows, blocker)).toHaveLength(1);
  });

  it("pushes nobody for a held post, and nobody twice for a post that names them", async () => {
    const held = await groupWithChat([writer, plain]);
    await updateGroupRow(held.group.id, { moderation_mode: "approval_mode" });
    queue.clear();
    await post(held.group, writer);
    expect(to(await pushed(), plain)).toHaveLength(0);

    // @alle, which only a moderator's post may say: everyone is told once, as a mention.
    queue.clear();
    await post(g, boss, { bodyMarkdown: "Husk det nu @[alle]" });
    const everyone = await pushed();
    expect(to(everyone, plain)).toHaveLength(1);
    expect(to(everyone, plain)[0]!.type).not.toBe(NOTIFICATION_TYPES.postCreated);

    // Named in person: the mention, and no second push for the card.
    queue.clear();
    await post(g, writer, { bodyMarkdown: `Hej @[${plain.id}|Pia] kan du komme?` });
    const named = await pushed();
    expect(to(named, plain)).toHaveLength(1);
    expect(to(named, plain)[0]!.type).not.toBe(NOTIFICATION_TYPES.postCreated);
  });

  it("an event pushes each person once however many of its chats they sit in, and only when it is created", async () => {
    const both = await createUser({ name: "Dorte Dobbelt" });
    const bellInOne = await createUser({ name: "Erik Enklokke" });
    const named = await createUser({ name: "Nanna Nævnt" });
    const late = await createUser({ name: "Lars Senere" });
    for (const user of [both, bellInOne, named, late]) cookies[user.id] = await signIn(user.id);
    const a = await groupWithChat([writer, both, bellInOne, named]);
    const b = await groupWithChat([writer, both, bellInOne]);
    const c = await groupWithChat([writer, late]);
    await setBell(bellInOne, a.group, { events: true });

    queue.clear();
    const res = await send("POST", "/api/v1/events", writer, {
      title: "Fælles sommerfest",
      description: `Vi ses, @[${named.id}|Nanna]`,
      startsAt: "2031-08-01T16:00:00Z",
      groupIds: [a.group.id, b.group.id],
    });
    expect(res.statusCode).toBe(201);
    const eventId = res.json().data.id as number;
    const rows = await pushed();

    // In both chats, no bell: one push, the card's.
    expect(to(rows, both)).toHaveLength(1);
    expect(to(rows, both)[0]).toMatchObject({ type: NOTIFICATION_TYPES.eventCreated, inBell: false });
    // The events bell in one of the two groups: the bell's push, and no card push from the other.
    expect(to(rows, bellInOne)).toHaveLength(1);
    expect(to(rows, bellInOne)[0]).toMatchObject({ type: NOTIFICATION_TYPES.eventCreated, inBell: true });
    // Named in the description: told once, as a mention.
    expect(to(rows, named)).toHaveLength(1);
    expect(to(rows, named)[0]!.type).toBe(NOTIFICATION_TYPES.eventMention);
    // Both chats still have the card, unread for the member in both.
    expect((await conversation(a.chatId, both)).unreadCount).toBe(1);
    expect((await conversation(b.chatId, both)).unreadCount).toBe(1);

    // "Covered by the bell" is in-app or push, for an event as for a post: a
    // member whose only setting for the group is the e-mail override has the
    // card unread, so the card pushes them.
    const mailOnly = await createUser({ name: "Mona Mailkun" });
    cookies[mailOnly.id] = await signIn(mailOnly.id);
    const solo = await groupWithChat([writer, mailOnly]);
    await admin`INSERT INTO group_notification_overrides (user_id, group_id, email_override)
                VALUES (${mailOnly.id}, ${solo.group.id}, true)`;
    queue.clear();
    expect(
      (await send("POST", "/api/v1/events", writer, {
        title: "Kun en gruppe",
        startsAt: "2031-08-02T16:00:00Z",
        groupIds: [solo.group.id],
      })).statusCode,
    ).toBe(201);
    expect((await conversation(solo.chatId, mailOnly)).unreadCount).toBe(1);
    const mailOnlyPushes = to(await pushed(), mailOnly);
    expect(mailOnlyPushes).toHaveLength(1);
    expect(mailOnlyPushes[0]).toMatchObject({ type: NOTIFICATION_TYPES.eventCreated, inBell: false });

    // A group added later gets its card, unread, and no push.
    queue.clear();
    const edited = await send("PATCH", `/api/v1/events/${eventId}`, writer, {
      groupIds: [a.group.id, b.group.id, c.group.id],
    });
    expect(edited.statusCode).toBe(200);
    expect((await conversation(c.chatId, late)).unreadCount).toBe(1);
    expect(to(await pushed(), late)).toHaveLength(0);
  });

  it("an event's card pushes the event's own push, to the event", async () => {
    await setBell(bell, g, { posts: true, events: true });
    queue.clear();
    const res = await send("POST", "/api/v1/events", writer, {
      title: "Generalforsamling",
      startsAt: "2031-03-01T18:00:00Z",
      groupIds: [g.id],
    });
    expect(res.statusCode).toBe(201);
    const eventId = res.json().data.id as number;
    const rows = await pushed();

    const [card, ...more] = to(rows, plain);
    expect(more).toHaveLength(0);
    expect(card).toMatchObject({ type: NOTIFICATION_TYPES.eventCreated, inBell: false, actorId: writer.id });
    const [own, ...extra] = to(rows, bell);
    expect(extra).toHaveLength(0);
    expect(own!.inBell).toBe(true);
    expect(payloadOf(card!).title).toBe(payloadOf(own!).title);
    expect(payloadOf(card!).data.url).toBe(payloadOf(own!).data.url);
    expect(payloadOf(card!).data.url).toContain(`/begivenheder/${eventId}`);
    for (const user of [mutedSeat, switchedOff, noMessages, blocker, groupMuted, writer]) expect(to(rows, user)).toHaveLength(0);
  });
});

describe("the read rule: seeing the post reads its card", () => {
  const seen = async (postId: number, user: SeededUser) => {
    const res = await send("POST", "/api/v1/posts/read", user, {
      marks: [{ id: postId, seenAt: new Date().toISOString() }],
    });
    expect(res.statusCode).toBe(200);
  };
  const say = async (chat: number, user: SeededUser, text: string) => {
    const res = await send("POST", `/api/v1/conversations/${chat}/messages`, user, { bodyMarkdown: text });
    expect(res.statusCode).toBe(201);
    return res.json().data.id as number;
  };
  const marker = async (chat: number, user: SeededUser) =>
    (await get(`/api/v1/conversations/${chat}`, user)).json().data.lastReadMessageId as number | null;

  it("moves the chat's marker to the card when nothing unread from people sits before it", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    await say(chat, writer, "Hej");
    await markRead(chat, reader);

    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);
    expect((await conversation(chat, reader)).unreadCount).toBe(1);

    await seen(postId, reader);
    expect(await marker(chat, reader)).toBe(card!.id);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
  });

  it("leaves the chat alone when a person's unread message, or another counting card, sits before it", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const first = await say(chat, writer, "Hej");
    await markRead(chat, reader);

    await say(chat, writer, "Har I set det?");
    const postId = await post(g, writer);
    await seen(postId, reader);
    expect(await marker(chat, reader)).toBe(first);
    expect((await conversation(chat, reader)).unreadCount).toBe(2);

    // Two cards, the second one opened: the first still counts and is in the way.
    await markRead(chat, reader);
    const one = await post(g, writer, { bodyMarkdown: "Første" });
    const two = await post(g, writer, { bodyMarkdown: "Anden" });
    const before = await marker(chat, reader);
    await seen(two, reader);
    expect(await marker(chat, reader)).toBe(before);
    expect((await conversation(chat, reader)).unreadCount).toBe(2);
    // Both seen in one batch: each is read in turn.
    const res = await send("POST", "/api/v1/posts/read", reader, {
      marks: [two, one].map((id) => ({ id, seenAt: new Date().toISOString() })),
    });
    expect(res.statusCode).toBe(200);
    expect(await marker(chat, reader)).toBe((await cardsOf(two))[0]!.id);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
  });

  it("is not blocked by what does not count, reads only up to the card, and never moves backwards", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    await say(chat, writer, "Hej");
    await markRead(chat, reader);

    // The reader's own post's card does not count for them, so it is not in the way.
    await post(g, reader, { bodyMarkdown: "Min egen" });
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);
    const later = await say(chat, writer, "Og en ting til");
    await seen(postId, reader);
    expect(await marker(chat, reader)).toBe(card!.id);
    expect((await conversation(chat, reader)).unreadCount).toBe(1);

    await markRead(chat, reader);
    expect(await marker(chat, reader)).toBe(later);
    await seen(postId, reader);
    expect(await marker(chat, reader)).toBe(later);
  });

  it("a comment on the post reads its card too", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    await say(chat, writer, "Hej");
    await markRead(chat, reader);
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);

    const res = await send("POST", `/api/v1/posts/${postId}/comments`, reader, { bodyMarkdown: "Jeg kommer" });
    expect(res.statusCode).toBe(201);
    expect(await marker(chat, reader)).toBe(card!.id);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
  });
});

describe("the two settings", () => {
  it("Group.sharePostsInChat / shareEventsInChat: off by default, the admins' to switch, each for its own kind, and off stops new cards only", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader], uniq("have"), { share: false });
    const settings = async () => {
      const data = (await get(`/api/v1/groups/${g.id}`, reader)).json().data;
      return [data.sharePostsInChat, data.shareEventsInChat];
    };
    const newEvent = async () => {
      const res = await send("POST", "/api/v1/events", writer, {
        title: "Sommerfest",
        startsAt: "2031-09-01T17:00:00Z",
        groupIds: [g.id],
      });
      expect(res.statusCode).toBe(201);
      const [row] = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM messages m JOIN posts p ON p.id = m.post_id
         WHERE p.event_id = ${res.json().data.id as number} AND m.conversation_id = ${chat}`;
      return row!.n;
    };
    expect(await settings()).toEqual([false, false]);
    expect(await cardsOf(await post(g, writer))).toHaveLength(0);
    expect(await newEvent()).toBe(0);
    // The member's own switch applies all the same: a post can come by hand.
    expect((await conversation(chat, reader)).postCardPush).toBe(true);

    expect((await send("PATCH", `/api/v1/groups/${g.id}`, reader, { sharePostsInChat: true })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/groups/${g.id}`, reader, { shareEventsInChat: true })).statusCode).toBe(403);
    expect(await settings()).toEqual([false, false]);

    // Posts on: posts get cards, events do not.
    const posts = await send("PATCH", `/api/v1/groups/${g.id}`, boss, { sharePostsInChat: true });
    expect(posts.statusCode).toBe(200);
    expect([posts.json().data.sharePostsInChat, posts.json().data.shareEventsInChat]).toEqual([true, false]);
    const before = await post(g, writer);
    expect(await cardsOf(before)).toHaveLength(1);
    expect(await newEvent()).toBe(0);

    // Events on, posts off: the other way round, and the old card stays.
    await send("PATCH", `/api/v1/groups/${g.id}`, boss, { sharePostsInChat: false, shareEventsInChat: true });
    expect(await settings()).toEqual([false, true]);
    expect(await cardsOf(await post(g, writer))).toHaveLength(0);
    expect(await newEvent()).toBe(1);
    const [old] = await cardsOf(before);
    expect((await thread(chat, reader)).map((m) => m.id)).toContain(old!.id);
  });

  it("Conversation.postCardPush: the member's own switch, null where it does not apply", async () => {
    const bell = await createUser({ name: "Kim Klokke" });
    cookies[bell.id] = await signIn(bell.id);
    const { group: g, chatId: chat } = await groupWithChat([writer, reader, bell]);
    await setBell(bell, g, { posts: true });

    expect((await conversation(chat, reader)).postCardPush).toBe(true);
    // The posts bell alone leaves event cards pushing: the switch is still theirs.
    expect((await conversation(chat, bell)).postCardPush).toBe(true);
    // Both bells cover everything a card could say: no switch.
    await setBell(bell, g, { posts: true, events: true });
    expect((await conversation(chat, bell)).postCardPush).toBeNull();
    // A member who muted the group's notifications gets no card push at all,
    // so there is no switch to show them either.
    await setBell(writer, g, { muted: true });
    expect((await conversation(chat, writer)).postCardPush).toBeNull();
    await clearBell(writer, g);

    const off = await send("PATCH", `/api/v1/conversations/${chat}/participation`, reader, { postCardPush: false });
    expect(off.statusCode).toBe(200);
    expect(off.json().data).toMatchObject({ postCardPush: false, muted: false });
    expect((await conversation(chat, reader)).postCardPush).toBe(false);
    // One member's switch is theirs alone.
    expect((await conversation(chat, writer)).postCardPush).toBe(true);

    // `muted` alone, as every client before the switch sends it, leaves the switch be.
    const muted = await send("PATCH", `/api/v1/conversations/${chat}/participation`, reader, { muted: true });
    expect(muted.statusCode).toBe(200);
    expect(muted.json().data).toMatchObject({ postCardPush: false, muted: true });
    const both = await send("PATCH", `/api/v1/conversations/${chat}/participation`, reader, { muted: false, postCardPush: true });
    expect(both.json().data).toMatchObject({ postCardPush: true, muted: false });

    // Nothing to change is refused, and so is the switch on a chat that is not a group's.
    expect((await send("PATCH", `/api/v1/conversations/${chat}/participation`, reader, {})).statusCode).toBeGreaterThanOrEqual(400);
    const dm = await send("POST", "/api/v1/conversations", writer, { recipientUserIds: [reader.id], bodyMarkdown: "Hej Rie" });
    expect(dm.statusCode).toBe(201);
    const dmId = dm.json().data.id as number;
    expect((await conversation(dmId, reader)).postCardPush).toBeNull();
    expect((await send("PATCH", `/api/v1/conversations/${dmId}/participation`, reader, { postCardPush: false })).statusCode).toBe(422);
    // A non-member has no seat to switch.
    expect((await send("PATCH", `/api/v1/conversations/${chat}/participation`, outsider, { postCardPush: false })).statusCode).toBe(404);
  });
});

describe("an open chat follows the post inside a card", () => {
  /** The thread poll, as a client holding `state` asks it. */
  const poll = async (chat: number, user: SeededUser, state: string, query = "&kinds=post_card") => {
    const res = await get(`/api/v1/conversations/${chat}/messages?limit=100${query}&ifChanged=${encodeURIComponent(state)}`, user);
    expect(res.statusCode).toBe(200);
    return res.json() as { data: Record<string, any>[] | null; meta: { state: string; unchanged?: boolean } };
  };
  const open = async (chat: number, user: SeededUser, query = "&kinds=post_card") => {
    const res = await get(`/api/v1/conversations/${chat}/messages?limit=100${query}`, user);
    return res.json().meta.state as string;
  };

  it("somebody else's reaction, comment and edit each move the thread's token", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const postId = await post(g, writer);
    const [card] = await cardsOf(postId);

    let state = await open(chat, reader);
    expect((await poll(chat, reader, state)).meta.unchanged).toBe(true);

    const changed = async () => {
      const answer = await poll(chat, reader, state);
      expect(answer.meta.unchanged).not.toBe(true);
      state = answer.meta.state;
      expect((await poll(chat, reader, state)).meta.unchanged).toBe(true);
      return answer.data!.find((m) => m.id === card!.id)!.post as Record<string, any>;
    };

    expect((await send("PUT", `/api/v1/posts/${postId}/reaction`, boss, { emoji: "👍" })).statusCode).toBe(200);
    expect(JSON.stringify((await changed()).reactions)).toContain("👍");

    expect((await send("POST", `/api/v1/posts/${postId}/comments`, boss, { bodyMarkdown: "Jeg kommer" })).statusCode).toBe(201);
    expect(JSON.stringify(await changed())).toContain("Jeg kommer");

    expect((await send("PATCH", `/api/v1/posts/${postId}`, writer, { bodyMarkdown: "Arbejdsdag flyttet til søndag" })).statusCode).toBe(200);
    expect((await changed()).bodyHtml).toContain("søndag");
  });

  it("an RSVP moves it for an event's card, and the fallback follows too", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const res = await send("POST", "/api/v1/events", writer, {
      title: "Loppemarked",
      startsAt: "2031-05-01T10:00:00Z",
      groupIds: [g.id],
    });
    const eventId = res.json().data.id as number;

    const state = await open(chat, reader);
    expect((await poll(chat, reader, state)).meta.unchanged).toBe(true);
    expect((await send("PUT", `/api/v1/events/${eventId}/rsvp`, boss, { status: "going" })).statusCode).toBe(200);
    expect((await poll(chat, reader, state)).meta.unchanged).not.toBe(true);

    // A client from before cards: its line names the group, so a rename reaches it.
    const plain = await open(chat, reader, "");
    expect((await poll(chat, reader, plain, "")).meta.unchanged).toBe(true);
    await admin`UPDATE groups SET name = 'Nyt navn' WHERE id = ${g.id}`;
    const after = await poll(chat, reader, plain, "");
    expect(after.meta.unchanged).not.toBe(true);
    expect(JSON.stringify(after.data)).toContain("Ny begivenhed i Nyt navn");
  });

  it("the inbox line follows an edit of the post", async () => {
    const { group: g, chatId: chat } = await groupWithChat([writer, reader]);
    const postId = await post(g, writer);
    const inbox = (await get("/api/v1/conversations", reader)).json().meta.state as string;
    const same = await get(`/api/v1/conversations?ifChanged=${encodeURIComponent(inbox)}`, reader);
    expect(same.json().meta.unchanged).toBe(true);

    expect((await send("PATCH", `/api/v1/posts/${postId}`, writer, { bodyMarkdown: "Flyttet til søndag" })).statusCode).toBe(200);
    const moved = await get(`/api/v1/conversations?ifChanged=${encodeURIComponent(inbox)}`, reader);
    expect(moved.json().meta.unchanged).not.toBe(true);
    expect((await conversation(chat, reader)).lastMessage!.excerpt).toBe("Peter Skriver lavede et opslag: Flyttet til søndag");
  });
});

describe("Del i gruppechatten: sharing one post by hand (OSO-1634)", () => {
  const queue = new RecordingQueue();
  let restorePush: () => void;
  let g: SeededGroup;
  let chat: number;

  const canShare = async (postId: number, user: SeededUser) => {
    const res = await get(`/api/v1/posts/${postId}`, user);
    return res.statusCode === 200 ? (res.json().data.can.shareInChat as boolean) : null;
  };
  const share = (postId: number, user: SeededUser) => send("POST", `/api/v1/posts/${postId}/share-in-chat`, user, {});
  /** A push as the push job reads it, the anonymity rule applied. */
  const sharedPush = async (id: number) => {
    const row = await notificationsRepo.withSystemData((ctx) => notificationsRepo.findNotificationForJob(ctx, id));
    return { actorId: row!.actorId, text: JSON.stringify(buildPushPayload(row!)) };
  };

  beforeAll(async () => {
    restorePush = enablePushForSuite();
    setJobQueue(queue);
    // As a new group has it: both switches off.
    ({ group: g, chatId: chat } = await groupWithChat([writer, reader], uniq("haand"), { share: false }));
  });

  afterAll(() => restorePush());

  it("any seat may share any post once, whatever the switch; the card pushes others, and is read for the sharer", async () => {
    const postId = await post(g, writer);
    expect(await cardsOf(postId)).toHaveLength(0);
    // A seat, not a role and not authorship.
    expect(await canShare(postId, reader)).toBe(true);
    expect(await canShare(postId, writer)).toBe(true);
    expect(await canShare(postId, boss)).toBe(true);

    await markRead(chat, boss);
    await markRead(chat, reader);
    const before = await chatClock(chat);
    queue.clear();
    const res = await share(postId, reader);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.can.shareInChat).toBe(false);

    const cards = await cardsOf(postId);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.conversationId).toBe(chat);
    expect((await chatClock(chat)).lastMessageAt > before.lastMessageAt).toBe(true);

    // The pushes an automatic card would send, but not the sharer's own; the
    // author is never in a card's audience.
    const pushedTo = new Set<number>();
    const ids = queue.for(QUEUES.push).map((j) => j.notificationId as number);
    if (ids.length > 0) {
      for (const r of await admin<{ user_id: string }[]>`SELECT user_id FROM notifications WHERE id IN ${admin(ids)}`) {
        pushedTo.add(Number(r.user_id));
      }
    }
    expect([...pushedTo]).toEqual([boss.id]);
    expect((await conversation(chat, reader)).unreadCount).toBe(0);
    expect((await conversation(chat, boss)).unreadCount).toBe(1);

    // The post may be old: the card, the inbox line and the push say who shared it.
    const message = (await thread(chat, boss, "&kinds=post_card")).find((m) => m.id === cards[0]!.id)!;
    expect(message).toMatchObject({ kind: "post_card", author: null, sharedBy: { id: reader.id } });
    // An app from before cards reads it as a line of text, which says so too.
    const old = (await thread(chat, boss)).find((m) => m.id === cards[0]!.id)!;
    expect(old.kind).toBe("regular");
    expect(old.bodyHtml).toContain("Rie Læser delte et opslag i");
    expect(old.sharedBy).toBeNull();
    expect((await conversation(chat, boss)).lastMessage?.excerpt).toMatch(/^Rie Læser delte et opslag/);
    const push = await sharedPush(ids[0]!);
    expect(push.actorId).toBe(reader.id);
    expect(push.text).toContain("Rie Læser delte et opslag i");
    expect(push.text).not.toContain("skrev et nyt opslag");

    // Once only, for everyone.
    expect(await canShare(postId, writer)).toBe(false);
    const again = await share(postId, writer);
    expect(again.statusCode).toBe(409);
    expect(await cardsOf(postId)).toHaveLength(1);
  });

  it("names the sharer of somebody else's anonymous post, and does not push who blocked the sharer", async () => {
    await updateGroupRow(g.id, { allow_anonymous_posts: true });
    const postId = await post(g, writer, { bodyMarkdown: "Anonymt, delt af en anden", isAnonymous: true });
    queue.clear();
    expect((await share(postId, reader)).statusCode).toBe(200);
    const ids = queue.for(QUEUES.push).map((j) => j.notificationId as number);
    expect(ids).toHaveLength(1);
    const push = await sharedPush(ids[0]!);
    expect(push.actorId).toBe(reader.id);
    expect(push.text).toContain("Rie Læser delte et opslag i");
    expect(push.text).not.toContain("Skriver");

    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${boss.id}, ${reader.id})`;
    try {
      const next = await post(g, writer);
      queue.clear();
      expect((await share(next, reader)).statusCode).toBe(200);
      expect(queue.for(QUEUES.push)).toHaveLength(0);
    } finally {
      await admin`DELETE FROM dm_blocks WHERE user_id = ${boss.id} AND blocked_user_id = ${reader.id}`;
    }
  });

  it("pushes those the post told when it was new: the bell member, the named, everyone under @alle", async () => {
    await setBell(writer, g, { posts: true });
    try {
      // A bell member: the group's push covered them when the post was new.
      const plainPost = await post(g, boss);
      queue.clear();
      expect((await share(plainPost, reader)).statusCode).toBe(200);
      const plainPushes = await admin<{ user_id: string }[]>`
        SELECT user_id FROM notifications WHERE id IN ${admin(queue.for(QUEUES.push).map((j) => j.notificationId as number))}`;
      expect(plainPushes.map((r) => Number(r.user_id))).toEqual([writer.id]);

      // @alle, which pushed everyone as a mention when it was new.
      const everyone = await post(g, boss, { bodyMarkdown: "Husk det nu @[alle]" });
      queue.clear();
      expect((await share(everyone, reader)).statusCode).toBe(200);
      const ids = queue.for(QUEUES.push).map((j) => j.notificationId as number);
      expect(ids).toHaveLength(1);
      const push = await sharedPush(ids[0]!);
      expect(push.text).toContain("Rie Læser delte et opslag i");
    } finally {
      await clearBell(writer, g);
    }

    // A post that named one person pushed them as a mention when it was new.
    const named = await post(g, boss, { bodyMarkdown: `Hej @[${writer.id}|Peter] kan du komme?` });
    queue.clear();
    expect((await share(named, reader)).statusCode).toBe(200);
    const namedPushes = await admin<{ user_id: string }[]>`
      SELECT user_id FROM notifications WHERE id IN ${admin(queue.for(QUEUES.push).map((j) => j.notificationId as number))}`;
    expect(namedPushes.map((r) => Number(r.user_id))).toEqual([writer.id]);
  });

  it("names nobody when the anonymous author shares their own post", async () => {
    await updateGroupRow(g.id, { allow_anonymous_posts: true });
    const postId = await post(g, writer, { bodyMarkdown: "Anonymt delt", isAnonymous: true });
    queue.clear();
    expect((await share(postId, writer)).statusCode).toBe(200);
    const [card] = await cardsOf(postId);
    const message = (await thread(chat, boss, "&kinds=post_card")).find((m) => m.id === card!.id)!;
    expect(message.sharedBy).toBeNull();
    expect((await conversation(chat, boss)).lastMessage?.excerpt).toBe("Nyt opslag: Anonymt delt");
    const ids = queue.for(QUEUES.push).map((j) => j.notificationId as number);
    expect(ids.length).toBeGreaterThan(0);
    const rows = await admin<{ actor_id: string | null; data: Record<string, unknown> }[]>`
      SELECT actor_id, data FROM notifications WHERE id IN ${admin(ids)}`;
    for (const r of rows) {
      expect(r.actor_id).toBeNull();
      expect(r.data["shared"]).toBeUndefined();
      expect(JSON.stringify(r.data)).not.toContain("Skriver");
    }
    // A card the switch writes names nobody either.
    await updateGroupRow(g.id, { share_posts_in_chat: true });
    try {
      const auto = await post(g, reader);
      const [autoCard] = await cardsOf(auto);
      expect((await thread(chat, boss, "&kinds=post_card")).find((m) => m.id === autoCard!.id)!.sharedBy).toBeNull();
    } finally {
      await updateGroupRow(g.id, { share_posts_in_chat: false });
    }
  });

  it("is nobody's without a seat in the chat, and not for a held post", async () => {
    const plain = await createGroup({ privacyLevel: "private_group" });
    await createMembership(writer.id, plain.id);
    const noChat = await post(plain, writer);
    expect(await canShare(noChat, writer)).toBe(false);
    expect((await share(noChat, writer)).statusCode).toBe(403);

    const postId = await post(g, writer);
    // Not a member: cannot read the post at all.
    expect(await canShare(postId, outsider)).toBeNull();
    expect((await share(postId, outsider)).statusCode).toBe(404);

    const held = await groupWithChat([writer], uniq("holdt"), { share: false });
    await updateGroupRow(held.group.id, { moderation_mode: "approval_mode" });
    const heldPost = await post(held.group, writer);
    expect(await canShare(heldPost, writer)).toBe(false);
    // A seat, but the post is held: the post's state is the refusal, not the seat.
    expect((await share(heldPost, writer)).statusCode).toBe(409);
    expect(await cardsOf(heldPost)).toHaveLength(0);
  });

  it("is not a suspended member's: they may read the chat, not write in it", async () => {
    const postId = await post(g, writer);
    expect(await canShare(postId, reader)).toBe(true);
    await admin`UPDATE memberships SET suspended_until = now() + interval '7 days'
                 WHERE group_id = ${g.id} AND user_id = ${reader.id}`;
    try {
      expect(await canShare(postId, reader)).toBe(false);
      const res = await share(postId, reader);
      expect(res.statusCode).toBe(403);
      expect(await cardsOf(postId)).toHaveLength(0);
    } finally {
      await admin`UPDATE memberships SET suspended_until = NULL WHERE group_id = ${g.id} AND user_id = ${reader.id}`;
    }
  });

  it("is false on an event's card in the feed", async () => {
    const res = await send("POST", "/api/v1/events", writer, {
      title: "Høstfest",
      startsAt: "2031-10-01T17:00:00Z",
      groupIds: [g.id],
    });
    expect(res.statusCode).toBe(201);
    const feed = await get(`/api/v1/groups/${g.id}/posts`, reader);
    expect(feed.statusCode).toBe(200);
    const card = (feed.json().data as { eventId?: number | null; event?: { id: number } | null; can: { shareInChat: boolean } }[]).find(
      (p) => p.event?.id === res.json().data.id,
    );
    expect(card).toBeDefined();
    expect(card!.can.shareInChat).toBe(false);
  });
});
