import { describe, expect, it } from "vitest";
import { retryQueueBoot } from "../src/modules/notifications/boot-retry.ts";

/**
 * A web pod that booted while Postgres was away must open its queue once the
 * database is back, not serve without one until it is replaced (THETA-APP-5D,
 * the 2026-12-09 switchover). No database here: `start` stands in for
 * `startNotificationJobs()`.
 */
function harness(failures: number, stopAfter = Infinity) {
  const calls: string[] = [];
  const delays: number[] = [];
  let starts = 0;
  return {
    calls,
    delays,
    opts: {
      start: async () => {
        starts++;
        calls.push(`start${starts}`);
        if (starts <= failures) throw new Error("connect ECONNREFUSED");
      },
      release: async () => {
        calls.push("release");
      },
      stopping: () => starts >= stopAfter,
      log: { info: () => {}, warn: () => {} },
      sleep: async (ms: number) => {
        delays.push(ms);
      },
    },
  };
}

describe("retryQueueBoot", () => {
  it("keeps trying, releasing each half-opened queue, until the queue opens", async () => {
    const h = harness(3);
    await expect(retryQueueBoot(h.opts)).resolves.toBe(true);
    expect(h.calls).toEqual(["start1", "release", "start2", "release", "start3", "release", "start4"]);
  });

  it("backs off, doubling up to the cap", async () => {
    const h = harness(6);
    await retryQueueBoot({ ...h.opts, initialDelayMs: 1_000, maxDelayMs: 5_000 });
    expect(h.delays).toEqual([1_000, 2_000, 4_000, 5_000, 5_000, 5_000, 5_000]);
  });

  it("stops retrying once the process is shutting down", async () => {
    const h = harness(Infinity, 2);
    await expect(retryQueueBoot(h.opts)).resolves.toBe(false);
    // The attempt that saw the shutdown is not followed by a release or another start:
    // shutdown() stops the queue itself.
    expect(h.calls).toEqual(["start1", "release", "start2"]);
  });

  it("a release that fails does not end the retries", async () => {
    const h = harness(1);
    await expect(
      retryQueueBoot({ ...h.opts, release: async () => Promise.reject(new Error("stop failed")) }),
    ).resolves.toBe(true);
  });
});
