import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { AccessToken } from "livekit-server-sdk";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfig } from "../../../src/config.ts";
import { notificationsRepo } from "../../../src/data/index.ts";
import { setLivekitForTest } from "../../../src/experiments/calls/livekit.ts";
import { settleDetachedForTest } from "../../../src/experiments/calls/routes.ts";
import { writeCallItem } from "../../../src/modules/notifications/call-items.ts";
import { setRingTransportsForTest } from "../../../src/modules/notifications/call-ring.ts";
import type { ExpoTicketOutcome } from "../../../src/modules/notifications/expo.ts";
import { buildServer } from "../../../src/server.ts";
import { admin, closeFactories, createUser, uniq, type SeededUser } from "../../factories.ts";
import { api, signIn } from "../../groups-factories.ts";

/**
 * THE LIVEKIT WEBHOOK (OSO-1655, spec §2.1): LiveKit's signed events drive
 * the call's state. Bodies are signed here the way LiveKit signs them: a JWT
 * from the API key and secret whose `sha256` claim is the body's digest.
 */

vi.mock("../../../src/modules/notifications/call-items.ts", () => ({ writeCallItem: vi.fn(async () => {}) }));

const LIVEKIT = {
  THETA_LIVEKIT_URL: "wss://lk.example.test",
  THETA_LIVEKIT_API_URL: "http://livekit:7880",
  THETA_LIVEKIT_API_KEY: "devkey",
  THETA_LIVEKIT_API_SECRET: "devsecret-devsecret-devsecret-0123",
} as const;
const saved = Object.fromEntries(Object.keys(LIVEKIT).map((k) => [k, process.env[k]]));

let app: FastifyInstance;
const cookies: Record<number, string> = {};

let rooms: { created: number[]; deleted: number[] };
let cancels: { tokens: string[]; callId: unknown }[];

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
  rooms = { created: [], deleted: [] };
  cancels = [];
  vi.mocked(writeCallItem).mockClear();
  setLivekitForTest({
    createRoom: (id) => void rooms.created.push(id),
    deleteRoom: (id) => void rooms.deleted.push(id),
    sendCallSignal: () => {},
  });
  setRingTransportsForTest({
    apns: async () => ({ ok: true, gone: false, status: 200 }),
    expo: async (tokens, data): Promise<ExpoTicketOutcome[]> => {
      if (data.type === "call_cancel") cancels.push({ tokens, callId: data.call_id });
      return tokens.map((expoToken) => ({ expoToken, ok: true, unregistered: false }));
    },
    web: async () => ({ status: 201, gone: false }),
  });
});

afterEach(async () => {
  await settleDetachedForTest();
  setLivekitForTest(null);
  setRingTransportsForTest(null);
});

/* ------------------------------------------------------------ the people */

async function person(): Promise<SeededUser> {
  const user = await createUser({ name: uniq("Person") });
  cookies[user.id] = await signIn(user.id);
  await admin`INSERT INTO user_features (user_id, feature, enabled, opted_in)
              VALUES (${user.id}, 'calls', true, true)`;
  await admin`INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
              VALUES (${user.id}, ${`https://push.example.test/${uniq("ep")}`}, 'p256', 'auth')`;
  return user;
}

