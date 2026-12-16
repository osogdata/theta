import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { callsRepo, notificationsRepo, withData } from "../../../src/data/index.ts";
import { setLivekitForTest } from "../../../src/experiments/calls/livekit.ts";
import {
  cancelRing,
  notifyCallStarted,
  ringCall,
  setRingTransportsForTest,
  type CallRingPayload,
} from "../../../src/modules/notifications/call-ring.ts";
import type { ExpoTicketOutcome } from "../../../src/modules/notifications/expo.ts";
import { admin, closeFactories, createUser } from "../../factories.ts";

/**
 * THE RING FAN-OUT (OSO-1655, spec §5.2, §3.1 "Blocks stay silent", §5.4,
 * §8.4): who is rung, on which devices, and who is skipped or busy. The three
 * senders are recorded, not sent.
 */

interface Sent {
  apns: { token: string; payload: CallRingPayload; topic: string | undefined; env: string | undefined }[];
  expo: { tokens: string[]; data: Record<string, unknown>; ttlSeconds?: number }[];
  web: { endpoint: string; payload: Record<string, unknown>; ttlSeconds?: number; urgency?: string }[];
}
let sent: Sent;
let goneApns = new Set<string>();
let signals: { callId: number; type: string }[];
let deletedRooms: number[];

beforeEach(() => {
  sent = { apns: [], expo: [], web: [] };
  goneApns = new Set();
  signals = [];
  deletedRooms = [];
  setRingTransportsForTest({
    apns: async (token, payload, opts) => {
      sent.apns.push({ token, payload, topic: opts.topic, env: opts.env });
      const gone = goneApns.has(token);
      return { ok: !gone, gone, status: gone ? 410 : 200 };
    },
    expo: async (tokens, data, options): Promise<ExpoTicketOutcome[]> => {
      sent.expo.push({ tokens, data, ...options });
      return tokens.map((expoToken) => ({ expoToken, ok: true, unregistered: false }));
    },
    web: async (subscription, payload, options) => {
      sent.web.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload), ...options });
      return { status: 201, gone: false };
    },
  });
  setLivekitForTest({
    sendCallSignal: (callId, signal) => void signals.push({ callId, type: signal.type }),
    deleteRoom: (callId) => void deletedRooms.push(callId),
  });
});

afterEach(() => {
  setRingTransportsForTest(null);
  setLivekitForTest(null);
});

