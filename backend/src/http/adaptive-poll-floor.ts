import { performance, type EventLoopUtilization } from "node:perf_hooks";
import { Gauge } from "@prometheus-io/client";
import { config } from "../config.ts";
import { armLoadSignals, connectionWaits, pollResponseTimes } from "../lib/load-signals.ts";
import { registry } from "../lib/metrics.ts";

/**
 * THE ADAPTIVE POLL FLOOR (THETA_POLL_FLOOR_ADAPTIVE=1).
 *
 * Every pollable read advertises `meta.pollAfterMs`, and the clients wait
 * exactly that long; the floor (`finishEnvelope`) raises it. A fixed floor is
 * a trade made in advance: 3 s all day costs freshness when the site is quiet
 * and is still too little when a crowd arrives. This one follows the load of
 * the pod that answers: 1 s while the pod has room, slower in steps as its
 * event loop fills or the database behind it falls behind.
 *
 * WHY THREE SIGNALS: a pod runs out of room in more than one way, and the
 * floor follows whichever is worst.
 *
 *   event loop  `eventLoopUtilization()`, the share of time the pod's one
 *               loop is busy. Since prepared statements (theta#71) the
 *               backend often saturates first (launch load test 2026-12-02:
 *               ~7 cores across 10 pods at 2,000 users, the database with
 *               room). Smoothed, fast up and slow down.
 *   response    the p95 of this pod's own poll answers over the last 30 s
 *               (src/lib/load-signals.ts). Twice (2026-12-12/13) the read
 *               replicas ran out of CPU while every pod's loop stayed calm:
 *               a pod waiting on the database is idle, so the loop alone kept
 *               the floor at 1 s while each poll took seconds.
 *   db wait     how long a transaction waits for one of the pool's few
 *               connections (src/lib/load-signals.ts): the same database
 *               trouble, seen sooner, and before any request has finished.
 *
 * All three are local and cheap: no coordination between pods, no query, and
 * they move within seconds. Each pod decides for the clients it answers; a
 * client's next poll may land on another pod and get that pod's answer.
 *
 * THE THRESHOLDS (`SIGNALS`). Each signal has four, one per step up, and the
 * level is the highest any signal asks for.
 *   - Response: a poll's p95 at 1 s means a client on a 1 s cadence is never
 *     not waiting on an answer, so the floor goes to 2 s; from there it keeps
 *     the floor at about twice the p95 or more (2 s → 3 s, 3 s → 5 s,
 *     5 s → 10 s). A healthy poll answers in tens of milliseconds, so none
 *     of these trips on an ordinary slow request.
 *   - DB wait: a healthy pool hands out a connection in about a millisecond
 *     (one BEGIN). A p95 of 250 ms means every connection has been held for
 *     a quarter of a second at a time, again and again: the database is not
 *     keeping up. Each step doubles it (500 ms, 1 s, 2 s). Lower than the
 *     response steps because a wait is pure loss and is felt on top of the
 *     query that follows it.
 *   - Event loop: as before (0.5, 0.65, 0.75, 0.85).
 *
 * WHY STEPS, HYSTERESIS AND A SLOW WAY DOWN: the floor changes the load it is
 * measured from. Raised on a busy pod, the clients poll less, the load falls,
 * and a floor that followed it straight back down would oscillate. So it moves
 * one step at a time, up as soon as any signal crosses its threshold for the
 * next step, down only once EVERY signal has stayed well below its threshold
 * for the step under it (`downAt`) for `DOWN_DWELL_MS`.
 *
 * Which signal set the current step is exported as `theta_poll_floor_driver`,
 * so a raised floor on a dashboard says why it is raised.
 *
 * JITTER (±10 %) on every advertised cadence while this is on, so a thousand
 * clients that started together do not keep polling in the same second.
 *
 * Off: the fixed THETA_POLL_AFTER_FLOOR_MS alone, exactly as before, and
 * nothing is recorded. On: that fixed value still holds as the lower bound.
 */

/** The floor at each step. */
export const STEPS: readonly { floorMs: number }[] = [
  { floorMs: 1_000 },
  { floorMs: 2_000 },
  { floorMs: 3_000 },
  { floorMs: 5_000 },
  { floorMs: 10_000 },
];

export type Signal = "event_loop" | "response" | "db_wait";

/** One reading of the three signals. */
export interface Sample {
  /** Event-loop utilization over the last sample, 0..1. */
  eventLoop: number;
  /** p95 of this pod's poll answers, ms; 0 = too few to tell. */
  responseMs: number;
  /** Wait for a database connection, ms. */
  dbWaitMs: number;
}

/**
 * Per signal: `upAt[i]` moves the floor from step i to step i + 1, and the
 * floor leaves step i + 1 for step i only once the signal is under
 * `downAt[i]` (and every other signal under its own).
 */
export const SIGNALS: Readonly<Record<Signal, { upAt: readonly number[]; downAt: readonly number[] }>> = {
  // The hysteresis the event loop always had: 0.1 under the step.
  event_loop: { upAt: [0.5, 0.65, 0.75, 0.85], downAt: [0.4, 0.55, 0.65, 0.75] },
  // Half the threshold: the floor sheds most of the polls, so the p95 falls
  // well below where it stepped up, and only a clear drop should count.
  response: { upAt: [1_000, 2_000, 3_000, 5_000], downAt: [500, 1_000, 1_500, 2_500] },
  db_wait: { upAt: [250, 500, 1_000, 2_000], downAt: [100, 250, 500, 1_000] },
};
const ORDER: readonly Signal[] = ["event_loop", "response", "db_wait"];

