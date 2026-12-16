import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetConfig } from "../../../src/config.ts";
import { dmsRepo, notificationsRepo } from "../../../src/data/index.ts";
import type { MessageV1Row } from "../../../src/data/dms.ts";
import { setLivekitForTest } from "../../../src/experiments/calls/livekit.ts";
import { settleDetachedForTest } from "../../../src/experiments/calls/routes.ts";
import { serializeMessage } from "../../../src/modules/dms/serialize.ts";
import { applyCallEvent } from "../../../src/modules/notifications/call-events.ts";
import { writeCallItem } from "../../../src/modules/notifications/call-items.ts";
import { setRingTransportsForTest } from "../../../src/modules/notifications/call-ring.ts";
import type { ExpoTicketOutcome } from "../../../src/modules/notifications/expo.ts";
import { MessageSchema } from "../../../src/schemas/dms.ts";
import { buildServer } from "../../../src/server.ts";
import { admin, closeFactories, createUser, uniq, type SeededUser } from "../../factories.ts";
import { api, signIn } from "../../groups-factories.ts";

/**
 * A CALL'S ITEM IN THE THREAD AND THE MISSED-CALL PUSH (OSO-1655, spec §8.1 to
 * §8.3, §3.1 "Blocks stay silent"). The calls are started and ended through
 * the routes and `applyCallEvent` (the webhook's handler); LiveKit and the
 * ring senders are recorded, not called.
 */

const LIVEKIT = {
  THETA_LIVEKIT_URL: "wss://lk.example.test",
  THETA_LIVEKIT_API_URL: "http://livekit:7880",
  THETA_LIVEKIT_API_KEY: "devkey",
  THETA_LIVEKIT_API_SECRET: "devsecret-devsecret-devsecret-0123",
} as const;
const saved = Object.fromEntries(Object.keys(LIVEKIT).map((k) => [k, process.env[k]]));

let app: FastifyInstance;
const cookies: Record<number, string> = {};

