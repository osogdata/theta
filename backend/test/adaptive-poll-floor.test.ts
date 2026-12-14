import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import {
  AdaptivePollFloor,
  DOWN_DWELL_MS,
  jitterPollAfterMs,
  pollFloorController,
  pollFloorMs,
  STEPS,
  type Sample,
} from "../src/http/adaptive-poll-floor.ts";
import {
  armLoadSignals,
  ConnectionWaits,
  connectionWaits,
  disarmLoadSignals,
  RecentDurations,
  timeConnectionWait,
} from "../src/lib/load-signals.ts";
import { registry } from "../src/lib/metrics.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, createGroup, createMembership, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * THE ADAPTIVE POLL FLOOR (THETA_POLL_FLOOR_ADAPTIVE). What it must get right:
 *   1. it steps up as the event loop fills, one step at a time, to 10 s at most;
 *   2. it comes down only once the load has stayed well below the step under
 *      it for a full dwell, one step per dwell, so it cannot oscillate;
 *   3. off, nothing changes (the fixed floor alone, no jitter); on, the fixed
 *      floor still holds as the lower bound;
 *   4. on the wire, a poll advertises the floor with ±10 % jitter;
 *   5. a slow poll answer or a wait for a database connection raises it too,
 *      with the loop calm (the replica saturation of 2026-12-12/13), and it
 *      comes down only once every signal is low;
 *   6. those two are measured right: a windowed p95, and the oldest waiter.
 */

const quiet: Sample = { eventLoop: 0, responseMs: 0, dbWaitMs: 0 };

const feed = (
  c: AdaptivePollFloor,
  load: number | Partial<Sample>,
  fromMs: number,
  samples: number,
  stepMs = 2_000,
) => {
  const sample = { ...quiet, ...(typeof load === "number" ? { eventLoop: load } : load) };
  for (let i = 0; i < samples; i++) c.observe(sample, fromMs + i * stepMs);
  return fromMs + samples * stepMs;
};

describe("the controller", () => {
  it("starts at 1 s and stays there while the loop has room", () => {
    const c = new AdaptivePollFloor();
    feed(c, 0.3, 0, 50);
    expect(c.floorMs()).toBe(1_000);
  });

  it("climbs one step at a time under full load, to 10 s and no further", () => {
    const c = new AdaptivePollFloor();
    const floors: number[] = [];
    for (let i = 0; i < 20; i++) {
      c.observe({ ...quiet, eventLoop: 1 }, i * 2_000);
      floors.push(c.floorMs());
    }
    const steps = STEPS.map((s) => s.floorMs);
    // Never skips a step: each change moves to the next floor up.
    for (let i = 1; i < floors.length; i++) {
      if (floors[i] !== floors[i - 1]) {
        expect(steps.indexOf(floors[i]!)).toBe(steps.indexOf(floors[i - 1]!) + 1);
      }
    }
    expect(floors.at(-1)).toBe(10_000);
    expect(c.level).toBe(STEPS.length - 1);
  });

  it("holds a step while the load sits just under it (hysteresis)", () => {
    const c = new AdaptivePollFloor();
    let t = feed(c, 0.7, 0, 20); // smoothed ~0.7: past 0.5 and 0.65, not 0.75
    expect(c.floorMs()).toBe(3_000);
    // 0.6 is under the 0.65 step but not 0.1 under it: it stays.
    t = feed(c, 0.6, t, 100);
    expect(c.floorMs()).toBe(3_000);
  });

  it("comes down one step per dwell once the load has stayed low", () => {
    const c = new AdaptivePollFloor();
    let t = feed(c, 1, 0, 10);
    expect(c.floorMs()).toBe(10_000);
    // Quiet: the smoothed value falls below every step within seconds, but
    // the floor lets go one step per DOWN_DWELL_MS.
    t = feed(c, 0, t, 5);
    expect(c.floorMs()).toBe(10_000);
    t = feed(c, 0, t, DOWN_DWELL_MS / 2_000 + 1);
    expect(c.floorMs()).toBe(5_000);
    t = feed(c, 0, t, (DOWN_DWELL_MS / 2_000) * 3 + 3);
    expect(c.floorMs()).toBe(1_000);
  });

  it("restarts the dwell when the load comes back before it is over", () => {
    const c = new AdaptivePollFloor();
    let t = feed(c, 0.8, 0, 20); // settles at the 5 s step (past 0.75, under 0.85)
    expect(c.floorMs()).toBe(5_000);
    t = feed(c, 0, t, 10); // quiet: a dwell starts
    t = feed(c, 1, t, 2); // load back above the step under it: the dwell is void
    t = feed(c, 0, t, 10); // not a full dwell since
    expect(c.floorMs()).toBe(5_000);
    t = feed(c, 0, t, DOWN_DWELL_MS / 2_000 + 1);
    expect(c.floorMs()).toBe(3_000);
  });
});

