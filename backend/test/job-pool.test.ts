import PgBoss from "pg-boss";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type JobPool, startJobPool } from "../src/modules/notifications/jobPool.ts";
import { URGENT_MAIL_PRIORITY } from "../src/modules/mail/outbox.ts";
import { QUEUES } from "../src/modules/notifications/queue.ts";
import {
  DEDICATED_QUEUES,
  PgBossQueue,
  POOLS,
  pgBossOptions,
  QUEUE_OPTIONS,
} from "../src/modules/notifications/worker.ts";
import { admin } from "./factories.ts";

/**
 * THE QUEUE POOL — OSO-945 (push) and OSO-948 (mail), against the pg-boss
 * this repo pins.
 *
 * It runs pushes and mail side by side, a recipient's one at a time, and settles each job by
 * itself: a job that was done is never re-run because another one failed, hung
 * or was still running, and a job that failed is never marked done.
 *
 * Its own pgboss schema, like worker-horizontal-scaling.test.ts.
 */

const schema = "pgboss_pool_probe";
const queue = QUEUES.push;
const PUSH_POOL = POOLS[QUEUES.push]!;
let boss: PgBoss;
let pool: JobPool | null = null;

const state = async (id: string) => (await boss.getJobById(queue, id))?.state ?? "missing";

async function until(ids: string[], want: string[], timeoutMs = 20_000): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const states = await Promise.all(ids.map(state));
    if (states.every((s) => want.includes(s)) || Date.now() > deadline) return states;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function send(n: number, data: (i: number) => object, options: PgBoss.SendOptions = {}) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await boss.send(queue, data(i), options)) as string);
  return ids;
}

beforeAll(async () => {
  await admin.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  // No supervisor: the pool's own timeout is what the tests below pin, and
  // pg-boss expiring a job first would pass them for the wrong reason.
  boss = new PgBoss({ ...pgBossOptions({ work: false }), schema, supervise: false });
  boss.on("error", () => {
    // A stopping instance can log a closed-pool error; not a failure.
  });
  await boss.start();
  await boss.createQueue(queue);
  await boss.createQueue(QUEUES.mail);
  await boss.createQueue(QUEUES.emailFlush, QUEUE_OPTIONS[QUEUES.emailFlush]);
  await boss.createQueue(QUEUES.transcode);
  await boss.createQueue(QUEUES.bunnyMigration, QUEUE_OPTIONS[QUEUES.bunnyMigration]);
}, 60_000);

afterEach(async () => {
  await pool?.stop(5_000);
  pool = null;
  await admin.unsafe(`DELETE FROM ${schema}.job`);
});

