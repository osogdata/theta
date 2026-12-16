import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callsRepo, dmsRepo, notificationsRepo, withData, type DataContext } from "../../../src/data/index.ts";
import { requireCallsEnabled } from "../../../src/experiments/calls/eligibility.ts";
import { canCall } from "../../../src/modules/dms/capabilities.ts";
import { viewerOf } from "../../../src/modules/dms/serialize.ts";
import { buildServer } from "../../../src/server.ts";
import { admin, closeFactories, createGroup, createMembership, createUser, uniq, type SeededUser } from "../../factories.ts";
import { signIn } from "../../groups-factories.ts";

/**
 * WHO MAY CALL, AND THE LIVE CALL ON THE CONVERSATION (OSO-1655, spec §3.1).
 *
 *  - `can.call` is the experiment (granted AND opted in) on the viewer's side,
 *    an accepted seat in a DM that is not a group's chat or a note to
 *    yourself, and at least one other accepted person who has the experiment
 *    and a device that can ring.
 *  - `canCall`, which the call routes will enforce with, says the same.
 *  - `activeCall` is the conversation's ringing or active call, and the inbox
 *    token moves when one starts and when it ends.
 */

let app: FastifyInstance;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

const as = <T>(userId: number, fn: (ctx: DataContext) => Promise<T>): Promise<T> =>
  withData({ id: userId, isStaff: false }, fn);

async function person(name: string): Promise<SeededUser> {
  const user = await createUser({ name });
  cookies[user.id] = await signIn(user.id);
  return user;
}

/** Granted by staff; `optedIn` is the person's own switch. */
async function grantCalls(user: SeededUser, optedIn = true): Promise<void> {
  await admin`INSERT INTO user_features (user_id, feature, enabled, opted_in)
              VALUES (${user.id}, 'calls', true, ${optedIn})`;
}

type Device = "web" | "android-calls" | "android-plain" | "voip";
async function device(user: SeededUser, kind: Device): Promise<void> {
  const token = uniq("tok");
  if (kind === "web") {
    await admin`INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
                VALUES (${user.id}, ${`https://push.example.test/${token}`}, 'p256', 'auth')`;
  } else if (kind === "voip") {
    await admin`INSERT INTO apns_voip_tokens (user_id, token, env) VALUES (${user.id}, ${token}, 'sandbox')`;
  } else {
    const caps = kind === "android-calls" ? ["calls"] : ["activity-push"];
    await admin`INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
                VALUES (${user.id}, ${`ExponentPushToken[${token}]`}, 'android', ${caps})`;
  }
}

/** A DM with these seats, in this order; the first created it. */
async function dm(...seats: [SeededUser, "accepted" | "pending" | "declined"][]): Promise<number> {
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${seats[0]![0].id}) RETURNING id`;
  for (const [user, state] of seats) {
    await admin`INSERT INTO conversation_participants (conversation_id, user_id, state)
                VALUES (${row!.id}, ${user.id}, ${state})`;
  }
  return Number(row!.id);
}

/** A group's own chat, with `members` seated by the membership trigger. */
async function groupChat(owner: SeededUser, ...members: SeededUser[]): Promise<number> {
  const group = await createGroup({ privacyLevel: "private_group" });
  await createMembership(owner.id, group.id, { role: "admin" });
  for (const m of members) await createMembership(m.id, group.id);
  const [chat] = await admin.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${String(owner.id)}, true)`;
    return tx<{ id: string }[]>`SELECT app_create_group_chat(${group.id}) AS id`;
  });
  return Number(chat!.id);
}

type ActiveCall = {
  id: number;
  media: string;
  kind: string;
  participantCount: number;
  startedBy: number | null;
  joined: boolean;
};
type Conv = { id: number; can: Record<string, boolean>; activeCall: ActiveCall | null };