describe("the other two signals", () => {
  it("slow poll answers raise it while the loop is calm, to the step their p95 asks for", () => {
    const c = new AdaptivePollFloor();
    // The 2026-12-12 shape: pods idle, polls taking 4 s.
    feed(c, { eventLoop: 0.1, responseMs: 4_000 }, 0, 20);
    expect(c.floorMs()).toBe(5_000); // past 1, 2 and 3 s, under 5 s
    expect(c.driver).toBe("response");
    feed(c, { eventLoop: 0.1, responseMs: 18_000 }, 40_000, 5);
    expect(c.floorMs()).toBe(10_000);
  });

  it("a wait for a database connection raises it on its own", () => {
    const c = new AdaptivePollFloor();
    feed(c, { dbWaitMs: 600 }, 0, 20);
    expect(c.floorMs()).toBe(3_000);
    expect(c.driver).toBe("db_wait");
  });

  it("follows the worst signal", () => {
    const c = new AdaptivePollFloor();
    feed(c, { eventLoop: 0.3, responseMs: 1_500, dbWaitMs: 300 }, 0, 20);
    expect(c.floorMs()).toBe(2_000);
    feed(c, { eventLoop: 0.3, responseMs: 1_500, dbWaitMs: 1_200 }, 40_000, 20);
    expect(c.floorMs()).toBe(5_000);
    expect(c.driver).toBe("db_wait");
  });

  it("no p95 (too few polls) is no load", () => {
    const c = new AdaptivePollFloor();
    feed(c, { responseMs: 0 }, 0, 50);
    expect(c.floorMs()).toBe(1_000);
    expect(c.driver).toBeNull();
  });

  it("comes down only once every signal is under its own step, and names no driver at 1 s", () => {
    const c = new AdaptivePollFloor();
    let t = feed(c, { responseMs: 2_500 }, 0, 10);
    expect(c.floorMs()).toBe(3_000);
    // The answers are fast again, but connections still wait 200 ms: under
    // db_wait's 250 ms for leaving the 3 s step, over its 100 ms for leaving
    // the 2 s one, so it comes down one step and holds there.
    t = feed(c, { responseMs: 100, dbWaitMs: 200 }, t, (DOWN_DWELL_MS / 2_000) * 4);
    expect(c.floorMs()).toBe(2_000);
    t = feed(c, { responseMs: 100, dbWaitMs: 5 }, t, DOWN_DWELL_MS / 2_000 + 1);
    expect(c.floorMs()).toBe(1_000);
    expect(c.driver).toBeNull();
  });

  it("holds a step while the p95 sits between leaving and entering it (hysteresis)", () => {
    const c = new AdaptivePollFloor();
    let t = feed(c, { responseMs: 1_200 }, 0, 5);
    expect(c.floorMs()).toBe(2_000);
    t = feed(c, { responseMs: 700 }, t, 100); // under 1 s, not under 500 ms
    expect(c.floorMs()).toBe(2_000);
  });
});