beforeAll(async () => {
  Object.assign(process.env, LIVEKIT);
  resetConfig();
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfig();
  await app.close();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

beforeEach(() => {
  setLivekitForTest({ createRoom: () => {}, deleteRoom: () => {}, sendCallSignal: () => {} });
  setRingTransportsForTest({
    apns: async () => ({ ok: true, gone: false, status: 200 }),
    expo: async (tokens): Promise<ExpoTicketOutcome[]> =>
      tokens.map((expoToken) => ({ expoToken, ok: true, unregistered: false })),
    web: async () => ({ status: 201, gone: false }),
  });
});

afterEach(async () => {
  await settleDetachedForTest();
  setLivekitForTest(null);
  setRingTransportsForTest(null);
});

/* ------------------------------------------------------------ the people */

async function person(name = uniq("Person")): Promise<SeededUser> {
  const user = await createUser({ name });
  cookies[user.id] = await signIn(user.id);
  await admin`INSERT INTO user_features (user_id, feature, enabled, opted_in)
              VALUES (${user.id}, 'calls', true, true)`;
  await admin`INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
              VALUES (${user.id}, ${`https://push.example.test/${uniq("ep")}`}, 'p256', 'auth')`;
  return user;
}

async function dm(...people: SeededUser[]): Promise<number> {
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${people[0]!.id}) RETURNING id`;
  for (const p of people) {
    await admin`INSERT INTO conversation_participants (conversation_id, user_id, state)
                VALUES (${Number(row!.id)}, ${p.id}, 'accepted')`;
  }
  return Number(row!.id);
}

const route = (as: SeededUser, method: "GET" | "POST", url: string, payload?: unknown) =>
  api(app, { method, url: `/api/v1${url}`, cookie: cookies[as.id], payload });

async function start(caller: SeededUser, conversationId: number, media: "audio" | "video" = "audio"): Promise<number> {
  const res = await route(caller, "POST", `/conversations/${conversationId}/calls`, { media });
  expect(res.statusCode, res.body).toBe(201);
  await settleDetachedForTest();
  return res.json<{ data: { call: { id: number } } }>().data.call.id;
}

type CallItem = {
  id: number;
  kind: string;
  media: string;
  state: string;
  endReason: string | null;
  createdBy: number | null;
  participantCount: number;
  joined: boolean;
};
type Msg = {
  id: number;
  kind: string;
  actionCode: string | null;
  actionText: string | null;
  bodyHtml: string | null;
  author: { id: number } | null;
  call: CallItem | null;
};

async function thread(as: SeededUser, conversationId: number): Promise<{ items: Msg[]; state: string }> {
  const res = await route(as, "GET", `/conversations/${conversationId}/messages`);
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json<{ data: Msg[]; meta: { state: string } }>();
  return { items: body.data, state: body.meta.state };
}

const callItems = async (as: SeededUser, conversationId: number) =>
  (await thread(as, conversationId)).items.filter((m) => m.call != null || m.actionCode?.startsWith("call_"));

async function unread(as: SeededUser, conversationId: number): Promise<number> {
  const res = await route(as, "GET", `/conversations/${conversationId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ data: { unreadCount: number } }>().data.unreadCount;
}

const missedPushes = (userId: number, conversationId: number) =>
  admin<{ data: Record<string, unknown> }[]>`
    SELECT data FROM notifications
     WHERE user_id = ${userId} AND notification_type = 1016
       AND (data->>'conversation_id')::bigint = ${conversationId}
       AND data ? 'missed_call'`;

const AT = new Date("2026-11-30T12:00:00Z");

/** The callee answers, both are in the room, the callee hangs up. */
async function talk(caller: SeededUser, callee: SeededUser, callId: number): Promise<void> {
  const res = await route(callee, "POST", `/calls/${callId}/answer`, { deviceId: "web" });
  expect(res.statusCode, res.body).toBe(200);
  await applyCallEvent({ kind: "participant_joined", callId, userPublicId: String(caller.id), at: AT });
  await applyCallEvent({ kind: "participant_joined", callId, userPublicId: String(callee.id), at: AT });
  await applyCallEvent({ kind: "participant_left", callId, userPublicId: String(callee.id), at: new Date(+AT + 60_000) });
}

/** Nobody answers: the room closes. */
const ringOut = (callId: number) => applyCallEvent({ kind: "room_finished", callId, at: AT });

/* ------------------------------------------------------------- the tests */

describe("direct calls", () => {
  it("completed direct call writes one call_ended item with call.media and no sealed text", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const callId = await start(caller, conversationId, "video");
    await talk(caller, callee, callId);

    const items = await callItems(callee, conversationId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "system",
      actionCode: "call_ended",
      actionText: null,
      bodyHtml: null,
      author: { id: caller.id },
      call: {
        id: callId,
        kind: "direct",
        media: "video",
        state: "ended",
        endReason: "completed",
        createdBy: caller.id,
        participantCount: 0,
        joined: false,
      },
    });
    const [row] = await admin<{ action_text: string | null; body_raw: string | null; body_html: string | null }[]>`
      SELECT action_text, body_raw, body_html FROM messages WHERE call_id = ${callId}`;
    expect(row).toEqual({ action_text: null, body_raw: null, body_html: null });
    // Not news: no unread, no push.
    expect(await unread(callee, conversationId)).toBe(0);
    expect(await missedPushes(callee.id, conversationId)).toEqual([]);

    // Written once, however often it is asked for.
    await writeCallItem(callId);
    expect(await callItems(caller, conversationId)).toHaveLength(1);
  });

  it("the end moves the thread token; the database refuses a second item for the same call", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const callId = await start(caller, conversationId);
    const before = (await thread(caller, conversationId)).state;
    await talk(caller, callee, callId);
    // The end's item is a new row: the thread's token moves without a calls mark.
    const after = await route(caller, "GET", `/conversations/${conversationId}/messages?ifChanged=${encodeURIComponent(before)}`);
    expect(after.json<{ meta: { unchanged?: boolean } }>().meta.unchanged).not.toBe(true);
    expect(await callItems(caller, conversationId)).toHaveLength(1);

    await expect(
      notificationsRepo.withSystemData((ctx) =>
        dmsRepo.appendCallItem(ctx, { conversationId, callId, createdBy: caller.id, actionCode: "call_ended" }),
      ),
    ).rejects.toThrow();
    expect(await callItems(caller, conversationId)).toHaveLength(1);
  });

  it("unanswered call writes call_missed, counts as unread for the callee, and notifies with the missed text", async () => {
    const [caller, callee] = await Promise.all([person("Mette Hansen"), person()]);
    const conversationId = await dm(caller, callee);
    const callId = await start(caller, conversationId);
    await ringOut(callId);

    const items = await callItems(callee, conversationId);
    expect(items.map((m) => [m.actionCode, m.call?.endReason])).toEqual([["call_missed", "unanswered"]]);
    expect(await unread(callee, conversationId)).toBe(1);
    // The caller's own line is not unread for them.
    expect(await unread(caller, conversationId)).toBe(0);

    const pushes = await missedPushes(callee.id, conversationId);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.data).toMatchObject({
      missed_call: "audio",
      call_id: callId,
      message_id: items[0]!.id,
      conversation_id: conversationId,
      is_group: false,
      excerpt: "",
      gated: false,
      display_name: "Mette Hansen",
    });
    expect(await missedPushes(caller.id, conversationId)).toEqual([]);
  });

  it("declined writes call_declined", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const callId = await start(caller, conversationId);
    const res = await route(callee, "POST", `/calls/${callId}/decline`, { deviceId: "web" });
    expect(res.statusCode, res.body).toBe(204);

    const items = await callItems(caller, conversationId);
    expect(items.map((m) => [m.actionCode, m.call?.endReason])).toEqual([["call_declined", "declined"]]);
    expect(await unread(callee, conversationId)).toBe(0);
    expect(await missedPushes(callee.id, conversationId)).toEqual([]);
  });

  it("cancelled after the callee was rung writes call_missed", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const callId = await start(caller, conversationId);
    const res = await route(caller, "POST", `/calls/${callId}/cancel`);
    expect(res.statusCode, res.body).toBe(204);

    const items = await callItems(callee, conversationId);
    expect(items.map((m) => [m.actionCode, m.call?.endReason])).toEqual([["call_missed", "cancelled"]]);
    expect(await missedPushes(callee.id, conversationId)).toHaveLength(1);
  });

  it("cancelled before anybody was rung still writes call_missed", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const callId = await start(caller, conversationId);
    // The ring never reached the callee: their seat is still `invited`.
    await admin`UPDATE call_participants SET state = 'invited' WHERE call_id = ${callId} AND user_id = ${callee.id}`;
    const res = await route(caller, "POST", `/calls/${callId}/cancel`);
    expect(res.statusCode, res.body).toBe(204);

    expect((await callItems(callee, conversationId)).map((m) => m.actionCode)).toEqual(["call_missed"]);
    expect(await missedPushes(callee.id, conversationId)).toHaveLength(1);
  });

  it("muted callee, cancelled call: the missed item, no push (spec §5.4)", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    await admin`UPDATE conversation_participants SET muted = true
                 WHERE conversation_id = ${conversationId} AND user_id = ${callee.id}`;
    const callId = await start(caller, conversationId);
    // Muted: never rung.
    expect((await admin<{ state: string }[]>`
      SELECT state FROM call_participants WHERE call_id = ${callId} AND user_id = ${callee.id}`)[0]!.state).toBe("invited");
    const res = await route(caller, "POST", `/calls/${callId}/cancel`);
    expect(res.statusCode, res.body).toBe(204);

    const items = await callItems(callee, conversationId);
    expect(items.map((m) => [m.actionCode, m.call?.endReason])).toEqual([["call_missed", "cancelled"]]);
    expect(await missedPushes(callee.id, conversationId)).toEqual([]);
  });

  it("blocked callee, cancelled call: no item, no notification", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${callee.id}, ${caller.id})`;
    const callId = await start(caller, conversationId);
    const res = await route(caller, "POST", `/calls/${callId}/cancel`);
    expect(res.statusCode, res.body).toBe(204);

    expect(await callItems(caller, conversationId)).toEqual([]);
    expect(await missedPushes(callee.id, conversationId)).toEqual([]);
  });

  it("blocked callee: no item, no notification", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${callee.id}, ${caller.id})`;
    const callId = await start(caller, conversationId);
    await ringOut(callId);

    expect(await callItems(caller, conversationId)).toEqual([]);
    expect(await callItems(callee, conversationId)).toEqual([]);
    expect(await missedPushes(callee.id, conversationId)).toEqual([]);
  });

  it("muted callee: the missed item, no push", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    await admin`UPDATE conversation_participants SET muted = true
                 WHERE conversation_id = ${conversationId} AND user_id = ${callee.id}`;
    const callId = await start(caller, conversationId);
    await ringOut(callId);

    expect((await callItems(callee, conversationId)).map((m) => m.actionCode)).toEqual(["call_missed"]);
    expect(await missedPushes(callee.id, conversationId)).toEqual([]);
  });

  it("inbox lastMessage.actionCode is call_missed after a missed call", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    await ringOut(await start(caller, conversationId));

    const res = await route(callee, "GET", `/conversations`);
    expect(res.statusCode, res.body).toBe(200);
    const row = res
      .json<{ data: { id: number; lastMessage: { actionCode: string | null; excerpt: string } | null }[] }>()
      .data.find((c) => c.id === conversationId);
    expect(row?.lastMessage).toMatchObject({ actionCode: "call_missed", excerpt: "" });
  });
});

