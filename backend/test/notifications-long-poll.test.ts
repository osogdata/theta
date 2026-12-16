import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetConfig } from "../src/config.ts";
import {
  CHANNEL,
  notificationWakeupsReady,
  waitingNotificationLongPolls,
} from "../src/http/notification-wakeups.ts";
import {
  armLoadSignals,
  disarmLoadSignals,
  pollResponseTimes,
} from "../src/lib/load-signals.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * THE BELL'S LONG-POLL (THETA_NOTIFICATIONS_LONG_POLL), end to end against a
 * real database: drizzle/0226's trigger, the LISTEN in
 * src/http/notification-wakeups.ts and the route.
 *
 * Notifications are inserted through the ADMIN connection, a different
 * connection from the app's pool: that is how the worker process writes them,
 * and the wake has to come through Postgres, not through this process.
 */

let app: FastifyInstance;
let ada: SeededUser;
let bo: SeededUser;
const cookies: Record<number, string> = {};

beforeAll(async () => {
  app = await buildServer();
  ada = await createUser({ name: "Ada Long" });
  bo = await createUser({ name: "Bo Long" });
  for (const user of [ada, bo]) cookies[user.id] = await signIn(user.id);
});

afterAll(async () => {
  delete process.env.THETA_NOTIFICATIONS_LONG_POLL;
  resetConfig();
  await app.close();
  await closeFactories();
});

function setFlag(on: boolean): void {
  if (on) process.env.THETA_NOTIFICATIONS_LONG_POLL = "1";
  else delete process.env.THETA_NOTIFICATIONS_LONG_POLL;
  resetConfig();
}

async function seedNotification(userId: number, actorId: number): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO notifications (user_id, notification_type, actor_id, data)
    VALUES (${userId}, ${NOTIFICATION_TYPES.reaction}, ${actorId}, '{}'::jsonb)
    RETURNING id`;
  return Number(rows[0]!.id);
}

async function bell(user: SeededUser, query = "") {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/notifications${query}`,
    headers: { cookie: cookies[user.id] ?? "" },
  });
  return { status: res.statusCode, headers: res.headers, body: res.json() as Record<string, any> };
}

async function stateOf(user: SeededUser): Promise<string> {
  const { body } = await bell(user);
  return body.meta.state as string;
}

const q = (state: string, wait: number) => `?ifChanged=${encodeURIComponent(state)}&wait=${wait}`;

/** The first long-poll starts the LISTEN and answers at once; wait for it to be up. */
async function listenUp(user: SeededUser): Promise<void> {
  await bell(user, q(await stateOf(user), 1));
  await vi.waitFor(() => expect(notificationWakeupsReady()).toBe(true), { timeout: 5_000 });
}

describe("the trigger (drizzle/0226)", () => {
  async function heard(write: () => Promise<unknown>): Promise<string[]> {
    const payloads: string[] = [];
    const { unlisten } = await admin.listen(CHANNEL, (p) => payloads.push(p));
    try {
      await write();
      // NOTIFY is delivered after COMMIT; give it a moment to arrive.
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      await unlisten();
    }
    return payloads;
  }

  it("notifies the recipient's id on INSERT, once per recipient per statement", async () => {
    const payloads = await heard(
      () => admin`
        INSERT INTO notifications (user_id, notification_type, data)
        VALUES (${ada.id}, ${NOTIFICATION_TYPES.reaction}, '{}'),
               (${ada.id}, ${NOTIFICATION_TYPES.reaction}, '{}'),
               (${bo.id}, ${NOTIFICATION_TYPES.reaction}, '{}')`,
    );
    expect(payloads.sort()).toEqual([String(ada.id), String(bo.id)].sort());
  });

  it("notifies on a read change (mark all read is ONE notify), not on push bookkeeping", async () => {
    await seedNotification(ada.id, bo.id);
    await seedNotification(ada.id, bo.id);
    expect(
      await heard(() => admin`UPDATE notifications SET read = true WHERE user_id = ${ada.id}`),
    ).toEqual([String(ada.id)]);
    expect(
      await heard(() => admin`UPDATE notifications SET pushed_at = now() WHERE user_id = ${ada.id}`),
    ).toEqual([]);
    // In the SET list but unchanged: the WHEN clause keeps it quiet.
    expect(
      await heard(() => admin`UPDATE notifications SET read = true WHERE user_id = ${ada.id}`),
    ).toEqual([]);
  });

  it("notifies on DELETE", async () => {
    await seedNotification(bo.id, ada.id);
    expect(await heard(() => admin`DELETE FROM notifications WHERE user_id = ${bo.id}`)).toEqual([
      String(bo.id),
    ]);
  });
});

describe("flag OFF (the default)", () => {
  it("ignores ?wait= and answers exactly as before: at once, 5000 ms, no header", async () => {
    setFlag(false);
    const state = await stateOf(ada);
    const started = Date.now();
    const { status, headers, body } = await bell(ada, q(state, 25));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(status).toBe(200);
    expect(headers["x-theta-long-poll"]).toBeUndefined();
    expect(body.data).toBeNull();
    expect(body.meta).toMatchObject({ unchanged: true, state, pollAfterMs: 5000 });
    // And opened no LISTEN.
    expect(notificationWakeupsReady()).toBe(false);
  });

  it("still refuses a wait outside 1..25", async () => {
    const state = await stateOf(ada);
    expect((await bell(ada, q(state, 0))).status).toBe(400);
    expect((await bell(ada, q(state, 26))).status).toBe(400);
  });
});

