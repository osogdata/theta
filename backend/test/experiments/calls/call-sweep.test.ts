import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetConfig } from "../../../src/config.ts";
import { callsRepo, notificationsRepo } from "../../../src/data/index.ts";
import { setLivekitForTest, type CallSignal } from "../../../src/experiments/calls/livekit.ts";
import { settleDetachedForTest } from "../../../src/experiments/calls/routes.ts";
import { applyCallEvent } from "../../../src/modules/notifications/call-events.ts";
import { setRingTransportsForTest } from "../../../src/modules/notifications/call-ring.ts";
import { runCallSweep } from "../../../src/modules/notifications/call-sweep.ts";
import type { ExpoTicketOutcome } from "../../../src/modules/notifications/expo.ts";
import { HANDLERS, SCHEDULES } from "../../../src/modules/notifications/jobs.ts";
import { QUEUES } from "../../../src/modules/notifications/queue.ts";
import { buildServer } from "../../../src/server.ts";
import { admin, closeFactories, createUser, uniq, type SeededUser } from "../../factories.ts";
import { api, signIn } from "../../groups-factories.ts";

/**
 * THE CALL SWEEP (OSO-1655, spec §5.1): every minute it ends the ringing
 * calls nobody answered within 70 s, and the active calls whose LiveKit room
 * is gone without its `room_finished` reaching us. Calls are started through
 * the routes and their clocks moved back; LiveKit and the ring senders are
 * recorded, not called. Other files' calls may be in the database, so every
 * assertion names this test's own calls.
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

let lk: { deleted: number[]; signals: { callId: number; signal: CallSignal }[]; listed: string[][] };
let cancels: { tokens: string[]; callId: unknown }[];
/** The rooms LiveKit says are gone; every other listed room exists. */
let goneRooms: Set<string>;
let listRooms: (names: string[]) => Promise<Set<string> | null>;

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
  lk = { deleted: [], signals: [], listed: [] };
  cancels = [];
  goneRooms = new Set();
  listRooms = async (names) => new Set(names.filter((n) => !goneRooms.has(n)));
  setLivekitForTest({
    createRoom: () => {},
    deleteRoom: (id) => void lk.deleted.push(id),
    sendCallSignal: (callId, signal) => void lk.signals.push({ callId, signal }),
    listRoomNames: (names) => {
      lk.listed.push(names);
      return listRooms(names);
    },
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

async function start(caller: SeededUser, callee: SeededUser | SeededUser[], ageSeconds: number): Promise<number> {
  const others = Array.isArray(callee) ? callee : [callee];
  const res = await api(app, {
    method: "POST",
    url: `/api/v1/conversations/${await dm(caller, ...others)}/calls`,
    cookie: cookies[caller.id],
    payload: { media: "audio" },
  });
  expect(res.statusCode, res.body).toBe(201);
  await settleDetachedForTest();
  const id = res.json<{ data: { call: { id: number } } }>().data.call.id;
  await admin`UPDATE calls SET created_at = now() - make_interval(secs => ${ageSeconds}) WHERE id = ${id}`;
  return id;
}

/** Answered, both in the room, `answeredAgoSeconds` ago, as LiveKit's webhook leaves it. */
async function active(caller: SeededUser, callee: SeededUser, answeredAgoSeconds: number): Promise<number> {
  const id = await start(caller, callee, answeredAgoSeconds + 5);
  const at = new Date(Date.now() - answeredAgoSeconds * 1000);
  await applyCallEvent({ kind: "participant_joined", callId: id, userPublicId: String(caller.id), at });
  await applyCallEvent({ kind: "participant_joined", callId: id, userPublicId: String(callee.id), at });
  expect((await call(id)).state).toBe("active");
  return id;
}

const call = async (id: number) =>
  (await admin<{ state: string; end_reason: string | null }[]>`
    SELECT state, end_reason FROM calls WHERE id = ${id}`)[0]!;

const seat = async (callId: number, userId: number) =>
  (await admin<{ state: string }[]>`
    SELECT state FROM call_participants WHERE call_id = ${callId} AND user_id = ${userId}`)[0]!.state;

const items = (callId: number) =>
  admin<{ action_code: string }[]>`SELECT action_code FROM messages WHERE call_id = ${callId}`;

/* ------------------------------------------------------------- the tests */

describe("runCallSweep: ringing calls", () => {
  it("a ringing call older than 70 s is ended unanswered, the item written, the room deleted", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const phone = await androidPhone(callee);
    const id = await start(caller, callee, 71);
    expect(await seat(id, callee.id)).toBe("ringing");

    const result = await runCallSweep();

    expect(result.ended).toBeGreaterThanOrEqual(1);
    expect(await call(id)).toEqual({ state: "ended", end_reason: "unanswered" });
    expect(await seat(id, callee.id)).toBe("missed");
    expect(await seat(id, caller.id)).toBe("left");
    expect(await items(id)).toEqual([{ action_code: "call_missed" }]);
    expect(lk.deleted).toContain(id);
    expect(lk.signals).toContainEqual({ callId: id, signal: { type: "expired" } });
    expect(cancels).toContainEqual({ tokens: [phone], callId: id });
  });

  it("an invited seat (muted or blocking) is missed alike (Review Focus 1)", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const phone = await androidPhone(callee);
    const id = await start(caller, callee, 71);
    await admin`UPDATE call_participants SET state = 'invited' WHERE call_id = ${id} AND user_id = ${callee.id}`;

    await runCallSweep();

    expect(await call(id)).toEqual({ state: "ended", end_reason: "unanswered" });
    expect(await seat(id, callee.id)).toBe("missed");
    // Never rung, so no phone of theirs is told to stop.
    expect(cancels.flatMap((c) => c.tokens)).not.toContain(phone);
  });

  it("a 30 s old ringing call is left alone", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await start(caller, callee, 30);

    await runCallSweep();

    expect(await call(id)).toEqual({ state: "ringing", end_reason: null });
    expect(await seat(id, callee.id)).toBe("ringing");
    expect(await items(id)).toEqual([]);
    expect(lk.deleted).not.toContain(id);
    expect(lk.signals.map((s) => s.callId)).not.toContain(id);
  });

  it("running twice is a no-op the second time", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    await androidPhone(callee);
    const id = await start(caller, callee, 71);
    await runCallSweep();
    const [ended] = await admin<{ ended_at: Date }[]>`SELECT ended_at FROM calls WHERE id = ${id}`;
    lk = { deleted: [], signals: [], listed: [] };
    cancels = [];

    await runCallSweep();

    expect(await call(id)).toEqual({ state: "ended", end_reason: "unanswered" });
    expect((await admin<{ ended_at: Date }[]>`SELECT ended_at FROM calls WHERE id = ${id}`)[0]).toEqual(ended);
    expect(await items(id)).toHaveLength(1);
    expect(lk.deleted).not.toContain(id);
    expect(lk.signals.map((s) => s.callId)).not.toContain(id);
    expect(cancels.map((c) => c.callId)).not.toContain(id);
  });

  it("the worker's connection sees calls through FORCE RLS", async () => {
    const [rls] = await admin<{ forced: boolean }[]>`
      SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'calls'::regclass`;
    expect(rls?.forced).toBe(true);
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await start(caller, callee, 71);

    const stale = await notificationsRepo.withSystemData((ctx) => callsRepo.staleRingingCallsForJob(ctx, 70));
    expect(stale).toContain(id);
  });
});