describe("the Bunny migration pool (OSO-1450 stage 4)", () => {
  it("takes a job only while the members' transcode queue is empty", async () => {
    const member = (await boss.send(QUEUES.transcode, { uploadId: 1 })) as string;
    const migration = (await boss.send(QUEUES.bunnyMigration, { uploadId: 2, guid: "g" })) as string;
    let ran = 0;

    pool = startJobPool(boss, QUEUES.bunnyMigration, async () => {
      ran += 1;
    }, { ...POOLS[QUEUES.bunnyMigration]!, idleMs: 100 });

    // A member's video waiting: several polls go by and nothing is fetched.
    await new Promise((r) => setTimeout(r, 600));
    expect(ran).toBe(0);
    expect((await boss.getJobById(QUEUES.bunnyMigration, migration))?.state).toBe("created");

    // Being worked still counts: the member's job is first until it is done.
    const [fetched] = await boss.fetch(QUEUES.transcode);
    expect(fetched?.id).toBe(member);
    await new Promise((r) => setTimeout(r, 400));
    expect(ran).toBe(0);

    await boss.complete(QUEUES.transcode, member);
    const deadline = Date.now() + 5_000;
    while (ran === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(ran).toBe(1);
  }, 30_000);

  it("keeps one pending job per row, so a re-run of enqueue repeats no work", async () => {
    const send = () =>
      new PgBossQueue(boss).send(
        QUEUES.bunnyMigration,
        { uploadId: 7, guid: "g" },
        { singletonKey: "7" },
      );
    const count = async () =>
      (await admin.unsafe(
        `SELECT count(*)::int AS n FROM ${schema}.job WHERE name = '${QUEUES.bunnyMigration}' AND state <= 'active'`,
      ))[0]!.n as number;

    expect(await send()).toBe(true);
    // Round 2, N-a: the dropped duplicate says so, so `enqueue` does not count it.
    expect(await send()).toBe(false);
    expect(await count()).toBe(1);

    // Still one while it runs…
    const [job] = await boss.fetch(QUEUES.bunnyMigration);
    await send();
    expect(await count()).toBe(1);

    // …and a new one may be sent once it is done (a stuck row, retried by hand).
    await boss.complete(QUEUES.bunnyMigration, job!.id);
    await send();
    expect(await count()).toBe(1);
    await new PgBossQueue(boss).send(QUEUES.bunnyMigration, { uploadId: 8, guid: "h" }, { singletonKey: "8" });
    expect(await count()).toBe(2);
  });

  it("is worked one job at a time, and never by the members' worker", () => {
    expect(POOLS[QUEUES.bunnyMigration]).toMatchObject({ concurrency: 1, yieldsTo: QUEUES.transcode });
    expect(DEDICATED_QUEUES.has(QUEUES.bunnyMigration)).toBe(true);
  });
});

afterAll(async () => {
  await boss.stop({ graceful: false });
  await admin.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
}, 60_000);

describe("sendMany", () => {
  // The push fan-out's one statement (service.ts `enqueuePush`): every job
  // lands, runnable at once, with the retry policy `send` gives one job.
  it("inserts every job in one call, ready now, with send's retries", async () => {
    await new PgBossQueue(boss).sendMany(queue, [{ i: 0 }, { i: 1 }, { i: 2 }]);

    const jobs = await boss.fetch<{ i: number }>(queue, { batchSize: 10 });
    expect(jobs.map((j) => j.data.i).sort()).toEqual([0, 1, 2]);
    const one = await boss.getJobById(queue, jobs[0]!.id);
    expect(one?.retryLimit).toBe(3);
  });
});

/**
 * ONE WAITING FLUSH PER MEMBER (service.ts `scheduleEmailFlush`). Against the
 * real pg-boss, because the guarantee is its `short` policy's unique index,
 * keyed by `PgBossQueue` from the job's data.
 */
describe("the email-flush queue", () => {
  const flush = QUEUES.emailFlush;
  const waiting = async () =>
    (
      await admin.unsafe<{ key: string }[]>(
        `SELECT singleton_key AS key FROM ${schema}.job WHERE name = $1 AND state = 'created' ORDER BY 1`,
        [flush],
      )
    ).map((r) => r.key);

  it("keeps one waiting job per member, whichever way it is sent", async () => {
    const q = new PgBossQueue(boss);
    expect(await q.send(flush, { userId: 7 }, { startAfterSeconds: 3600 })).toBe(true);
    expect(await q.send(flush, { userId: 7 }, { startAfterSeconds: 3600 })).toBe(false);
    // A fan-out: member 7 already waits, member 8 twice in one statement.
    await q.sendMany(flush, [{ userId: 7 }, { userId: 8 }, { userId: 8 }], { startAfterSeconds: 3600 });
    expect(await waiting()).toEqual(["7", "8"]);
  });

  it("queues the next one while a member's flush is running", async () => {
    const q = new PgBossQueue(boss);
    await q.send(flush, { userId: 7 });
    const [running] = await boss.fetch(flush);
    expect(running).toBeDefined();
    expect(await waiting()).toEqual([]);
    // The come-back from inside the run, or a notification after its take.
    expect(await q.send(flush, { userId: 7 }, { startAfterSeconds: 65 })).toBe(true);
    expect(await waiting()).toEqual(["7"]);
  });

  it("moves a later waiting job up for a come-back, and never back", async () => {
    const q = new PgBossQueue(boss, { schema });
    const startsIn = async () =>
      Number(
        (
          await admin.unsafe<{ s: number }[]>(
            `SELECT extract(epoch FROM start_after - now())::int AS s FROM ${schema}.job WHERE name = $1 AND state = 'created'`,
            [flush],
          )
        )[0]!.s,
      );
    // A notification after the run's take: an hour out.
    await q.send(flush, { userId: 7 }, { startAfterSeconds: 3600 });
    // The run's one-minute retry is dropped, but pulls that job up.
    expect(await q.send(flush, { userId: 7 }, { startAfterSeconds: 65, pullEarlier: true })).toBe(true);
    expect(await waiting()).toEqual(["7"]);
    expect(await startsIn()).toBeLessThanOrEqual(65);
    // A later come-back does not push it back out.
    await q.send(flush, { userId: 7 }, { startAfterSeconds: 900, pullEarlier: true });
    expect(await startsIn()).toBeLessThanOrEqual(65);
    // Without the option, a dropped send leaves it alone.
    expect(await q.send(flush, { userId: 7 }, { startAfterSeconds: 0 })).toBe(false);
    expect(await startsIn()).toBeGreaterThan(30);
  });

  it("moves waiting jobs up from a sweep's one statement, and queues the rest", async () => {
    const q = new PgBossQueue(boss, { schema });
    await q.send(flush, { userId: 7 }, { startAfterSeconds: 3600 });
    await q.sendMany(flush, [{ userId: 7 }, { userId: 8 }], { pullEarlier: true });
    const rows = await admin.unsafe<{ key: string; s: number }[]>(
      `SELECT singleton_key AS key, extract(epoch FROM start_after - now())::int AS s
         FROM ${schema}.job WHERE name = $1 AND state = 'created' ORDER BY 1`,
      [flush],
    );
    expect(rows.map((r) => r.key)).toEqual(["7", "8"]);
    for (const r of rows) expect(Number(r.s)).toBeLessThanOrEqual(1);
  });
});

describe("the push pool", () => {
  it("runs pushes side by side", async () => {
    const ids = await send(40, (i) => ({ i }));
    let running = 0;
    let most = 0;

    const started = Date.now();
    pool = startJobPool(boss, queue, async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 300));
      running -= 1;
    }, PUSH_POOL);

    expect(await until(ids, ["completed"])).toEqual(ids.map(() => "completed"));
    // One at a time, forty 300 ms sends are twelve seconds.
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(most).toBe(PUSH_POOL.concurrency);
  }, 30_000);

  it("fails only the job that threw, and runs the rest once each", async () => {
    const ids = await send(10, (i) => ({ i, boom: i === 4 }), { retryLimit: 0 });
    const ran: number[] = [];

    pool = startJobPool(boss, queue, async (data) => {
      if (data.boom) throw new Error("this device is gone");
      ran.push(data.i as number);
    }, PUSH_POOL);

    const states = await until(ids, ["completed", "failed"]);
    expect(states[4]).toBe("failed");
    expect(states.filter((s) => s === "completed")).toHaveLength(9);
    expect(ran).toHaveLength(9);
  }, 30_000);

  it("completes each job when it is done, past one that hangs", async () => {
    // A shutdown or crash re-runs whatever is still `active`; a push that was
    // already sent must not be among it, and a hung one must not hold it up.
    const [hung] = await send(1, () => ({ hang: true }));
    const quick = await send(30, (i) => ({ i }));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));

    pool = startJobPool(boss, queue, async (data) => {
      if (data.hang) await held;
    }, PUSH_POOL);

    try {
      expect(await until(quick, ["completed"], 10_000)).toEqual(quick.map(() => "completed"));
      expect(await state(hung!)).toBe("active");
    } finally {
      release();
    }
    expect(await until([hung!], ["completed"])).toEqual(["completed"]);
  }, 30_000);

  it("never marks a failed job done when its fail() does not reach the database", async () => {
    const [id] = await send(1, () => ({}), { retryLimit: 0 });
    const lostFail: Pick<PgBoss, "fetch" | "complete" | "fail" | "getQueueStats"> = {
      fetch: boss.fetch.bind(boss) as PgBoss["fetch"],
      getQueueStats: boss.getQueueStats.bind(boss),
      complete: boss.complete.bind(boss) as PgBoss["complete"],
      fail: (async () => {
        throw new Error("connection reset");
      }) as PgBoss["fail"],
    };
    let ran = false;

    pool = startJobPool(lostFail, queue, async () => {
      ran = true;
      throw new Error("send failed");
    }, PUSH_POOL);

    await until([id!], ["completed", "failed"], 1_500);
    expect(ran).toBe(true);
    // Left `active`, so pg-boss's expiry retries it.
    expect(await state(id!)).toBe("active");
  }, 30_000);

  it("fails a job that runs past its time, and frees its slot", async () => {
    const [stuck] = await send(1, () => ({ stuck: true }), { retryLimit: 0 });
    const after = await send(3, (i) => ({ i }));

    pool = startJobPool(boss, queue, async (data) => {
      if (data.stuck) await new Promise(() => {});
    }, { ...PUSH_POOL, concurrency: 1, timeoutMs: 300 });

    expect(await until([stuck!, ...after], ["completed", "failed"])).toEqual([
      "failed",
      "completed",
      "completed",
      "completed",
    ]);
  }, 30_000);

  it("sends mail several at a time, and re-sends none of it when one fails", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      ids.push((await boss.send(QUEUES.mail, { i, boom: i === 2 }, { retryLimit: 0 })) as string);
    }
    const sent: number[] = [];
    let running = 0;
    let most = 0;

    pool = startJobPool(boss, QUEUES.mail, async (data) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 50));
      running -= 1;
      if (data.boom) throw new Error("smtp said no");
      sent.push(data.i as number);
    }, POOLS[QUEUES.mail]!);

    const mailState = async (id: string) => (await boss.getJobById(QUEUES.mail, id))?.state;
    const deadline = Date.now() + 10_000;
    const settled = (s: unknown) => s === "completed" || s === "failed";
    while (Date.now() < deadline && !(await Promise.all(ids.map(mailState))).every(settled)) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(await Promise.all(ids.map(mailState))).toEqual([
      "completed",
      "completed",
      "failed",
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect([...sent].sort((a, b) => a - b)).toEqual([0, 1, 3, 4, 5, 6]);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(POOLS[QUEUES.mail]!.concurrency);
  }, 30_000);

  it("sends a login code queued behind a fan-out before the fan-out", async () => {
    // Through PgBossQueue.send, so the priority option is what reaches pg-boss.
    const q = new PgBossQueue(boss);
    for (let i = 0; i < 10; i++) await q.send(QUEUES.mail, { i, kind: "invite" });
    await q.send(QUEUES.mail, { i: 99, kind: "login_code" }, { priority: URGENT_MAIL_PRIORITY });

    const order: number[] = [];
    pool = startJobPool(boss, QUEUES.mail, async (data) => {
      order.push(data.i as number);
    }, POOLS[QUEUES.mail]!);

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && order.length < 11) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(order).toHaveLength(11);
    // In the first fetch, whatever its size.
    expect(order.indexOf(99)).toBeLessThan(POOLS[QUEUES.mail]!.concurrency);
  }, 30_000);

  it("keeps one recipient's mail in order while others run alongside", async () => {
    // Two login codes to Ada, the second cancelling the first: whichever
    // send is faster, the first must have finished before the second starts.
    // A few ms apart, as below: Ada's two sends sharing a millisecond could run
    // 2 before 1 (createdOn holds milliseconds; the tie-break is a random UUID).
    await boss.send(QUEUES.mail, { to: "ada@example.test", n: 1 }, { retryLimit: 0 });
    await new Promise((r) => setTimeout(r, 5));
    await boss.send(QUEUES.mail, { to: "ADA@example.test ", n: 2 }, { retryLimit: 0 });
    await boss.send(QUEUES.mail, { to: "bo@example.test", n: 3 }, { retryLimit: 0 });

    const events: string[] = [];
    pool = startJobPool(boss, QUEUES.mail, async (data) => {
      events.push(`start ${data.n}`);
      // The first is the slow one: unserialised, 2 would finish before it.
      await new Promise((r) => setTimeout(r, data.n === 1 ? 300 : 20));
      events.push(`end ${data.n}`);
    }, POOLS[QUEUES.mail]!);

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && events.filter((e) => e.startsWith("end")).length < 3) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(events.indexOf("start 2")).toBeGreaterThan(events.indexOf("end 1"));
    // Bo is not held up behind Ada.
    expect(events.indexOf("end 3")).toBeLessThan(events.indexOf("end 1"));
  }, 30_000);

  it("flushes several members' bundles at once, one run per member at a time", async () => {
    // The flush pool's options on a plain queue: the flush queue itself keeps
    // one waiting job per member, so three for one member is a retry and a
    // come-back racing, the case `serializeBy` is for.
    // A few ms apart: the pool orders a member's jobs by `createdOn`, which a
    // JS Date holds to the millisecond, and breaks a tie on the job's random
    // UUID. Sent back to back on a fast runner, two could share a millisecond
    // and run 2 before 1 (still one at a time, but not the order checked below).
    for (const n of [1, 2, 3]) {
      await boss.send(queue, { userId: 7, n }, { retryLimit: 0 });
      await new Promise((r) => setTimeout(r, 5));
    }
    await boss.send(queue, { userId: 8, n: 4 }, { retryLimit: 0 });
    await boss.send(queue, { userId: 9, n: 5 }, { retryLimit: 0 });

    const events: string[] = [];
    let running = 0;
    let most = 0;
    pool = startJobPool(boss, queue, async (data) => {
      running += 1;
      most = Math.max(most, running);
      events.push(`start ${data.n}`);
      await new Promise((r) => setTimeout(r, 100));
      events.push(`end ${data.n}`);
      running -= 1;
    }, POOLS[QUEUES.emailFlush]!);

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && events.filter((e) => e.startsWith("end")).length < 5) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(events.filter((e) => e.startsWith("end"))).toHaveLength(5);
    expect(events.indexOf("start 2")).toBeGreaterThan(events.indexOf("end 1"));
    expect(events.indexOf("start 3")).toBeGreaterThan(events.indexOf("end 2"));
    // The other members are not held up behind member 7's three.
    expect(events.indexOf("end 4")).toBeLessThan(events.indexOf("end 2"));
    expect(events.indexOf("end 5")).toBeLessThan(events.indexOf("end 2"));
    expect(most).toBeGreaterThan(1);
  }, 30_000);

  it("waits for the jobs in flight when it is stopped", async () => {
    const [id] = await send(1, () => ({}));
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));

    const stopping = startJobPool(boss, queue, async () => {
      started();
      await new Promise((r) => setTimeout(r, 500));
    }, PUSH_POOL);
    await running;
    await stopping.stop(5_000);

    expect(await state(id!)).toBe("completed");
  }, 30_000);
});