/** How long every signal must stay low before a step down. */
export const DOWN_DWELL_MS = 30_000;
/** Event-loop smoothing: fast up, slow down. The other two are windowed. */
const ALPHA_UP = 0.5;
const ALPHA_DOWN = 0.15;
/** How often the sampler reads the signals. */
export const SAMPLE_MS = 2_000;

export class AdaptivePollFloor {
  level = 0;
  /** Smoothed event-loop utilization. */
  smoothed = 0;
  /** The last sample, smoothed loop in place of the raw one. */
  readonly last: Record<Signal, number> = { event_loop: 0, response: 0, db_wait: 0 };
  /** The signal that set the current step; null at step 0. */
  driver: Signal | null = null;
  private lowSince: number | null = null;

  observe(sample: Sample, nowMs: number): void {
    const u = Math.min(1, Math.max(0, sample.eventLoop));
    const alpha = u > this.smoothed ? ALPHA_UP : ALPHA_DOWN;
    this.smoothed += alpha * (u - this.smoothed);
    this.last.event_loop = this.smoothed;
    this.last.response = sample.responseMs;
    this.last.db_wait = sample.dbWaitMs;

    if (this.level < STEPS.length - 1) {
      const up = ORDER.find((s) => this.last[s] > SIGNALS[s].upAt[this.level]!);
      if (up) {
        this.level += 1;
        this.driver = up;
        this.lowSince = null;
        return;
      }
    }
    if (this.level > 0 && ORDER.every((s) => this.last[s] < SIGNALS[s].downAt[this.level - 1]!)) {
      this.lowSince ??= nowMs;
      if (nowMs - this.lowSince >= DOWN_DWELL_MS) {
        this.level -= 1;
        // The signal that raised it stays named until it is back at 1 s.
        if (this.level === 0) this.driver = null;
        // The next step down waits a full dwell of its own.
        this.lowSince = nowMs;
      }
      return;
    }
    this.lowSince = null;
  }

  floorMs(): number {
    return STEPS[this.level]!.floorMs;
  }
}

const controller = new AdaptivePollFloor();
let timer: NodeJS.Timeout | null = null;

export function adaptiveFloorEnabled(): boolean {
  return config().THETA_POLL_FLOOR_ADAPTIVE;
}

/**
 * The floor `defineRoute` hands `finishEnvelope`: the fixed one, raised to
 * this pod's adaptive step when that is on.
 */
export function pollFloorMs(): number {
  const fixed = config().THETA_POLL_AFTER_FLOOR_MS;
  return adaptiveFloorEnabled() ? Math.max(fixed, controller.floorMs()) : fixed;
}

/** ±10 % on an advertised cadence while the adaptive floor is on; else unchanged. */
export function jitterPollAfterMs(ms: number, random: () => number = Math.random): number {
  if (!adaptiveFloorEnabled()) return ms;
  return Math.max(1, Math.round(ms * (0.9 + 0.2 * random())));
}

/**
 * Starts the sampler in the web process (src/index.ts). A no-op when the
 * adaptive floor is off. The timer is unref'd: it never holds the process.
 */
export function startAdaptivePollFloor(): void {
  if (!adaptiveFloorEnabled() || timer) return;
  armLoadSignals();
  let last: EventLoopUtilization = performance.eventLoopUtilization();
  timer = setInterval(() => {
    const now = performance.eventLoopUtilization();
    const at = performance.now();
    controller.observe(
      {
        eventLoop: performance.eventLoopUtilization(now, last).utilization,
        responseMs: pollResponseTimes.p95(at),
        dbWaitMs: connectionWaits.waitMs(at),
      },
      Date.now(),
    );
    last = now;
  }, SAMPLE_MS);
  timer.unref();
}

/** Tests: the controller the sampler feeds. */
export function pollFloorController(): AdaptivePollFloor {
  return controller;
}

new Gauge({
  name: "theta_poll_floor_ms",
  help: "The poll floor this pod advertises (meta.pollAfterMs lower bound), fixed or adaptive.",
  registers: [registry],
  collect() {
    this.set(pollFloorMs());
  },
});

new Gauge({
  name: "theta_event_loop_utilization",
  help: "Smoothed event-loop utilization (0..1) the adaptive poll floor steps on; 0 while it is off.",
  registers: [registry],
  collect() {
    this.set(adaptiveFloorEnabled() ? controller.smoothed : 0);
  },
});

new Gauge({
  name: "theta_poll_floor_signal",
  help:
    "What the adaptive poll floor last read, per signal: event_loop as smoothed utilization (0..1), " +
    "response (p95 of this pod's poll answers over 30 s) and db_wait (wait for a database connection) in seconds; " +
    "absent while it is off.",
  labelNames: ["signal"] as const,
  registers: [registry],
  collect() {
    this.reset();
    if (!adaptiveFloorEnabled()) return;
    this.set({ signal: "event_loop" }, controller.last.event_loop);
    this.set({ signal: "response" }, controller.last.response / 1000);
    this.set({ signal: "db_wait" }, controller.last.db_wait / 1000);
  },
});

new Gauge({
  name: "theta_poll_floor_driver",
  help:
    "1 for the signal (event_loop, response, db_wait) that raised this pod's adaptive poll floor to its " +
    "current step, 0 for the others; all 0 at the bottom step or while it is off.",
  labelNames: ["signal"] as const,
  registers: [registry],
  collect() {
    const driver = adaptiveFloorEnabled() ? controller.driver : null;
    for (const signal of ["event_loop", "response", "db_wait"] as const) {
      this.set({ signal }, signal === driver ? 1 : 0);
    }
  },
});