describe("runCallSweep: active calls whose room is gone", () => {
  it("an active call whose room is gone is ended completed", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await active(caller, callee, 180);
    goneRooms.add(`call_${id}`);

    const result = await runCallSweep();

    expect(result.roomsGone).toBeGreaterThanOrEqual(1);
    expect(await call(id)).toEqual({ state: "ended", end_reason: "completed" });
    expect(await seat(id, caller.id)).toBe("left");
    expect(await seat(id, callee.id)).toBe("left");
    expect(await items(id)).toEqual([{ action_code: "call_ended" }]);
    // One question to LiveKit for every stuck call at once.
    expect(lk.listed).toHaveLength(1);
    expect(lk.listed[0]).toContain(`call_${id}`);
  });

  it("an active call whose room exists is left alone", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await active(caller, callee, 180);

    await runCallSweep();

    expect(lk.listed[0]).toContain(`call_${id}`);
    expect(await call(id)).toEqual({ state: "active", end_reason: null });
    expect(await seat(id, callee.id)).toBe("joined");
    expect(await items(id)).toEqual([]);
  });

  it("a call answered under two minutes ago is not asked about", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await active(caller, callee, 60);
    goneRooms.add(`call_${id}`);

    await runCallSweep();

    expect(lk.listed.flat()).not.toContain(`call_${id}`);
    expect(await call(id)).toEqual({ state: "active", end_reason: null });
  });

  it("a list error ends nothing", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await active(caller, callee, 180);
    listRooms = async () => {
      throw new Error("livekit down");
    };

    await expect(runCallSweep()).resolves.toMatchObject({ roomsGone: 0 });

    expect(await call(id)).toEqual({ state: "active", end_reason: null });
    expect(await seat(id, callee.id)).toBe("joined");
  });

  it("LiveKit unconfigured ends nothing", async () => {
    const [caller, callee] = await Promise.all([person(), person()]);
    const id = await active(caller, callee, 180);
    listRooms = async () => null;

    await expect(runCallSweep()).resolves.toMatchObject({ roomsGone: 0 });

    expect(await call(id)).toEqual({ state: "active", end_reason: null });
  });
});

