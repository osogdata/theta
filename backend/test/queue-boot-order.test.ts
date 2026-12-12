import { afterEach, describe, expect, it, vi } from "vitest";
import { startJobPool } from "../src/modules/notifications/jobPool.ts";
import {
  jobQueue,
  setJobQueue,
  UnconfiguredQueue,
} from "../src/modules/notifications/queue.ts";
import {
  PgBossQueue,
  startNotificationJobs,
  stopNotificationJobs,
} from "../src/modules/notifications/worker.ts";

vi.mock("../src/sentry.ts", () => ({
  reportError: vi.fn(),
}));

// The real pool, unless a test says otherwise: the boot starts the pools
// after every `work()` call, so this is a step the boot takes after arming
// the job queue, and the latest a job can start running.
vi.mock("../src/modules/notifications/jobPool.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/modules/notifications/jobPool.ts")>();
  return { ...real, startJobPool: vi.fn(real.startJobPool) };
});
const pool = vi.mocked(startJobPool);

/**
 * WHEN THE JOB QUEUE IS ARMED (`startNotificationJobs`, worker.ts).
 *
 * Before any job can run: a job that runs during the rest of the boot and
 * queues a follow-up must reach pg-boss, not `UnconfiguredQueue`, which drops
 * it (the mail flush's come-back, 2026-12-09). And never left armed on an
 * instance a failed boot is about to give up: the queue that was there
 * before is put back.
 */

afterEach(async () => {
  pool.mockClear();
  await stopNotificationJobs();
  setJobQueue(new UnconfiguredQueue());
}, 60_000);

describe("the job queue at boot", () => {
  it("is pg-boss's by the time the pools start", async () => {
    const seen: boolean[] = [];
    const real = pool.getMockImplementation()!;
    pool.mockImplementation((...args) => {
      seen.push(jobQueue() instanceof PgBossQueue);
      return real(...args);
    });

    await startNotificationJobs({ work: true, schedule: false });
    pool.mockImplementation(real);

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
  }, 60_000);

  it("is put back as it was when the boot throws after arming it", async () => {
    const before = new UnconfiguredQueue();
    setJobQueue(before);
    // A step after the arming that fails, as on a database switching over
    // mid-boot.
    pool.mockImplementationOnce(() => {
      throw new Error("connection terminated");
    });

    await expect(startNotificationJobs({ work: true, schedule: false })).rejects.toThrow(
      "connection terminated",
    );

    expect(jobQueue()).toBe(before);
  }, 60_000);
});
