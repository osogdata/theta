import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfig } from "../../../src/config.ts";
import { notificationsRepo } from "../../../src/data/index.ts";
import { setLivekitForTest } from "../../../src/experiments/calls/livekit.ts";
import { settleDetachedForTest } from "../../../src/experiments/calls/routes.ts";
import { setRingTransportsForTest } from "../../../src/modules/notifications/call-ring.ts";
import { reportError } from "../../../src/sentry.ts";
import type { ExpoTicketOutcome } from "../../../src/modules/notifications/expo.ts";
import { buildServer } from "../../../src/server.ts";
import { admin, closeFactories, createUser, uniq, type SeededUser } from "../../factories.ts";
import { api, signIn } from "../../groups-factories.ts";

vi.mock("../../../src/sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/sentry.ts")>()),
  reportError: vi.fn(),
}));

/**
 * THE CALL ROUTES (OSO-1655, spec §2, §3.1, §5, §8.4). LiveKit's room calls
 * and the three ring senders are recorded, not sent.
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

let rooms: { created: [number, string][]; deleted: number[]; signals: [number, string][] };
let sent: { expo: { tokens: string[]; data: Record<string, unknown> }[]; web: string[]; apns: string[] };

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
  rooms = { created: [], deleted: [], signals: [] };
  sent = { expo: [], web: [], apns: [] };
  setLivekitForTest({
    createRoom: (id, kind) => void rooms.created.push([id, kind]),
    deleteRoom: (id) => void rooms.deleted.push(id),
    sendCallSignal: (id, s) => void rooms.signals.push([id, s.type]),
  });
  setRingTransportsForTest({
    apns: async (token) => {
      sent.apns.push(token);
      return { ok: true, gone: false, status: 200 };
    },
    expo: async (tokens, data): Promise<ExpoTicketOutcome[]> => {
      sent.expo.push({ tokens, data });
      return tokens.map((expoToken) => ({ expoToken, ok: true, unregistered: false }));
    },
    web: async (subscription) => {
      sent.web.push(subscription.endpoint);
      return { status: 201, gone: false };
    },
  });
});

afterEach(async () => {
  await settleDetachedForTest();
  setLivekitForTest(null);
  setRingTransportsForTest(null);
});

/** Signed in, `calls` granted and switched on, and a browser that can ring. */
async function person(opts: { calls?: boolean; device?: boolean } = {}): Promise<SeededUser> {
  const user = await createUser({ name: uniq("Person") });
  cookies[user.id] = await signIn(user.id);
  if (opts.calls ?? true) {
    await admin`INSERT INTO user_features (user_id, feature, enabled, opted_in)
                VALUES (${user.id}, 'calls', true, true)`;
  }
  if (opts.device ?? true) {
    await admin`INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
                VALUES (${user.id}, ${`https://push.example.test/${uniq("ep")}`}, 'p256', 'auth')`;
  }
  return user;
}

async function androidPhone(user: SeededUser): Promise<string> {
  const token = `ExponentPushToken[${uniq("tok")}]`;
  await admin`INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
              VALUES (${user.id}, ${token}, 'android', ${["calls"]})`;
  return token;
}