async function conversation(viewer: SeededUser, id: number): Promise<Conv> {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/conversations/${id}`,
    headers: { ...CLIENT, cookie: cookies[viewer.id]! },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data as Conv;
}

async function inboxToken(viewer: SeededUser): Promise<string> {
  const res = await app.inject({
    method: "GET",
    url: "/api/v1/conversations",
    headers: { ...CLIENT, cookie: cookies[viewer.id]! },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().meta.state as string;
}

/** The route's predicate, from the same view the serializer builds `can` from. */
async function canCallFor(viewer: SeededUser, id: number): Promise<boolean> {
  const view = await as(viewer.id, (ctx) => dmsRepo.findConversationV1(ctx, id));
  return canCall(viewerOf(view!, viewer.id));
}

async function startCall(caller: SeededUser, conversationId: number, others: SeededUser[]): Promise<number> {
  return as(caller.id, (ctx) =>
    callsRepo.createCall(ctx, {
      conversationId,
      createdBy: caller.id,
      media: "video",
      kind: others.length > 1 ? "group" : "direct",
      ringMode: "ring",
      participantUserIds: others.map((o) => o.id),
    }),
  );
}

describe("can.call", () => {
  /**
   * One table: every case is asserted on the wire (`can.call`) AND through
   * `canCall`, so the button and the route cannot disagree.
   */
  const cases: { name: string; expected: boolean; build: () => Promise<{ viewer: SeededUser; id: number }> }[] = [
    {
      name: "both sides enabled, the callee has a web push subscription",
      expected: true,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "the callee's Android build said `calls`",
      expected: true,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "android-calls");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "the callee has an iPhone VoIP token",
      expected: true,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "voip");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "a group DM where one other person can ring",
      expected: true,
      build: async () => {
        const [a, b, c] = [await person("Anna Ringer"), await person("Bo Svarer"), await person("Carla Uden")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"], [c, "accepted"]) };
      },
    },
    {
      name: "the caller has no calls experiment",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "the caller is granted but has not switched it on",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a, false);
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "the callee has no calls experiment",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await device(b, "web");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "the callee has no capable device (an Android build that did not say `calls`)",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "android-plain");
        return { viewer: a, id: await dm([a, "accepted"], [b, "accepted"]) };
      },
    },
    {
      name: "the viewer's own seat is pending",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await dm([b, "accepted"], [a, "pending"]) };
      },
    },
    {
      name: "the other seat is pending",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await dm([a, "accepted"], [b, "pending"]) };
      },
    },
    {
      name: "a group's own chat",
      expected: false,
      build: async () => {
        const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
        await grantCalls(a);
        await grantCalls(b);
        await device(b, "web");
        return { viewer: a, id: await groupChat(a, b) };
      },
    },
    {
      name: "a note to yourself",
      expected: false,
      build: async () => {
        const a = await person("Anna Ringer");
        await grantCalls(a);
        await device(a, "web");
        return { viewer: a, id: await dm([a, "accepted"]) };
      },
    },
  ];

  for (const c of cases) {
    it(`${c.expected ? "true" : "false"}: ${c.name}`, async () => {
      const { viewer, id } = await c.build();
      expect((await conversation(viewer, id)).can.call).toBe(c.expected);
      expect(await canCallFor(viewer, id)).toBe(c.expected);
    });
  }
});

describe("requireCallsEnabled", () => {
  it("passes granted and opted in, refuses granted only and nothing", async () => {
    const [on, grantedOnly, none] = [await person("Til"), await person("Givet"), await person("Ingen")];
    await grantCalls(on);
    await grantCalls(grantedOnly, false);
    await expect(as(on.id, (ctx) => requireCallsEnabled(ctx, on.id))).resolves.toBeUndefined();
    await expect(as(grantedOnly.id, (ctx) => requireCallsEnabled(ctx, grantedOnly.id))).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(as(none.id, (ctx) => requireCallsEnabled(ctx, none.id))).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("activeCall", () => {
  it("is null with no live call, set while ringing and active, null after endCall", async () => {
    const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
    await grantCalls(a);
    await grantCalls(b);
    await device(b, "web");
    const id = await dm([a, "accepted"], [b, "accepted"]);
    expect((await conversation(a, id)).activeCall).toBeNull();

    const callId = await startCall(a, id, [b]);
    expect((await conversation(a, id)).activeCall).toEqual({
      id: callId,
      media: "video",
      kind: "direct",
      participantCount: 1,
      startedBy: a.id,
      joined: true,
    });
    expect((await conversation(b, id)).activeCall).toMatchObject({ id: callId, participantCount: 1, joined: false });

    await as(b.id, async (ctx) => {
      await callsRepo.answer(ctx, callId, b.id, "web");
      await callsRepo.markAnswered(ctx, callId, new Date());
    });
    expect((await conversation(b, id)).activeCall).toMatchObject({ id: callId, participantCount: 2, joined: true });

    await as(a.id, (ctx) => callsRepo.endCall(ctx, callId, "completed"));
    expect((await conversation(a, id)).activeCall).toBeNull();
    expect((await conversation(b, id)).activeCall).toBeNull();
  });

  it("is null for a pending seat-holder", async () => {
    const [a, b, c] = [await person("Anna Ringer"), await person("Bo Svarer"), await person("Carla Venter")];
    for (const u of [a, b, c]) await grantCalls(u);
    await device(b, "web");
    const id = await dm([a, "accepted"], [b, "accepted"], [c, "pending"]);
    const callId = await startCall(a, id, [b]);
    expect((await conversation(b, id)).activeCall).toMatchObject({ id: callId });
    expect((await conversation(c, id)).activeCall).toBeNull();
  });

  it("is null for a seated viewer without the calls experiment", async () => {
    const [a, b] = [await person("Anna Ringer"), await person("Bo Uden")];
    await grantCalls(a);
    await device(b, "web");
    const id = await dm([a, "accepted"], [b, "accepted"]);
    const callId = await startCall(a, id, [b]);
    expect((await conversation(a, id)).activeCall).toMatchObject({ id: callId });
    expect((await conversation(b, id)).activeCall).toBeNull();
  });
});

describe("the inbox poll", () => {
  it("moves its ifChanged token when a call starts, is answered, and ends", async () => {
    const [a, b] = [await person("Anna Ringer"), await person("Bo Svarer")];
    await grantCalls(a);
    await grantCalls(b);
    await device(b, "web");
    const id = await dm([a, "accepted"], [b, "accepted"]);

    let previous = await inboxToken(a);
    expect(await inboxToken(a), "the token is stable without a change").toBe(previous);
    const moves = async (label: string, mutate: () => Promise<unknown>) => {
      await mutate();
      const next = await inboxToken(a);
      expect(next, `${label} must move the inbox state token`).not.toBe(previous);
      previous = next;
    };

    let callId = 0;
    await moves("a call starting", async () => {
      callId = await startCall(a, id, [b]);
    });
    await moves("the callee joining", () => as(b.id, (ctx) => callsRepo.answer(ctx, callId, b.id, "web")));
    await moves("the call ending", () => as(a.id, (ctx) => callsRepo.endCall(ctx, callId, "completed")));
  });
});