describe("flag ON", () => {
  beforeAll(async () => {
    setFlag(true);
    await listenUp(ada);
  });

  it("advertises itself, and a read without ?wait= is today's answer", async () => {
    const state = await stateOf(ada);
    const { headers, body } = await bell(ada, `?ifChanged=${encodeURIComponent(state)}`);
    expect(headers["x-theta-long-poll"]).toBe("25");
    expect(body.meta).toMatchObject({ unchanged: true, pollAfterMs: 5000 });
  });

  it("a changed document is answered at once, without waiting", async () => {
    const state = await stateOf(ada);
    await seedNotification(ada.id, bo.id);
    const started = Date.now();
    const { body } = await bell(ada, q(state, 20));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(body.data).not.toBeNull();
    expect(body.meta.pollAfterMs).toBe(5000);
  });

  it("wakes promptly when a notification for that member is written on another connection", async () => {
    const state = await stateOf(ada);
    const started = Date.now();
    const pending = bell(ada, q(state, 20));
    await vi.waitFor(() => expect(waitingNotificationLongPolls()).toBe(1));
    const id = await seedNotification(ada.id, bo.id);

    const { status, body } = await pending;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(status).toBe(200);
    expect(body.data.map((n: { id: number }) => n.id)).toContain(id);
    expect(body.meta.state).not.toBe(state);
    // "Ask again now"; the floor is 0 in the suite.
    expect(body.meta.pollAfterMs).toBe(1);
    expect(waitingNotificationLongPolls()).toBe(0);
  });

  it("does NOT wake for another member's notification, and times out unchanged", async () => {
    const state = await stateOf(ada);
    const started = Date.now();
    const pending = bell(ada, q(state, 2));
    await vi.waitFor(() => expect(waitingNotificationLongPolls()).toBe(1));
    await seedNotification(bo.id, ada.id);

    const { body } = await pending;
    // 2 s minus at most 10 % jitter.
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_750);
    expect(body.data).toBeNull();
    expect(body.meta).toMatchObject({ unchanged: true, state, pollAfterMs: 1 });
  });

  it("leaves the parked wait out of the adaptive floor's poll times", async () => {
    const recorded: number[] = [];
    const record = vi
      .spyOn(pollResponseTimes, "record")
      .mockImplementation((ms) => void recorded.push(ms));
    armLoadSignals();
    try {
      const state = await stateOf(ada);
      recorded.length = 0;
      const { body } = await bell(ada, q(state, 1));
      expect(body.meta).toMatchObject({ unchanged: true, pollAfterMs: 1 });
      expect(recorded).toHaveLength(1);
      // Held about a second; the poll's own work is a fraction of that.
      expect(recorded[0]).toBeLessThan(500);
    } finally {
      disarmLoadSignals();
      record.mockRestore();
    }
  });

  it("raises the 'ask again now' to the operator's floor", async () => {
    process.env.THETA_POLL_AFTER_FLOOR_MS = "2000";
    resetConfig();
    try {
      const state = await stateOf(ada);
      const { body } = await bell(ada, q(state, 1));
      expect(body.meta).toMatchObject({ unchanged: true, pollAfterMs: 2000 });
    } finally {
      delete process.env.THETA_POLL_AFTER_FLOOR_MS;
      resetConfig();
    }
  });

  describe("over a real socket", () => {
    let live: FastifyInstance;
    let base: string;

    beforeAll(async () => {
      live = await buildServer();
      await live.listen({ port: 0, host: "127.0.0.1" });
      const address = live.server.address();
      if (!address || typeof address === "string") throw new Error("no port");
      base = `http://127.0.0.1:${address.port}/api/v1/notifications`;
    });

    afterAll(async () => {
      await live.close();
    });

    it("frees the waiter as soon as the client hangs up", async () => {
      const state = await stateOf(ada);
      const abort = new AbortController();
      const request = fetch(`${base}${q(state, 20)}`, {
        headers: { cookie: cookies[ada.id] ?? "" },
        signal: abort.signal,
      }).catch((err: unknown) => err);
      await vi.waitFor(() => expect(waitingNotificationLongPolls()).toBe(1));
      const aborted = Date.now();
      abort.abort();
      await request;
      await vi.waitFor(() => expect(waitingNotificationLongPolls()).toBe(0), { timeout: 2_000 });
      expect(Date.now() - aborted).toBeLessThan(2_000);
    });

    // LAST: closing a server closes the process's hub.
    it("answers every waiter 'unchanged' at once on close, so the pod drains", async () => {
      const state = await stateOf(ada);
      const request = fetch(`${base}${q(state, 20)}`, {
        headers: { cookie: cookies[ada.id] ?? "" },
      });
      await vi.waitFor(() => expect(waitingNotificationLongPolls()).toBe(1));

      // Not the 20 s wait, and not Fastify's 72 s keep-alive either: the
      // answer carries `Connection: close`, so the socket goes with it.
      const closing = Date.now();
      await live.close();
      expect(Date.now() - closing).toBeLessThan(3_000);

      const res = await request;
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      expect(body.data).toBeNull();
      expect(body.meta).toMatchObject({ unchanged: true, state, pollAfterMs: 5000 });
      expect(waitingNotificationLongPolls()).toBe(0);
    });
  });
});