async function androidPhone(user: SeededUser): Promise<string> {
  const token = `ExponentPushToken[${uniq("tok")}]`;
  await admin`INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
              VALUES (${user.id}, ${token}, 'android', ${["calls"]})`;
  return token;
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

type CallDoc = {
  id: number;
  state: string;
  endReason: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  participants: { userId: number; state: string }[];
  you: { state: string };
};

async function start(caller: SeededUser, conversationId: number): Promise<CallDoc> {
  const res = await route(caller, "POST", `/conversations/${conversationId}/calls`, { media: "audio" });
  expect(res.statusCode, res.body).toBe(201);
  await settleDetachedForTest();
  return res.json<{ data: { call: CallDoc } }>().data.call;
}

async function doc(as: SeededUser, callId: number): Promise<CallDoc> {
  const res = await route(as, "GET", `/calls/${callId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ data: CallDoc }>().data;
}

async function answer(callee: SeededUser, callId: number): Promise<void> {
  const res = await route(callee, "POST", `/calls/${callId}/answer`, { deviceId: "web" });
  expect(res.statusCode, res.body).toBe(200);
}

const seat = async (callId: number, userId: number) =>
  (
    await admin<{ state: string; joined_at: Date | null; left_at: Date | null }[]>`
      SELECT state, joined_at, left_at FROM call_participants WHERE call_id = ${callId} AND user_id = ${userId}`
  )[0]!;

/* ----------------------------------------------------------- the webhook */

const AT = 1_790_000_000; // seconds, as LiveKit stamps `createdAt`

function event(
  kind: string,
  room: string,
  identity?: string,
  at = AT,
  participant: { sid?: string; disconnectReason?: string } = {},
): Record<string, unknown> {
  return {
    event: kind,
    id: uniq("EV_"),
    createdAt: String(at),
    room: { sid: "RM_x", name: room },
    ...(identity ? { participant: { sid: "PA_x", identity, ...participant } } : {}),
  };
}

async function sign(body: string, secret: string = LIVEKIT.THETA_LIVEKIT_API_SECRET): Promise<string> {
  const token = new AccessToken(LIVEKIT.THETA_LIVEKIT_API_KEY, secret);
  token.sha256 = createHash("sha256").update(body).digest("base64");
  return token.toJwt();
}

/** POSTs as LiveKit does: no cookie, no `X-Theta-Client`. */
async function hook(payload: Record<string, unknown>, opts: { secret?: string; auth?: string | null } = {}) {
  const body = JSON.stringify(payload);
  const auth = opts.auth === undefined ? await sign(body, opts.secret) : opts.auth;
  return app.inject({
    method: "POST",
    url: "/hooks/livekit",
    headers: {
      "content-type": "application/webhook+json",
      ...(auth == null ? {} : { authorization: auth }),
    },
    payload: body,
  });
}

async function deliver(payload: Record<string, unknown>): Promise<void> {
  const res = await hook(payload);
  expect(res.statusCode, res.body).toBe(200);
}

/* ------------------------------------------------------------- the tests */

describe("POST /hooks/livekit", () => {
  it("401 on a bad signature or none, and nothing moves", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const c = await start(caller, await dm(caller, callee));

    const wrongKey = await hook(event("room_finished", `call_${c.id}`), { secret: "not-the-secret-not-the-secret-00" });
    expect(wrongKey.statusCode).toBe(401);
    const unsigned = await hook(event("room_finished", `call_${c.id}`), { auth: null });
    expect(unsigned.statusCode).toBe(401);
    // Signed, but for another body.
    const other = await sign(JSON.stringify(event("room_started", `call_${c.id}`)));
    const swapped = await hook(event("room_finished", `call_${c.id}`), { auth: other });
    expect(swapped.statusCode).toBe(401);

    expect((await doc(caller, c.id)).state).toBe("ringing");
    expect(writeCallItem).not.toHaveBeenCalled();
  });

  it("X-Theta-Client is not required: a signed POST without it is 200", async () => {
    const res = await hook(event("room_started", "call_1"));
    expect(res.statusCode, res.body).toBe(200);
  });

  it("an event for a non-call room, or an unknown call, is ignored (200)", async () => {
    for (const room of ["lobby", "call_", "call_12x", "xcall_12", "call_99999999999999999999"]) {
      await deliver(event("room_finished", room));
    }
    await deliver(event("room_finished", "call_1"));
    await deliver(event("participant_joined", "call_1", "1"));
    expect(writeCallItem).not.toHaveBeenCalled();
    expect(rooms.deleted).toEqual([]);
  });

  it("joined then left ends a direct call completed and deletes the room", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const phone = await androidPhone(callee);
    const c = await start(caller, await dm(caller, callee));
    await answer(callee, c.id);

    await deliver(event("participant_joined", `call_${c.id}`, String(caller.id), AT));
    await deliver(event("participant_joined", `call_${c.id}`, String(callee.id), AT + 5));
    expect((await seat(c.id, callee.id)).joined_at).toEqual(new Date((AT + 5) * 1000));
    expect((await seat(c.id, caller.id)).joined_at).toEqual(new Date(AT * 1000));
    const live = await doc(caller, c.id);
    expect(live.state).toBe("active");
    // The callee's other devices stop ringing; the caller joining cancels nothing.
    expect(cancels).toEqual([{ tokens: [phone], callId: c.id }]);
    expect(rooms.deleted).toEqual([]);

    await deliver(event("participant_left", `call_${c.id}`, String(callee.id), AT + 65));
    const ended = await doc(caller, c.id);
    expect(ended).toMatchObject({ state: "ended", endReason: "completed" });
    expect((await seat(c.id, callee.id)).state).toBe("left");
    expect((await seat(c.id, callee.id)).left_at).toEqual(new Date((AT + 65) * 1000));
    expect(rooms.deleted).toEqual([c.id]);
    expect(writeCallItem).toHaveBeenCalledTimes(1);
    expect(writeCallItem).toHaveBeenCalledWith(c.id);

    // The room closing afterwards: the caller is out, nothing ends twice.
    await deliver(event("participant_left", `call_${c.id}`, String(caller.id), AT + 66));
    await deliver(event("room_finished", `call_${c.id}`, undefined, AT + 70));
    expect((await seat(c.id, caller.id)).state).toBe("left");
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "completed", endedAt: ended.endedAt });
    expect(writeCallItem).toHaveBeenCalledTimes(1);
    expect(rooms.deleted).toEqual([c.id]);
  });

  it("left before joined, duplicated room_finished: no error, state ends once (Review Focus 3)", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const c = await start(caller, await dm(caller, callee));

    // The callee never joined: a stray `left` moves nothing and ends nothing.
    await deliver(event("participant_left", `call_${c.id}`, String(callee.id)));
    expect((await seat(c.id, callee.id)).state).toBe("ringing");
    expect((await doc(caller, c.id)).state).toBe("ringing");
    expect(writeCallItem).not.toHaveBeenCalled();

    await deliver(event("room_finished", `call_${c.id}`));
    const ended = await doc(caller, c.id);
    expect(ended).toMatchObject({ state: "ended", endReason: "unanswered", answeredAt: null });
    expect((await seat(c.id, callee.id)).state).toBe("missed");
    await deliver(event("room_finished", `call_${c.id}`));
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "unanswered", endedAt: ended.endedAt });
    expect(writeCallItem).toHaveBeenCalledTimes(1);
  });

  it("a late joined on an ended call neither joins nor answers it", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const c = await start(caller, await dm(caller, callee));
    await deliver(event("room_finished", `call_${c.id}`));

    await deliver(event("participant_joined", `call_${c.id}`, String(callee.id)));
    const after = await doc(caller, c.id);
    expect(after).toMatchObject({ state: "ended", endReason: "unanswered", answeredAt: null });
    expect((await seat(c.id, callee.id))).toMatchObject({ state: "missed", joined_at: null });
    expect(writeCallItem).toHaveBeenCalledTimes(1);
  });

  it("room_finished after an answered call ends it completed and closes the seats", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const c = await start(caller, await dm(caller, callee));
    await answer(callee, c.id);
    await deliver(event("participant_joined", `call_${c.id}`, String(callee.id)));

    await deliver(event("room_finished", `call_${c.id}`));
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "completed" });
    expect((await seat(c.id, caller.id)).state).toBe("left");
    expect((await seat(c.id, callee.id)).state).toBe("left");
  });

  it("a direct call to a blocker, ended by room_finished, reads as any unanswered call (Review Focus 1)", async () => {
    const [caller, blocker, plainCaller, plainCallee] = await Promise.all([person(), person(), person(), person()]);
    const blockedConversation = await dm(caller, blocker);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${caller.id})`;
    const blocked = await start(caller, blockedConversation);
    const normal = await start(plainCaller, await dm(plainCaller, plainCallee));
    expect((await seat(blocked.id, blocker.id)).state).toBe("invited");
    expect((await seat(normal.id, plainCallee.id)).state).toBe("ringing");

    await deliver(event("room_finished", `call_${blocked.id}`));
    await deliver(event("room_finished", `call_${normal.id}`));

    const shape = (d: CallDoc, callerId: number) => ({
      state: d.state,
      endReason: d.endReason,
      you: d.you,
      participants: d.participants.map((p) => [p.userId === callerId ? "caller" : "callee", p.state]).sort(),
    });
    expect(shape(await doc(caller, blocked.id), caller.id)).toEqual(
      shape(await doc(plainCaller, normal.id), plainCaller.id),
    );
    expect((await seat(blocked.id, blocker.id)).state).toBe("missed");
  });

  it("group: the call ends completed only when the last person in it leaves", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const c = await start(caller, await dm(caller, a, b));
    await answer(a, c.id);
    await deliver(event("participant_joined", `call_${c.id}`, String(caller.id)));
    await deliver(event("participant_joined", `call_${c.id}`, String(a.id)));
    expect((await doc(caller, c.id)).state).toBe("active");

    await deliver(event("participant_left", `call_${c.id}`, String(caller.id)));
    expect((await doc(a, c.id)).state).toBe("active");
    expect(writeCallItem).not.toHaveBeenCalled();

    await deliver(event("participant_left", `call_${c.id}`, String(a.id)));
    expect(await doc(a, c.id)).toMatchObject({ state: "ended", endReason: "completed" });
    expect(writeCallItem).toHaveBeenCalledTimes(1);
    // The group's room empties on its own; only a direct call's is deleted.
    expect(rooms.deleted).toEqual([]);
  });

  it("an unanswered direct call the caller drops ends unanswered: ringing and invited seats missed, rings cancelled, room deleted", async () => {
    const [caller, callee, blockedCaller, blocker] = await Promise.all([person(), person(), person(), person()]);
    const phone = await androidPhone(callee);
    const blockerPhone = await androidPhone(blocker);
    const normal = await start(caller, await dm(caller, callee));
    const blockedConversation = await dm(blockedCaller, blocker);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${blockedCaller.id})`;
    const blocked = await start(blockedCaller, blockedConversation);
    expect((await seat(normal.id, callee.id)).state).toBe("ringing");
    expect((await seat(blocked.id, blocker.id)).state).toBe("invited");

    for (const [c, who] of [[normal, caller], [blocked, blockedCaller]] as const) {
      await deliver(event("participant_joined", `call_${c.id}`, String(who.id), AT));
      await deliver(event("participant_left", `call_${c.id}`, String(who.id), AT + 10));
    }

    expect(await doc(caller, normal.id)).toMatchObject({ state: "ended", endReason: "unanswered", answeredAt: null });
    expect(await doc(blockedCaller, blocked.id)).toMatchObject({ state: "ended", endReason: "unanswered", answeredAt: null });
    expect((await seat(normal.id, callee.id)).state).toBe("missed");
    expect((await seat(blocked.id, blocker.id)).state).toBe("missed");
    expect((await seat(normal.id, caller.id)).state).toBe("left");
    // Only a phone that was rung is told to stop.
    expect(cancels).toEqual([{ tokens: [phone], callId: normal.id }]);
    expect(cancels.flatMap((x) => x.tokens)).not.toContain(blockerPhone);
    expect(rooms.deleted).toEqual([normal.id, blocked.id]);
    expect(writeCallItem).toHaveBeenCalledTimes(2);
  });

  it("a failing after-commit step still answers 200, and the next step runs", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const c = await start(caller, await dm(caller, callee));
    await answer(callee, c.id);
    await deliver(event("participant_joined", `call_${c.id}`, String(callee.id)));
    setLivekitForTest({
      deleteRoom: () => {
        throw new Error("livekit down");
      },
    });

    await deliver(event("participant_left", `call_${c.id}`, String(callee.id), AT + 30));
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "completed" });
    expect(writeCallItem).toHaveBeenCalledTimes(1);
  });

  it("a duplicate participant_left on a group call moves nothing twice", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const c = await start(caller, await dm(caller, a, b));
    await answer(a, c.id);
    await deliver(event("participant_joined", `call_${c.id}`, String(caller.id), AT));
    await deliver(event("participant_joined", `call_${c.id}`, String(a.id), AT + 1));

    const left = event("participant_left", `call_${c.id}`, String(a.id), AT + 20);
    await deliver(left);
    await deliver(left);
    expect(await seat(c.id, a.id)).toMatchObject({ state: "left", left_at: new Date((AT + 20) * 1000) });
    expect((await doc(caller, c.id)).state).toBe("active");
    expect(writeCallItem).not.toHaveBeenCalled();

    await deliver(event("participant_left", `call_${c.id}`, String(caller.id), AT + 30));
    await deliver(event("participant_left", `call_${c.id}`, String(caller.id), AT + 30));
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "completed" });
    expect(writeCallItem).toHaveBeenCalledTimes(1);
  });

  describe("stale events are ordered by LiveKit's event time", () => {
    it("left(t2), then a late joined(t1 < t2): the seat stays left", async () => {
      const [caller, a, b] = await Promise.all([person(), person(), person()]);
      const c = await start(caller, await dm(caller, a, b));
      await answer(a, c.id);
      await deliver(event("participant_joined", `call_${c.id}`, String(caller.id), AT));
      await deliver(event("participant_joined", `call_${c.id}`, String(a.id), AT + 1));
      await deliver(event("participant_left", `call_${c.id}`, String(a.id), AT + 5));

      await deliver(event("participant_joined", `call_${c.id}`, String(a.id), AT + 3));
      expect(await seat(c.id, a.id)).toMatchObject({ state: "left", left_at: new Date((AT + 5) * 1000) });
      expect((await doc(caller, c.id)).state).toBe("active");
    });

    it("joined(t1), left(t2), joined(t3), then a late left(t2' < t3): the seat stays joined", async () => {
      // A group call: a direct call ends at the first `left`.
      const [caller, a, b] = await Promise.all([person(), person(), person()]);
      const c = await start(caller, await dm(caller, a, b));
      await answer(a, c.id);
      await deliver(event("participant_joined", `call_${c.id}`, String(caller.id), AT));
      await deliver(event("participant_joined", `call_${c.id}`, String(a.id), AT + 1));
      await deliver(event("participant_left", `call_${c.id}`, String(a.id), AT + 2));
      expect((await route(a, "POST", `/calls/${c.id}/join`)).statusCode).toBe(200);
      await deliver(event("participant_joined", `call_${c.id}`, String(a.id), AT + 4));

      await deliver(event("participant_left", `call_${c.id}`, String(a.id), AT + 3));
      expect(await seat(c.id, a.id)).toMatchObject({ state: "joined", joined_at: new Date((AT + 4) * 1000) });
      expect((await doc(caller, c.id)).state).toBe("active");
    });

    it("direct: after a rejoin, a late left neither takes the callee out nor ends the call", async () => {
      const [caller, callee] = await Promise.all([person(), person()]);
      const c = await start(caller, await dm(caller, callee));
      await answer(callee, c.id);
      await deliver(event("participant_joined", `call_${c.id}`, String(caller.id), AT));
      await deliver(event("participant_joined", `call_${c.id}`, String(callee.id), AT + 1));
      // The callee reconnected: LiveKit's new join reached us before the old session's leave.
      await deliver(event("participant_joined", `call_${c.id}`, String(callee.id), AT + 4));

      await deliver(event("participant_left", `call_${c.id}`, String(callee.id), AT + 3));
      expect(await seat(c.id, callee.id)).toMatchObject({ state: "joined", joined_at: new Date((AT + 4) * 1000) });
      expect((await doc(caller, c.id)).state).toBe("active");
      expect(rooms.deleted).toEqual([]);
      expect(writeCallItem).not.toHaveBeenCalled();
    });
  });

  describe("a full reconnect (same identity) does not end a direct call", () => {
    it.each(["the new joined first", "the old session's left first"])(
      "joined(A), then joined(B) and left(A, DUPLICATE_IDENTITY) in the same second, %s",
      async (order) => {
        const [caller, callee] = await Promise.all([person(), person()]);
        const c = await start(caller, await dm(caller, callee));
        await answer(callee, c.id);
        const room = `call_${c.id}`;
        await deliver(event("participant_joined", room, String(caller.id), AT, { sid: "PA_caller" }));
        await deliver(event("participant_joined", room, String(callee.id), AT + 1, { sid: "PA_A" }));

        const joinedB = event("participant_joined", room, String(callee.id), AT + 5, { sid: "PA_B" });
        const leftA = event("participant_left", room, String(callee.id), AT + 5, {
          sid: "PA_A",
          disconnectReason: "DUPLICATE_IDENTITY",
        });
        for (const e of order === "the new joined first" ? [joinedB, leftA] : [leftA, joinedB]) await deliver(e);

        expect((await seat(c.id, callee.id)).state).toBe("joined");
        expect((await doc(caller, c.id)).state).toBe("active");
        expect(rooms.deleted).toEqual([]);
        expect(writeCallItem).not.toHaveBeenCalled();

        // The new session leaving is the real end.
        await deliver(event("participant_left", room, String(callee.id), AT + 30, { sid: "PA_B" }));
        expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "completed" });
        expect(rooms.deleted).toEqual([c.id]);
      },
    );

    it("a left for a session that is not the seat's latest moves nothing, whatever its reason", async () => {
      const [caller, callee] = await Promise.all([person(), person()]);
      const c = await start(caller, await dm(caller, callee));
      await answer(callee, c.id);
      const room = `call_${c.id}`;
      await deliver(event("participant_joined", room, String(callee.id), AT + 1, { sid: "PA_A" }));
      await deliver(event("participant_joined", room, String(callee.id), AT + 5, { sid: "PA_B" }));

      await deliver(event("participant_left", room, String(callee.id), AT + 5, { sid: "PA_A" }));
      expect((await seat(c.id, callee.id)).state).toBe("joined");
      expect((await doc(caller, c.id)).state).toBe("active");
      expect(rooms.deleted).toEqual([]);
    });
  });

  it("an identity with no seat in the call is ignored", async () => {
    const [caller, callee, stranger] = await Promise.all([person(), person(), person()]);
    const c = await start(caller, await dm(caller, callee));
    await deliver(event("participant_joined", `call_${c.id}`, String(stranger.id)));
    await deliver(event("participant_joined", `call_${c.id}`, "not-a-number"));
    expect(await doc(caller, c.id)).toMatchObject({ state: "ringing", answeredAt: null });
    const rows = await admin`
      SELECT 1 FROM call_participants WHERE call_id = ${c.id} AND user_id = ${stranger.id}`;
    expect(rows).toHaveLength(0);
  });
});
