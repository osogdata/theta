/**
 * TWO OF THE ADAPTIVE POLL FLOOR'S SIGNALS, recorded where they happen and
 * read by its sampler (src/http/adaptive-poll-floor.ts) every two seconds.
 *
 * WHY THEY EXIST: the floor stepped on the event loop alone, and twice
 * (2026-12-12/13) the read replicas ran out of CPU while every pod's loop
 * stayed calm. A pod waiting on a slow database is idle, not busy: its loop
 * has room, so the floor stayed at 1 s while each poll took seconds. What the
 * pod does see is its own answers getting slow and its requests queueing for
 * one of the few connections in its pool, so those are the two measured here.
 *
 * Both are per pod and local: no Prometheus, no query. Recording is a couple
 * of array writes, and nothing is recorded until the floor's sampler arms it
 * (`armLoadSignals`), so with THETA_POLL_FLOOR_ADAPTIVE off nothing changes.
 * The clock is `performance.now()`: monotonic, so a wall-clock step cannot
 * empty or freeze a window.
 */
let armed = false;

/** Called by `startAdaptivePollFloor`, in the web process only. */
export function armLoadSignals(): void {
  armed = true;
}

/** Tests. */
export function disarmLoadSignals(): void {
  armed = false;
}

/**
 * THE p95 OF THE LAST `windowMs` OF DURATIONS, from a fixed ring.
 *
 * A ring of raw samples, sorted at read time, rather than histogram buckets:
 * exact at every threshold whatever the thresholds are, and the cost is one
 * sort of at most `capacity` numbers every two seconds. Under more traffic
 * than the ring holds, the oldest samples drop out early and the window is
 * shorter than `windowMs`: still thousands of recent requests.
 *
 * Fewer than `minSamples` in the window reads as 0, not as a p95: on a pod
 * with three requests in thirty seconds one slow one is the p95, and a floor
 * raised for that would be noise. The other signals still apply.
 */
export class RecentDurations {
  private readonly ms: Float64Array;
  private readonly at: Float64Array;
  private readonly scratch: Float64Array;
  private next = 0;
  private size = 0;

  // Plain fields, not parameter properties: Node runs this file with its
  // types stripped, and strip-only mode refuses `constructor(readonly x)`.
  readonly windowMs: number;
  readonly minSamples: number;

  constructor(windowMs = 30_000, minSamples = 20, capacity = 4_096) {
    this.windowMs = windowMs;
    this.minSamples = minSamples;
    this.ms = new Float64Array(capacity);
    this.at = new Float64Array(capacity);
    this.scratch = new Float64Array(capacity);
  }

  record(durationMs: number, nowMs: number): void {
    this.ms[this.next] = durationMs;
    this.at[this.next] = nowMs;
    this.next = (this.next + 1) % this.ms.length;
    this.size = Math.min(this.size + 1, this.ms.length);
  }

  p95(nowMs: number): number {
    let n = 0;
    for (let i = 0; i < this.size; i++) {
      if (nowMs - this.at[i]! <= this.windowMs) this.scratch[n++] = this.ms[i]!;
    }
    if (n < this.minSamples) return 0;
    const recent = this.scratch.subarray(0, n).sort();
    return recent[Math.ceil(n * 0.95) - 1]!;
  }
}

/**
 * THE WAIT FOR A DATABASE CONNECTION: from asking postgres.js for a
 * transaction to the transaction's body starting.
 *
 * WHY THIS AND NOT THE DRIVER'S QUEUE: postgres.js has no public hook or count
 * for queries waiting on a connection. But every request reaches the database
 * through one transaction (`withViewer`, src/db/rls.ts), and its body starts
 * only once a connection was free and BEGIN came back. So the gap is the
 * queue plus one BEGIN round trip: about a millisecond while the pool has a
 * free connection, and seconds when every connection is held by a statement
 * the database is slow to answer, which is exactly the replica saturation the
 * event loop could not see. Measured in our code, it cannot break with a
 * driver upgrade.
 *
 * THE OLDEST WAITER COUNTS TOO: a finished wait is recorded only once it is
 * over, so in a pool that has stopped moving the completed waits say nothing
 * until the queue clears. The age of the oldest transaction still waiting
 * says it at once. The signal is the larger of the two.
 */
export class ConnectionWaits {
  readonly done: RecentDurations;
  // Insertion order is age order: the first entry is the oldest waiter.
  private readonly waiting = new Map<number, number>();
  private seq = 0;

  constructor(done = new RecentDurations()) {
    this.done = done;
  }

  /** A transaction was asked for; the token ends the wait. */
  start(nowMs: number): number {
    const token = ++this.seq;
    this.waiting.set(token, nowMs);
    return token;
  }

  /** Its body started, or it failed before it could. Ending twice is a no-op. */
  end(token: number, nowMs: number): void {
    const startedAt = this.waiting.get(token);
    if (startedAt === undefined) return;
    this.waiting.delete(token);
    this.done.record(nowMs - startedAt, nowMs);
  }

  waitMs(nowMs: number): number {
    let oldest = 0;
    for (const startedAt of this.waiting.values()) {
      oldest = nowMs - startedAt;
      break;
    }
    return Math.max(this.done.p95(nowMs), oldest);
  }
}

/**
 * How long this pod took to answer a POLL: a response that advertises
 * `meta.pollAfterMs`, recorded in `defineRoute`.
 *
 * POLLS ONLY, so the floor does not move what it measures: raising the floor
 * cuts the number of polls, not what one costs. Over every request, the cheap
 * `ifChanged` polls would make up less of the mix as the floor rose, the p95
 * would climb on the rest, and the floor would hold itself up. Polls are also
 * the reads that were slow in both incidents, and the load the floor is there
 * to shed.
 */
export const pollResponseTimes = new RecentDurations();

/** The wait for a connection in either of this pod's pools (src/db/client.ts). */
export const connectionWaits = new ConnectionWaits();

export function recordPollResponse(durationMs: number): void {
  if (armed) pollResponseTimes.record(durationMs, performance.now());
}

/**
 * Wrap a transaction opener (`db.transaction`'s shape) so the wait for its
 * connection is recorded. Unarmed, it is the opener unchanged.
 */
export function timeConnectionWait<Tx, T>(
  open: (body: (tx: Tx) => Promise<T>) => Promise<T>,
): (body: (tx: Tx) => Promise<T>) => Promise<T> {
  if (!armed) return open;
  return async (body) => {
    const token = connectionWaits.start(performance.now());
    try {
      return await open((tx) => {
        connectionWaits.end(token, performance.now());
        return body(tx);
      });
    } finally {
      connectionWaits.end(token, performance.now());
    }
  };
}