describe("runCallSweep: ringing group calls (spec §7.2)", () => {
  it("at 70+ s the ring stops: seats missed, the call stays ringing, the room stays", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const phone = await androidPhone(a);
    const id = await start(caller, [a, b], 71);
    await admin`UPDATE call_participants SET state = 'invited' WHERE call_id = ${id} AND user_id = ${b.id}`;
    expect(await seat(id, a.id)).toBe("ringing");

    const result = await runCallSweep();

    expect(result.ringsStopped).toBeGreaterThanOrEqual(1);
    expect(await call(id)).toEqual({ state: "ringing", end_reason: null });
    expect(await seat(id, caller.id)).toBe("joined");
    expect(await seat(id, a.id)).toBe("missed");
    expect(await seat(id, b.id)).toBe("missed");
    expect(cancels).toContainEqual({ tokens: [phone], callId: id });
    expect(lk.deleted).not.toContain(id);
    expect(lk.signals.map((s) => s.callId)).not.toContain(id);
    // Only the item POST wrote.
    expect(await items(id)).toEqual([{ action_code: "call_group" }]);
    // Its room is asked about, and exists.
    expect(lk.listed.flat()).toContain(`call_${id}`);
  });

  it("a second sweep is a no-op", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    await androidPhone(a);
    const id = await start(caller, [a, b], 71);
    await runCallSweep();
    lk = { deleted: [], signals: [], listed: [] };
    cancels = [];

    await runCallSweep();

    expect(await call(id)).toEqual({ state: "ringing", end_reason: null });
    expect(await seat(id, caller.id)).toBe("joined");
    expect(cancels.map((c) => c.callId)).not.toContain(id);
    expect(lk.deleted).not.toContain(id);
    expect(lk.signals.map((s) => s.callId)).not.toContain(id);
    expect(await items(id)).toEqual([{ action_code: "call_group" }]);
  });

  it("a ringing group call whose room is gone is ended unanswered", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const id = await start(caller, [a, b], 71);
    goneRooms.add(`call_${id}`);

    const result = await runCallSweep();

    expect(result.roomsGone).toBeGreaterThanOrEqual(1);
    expect(await call(id)).toEqual({ state: "ended", end_reason: "unanswered" });
    expect(await seat(id, caller.id)).toBe("left");
    expect(await seat(id, a.id)).toBe("missed");
    expect(await items(id)).toEqual([{ action_code: "call_group" }]);
  });

  it("a list error leaves a ringing group call open", async () => {
    const [caller, a, b] = await Promise.all([person(), person(), person()]);
    const id = await start(caller, [a, b], 71);
    listRooms = async () => {
      throw new Error("livekit down");
    };

    await runCallSweep();

    expect(await call(id)).toEqual({ state: "ringing", end_reason: null });
    expect(await seat(id, caller.id)).toBe("joined");
  });
});