describe("group calls", () => {
  it("group call: item at start shows joined/active; after end the same message shows state ended; messages ifChanged token moved", async () => {
    const [caller, b, c] = await Promise.all([person(), person(), person()]);
    const conversationId = await dm(caller, b, c);
    const callId = await start(caller, conversationId, "video");

    // Written with the call, inside the POST's transaction. (B reads first:
    // a person's reads move their `users.updated_at`, which the token marks.)
    const forB = (await thread(b, conversationId)).items.filter((m) => m.call != null);
    expect(forB.map((m) => m.call)).toEqual([expect.objectContaining({ participantCount: 1, joined: false })]);
    // Not news: it neither counts nor notifies.
    expect(await unread(b, conversationId)).toBe(0);
    const atStart = await thread(caller, conversationId);
    const items = atStart.items.filter((m) => m.call != null);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: forB[0]!.id,
      kind: "system",
      actionCode: "call_group",
      author: { id: caller.id },
      call: { id: callId, kind: "group", media: "video", participantCount: 1, joined: true },
    });
    expect(items[0]!.call!.state).not.toBe("ended");

    // Somebody joins: the count moves the token.
    const unchanged = await route(caller, "GET", `/conversations/${conversationId}/messages?ifChanged=${encodeURIComponent(atStart.state)}`);
    expect(unchanged.json<{ meta: { unchanged?: boolean } }>().meta.unchanged).toBe(true);
    const join = await route(b, "POST", `/calls/${callId}/join`);
    expect(join.statusCode, join.body).toBe(200);
    const joined = await route(caller, "GET", `/conversations/${conversationId}/messages?ifChanged=${encodeURIComponent(atStart.state)}`);
    const joinedBody = joined.json<{ data: Msg[] | null; meta: { state: string; unchanged?: boolean } }>();
    expect(joinedBody.meta.unchanged).not.toBe(true);
    expect(joinedBody.data!.find((m) => m.id === items[0]!.id)!.call).toMatchObject({
      state: "active",
      participantCount: 2,
    });

    // The call ends: no second item, the first shows it.
    await applyCallEvent({ kind: "room_finished", callId, at: AT });
    const ended = await route(caller, "GET", `/conversations/${conversationId}/messages?ifChanged=${encodeURIComponent(joinedBody.meta.state)}`);
    const endedBody = ended.json<{ data: Msg[] | null; meta: { unchanged?: boolean } }>();
    expect(endedBody.meta.unchanged).not.toBe(true);
    const after = endedBody.data!.filter((m) => m.call != null);
    expect(after.map((m) => m.id)).toEqual([items[0]!.id]);
    expect(after[0]!.call).toMatchObject({ state: "ended", endReason: "completed", participantCount: 0, joined: false });
    expect(await missedPushes(c.id, conversationId)).toEqual([]);
  });
});

describe("a call the viewer may not see", () => {
  it("reads as the generic line: call is null", () => {
    // `callsForMessages` leaves out a call the calls RLS hides; the row keeps its call_id.
    const row = {
      id: 1,
      conversationId: 2,
      kind: "system",
      postId: null,
      callId: 3,
      call: null,
      actionCode: "call_group",
      actionText: null,
      author: { id: 4, name: "Ane", avatarUploadId: null, isBot: false, nameVerified: false },
      sharedBy: null,
      importedAuthorName: null,
      bodyHtml: null,
      bodyBlocks: null,
      bodyRaw: null,
      createdAt: AT,
      updatedAt: AT,
      editedAt: null,
      replyToMessageId: null,
      publishedAt: AT,
      replyPreview: null,
      reactions: [],
    } satisfies MessageV1Row;
    const message = serializeMessage(row, 4, [], new Set());
    expect(message).toMatchObject({ kind: "system", actionCode: "call_group", call: null });
    expect(MessageSchema.safeParse(message).success).toBe(true);
  });
});