/** A DM with these people, every seat accepted; the first created it. */
async function dm(...people: SeededUser[]): Promise<number> {
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${people[0]!.id}) RETURNING id`;
  for (const p of people) await seat(Number(row!.id), p);
  return Number(row!.id);
}

async function seat(conversationId: number, p: SeededUser): Promise<void> {
  await admin`INSERT INTO conversation_participants (conversation_id, user_id, state)
              VALUES (${conversationId}, ${p.id}, 'accepted')`;
}

async function crowd(n: number): Promise<SeededUser[]> {
  return Promise.all(Array.from({ length: n }, () => person({ device: false })));
}

const call = (as: SeededUser, method: "GET" | "POST", url: string, payload?: unknown) =>
  api(app, { method, url: `/api/v1${url}`, cookie: cookies[as.id], payload });

async function start(caller: SeededUser, conversationId: number, media: "audio" | "video" = "video") {
  const res = await call(caller, "POST", `/conversations/${conversationId}/calls`, { media });
  expect(res.statusCode, res.body).toBe(201);
  // The pushes run on after the answer; the tests wait for them.
  await settleDetachedForTest();
  return res.json<Body>().data as { call: CallDoc; connection: { url: string; token: string } | null };
}

/** The envelope, loosely: each test asserts the parts it reads. */
type Body = { data: any; meta: Record<string, any>; error: { code: string; callId?: number } };

type CallDoc = {
  id: number;
  conversationId: number;
  kind: string;
  media: string;
  ringMode: string;
  state: string;
  endReason: string | null;
  createdBy: number | null;
  expiresAt: string;
  participants: { userId: number; state: string }[];
  you: { state: string; answeredHere: boolean };
  autoMuteAt: number;
};

async function poll(as: SeededUser, callId: number, query = "") {
  const res = await call(as, "GET", `/calls/${callId}${query}`);
  return res;
}

async function doc(as: SeededUser, callId: number, query = ""): Promise<CallDoc> {
  const res = await poll(as, callId, query);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<Body>().data as CallDoc;
}

const jwtPayload = (token: string) =>
  JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Record<string, any>;

describe("POST /conversations/:id/calls", () => {
  it("creates a call, returns a token for room call_<id>, and rings the callee", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);

    const { call: c, connection } = await start(caller, conversationId, "audio");

    expect(c).toMatchObject({
      conversationId,
      kind: "direct",
      media: "audio",
      ringMode: "ring",
      state: "ringing",
      endReason: null,
      createdBy: caller.id,
      autoMuteAt: 8,
      you: { state: "joined", answeredHere: false },
    });
    expect(c.participants).toEqual(
      [
        { userId: caller.id, state: "joined" },
        { userId: callee.id, state: "ringing" },
      ].sort((a, b) => a.userId - b.userId),
    );
    expect(Date.parse(c.expiresAt) - Date.now()).toBeGreaterThan(50_000);
    expect(connection!.url).toBe(LIVEKIT.THETA_LIVEKIT_URL);
    const claims = jwtPayload(connection!.token);
    expect(claims.sub).toBe(String(caller.id));
    expect(claims.video).toMatchObject({ room: `call_${c.id}`, roomJoin: true });
    expect(rooms.created).toEqual([[c.id, "direct"]]);
    expect(sent.web).toHaveLength(1);
  });

  it("403 without the experiment; 403 when can.call is false", async () => {
    const [outsider, friend] = await Promise.all([person({ calls: false }), person()]);
    const res1 = await call(outsider, "POST", `/conversations/${await dm(outsider, friend)}/calls`, { media: "video" });
    expect(res1.statusCode, res1.body).toBe(403);
    expect(res1.json<Body>().error.code).toBe("forbidden");

    // The other side has no experiment: nobody here can be rung.
    const [caller, noCalls] = await Promise.all([person(), person({ calls: false })]);
    const res2 = await call(caller, "POST", `/conversations/${await dm(caller, noCalls)}/calls`, { media: "video" });
    expect(res2.statusCode, res2.body).toBe(403);
    expect(res2.json<Body>().error.code).toBe("forbidden");
    expect(rooms.created).toEqual([]);
  });

  it("404 for a conversation the caller is not in", async () => {
    const [a, b, stranger] = await Promise.all([person(), person(), person()]);
    const res = await call(stranger, "POST", `/conversations/${await dm(a, b)}/calls`, { media: "video" });
    expect(res.statusCode, res.body).toBe(404);
  });

  it("409 alreadyInCall when the caller is joined elsewhere", async () => {
    const [caller, first, second] = await Promise.all([person(), person(), person()]);
    await start(caller, await dm(caller, first));

    const res = await call(caller, "POST", `/conversations/${await dm(caller, second)}/calls`, { media: "video" });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<Body>().error.code).toBe("alreadyInCall");
  });

  it("409 callInProgress with error.callId when the conversation already has a live call", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const { call: live } = await start(caller, conversationId);

    const res = await call(callee, "POST", `/conversations/${conversationId}/calls`, { media: "audio" });
    expect(res.statusCode, res.body).toBe(409);
    const body = res.json<Body>();
    expect(body.error.code).toBe("callInProgress");
    expect(body.error.callId).toBe(live.id);
    expect(Object.keys(body.meta)).toEqual(["requestId"]);
  });

  it("replays under the same Idempotency-Key without a second call or ring", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    const send = () =>
      app.inject({
        method: "POST",
        url: `/api/v1/conversations/${conversationId}/calls`,
        headers: {
          cookie: cookies[caller.id]!,
          "x-theta-client": "theta-test/1.0",
          "idempotency-key": "call-key-0123456789",
          "content-type": "application/json",
        },
        payload: { media: "video" },
      });
    const first = await send();
    const second = await send();
    await settleDetachedForTest();
    expect(first.statusCode, first.body).toBe(201);
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json<Body>().data.call.id).toBe(first.json<Body>().data.call.id);
    expect(second.json<Body>().meta.idempotentReplay).toBe(true);
    expect(rooms.created).toHaveLength(1);
    expect(sent.web).toHaveLength(1);

    // The caller hangs up; the same key again answers the ended call, and no token.
    await call(caller, "POST", `/calls/${first.json<Body>().data.call.id}/cancel`);
    const third = await send();
    expect(third.statusCode, third.body).toBe(201);
    expect(third.json<Body>().meta.idempotentReplay).toBe(true);
    expect(third.json<Body>().data).toMatchObject({ call: { state: "ended", endReason: "cancelled" }, connection: null });
  });

  it("a room LiveKit refuses ends the call failed, and nobody is rung", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    setLivekitForTest({
      createRoom: () => {
        throw new Error("livekit down");
      },
      deleteRoom: (id) => void rooms.deleted.push(id),
    });
    const { call: c, connection } = await start(caller, await dm(caller, callee));
    expect(c).toMatchObject({ state: "ended", endReason: "failed" });
    expect(connection).toBeNull();
    expect(sent.web).toEqual([]);
  });

  it("busy callee: participant busy, call ends busy, caller poll shows endReason busy", async () => {
    const [caller, callee, other] = await Promise.all([person(), person(), person()]);
    await start(callee, await dm(callee, other));

    const { call: c, connection } = await start(caller, await dm(caller, callee));
    // The busy check is part of the answer: no token for a call that is already over.
    expect(c).toMatchObject({ state: "ended", endReason: "busy" });
    expect(connection).toBeNull();

    const seen = await doc(caller, c.id);
    expect(seen).toMatchObject({ state: "ended", endReason: "busy" });
    expect(seen.participants.find((p) => p.userId === callee.id)?.state).toBe("busy");
    expect(rooms.signals).toEqual([[c.id, "busy"]]);
    expect(rooms.deleted).toEqual([c.id]);
  });

  it("blocked caller: 201, callee never rung, poll looks like any unanswered call (Review Focus 1)", async () => {
    const [caller, blocker, plainCaller, plainCallee] = await Promise.all([person(), person(), person(), person()]);
    const blockedConversation = await dm(caller, blocker);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${caller.id})`;

    const blocked = await start(caller, blockedConversation);
    expect(sent.web).toEqual([]);
    const normal = await start(plainCaller, await dm(plainCaller, plainCallee));
    expect(sent.web).toHaveLength(1);

    const shape = (d: CallDoc, callerId: number) => ({
      state: d.state,
      endReason: d.endReason,
      you: d.you,
      keys: Object.keys(d).sort(),
      participants: d.participants.map((p) => [p.userId === callerId ? "caller" : "callee", p.state]).sort(),
    });
    expect(shape(blocked.call, caller.id)).toEqual(shape(normal.call, plainCaller.id));
    expect(shape(await doc(caller, blocked.call.id), caller.id)).toEqual(
      shape(await doc(plainCaller, normal.call.id), plainCaller.id),
    );
    expect(blocked.call.participants.find((p) => p.userId === blocker.id)?.state).toBe("ringing");
    // The blocker's own state is the truth.
    expect((await doc(blocker, blocked.call.id)).you.state).toBe("invited");
  });

  it("group: 9 accepted members → ringMode notify; 8 → ring", async () => {
    // A crowd has no device; one person who can ring makes `can.call` true.
    const [caller, ringable] = await Promise.all([person(), person()]);
    const nine = await dm(caller, ringable, ...(await crowd(7)));
    const eight = await dm(caller, ringable, ...(await crowd(6)));

    const big = await start(caller, nine);
    expect(big.call).toMatchObject({ kind: "group", ringMode: "notify" });
    expect(big.call.participants).toHaveLength(9);
    const told = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ${ringable.id} AND data->>'call_started' = 'video'`;
    expect(told[0]!.n).toBe(1);
    expect(sent.web).toEqual([]);

    await call(caller, "POST", `/calls/${big.call.id}/cancel`);
    const small = await start(caller, eight);
    expect(small.call).toMatchObject({ kind: "group", ringMode: "ring" });
    expect(small.call.participants).toHaveLength(8);
    expect(sent.web).toHaveLength(1);
  });

  it("group: a member without the experiment is not seated, and their devices are never rung (spec §11)", async () => {
    const [caller, ringable, outsider] = await Promise.all([person(), person(), person({ calls: false })]);
    const ringablePhone = await androidPhone(ringable);
    await androidPhone(outsider);

    const { call: c } = await start(caller, await dm(caller, ringable, outsider));
    expect(c).toMatchObject({ kind: "group", ringMode: "ring" });
    expect(c.participants.map((p) => p.userId).sort()).toEqual([caller.id, ringable.id].sort());
    // `ringable`'s browser and phone; nothing of the outsider's.
    expect(sent.web).toHaveLength(1);
    expect(sent.expo.flatMap((e) => e.tokens)).toEqual([ringablePhone]);
  });

  it("group: the ring threshold counts only members with the experiment, and nobody without it is told", async () => {
    const [caller, ringable, outsider] = await Promise.all([person(), person(), person({ calls: false })]);
    // 9 accepted, 8 of them with the experiment: rung, not notified.
    const nine = await dm(caller, ringable, outsider, ...(await crowd(6)));
    const small = await start(caller, nine);
    expect(small.call).toMatchObject({ kind: "group", ringMode: "ring" });
    expect(small.call.participants).toHaveLength(8);
    expect(small.call.participants.map((p) => p.userId)).not.toContain(outsider.id);
    await call(caller, "POST", `/calls/${small.call.id}/cancel`);

    // 10 accepted, 9 with the experiment: too many to ring, so a push, and none to the outsider.
    const ten = await dm(caller, ringable, outsider, ...(await crowd(7)));
    const big = await start(caller, ten);
    expect(big.call).toMatchObject({ kind: "group", ringMode: "notify" });
    expect(big.call.participants).toHaveLength(9);
    const told = await admin<{ user_id: number }[]>`
      SELECT user_id FROM notifications
       WHERE (data->>'conversation_id')::bigint = ${ten} AND data->>'call_started' = 'video'`;
    expect(told.map((r) => Number(r.user_id))).toContain(ringable.id);
    expect(told.map((r) => Number(r.user_id))).not.toContain(outsider.id);
  });

  it("group: the call item does not move the thread up the inbox", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const conversationId = await dm(caller, a, b);
    await admin`UPDATE conversations SET last_message_at = '2026-01-01T00:00:00Z' WHERE id = ${conversationId}`;

    await start(caller, conversationId);
    const [row] = await admin<{ last_message_at: Date }[]>`
      SELECT last_message_at FROM conversations WHERE id = ${conversationId}`;
    expect(row!.last_message_at).toEqual(new Date("2026-01-01T00:00:00Z"));
    const items = await admin`SELECT 1 FROM messages WHERE conversation_id = ${conversationId} AND action_code = 'call_group'`;
    expect(items).toHaveLength(1);
  });

  it("a ring that fails, and whose report fails too, never rejects the detached work", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    await admin`INSERT INTO apns_voip_tokens (user_id, token, env) VALUES (${callee.id}, ${"ab".repeat(32)}, 'production')`;
    setRingTransportsForTest({
      apns: async () => {
        throw new Error("apns down");
      },
      expo: async () => [],
      web: async () => ({ status: 201, gone: false }),
    });
    vi.mocked(reportError).mockImplementationOnce(() => {
      throw new Error("sentry down");
    });

    const { call: c } = await start(caller, await dm(caller, callee));
    expect(c.state).toBe("ringing");
    expect(reportError).toHaveBeenCalled();
  });

  it("refuses a group of more than 16 accepted members with callFull", async () => {
    const [caller, ringable] = await Promise.all([person(), person()]);
    const res = await call(caller, "POST", `/conversations/${await dm(caller, ringable, ...(await crowd(15)))}/calls`, {
      media: "video",
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<Body>().error.code).toBe("callFull");
  });

  it("ring false makes a small group call notify and rings no one", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const res = await call(caller, "POST", `/conversations/${await dm(caller, a, b)}/calls`, {
      media: "video",
      ring: false,
    });
    expect(res.statusCode, res.body).toBe(201);
    await settleDetachedForTest();
    const made = res.json<Body>().data.call as CallDoc;
    expect(made).toMatchObject({ kind: "group", ringMode: "notify" });
    expect(sent).toEqual({ apns: [], expo: [], web: [] });
    const rows = await admin`SELECT user_id FROM notifications
                              WHERE notification_type = 1016 AND (data->>'conversation_id')::bigint = ${made.conversationId}`;
    expect(rows.map((r) => Number(r.user_id)).sort()).toEqual([a.id, b.id].sort());
  });

  it("ring false is ignored on a 1:1 call", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const res = await call(caller, "POST", `/conversations/${await dm(caller, callee)}/calls`, {
      media: "video",
      ring: false,
    });
    expect(res.statusCode, res.body).toBe(201);
    await settleDetachedForTest();
    expect(res.json<Body>().data.call).toMatchObject({ kind: "direct", ringMode: "ring" });
    expect(sent.web).toHaveLength(1);
  });
});

describe("GET /calls/:id", () => {
  it("someone whose conversation seat is left gets 404 on GET, answer and join", async () => {
    const [caller, ringable, gone] = await Promise.all([person(), person(), person()]);
    const conversationId = await dm(caller, ringable, gone);
    const { call: c } = await start(caller, conversationId);
    expect((await poll(gone, c.id)).statusCode).toBe(200);

    await admin`UPDATE conversation_participants SET state = 'left'
                 WHERE conversation_id = ${conversationId} AND user_id = ${gone.id}`;
    expect((await poll(gone, c.id)).statusCode).toBe(404);
    expect((await call(gone, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" })).statusCode).toBe(404);
    expect((await call(gone, "POST", `/calls/${c.id}/join`)).statusCode).toBe(404);
  });

  it("ifChanged moves when only a participant's state changes", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, a, b));
    const token = (await poll(a, c.id)).json<Body>().meta.state as string;

    const res = await call(b, "POST", `/calls/${c.id}/decline`, { deviceId: "phone" });
    expect(res.statusCode, res.body).toBe(204);
    const moved = await poll(a, c.id, `?ifChanged=${encodeURIComponent(token)}`);
    const seen = moved.json<Body>().data as CallDoc;
    expect(seen).toMatchObject({ state: "ringing" });
    expect(seen.participants.find((p) => p.userId === b.id)?.state).toBe("declined");
  });

  it("is 404 for a non-participant", async () => {
    const [caller, callee, stranger] = await Promise.all([person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    expect((await poll(stranger, c.id)).statusCode).toBe(404);
    expect((await poll(stranger, 999_999_999_999)).statusCode).toBe(404);
  });

  it("ifChanged returns unchanged until state changes", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));

    const first = await poll(callee, c.id);
    expect(first.statusCode).toBe(200);
    expect(first.json<Body>().meta.pollAfterMs).toBe(1000);
    const token = first.json<Body>().meta.state as string;

    const same = await poll(callee, c.id, `?ifChanged=${encodeURIComponent(token)}`);
    expect(same.json<Body>()).toMatchObject({ data: null, meta: { unchanged: true } });

    await call(caller, "POST", `/calls/${c.id}/cancel`);
    const moved = await poll(callee, c.id, `?ifChanged=${encodeURIComponent(token)}`);
    expect(moved.json<Body>().data).toMatchObject({ state: "ended", endReason: "cancelled" });
  });
});

describe("GET /me/incoming-call", () => {
  const incoming = (as: SeededUser, query = "") => call(as, "GET", `/me/incoming-call${query}`);

  it("returns the ringing 1:1 call for the callee, null for the caller", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const res = await incoming(callee);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<Body>().data).toMatchObject({ id: c.id, you: { state: "ringing" } });
    expect((await incoming(caller)).json<Body>().data).toBeNull();
  });

  it.each([
    ["answered elsewhere", (c: CallDoc, _a: SeededUser, b: SeededUser) => call(b, "POST", `/calls/${c.id}/answer`, { deviceId: "web-x" })],
    ["declined", (c: CallDoc, _a: SeededUser, b: SeededUser) => call(b, "POST", `/calls/${c.id}/decline`, { deviceId: "web-x" })],
    ["cancelled", (c: CallDoc, a: SeededUser) => call(a, "POST", `/calls/${c.id}/cancel`)],
  ])("returns null once %s", async (_name, act) => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const res = await act(c, caller, callee);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect((await incoming(callee)).json<Body>().data).toBeNull();
  });

  it("returns null for a ring older than 60 s", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    await admin`UPDATE calls SET created_at = now() - interval '61 seconds' WHERE id = ${c.id}`;
    expect((await incoming(callee)).json<Body>().data).toBeNull();
  });

  it("does not return an invited (never rung) seat", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const conversationId = await dm(caller, callee);
    await admin`UPDATE conversation_participants SET muted = true
                 WHERE conversation_id = ${conversationId} AND user_id = ${callee.id}`;
    const { call: c } = await start(caller, conversationId);
    // The document shows an invited seat as ringing; the row is what counts.
    const [seatRow] = await admin<{ state: string }[]>`
      SELECT state FROM call_participants WHERE call_id = ${c.id} AND user_id = ${callee.id}`;
    expect(seatRow!.state).toBe("invited");
    expect((await incoming(callee)).json<Body>().data).toBeNull();
  });

  it("honours ifChanged", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    await start(caller, await dm(caller, callee));
    const token = (await incoming(callee)).json<Body>().meta.state as string;
    const same = await incoming(callee, `?ifChanged=${encodeURIComponent(token)}`);
    expect(same.json<Body>()).toMatchObject({ data: null, meta: { unchanged: true } });
  });

  it("403 without the experiment", async () => {
    const outsider = await person({ calls: false });
    const res = await incoming(outsider);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json<Body>().error.code).toBe("forbidden");
  });
});

describe("answer, decline, cancel", () => {
  it.each([
    ["answer", { deviceId: "phone" }],
    ["decline", { deviceId: "phone" }],
    ["cancel", undefined],
    ["join", undefined],
    [
      "stats",
      {
        rttMsP50: null,
        rttMsP95: null,
        jitterMsP95: null,
        lossInPct: null,
        lossOutPct: null,
        candidate: null,
        platform: "web",
        appVersion: null,
      },
    ],
    ["feedback", { rating: "good", reasons: [], comment: null }],
  ])("%s by a non-participant is 404", async (verb, payload) => {
    const [caller, callee, stranger] = await Promise.all([person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const res = await call(stranger, "POST", `/calls/${c.id}/${verb}`, payload);
    expect(res.statusCode, res.body).toBe(404);
  });

  it("answer while in another call is 409 alreadyInCall", async () => {
    const [caller, callee, other] = await Promise.all([person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    // The callee starts a call of their own while this one rings.
    await start(callee, await dm(callee, other));

    const res = await call(callee, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<Body>().error.code).toBe("alreadyInCall");
  });

  it("two devices answer concurrently: one 200, one 409 callAlreadyAnswered (Review Focus 2)", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));

    const [a, b] = await Promise.all([
      call(callee, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" }),
      call(callee, "POST", `/calls/${c.id}/answer`, { deviceId: "browser" }),
    ]);
    const statuses = [a.statusCode, b.statusCode].sort();
    expect(statuses, `${a.body} ${b.body}`).toEqual([200, 409]);
    const [winner, loser] = a.statusCode === 200 ? [a, b] : [b, a];
    expect(loser.json<Body>().error.code).toBe("callAlreadyAnswered");
    const won = winner.json<Body>().data;
    expect(won.call).toMatchObject({ state: "active", you: { state: "joined", answeredHere: true } });
    expect(jwtPayload(won.connection.token).sub).toBe(String(callee.id));

    const loserDevice = winner === a ? "browser" : "phone";
    const seen = await doc(callee, c.id, `?deviceId=${loserDevice}`);
    expect(seen).toMatchObject({ state: "active", you: { answeredHere: false } });
  });

  it("a group call answered after the ring window joins it, as /join would", async () => {
    const [caller, a, b, c2] = await Promise.all([person(), person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, a, b, c2));
    // `a` declined, `b` was missed by the sweeper, `c2` was busy; the call goes on.
    await call(a, "POST", `/calls/${c.id}/decline`, { deviceId: "phone" });
    await admin`UPDATE call_participants SET state = 'missed' WHERE call_id = ${c.id} AND user_id = ${b.id}`;
    await admin`UPDATE call_participants SET state = 'busy' WHERE call_id = ${c.id} AND user_id = ${c2.id}`;

    for (const who of [a, b, c2]) {
      const res = await call(who, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" });
      expect(res.statusCode, res.body).toBe(200);
      const answered = res.json<Body>().data;
      expect(answered.call).toMatchObject({ state: "active", you: { state: "joined" } });
      expect(jwtPayload(answered.connection.token).video.room).toBe(`call_${c.id}`);
    }
  });

  it("a group call answered after the ring window keeps /join's refusals", async () => {
    const [caller, late, other] = await Promise.all([person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, late, other));
    await admin`UPDATE call_participants SET state = 'missed' WHERE call_id = ${c.id} AND user_id = ${late.id}`;
    const [elsewhere] = await Promise.all([person()]);
    await start(late, await dm(late, elsewhere));

    const res = await call(late, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<Body>().error.code).toBe("alreadyInCall");
  });

  it("a conversation seat that is no longer accepted cannot answer or join: 404", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const conversationId = await dm(caller, a, b);
    const { call: c } = await start(caller, conversationId);
    await admin`UPDATE conversation_participants SET state = 'declined'
                 WHERE conversation_id = ${conversationId} AND user_id = ${a.id}`;

    const answered = await call(a, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" });
    expect(answered.statusCode, answered.body).toBe(404);
    const joined = await call(a, "POST", `/calls/${c.id}/join`);
    expect(joined.statusCode, joined.body).toBe(404);
    expect((await doc(caller, c.id)).participants.find((p) => p.userId === a.id)?.state).toBe("ringing");
  });

  it("answer on an ended call is 410 callEnded", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    await call(caller, "POST", `/calls/${c.id}/cancel`);
    const res = await call(callee, "POST", `/calls/${c.id}/answer`, { deviceId: "phone" });
    expect(res.statusCode, res.body).toBe(410);
    expect(res.json<Body>().error.code).toBe("callEnded");
  });

  it("decline ends a direct call declined and sends the declined signal", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));

    const res = await call(callee, "POST", `/calls/${c.id}/decline`, { deviceId: "phone" });
    expect(res.statusCode, res.body).toBe(204);
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "declined" });
    expect((await doc(callee, c.id)).you.state).toBe("declined");
    expect(rooms.signals).toEqual([[c.id, "declined"]]);
    expect(rooms.deleted).toEqual([c.id]);
  });

  it("cancel by a non-caller is 403; by the caller ends cancelled and stops the Android ring", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const phone = await androidPhone(callee);
    const { call: c } = await start(caller, await dm(caller, callee));
    expect(sent.expo.map((e) => e.data.type)).toEqual(["call_ring"]);

    const refused = await call(callee, "POST", `/calls/${c.id}/cancel`);
    expect(refused.statusCode, refused.body).toBe(403);

    const res = await call(caller, "POST", `/calls/${c.id}/cancel`);
    expect(res.statusCode, res.body).toBe(204);
    expect(await doc(caller, c.id)).toMatchObject({ state: "ended", endReason: "cancelled" });
    expect(sent.expo[1]).toEqual({ tokens: [phone], data: { type: "call_cancel", call_id: c.id } });
    expect(rooms.deleted).toEqual([c.id]);
  });

  it("stats are saved for a participant", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const stats = {
      rttMsP50: 40,
      rttMsP95: 90,
      jitterMsP95: 12.5,
      lossInPct: 0.4,
      lossOutPct: null,
      candidate: "udp",
      platform: "web",
      appVersion: null,
    };
    const res = await call(caller, "POST", `/calls/${c.id}/stats`, stats);
    expect(res.statusCode, res.body).toBe(204);
    const [row] = await admin<{ stats: unknown }[]>`
      SELECT stats FROM call_participants WHERE call_id = ${c.id} AND user_id = ${caller.id}`;
    expect(row!.stats).toEqual(stats);
    const bad = await call(caller, "POST", `/calls/${c.id}/stats`, { ...stats, lossInPct: 900 });
    expect(bad.statusCode).toBe(422);
  });
});

describe("call telemetry: the stats log, feedback, and the admin list", () => {
  const baseStats = {
    rttMsP50: null,
    rttMsP95: null,
    jitterMsP95: null,
    lossInPct: null,
    lossOutPct: null,
    candidate: null,
    platform: "android",
    appVersion: "1.0.14",
  };
  const logOf = (n: number) =>
    Array.from({ length: n }, (_, i) => (i % 2 ? { t: i * 10, ev: "phase:active" } : { t: i * 10, ev: "room:disconnected", d: "SIGNAL_CLOSE" }));

  const storedStats = async (callId: number, userId: number) => {
    const [row] = await admin<{ stats: any }[]>`
      SELECT stats FROM call_participants WHERE call_id = ${callId} AND user_id = ${userId}`;
    return row!.stats;
  };

  it("stats carry the call's end cause and a log of up to 300 events", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const body = { ...baseStats, endCause: "failed", log: logOf(300) };
    const res = await call(caller, "POST", `/calls/${c.id}/stats`, body);
    expect(res.statusCode, res.body).toBe(204);
    const stored = await storedStats(c.id, caller.id);
    expect(stored.endCause).toBe("failed");
    expect(stored.log).toHaveLength(300);
    expect(stored.log[0]).toEqual({ t: 0, ev: "room:disconnected", d: "SIGNAL_CLOSE" });
  });

  it("an old client's stats (no log, no end cause) are still taken", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const res = await call(caller, "POST", `/calls/${c.id}/stats`, baseStats);
    expect(res.statusCode, res.body).toBe(204);
    expect(await storedStats(c.id, caller.id)).toEqual(baseStats);
  });

  it.each([
    ["301 log entries", { log: logOf(301) }],
    ["an event code with a capital", { log: [{ t: 0, ev: "Phase" }] }],
    ["a negative time", { log: [{ t: -1, ev: "phase:active" }] }],
    ["a detail over 160 characters", { log: [{ t: 0, ev: "connect:fail", d: "x".repeat(161) }] }],
    ["an unknown end cause", { endCause: "exploded" }],
  ])("stats with %s are refused, not a 500", async (_what, extra) => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const res = await call(caller, "POST", `/calls/${c.id}/stats`, { ...baseStats, ...extra });
    expect(res.statusCode, res.body).toBe(422);
    expect(await storedStats(c.id, caller.id)).toBeNull();
  });

  const storedFeedback = async (callId: number, userId: number) => {
    const [row] = await admin<{ feedback: any; feedback_at: Date | null }[]>`
      SELECT feedback, feedback_at FROM call_participants WHERE call_id = ${callId} AND user_id = ${userId}`;
    return row!;
  };

  it("feedback: Godt with no reasons is stored, and the last answer wins", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));

    const good = await call(caller, "POST", `/calls/${c.id}/feedback`, { rating: "good", reasons: [], comment: null });
    expect(good.statusCode, good.body).toBe(204);
    const first = await storedFeedback(c.id, caller.id);
    expect(first.feedback).toEqual({ rating: "good", reasons: [], comment: null });
    expect(first.feedback_at).toBeInstanceOf(Date);

    const bad = await call(caller, "POST", `/calls/${c.id}/feedback`, {
      rating: "bad",
      reasons: ["audio", "dropped"],
      comment: "  Lyden forsvandt  ",
    });
    expect(bad.statusCode, bad.body).toBe(204);
    expect((await storedFeedback(c.id, caller.id)).feedback).toEqual({
      rating: "bad",
      reasons: ["audio", "dropped"],
      comment: "Lyden forsvandt",
    });
    // The other seat is untouched.
    expect((await storedFeedback(c.id, callee.id)).feedback).toBeNull();
  });

  it.each([
    ["reasons with Godt", { rating: "good", reasons: ["audio"], comment: null }],
    ["a repeated reason", { rating: "bad", reasons: ["audio", "audio"], comment: null }],
    ["an unknown reason", { rating: "bad", reasons: ["smell"], comment: null }],
    ["a comment over 1000 characters", { rating: "bad", reasons: [], comment: "x".repeat(1001) }],
    ["an unknown rating", { rating: "meh", reasons: [], comment: null }],
  ])("feedback with %s is refused", async (_what, body) => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));
    const res = await call(caller, "POST", `/calls/${c.id}/feedback`, body);
    expect(res.statusCode, res.body).toBe(422);
    expect((await storedFeedback(c.id, caller.id)).feedback).toBeNull();
  });

  it("GET /admin/calls: 403 for a member, newest first with seats, stats and feedback for a site admin", async () => {
    const [caller, callee, other] = await Promise.all([person(), person(), person()]);
    const { call: older } = await start(caller, await dm(caller, callee), "audio");
    const { call: newer } = await start(other, await dm(other, callee));
    await call(other, "POST", `/calls/${newer.id}/stats`, { ...baseStats, log: logOf(2) });
    await call(other, "POST", `/calls/${newer.id}/feedback`, { rating: "bad", reasons: ["video"], comment: "Sort" });

    const member = await call(caller, "GET", "/admin/calls");
    expect(member.statusCode, member.body).toBe(403);

    const boss = await createUser({ name: uniq("Admin"), admin: true });
    cookies[boss.id] = await signIn(boss.id);
    const res = await call(boss, "GET", "/admin/calls?limit=100");
    expect(res.statusCode, res.body).toBe(200);
    const page = res.json<Body>().data as { calls: any[]; next: number | null };
    const ids = page.calls.map((c) => c.id);
    expect(ids).toContain(older.id);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));

    const listed = page.calls.find((c) => c.id === newer.id)!;
    expect(listed).toMatchObject({ kind: "direct", media: "video", state: "ringing", endedAt: null });
    // Seat 1 is the caller; the seats carry a number, never who sat in them (OSO-2335).
    expect(listed.participants.map((p: any) => p.seat)).toEqual([1, 2]);
    const [seat, callee2] = listed.participants;
    expect(seat).toMatchObject({
      seat: 1,
      state: "joined",
      stats: { platform: "android", log: logOf(2) },
      feedback: { rating: "bad", reasons: ["video"], comment: "Sort" },
    });
    expect(typeof seat.feedbackAt).toBe("string");
    expect(callee2).toMatchObject({ seat: 2, stats: null, feedback: null, feedbackAt: null });

    // No participant's name or user id, under any key, anywhere in the answer.
    for (const p of listed.participants) {
      expect(Object.keys(p).sort()).toEqual(
        ["feedback", "feedbackAt", "joinedAt", "leftAt", "seat", "state", "stats"],
      );
    }
    const people = await admin<{ id: string; name: string }[]>`
      SELECT id::text, name FROM users WHERE id IN (${caller.id}, ${callee.id}, ${other.id})`;
    expect(people).toHaveLength(3);
    for (const u of people) {
      expect(res.body).not.toContain(u.id);
      expect(res.body).not.toContain(u.name);
    }

    // Paged by `before`: one per page, and the next page starts after it.
    const one = (await call(boss, "GET", "/admin/calls?limit=1")).json<Body>().data;
    expect(one.calls).toHaveLength(1);
    expect(one.next).toBe(one.calls[0].id);
    const after = (await call(boss, "GET", `/admin/calls?before=${newer.id}&limit=100`)).json<Body>().data;
    const afterIds = after.calls.map((c: any) => c.id);
    expect(afterIds).toContain(older.id);
    expect(afterIds).not.toContain(newer.id);

    const tooMany = await call(boss, "GET", "/admin/calls?limit=101");
    expect(tooMany.statusCode, tooMany.body).toBe(400);
  });

  it("GET /admin/calls: seat 1 is the caller either way round, and nobody once the caller's account is gone (OSO-2335)", async () => {
    const [a, b] = await Promise.all([person(), person()]);
    const conversationId = await dm(a, b);
    // A rings B, then B rings A: user ids are random, so one of the two
    // has the caller's id above the callee's.
    const ids: number[] = [];
    for (const caller of [a, b]) {
      const { call: c } = await start(caller, conversationId);
      await call(caller, "POST", `/calls/${c.id}/stats`, { ...baseStats, platform: "ios" });
      await call(caller, "POST", `/calls/${c.id}/cancel`);
      ids.push(c.id);
    }
    const boss = await createUser({ name: uniq("Admin"), admin: true });
    cookies[boss.id] = await signIn(boss.id);
    const seatsOf = async (id: number) => {
      const res = await call(boss, "GET", "/admin/calls?limit=100");
      expect(res.statusCode, res.body).toBe(200);
      return (res.json<Body>().data.calls as any[]).find((c) => c.id === id)!.participants as any[];
    };

    for (const id of ids) {
      const seats = await seatsOf(id);
      expect(seats.map((p) => p.seat)).toEqual([1, 2]);
      expect(seats[0].stats).toMatchObject({ platform: "ios" });
      expect(seats[1].stats).toBeNull();
    }

    // B's account goes: its seats cascade away and the call's caller is NULL.
    // The callee left behind is not promoted to 1.
    await admin`DELETE FROM users WHERE id = ${b.id}`;
    const left = await seatsOf(ids[1]!);
    expect(left.map((p) => p.seat)).toEqual([2]);
    expect(left[0].stats).toBeNull();
  });
});

describe("POST /calls/:id/join", () => {
  it("joins a group call, and refuses the 17th participant with callFull", async () => {
    const [caller, ringable] = await Promise.all([person(), person()]);
    const others = await crowd(14);
    const conversationId = await dm(caller, ringable, ...others);
    const { call: c } = await start(caller, conversationId);

    // A member who joins by the button, not by the ring: 16 in the call.
    const joined = await call(others[0]!, "POST", `/calls/${c.id}/join`);
    expect(joined.statusCode, joined.body).toBe(200);
    expect(jwtPayload(joined.json<Body>().data.connection.token).video.room).toBe(`call_${c.id}`);
    await admin`UPDATE call_participants SET state = 'joined' WHERE call_id = ${c.id}`;

    // Seated after the call started, so no participant row: joins all the same, but it is full.
    const late = await person({ device: false });
    await seat(conversationId, late);
    const full = await call(late, "POST", `/calls/${c.id}/join`);
    expect(full.statusCode, full.body).toBe(409);
    expect(full.json<Body>().error.code).toBe("callFull");

    // One leaves: the late member gets in, and can poll.
    await admin`UPDATE call_participants SET state = 'left' WHERE call_id = ${c.id} AND user_id = ${others[1]!.id}`;
    const inNow = await call(late, "POST", `/calls/${c.id}/join`);
    expect(inNow.statusCode, inNow.body).toBe(200);
    expect(inNow.json<Body>().data.call.you.state).toBe("joined");
  });

  it("join while in another call is 409 alreadyInCall", async () => {
    const [caller, ringable, busy, other] = await Promise.all([person(), person(), person(), person()]);
    const { call: c } = await start(caller, await dm(caller, ringable, busy));
    await start(busy, await dm(busy, other));

    const res = await call(busy, "POST", `/calls/${c.id}/join`);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<Body>().error.code).toBe("alreadyInCall");
  });

  it("a direct call is joined only by someone already in it; ended is callEnded", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const { call: c } = await start(caller, await dm(caller, callee));

    expect((await call(callee, "POST", `/calls/${c.id}/join`)).statusCode).toBe(403);
    const rejoin = await call(caller, "POST", `/calls/${c.id}/join`);
    expect(rejoin.statusCode, rejoin.body).toBe(200);

    await call(caller, "POST", `/calls/${c.id}/cancel`);
    const ended = await call(caller, "POST", `/calls/${c.id}/join`);
    expect(ended.statusCode, ended.body).toBe(410);
    expect(ended.json<Body>().error.code).toBe("callEnded");
  });
});