describe("runCallSweep: answered group calls still ringing somebody", () => {
  /** A group call that started `ageSeconds` ago, answered by `a`; `b` still rings. */
  async function answeredGroup(ageSeconds: number) {
    const [caller, a, b, c] = await Promise.all([person(), person(), person(), person()]);
    const phone = await androidPhone(b);
    const id = await start(caller, [a, b, c], ageSeconds);
    await admin`UPDATE call_participants SET state = 'invited' WHERE call_id = ${id} AND user_id = ${c.id}`;
    await applyCallEvent({ kind: "participant_joined", callId: id, userPublicId: String(a.id), at: new Date() });
    expect((await call(id)).state).toBe("active");
    expect(await seat(id, b.id)).toBe("ringing");
    return { id, caller, a, b, c, phone };
  }

  it("past the ring time the unanswered seats are missed, the call goes on; a second sweep is a no-op", async () => {
    const { id, a, b, c, phone } = await answeredGroup(71);

    const result = await runCallSweep();

    expect(result.ringsStopped).toBeGreaterThanOrEqual(1);
    expect(await call(id)).toEqual({ state: "active", end_reason: null });
    expect(await seat(id, a.id)).toBe("joined");
    expect(await seat(id, b.id)).toBe("missed");
    expect(await seat(id, c.id)).toBe("missed");
    expect(cancels).toContainEqual({ tokens: [phone], callId: id });
    expect(lk.deleted).not.toContain(id);
    expect(lk.signals.map((s) => s.callId)).not.toContain(id);

    cancels = [];
    const before = (await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM call_participants WHERE call_id = ${id} AND state = 'missed'`)[0]!.n;
    await runCallSweep();
    expect(cancels.map((x) => x.callId)).not.toContain(id);
    expect(await call(id)).toEqual({ state: "active", end_reason: null });
    expect((await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM call_participants WHERE call_id = ${id} AND state = 'missed'`)[0]!.n).toBe(before);
  });

  it("within the ring time nobody is moved", async () => {
    const { id, b, c } = await answeredGroup(30);

    await runCallSweep();

    expect(await seat(id, b.id)).toBe("ringing");
    expect(await seat(id, c.id)).toBe("invited");
  });
});

describe("runCallSweep: one failing call", () => {
  it("does not stop the calls after it", async () => {
    const [c1, c2, d1, d2] = await Promise.all([person(), person(), person(), person()]);
    const broken = await start(c1, c2, 90);
    const next = await start(d1, d2, 71);
    // The database refuses to touch `broken`'s row, every time.
    await admin.unsafe(`
      CREATE OR REPLACE FUNCTION sweep_refuse_for_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await admin.unsafe(`
      CREATE TRIGGER sweep_refuse BEFORE UPDATE ON calls FOR EACH ROW
        WHEN (OLD.id = ${broken}) EXECUTE FUNCTION sweep_refuse_for_test()`);
    try {
      await expect(runCallSweep()).resolves.toMatchObject({ ended: expect.any(Number) });
    } finally {
      await admin.unsafe(`DROP TRIGGER IF EXISTS sweep_refuse ON calls`);
      await admin.unsafe(`DROP FUNCTION IF EXISTS sweep_refuse_for_test()`);
    }

    expect(await call(broken)).toEqual({ state: "ringing", end_reason: null });
    expect(await call(next)).toEqual({ state: "ended", end_reason: "unanswered" });
  });
});

describe("wiring", () => {
  it("runs every minute on theta.call-sweep", () => {
    expect(QUEUES.callSweep).toBe("theta.call-sweep");
    expect(SCHEDULES).toContainEqual({ queue: QUEUES.callSweep, cron: "* * * * *" });
    expect(HANDLERS[QUEUES.callSweep]).toBeTypeOf("function");
  });
});