describe("measuring them", () => {
  afterEach(() => disarmLoadSignals());

  it("a p95 over the window only, and none from too few samples", () => {
    const d = new RecentDurations(30_000, 20, 1_000);
    for (let i = 1; i <= 19; i++) d.record(i, 0);
    expect(d.p95(0)).toBe(0);
    d.record(20, 0);
    expect(d.p95(0)).toBe(19); // ceil(20 × 0.95) = the 19th of 20
    for (let i = 0; i < 100; i++) d.record(i < 90 ? 10 : 5_000, 20_000);
    expect(d.p95(20_000)).toBe(5_000); // 10 of 120 slow: the top 5 % is slow
    // The first twenty have left the window; 10 of 100 are still slow.
    expect(d.p95(40_000)).toBe(5_000);
    // Past the window entirely.
    expect(d.p95(60_000)).toBe(0);
  });

  it("the ring keeps the newest samples", () => {
    const d = new RecentDurations(30_000, 1, 10);
    for (let i = 0; i < 10; i++) d.record(9_000, 0);
    for (let i = 0; i < 10; i++) d.record(1, 1);
    expect(d.p95(1)).toBe(1);
  });

  it("a connection wait counts the oldest transaction still waiting", () => {
    const w = new ConnectionWaits(new RecentDurations(30_000, 1));
    const stuck = w.start(0);
    expect(w.waitMs(1_500)).toBe(1_500);
    w.end(stuck, 2_000);
    w.end(stuck, 9_000); // twice is once
    expect(w.waitMs(2_000)).toBe(2_000);
  });

  it("timeConnectionWait records the wait until the body starts, and only when armed", async () => {
    const opener = <T>(delayMs: number) => (body: (tx: object) => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        setTimeout(() => body({}).then(resolve, reject), delayMs);
      });
    const passthrough = opener<number>(0);
    expect(timeConnectionWait(passthrough)).toBe(passthrough);

    armLoadSignals();
    const before = connectionWaits.done.p95(performance.now());
    expect(before).toBe(0);
    for (let i = 0; i < 20; i++) {
      await timeConnectionWait(opener<number>(30))(async () => i);
    }
    expect(connectionWaits.done.p95(performance.now())).toBeGreaterThanOrEqual(25);
  });
});

describe("the switch", () => {
  afterEach(() => {
    delete process.env.THETA_POLL_FLOOR_ADAPTIVE;
    delete process.env.THETA_POLL_AFTER_FLOOR_MS;
    resetConfig();
    pollFloorController().level = 0;
  });

  it("off: the fixed floor alone and no jitter", () => {
    process.env.THETA_POLL_AFTER_FLOOR_MS = "3000";
    resetConfig();
    pollFloorController().level = STEPS.length - 1;
    expect(pollFloorMs()).toBe(3_000);
    expect(jitterPollAfterMs(1_000, () => 0)).toBe(1_000);
  });

  it("on: the adaptive step, never under the fixed floor, with ±10 % jitter", () => {
    process.env.THETA_POLL_FLOOR_ADAPTIVE = "1";
    process.env.THETA_POLL_AFTER_FLOOR_MS = "2500";
    resetConfig();
    pollFloorController().level = 0;
    expect(pollFloorMs()).toBe(2_500);
    pollFloorController().level = 3;
    expect(pollFloorMs()).toBe(5_000);
    expect(jitterPollAfterMs(5_000, () => 0)).toBe(4_500);
    expect(jitterPollAfterMs(5_000, () => 0.999999)).toBe(5_500);
  });

  it("exports the floor as theta_poll_floor_ms, and which signal raised it", async () => {
    process.env.THETA_POLL_FLOOR_ADAPTIVE = "1";
    resetConfig();
    pollFloorController().level = 2;
    pollFloorController().driver = "response";
    const text = await registry.metrics();
    pollFloorController().driver = null;
    expect(text).toContain("theta_poll_floor_ms 3000");
    expect(text).toContain('theta_poll_floor_driver{signal="response"} 1');
    expect(text).toContain('theta_poll_floor_driver{signal="db_wait"} 0');
    expect(text).toContain('theta_poll_floor_signal{signal="db_wait"}');
  });
});

describe("on the wire", () => {
  let app: FastifyInstance;
  let cookie = "";
  let groupId = 0;

  beforeAll(async () => {
    process.env.THETA_POLL_FLOOR_ADAPTIVE = "1";
    resetConfig();
    app = await buildServer();
    const me = await createUser();
    const g = await createGroup({ privacyLevel: "public_group" });
    groupId = g.id;
    await createMembership(me.id, g.id, { status: "active" });
    cookie = await signIn(me.id);
  });

  afterAll(async () => {
    delete process.env.THETA_POLL_FLOOR_ADAPTIVE;
    resetConfig();
    pollFloorController().level = 0;
    await app.close();
    await closeFactories();
  });

  it("a group feed poll advertises the pod's floor, jittered", async () => {
    pollFloorController().level = 3; // 5 s
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/posts`,
      headers: { cookie, "x-theta-client": "test/1" },
    });
    expect(res.statusCode).toBe(200);
    const pollAfterMs = (res.json() as { meta: { pollAfterMs: number } }).meta.pollAfterMs;
    expect(pollAfterMs).toBeGreaterThanOrEqual(4_500);
    expect(pollAfterMs).toBeLessThanOrEqual(5_500);
  });
});