afterAll(async () => {
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

/** A conversation between `userIds`, every seat accepted. */
async function conversation(...userIds: number[]): Promise<number> {
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${userIds[0]!}) RETURNING id`;
  for (const userId of userIds) {
    await admin`INSERT INTO conversation_participants (conversation_id, user_id, state)
                VALUES (${row!.id}, ${userId}, 'accepted')`;
  }
  return Number(row!.id);
}

/** The `calls` experiment, granted and switched on. */
async function grantCalls(...userIds: number[]): Promise<void> {
  for (const userId of userIds) {
    await admin`INSERT INTO user_features (user_id, feature, enabled, opted_in)
                VALUES (${userId}, 'calls', true, true) ON CONFLICT DO NOTHING`;
  }
}

/** A call from `callerId` with every one of `others` seated; all of them have `calls` unless `without` names them. */
async function startCall(
  callerId: number,
  others: number[],
  kind: "direct" | "group" = others.length > 1 ? "group" : "direct",
  without: number[] = [],
): Promise<{ conversationId: number; callId: number }> {
  await grantCalls(callerId, ...others.filter((id) => !without.includes(id)));
  const conversationId = await conversation(callerId, ...others);
  const callId = await withData({ id: callerId, isStaff: false }, (ctx) =>
    callsRepo.createCall(ctx, {
      conversationId,
      createdBy: callerId,
      media: "video",
      kind,
      ringMode: "ring",
      participantUserIds: [callerId, ...others],
    }),
  );
  return { conversationId, callId };
}

const hex = () => Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

async function voip(userId: number, bundleId: string | null = "dk.theta.app", env = "production"): Promise<string> {
  const token = hex();
  await admin`INSERT INTO apns_voip_tokens (user_id, token, env, bundle_id) VALUES (${userId}, ${token}, ${env}, ${bundleId})`;
  return token;
}

async function expo(userId: number, platform: "ios" | "android", capabilities: string[]): Promise<string> {
  const token = `ExponentPushToken[${hex().slice(0, 22)}]`;
  await admin`INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
              VALUES (${userId}, ${token}, ${platform}, ${capabilities})`;
  return token;
}

async function web(userId: number): Promise<string> {
  const endpoint = `https://push.example.test/${hex()}`;
  await admin`INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
              VALUES (${userId}, ${endpoint}, 'p256dh', 'auth')`;
  return endpoint;
}

async function stateOf(callId: number, userId: number): Promise<string> {
  const [row] = await admin<{ state: string }[]>`
    SELECT state FROM call_participants WHERE call_id = ${callId} AND user_id = ${userId}`;
  return row!.state;
}

async function devicesOf(callee: number) {
  return {
    voip: await voip(callee),
    devVoip: await voip(callee, "dk.theta.app.dev", "sandbox"),
    android: await expo(callee, "android", ["calls"]),
    oldAndroid: await expo(callee, "android", []),
    iosExpo: await expo(callee, "ios", ["calls"]),
    web: await web(callee),
  };
}

describe("ringCall", () => {
  it("rings every capable device of an invited callee and marks them ringing", async () => {
    const caller = await createUser({ name: "Mette Hansen" });
    const callee = await createUser({ name: "Thea Jensen" });
    const d = await devicesOf(callee.id);
    const { callId, conversationId } = await startCall(caller.id, [callee.id]);

    const summary = await ringCall(callId);

    expect(summary).toEqual({ ringing: [callee.id], busy: [], skipped: [] });
    expect(await stateOf(callId, callee.id)).toBe("ringing");

    expect(sent.apns.map((a) => [a.token, a.topic, a.env]).sort()).toEqual(
      [
        [d.voip, "dk.theta.app.voip", "production"],
        [d.devVoip, "dk.theta.app.dev.voip", "sandbox"],
      ].sort(),
    );
    const payload = sent.apns[0]!.payload;
    expect(payload).toMatchObject({
      type: "call_ring",
      call_id: callId,
      conversation_id: conversationId,
      media: "video",
      is_group: false,
      caller: { id: caller.id, name: "Mette Hansen" },
      group: null,
    });
    expect(typeof payload.caller.avatar).toBe("string");
    expect(Date.parse(payload.expires_at) - Date.now()).toBeGreaterThan(50_000);

    // FCM drops a ring nobody could take in time, instead of keeping it for weeks.
    expect(sent.expo).toEqual([{ tokens: [d.android], data: payload, ttlSeconds: 60 }]);

    expect(sent.web).toHaveLength(1);
    expect(sent.web[0]).toMatchObject({
      endpoint: d.web,
      ttlSeconds: 60,
      urgency: "high",
      payload: { ...payload, title: "Mette Hansen ringer", body: "Videoopkald" },
    });
    // Its own notification, never the one `theta-default` replaces.
    expect(sent.web[0]!.payload.tag).toBe(`call-${callId}`);
  });

  it("a callee who blocked the caller gets nothing and stays invited", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    await devicesOf(callee.id);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${callee.id}, ${caller.id})`;
    const { callId } = await startCall(caller.id, [callee.id]);

    expect(await ringCall(callId)).toEqual({ ringing: [], busy: [], skipped: [callee.id] });
    expect(await stateOf(callId, callee.id)).toBe("invited");
    expect(sent).toEqual({ apns: [], expo: [], web: [] });
    expect(signals).toEqual([]);
  });

  it("a muted callee gets nothing", async () => {
    const [caller, callee, timed] = await Promise.all([createUser(), createUser(), createUser()]);
    await devicesOf(callee.id);
    await devicesOf(timed.id);
    const { callId, conversationId } = await startCall(caller.id, [callee.id, timed.id]);
    await admin`UPDATE conversation_participants SET muted = true
                 WHERE conversation_id = ${conversationId} AND user_id = ${callee.id}`;
    // A timed mute (drizzle/0164) that is still in force.
    await admin`UPDATE conversation_participants SET muted = true, muted_until = now() + interval '1 hour'
                 WHERE conversation_id = ${conversationId} AND user_id = ${timed.id}`;

    const summary = await ringCall(callId);
    expect(summary.ringing).toEqual([]);
    expect(summary.skipped.sort()).toEqual([callee.id, timed.id].sort());
    expect(await stateOf(callId, callee.id)).toBe("invited");
    expect(sent).toEqual({ apns: [], expo: [], web: [] });
  });

  it("a callee joined in another call is marked busy and gets nothing", async () => {
    const [caller, callee, friend] = await Promise.all([createUser(), createUser(), createUser()]);
    await devicesOf(callee.id);
    // The callee started a call of their own and is `joined` in it.
    await startCall(callee.id, [friend.id]);
    const { callId } = await startCall(caller.id, [callee.id]);

    expect(await ringCall(callId)).toEqual({ ringing: [], busy: [callee.id], skipped: [] });
    expect(await stateOf(callId, callee.id)).toBe("busy");
    expect(sent).toEqual({ apns: [], expo: [], web: [] });

    // A direct call whose only callee is busy ends here.
    const [call] = await admin<{ state: string; end_reason: string }[]>`
      SELECT state, end_reason FROM calls WHERE id = ${callId}`;
    expect(call).toEqual({ state: "ended", end_reason: "busy" });
    expect(signals).toEqual([{ callId, type: "busy" }]);
    expect(deletedRooms).toEqual([callId]);
  });

  it("a busy callee in a group call does not end the call", async () => {
    const [caller, busy, free, friend] = await Promise.all([createUser(), createUser(), createUser(), createUser()]);
    await startCall(busy.id, [friend.id]);
    const { callId } = await startCall(caller.id, [busy.id, free.id]);

    const summary = await ringCall(callId);
    expect(summary).toEqual({ ringing: [free.id], busy: [busy.id], skipped: [] });
    const [call] = await admin<{ state: string }[]>`SELECT state FROM calls WHERE id = ${callId}`;
    expect(call!.state).toBe("ringing");
    expect(signals).toEqual([]);
  });

  it("a seated callee without the `calls` experiment gets nothing and stays invited (spec §11)", async () => {
    const [caller, on, off] = await Promise.all([createUser(), createUser(), createUser()]);
    const d = await devicesOf(on.id);
    await devicesOf(off.id);
    const { callId } = await startCall(caller.id, [on.id, off.id], "group", [off.id]);

    expect(await ringCall(callId)).toEqual({ ringing: [on.id], busy: [], skipped: [off.id] });
    expect(await stateOf(callId, off.id)).toBe("invited");
    expect(sent.web.map((w) => w.endpoint)).toEqual([d.web]);
    expect(sent.expo.flatMap((e) => e.tokens)).toEqual([d.android]);
    expect(sent.apns.map((a) => a.token).sort()).toEqual([d.voip, d.devVoip].sort());
  });

  it("an iOS Expo-only device (no voip token) is not rung via Expo", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    await expo(callee.id, "ios", ["calls"]);
    const { callId } = await startCall(caller.id, [callee.id]);

    await ringCall(callId);
    expect(sent).toEqual({ apns: [], expo: [], web: [] });
  });

  it("a gone APNs token is deleted", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    const dead = await voip(callee.id);
    const alive = await voip(callee.id);
    goneApns.add(dead);
    const { callId } = await startCall(caller.id, [callee.id]);

    await ringCall(callId);
    expect(sent.apns.map((a) => a.token).sort()).toEqual([dead, alive].sort());
    const rows = await admin<{ token: string }[]>`SELECT token FROM apns_voip_tokens WHERE user_id = ${callee.id}`;
    expect(rows.map((r) => r.token)).toEqual([alive]);
  });

  it("an ended call rings nobody", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    await devicesOf(callee.id);
    const { callId } = await startCall(caller.id, [callee.id]);
    await admin`UPDATE calls SET state = 'ended', end_reason = 'cancelled', ended_at = now() WHERE id = ${callId}`;

    expect(await ringCall(callId)).toEqual({ ringing: [], busy: [], skipped: [] });
    expect(sent).toEqual({ apns: [], expo: [], web: [] });
  });
});

describe("cancelRing", () => {
  it("sends call_cancel to the callee's call-capable Android devices only", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    const d = await devicesOf(callee.id);
    const { callId } = await startCall(caller.id, [callee.id]);

    await cancelRing(callId, [callee.id]);
    expect(sent).toEqual({ apns: [], expo: [{ tokens: [d.android], data: { type: "call_cancel", call_id: callId }, ttlSeconds: 60 }], web: [] });
  });
});

describe("notifyCallStarted", () => {
  it("one DM notification per member, none to a blocker, a muted seat or the caller", async () => {
    const [caller, told, blocker, muted] = await Promise.all([
      createUser({ name: "Mette Hansen" }),
      createUser(),
      createUser(),
      createUser(),
    ]);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${caller.id})`;
    const { callId, conversationId } = await startCall(caller.id, [told.id, blocker.id, muted.id]);
    await admin`UPDATE conversation_participants SET muted = true
                 WHERE conversation_id = ${conversationId} AND user_id = ${muted.id}`;

    await notificationsRepo.withSystemData((ctx) => notifyCallStarted(ctx, callId));

    const rows = await admin<{ user_id: number; data: Record<string, unknown> }[]>`
      SELECT user_id, data FROM notifications
       WHERE notification_type = 1016 AND (data->>'conversation_id')::bigint = ${conversationId}`;
    expect(rows.map((r) => Number(r.user_id))).toEqual([told.id]);
    expect(rows[0]!.data).toMatchObject({
      call_started: "video",
      is_group: true,
      excerpt: "",
      gated: false,
      display_name: "Mette Hansen",
    });
    expect(sent).toEqual({ apns: [], expo: [], web: [] });
  });

  it("nobody without the `calls` experiment is told", async () => {
    const [caller, told, off] = await Promise.all([createUser(), createUser(), createUser()]);
    const { callId, conversationId } = await startCall(caller.id, [told.id, off.id], "group", [off.id]);

    await notificationsRepo.withSystemData((ctx) => notifyCallStarted(ctx, callId));

    const rows = await admin<{ user_id: number }[]>`
      SELECT user_id FROM notifications
       WHERE notification_type = 1016 AND (data->>'conversation_id')::bigint = ${conversationId}`;
    expect(rows.map((r) => Number(r.user_id))).toEqual([told.id]);
  });
});
