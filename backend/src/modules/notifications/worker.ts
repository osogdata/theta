import { afterCommit } from "../../db/after-commit.ts";
import { requestRole, runPgBossSql } from "../../db/pgboss-tx.ts";
import { databaseSsl } from "../../db/tls.ts";
import PgBoss from "pg-boss";
import { config } from "../../config.ts";
import {
  ANONYMOUS,
  dailyStatsRepo,
  notificationsRepo,
  uploadsRepo,
  withData,
  type DataContext,
} from "../../data/index.ts";
import {
  setActiveUsersSource,
  setBunnyLeftSource,
  setProcessingSource,
  setQueueSource,
  setScratchSource,
} from "../../lib/metrics.ts";
import { MIGRATION_EXPIRE_SECONDS } from "../uploads/bunny-migration.ts";
import { scratchBytes } from "../uploads/transcode.ts";
import { reportError } from "../../sentry.ts";
import { HANDLERS, SCHEDULES } from "./jobs.ts";
import { observeJobWait, timeJob } from "./job-metrics.ts";
import { type JobPool, type PoolOptions, reportJobFailure, startJobPool } from "./jobPool.ts";

/**
 * Queues that USED to be scheduled and no longer are. See the unschedule loop
 * in `startNotificationJobs` for why removing the code is not enough.
 */
const RETIRED_SCHEDULES: readonly string[] = [
  // Ruling O-23 removed the fediverse feature. This polled every 20 minutes.
  "theta.fediverse-fetch",
];
import { notificationsConfig } from "./config.ts";
import {
  jobQueue,
  QUEUES,
  setJobQueue,
  type EnqueueOptions,
  type JobQueue,
  type QueueName,
} from "./queue.ts";

/**
 * pg-boss: THE ONLY FILE THAT KNOWS THE QUEUE IS pg-boss
 *
 * `startNotificationJobs()` opens the queue, declares every queue name,
 * registers one worker per name pointing at the handler in `jobs.ts`, and
 * installs the recurring schedules. Nothing else imports pg-boss.
 *
 * It runs on the admin connection: pg-boss owns its own schema and its own
 * tables and creates them on first start, so it needs the table owner —
 * `DATABASE_ADMIN_URL`, the same BYPASSRLS role migrations use. That is also
 * correct for the work itself: a job has no viewer (see
 * `withSystemData` in src/data/notifications.ts).
 *
 * TWO PROCESSES OR ONE. Nothing here assumes the worker shares a process with
 * the HTTP server. Call `startNotificationJobs({ work: false })` in the web
 * process to enqueue without consuming, and `{ work: true }` in a worker
 * process; the default does both.
 *
 * THAT SPLIT IS NOW REAL — `src/worker.ts` is the worker entrypoint and
 * `THETA_JOBS` (all | enqueue | off) is the switch. Note that the
 * `createQueue` loop below sits OUTSIDE `if (work)` on purpose: pg-boss v10+
 * refuses a `send` to a queue that does not exist, so BOTH processes must
 * declare every queue. That is what lets the web process enqueue work it never
 * consumes, and it is why boot order does not matter.
 *
 * And n of either is fine: job fetch is `FOR UPDATE SKIP LOCKED` in one
 * statement that also flips the row to `active` (pg-boss `plans.fetchNextJob`),
 * so two workers on one queue never both get one job; the cron sweep is
 * serialised through a database row (see `pgBossOptions` below). Both are
 * asserted in test/worker-horizontal-scaling.test.ts, against the pinned
 * version rather than against general knowledge.
 */

/**
 * THE BOOTED QUEUE — what `send` goes through, set once the boot SUCCEEDED.
 * A failed `start()` leaves this null on purpose: `src/index.ts` survives a
 * queue that will not open ("loud, not fatal"), and it must not then hold a
 * half-open instance that `send` would be routed through.
 */
let boss: PgBoss | null = null;

/**
 * THE SAME INSTANCE, FROM THE MOMENT IT IS CONSTRUCTED — OSO-667.
 *
 * `boss` is assigned on the LAST line of `startNotificationJobs()`, but
 * `instance.work()` is called two dozen lines above it and pg-boss begins
 * polling the moment it is: within one poll interval the process can have
 * fetched a job, flipped it to `active` and started running a handler while
 * `boss` is still null. A `stopNotificationJobs()` in that window used to hit
 * `if (!boss) return` and do nothing at all — so a SIGTERM during boot
 * reported a clean drain and abandoned a job that was already running. It
 * stayed `active` until pg-boss expired it fifteen minutes later, and for a
 * transcode that is an upload stuck at `processing` for fifteen minutes.
 *
 * That window is precisely the one both entrypoints now arm their signal
 * handlers early enough to catch, so it is the one that had to stop being a
 * no-op. Holding the instance from construction is safe rather than merely
 * earlier: pg-boss's constructor sets `#stopped = true` and `stop()` returns
 * immediately while that holds (pg-boss 11.1.2, src/index.js:46 and :142), so
 * a stop that lands before `start()` resolves is a no-op by ITS rules, not by
 * a guess of ours.
 *
 * IT IS NOT THE WHOLE WINDOW, AND `stopRequested` BELOW IS THE REST. The same
 * pg-boss lines say where it stops being enough: `#stopped` is cleared on the
 * LAST line of `start()`, after the contractor's migration and the manager,
 * boss and timekeeper have each started (src/index.js:106-138). A stop that
 * lands while `start()` is in flight therefore reaches a `stop()` that does
 * nothing — which would be harmless if the boot then stayed stopped, and it
 * did not.
 */
let starting: PgBoss | null = null;

/**
 * SOMEBODY ASKED THIS PROCESS TO STOP, whether or not there was anything to
 * stop yet — OSO-667.
 *
 * Without it, a SIGTERM during `start()` nulled `boss` and `starting`, called
 * a `stop()` that did nothing, reported a clean drain — and then the boot
 * RESUMED. It declared every queue, called `work()` eight times (which is
 * where polling begins and a job can flip to `active`), and re-armed the
 * module with `boss = instance` and `setJobQueue()` after the shutdown had
 * already run, until `process.exit(0)` landed somewhere arbitrary in the
 * middle. A drain that ran before the consuming started is not a drain.
 *
 * Read at ONE point, immediately after `start()` and before `work()`, because
 * that is the first moment the instance can actually be stopped and the last
 * moment before it would begin consuming.
 *
 * IT BELONGS TO ONE BOOT, and is therefore cleared by the next one. Left
 * standing for the life of the process it would be a trap of exactly the kind
 * this change exists to remove: every later `startNotificationJobs()` would
 * take the branch below and hand back a stopped instance with no queues, no
 * workers and no `setJobQueue()` — and say nothing at all about it. Only the
 * two entrypoints call this today and neither restarts the queue, so that is
 * latent rather than live; a latent silent failure is still the thing being
 * fixed here.
 */
let stopRequested = false;

function sendOptions(options: EnqueueOptions): PgBoss.SendOptions {
  return {
    ...(options.startAfterSeconds != null
      ? { startAfter: options.startAfterSeconds }
      : {}),
    ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
    // pg-boss's `sendDebounced`: a second send inside the window moves to the
    // next one; a third there is dropped. Each job runs after its window.
    ...(options.debounceSeconds != null
      ? { singletonSeconds: options.debounceSeconds, singletonNextSlot: true, startAfter: options.debounceSeconds }
      : {}),
    ...(options.expireInSeconds != null
      ? { expireInSeconds: options.expireInSeconds }
      : {}),
    ...(options.priority != null ? { priority: options.priority } : {}),
    retryLimit: options.retryLimit ?? 3,
    retryDelay: 30,
    retryBackoff: true,
  };
}

/** pg-boss's `db` option for one send: its INSERT runs on `tx`, not on its own pool. */
function transactionDb(tx: DataContext["tx"]): PgBoss.Db {
  return {
    executeSql: async (text, values) => ({ rows: await runPgBossSql(tx, text, values) }),
  };
}

export class PgBossQueue implements JobQueue {
  // A plain field, assigned in the body. NOT a TypeScript parameter property:
  // this service runs on `node --experimental-strip-types`, which erases types
  // without compiling, and a parameter property is the one piece of TS syntax
  // that EMITS code. It throws ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX at import
  // time — invisible to `tsc --noEmit` and to any test that never imports this
  // file, which is exactly how it survived until the entry point first started
  // the queue.
  readonly #instance: PgBoss;

  /**
   * `enqueueInTx`. On the caller's transaction when the request role may write
   * a job (`grantEnqueueToRequestRole`, checked at boot). When it may not, the
   * job is sent once the transaction has committed, as `afterCommit` callers
   * send theirs: a grant that did not land costs the guarantee, not the write.
   *
   * THAT HOLDS FOR A PROBLEM PRESENT AT BOOT. A grant revoked later, or job
   * tables recreated by another process, fails the statement in the caller's
   * transaction (42501, then 25P02 for everything after it).
   *
   * THE FALLBACK REFUSES A SAVEPOINT. A savepoint's handle has no after-commit
   * list, and drizzle gives no way from it to the transaction around it, so
   * "after the commit" cannot be kept there; sent at once, the job would
   * outlive a rollback. It throws before any statement, so the caller's
   * transaction is intact.
   */
  readonly sendInTx: NonNullable<JobQueue["sendInTx"]>;

  /** The instance's schema, which pg-boss keeps private; for `pullEarlier`. */
  readonly #schema: string;

  constructor(instance: PgBoss, options: { inTx?: boolean; schema?: string } = {}) {
    this.#instance = instance;
    this.#schema = options.schema ?? config().PGBOSS_SCHEMA;
    this.sendInTx = options.inTx
      ? async (ctx, queue, data, sendOpts = {}) =>
          (await instance.send(queue, data, {
            ...sendOptions(withSingletonKey(queue, data, sendOpts)),
            db: transactionDb(ctx.tx),
          })) != null
      : async (ctx, queue, data, sendOpts) => {
          const queued = afterCommit(ctx.tx, async () => void (await this.send(queue, data, sendOpts)));
          if (!queued) {
            throw new Error(
              `${queue}: enqueueInTx is sending after the commit in this process (see the pg-boss:grant report), ` +
                "which cannot be kept for a savepoint or a transaction this service did not open",
            );
          }
        };
  }

  async send(
    queue: QueueName,
    data: Record<string, unknown>,
    options: EnqueueOptions = {},
  ): Promise<boolean> {
    const keyed = withSingletonKey(queue, data, options);
    const key = keyed.singletonKey;
    // pg-boss answers null for a send its singleton rules dropped. Dropped,
    // a `pullEarlier` send moves the job waiting under its key up instead.
    // That job can start between the two, freeing the slot, and another can
    // take the slot before the next try: three rounds, then give up.
    for (let round = 0; round < 3; round++) {
      if ((await this.#instance.send(queue, data, sendOptions(keyed))) != null) return true;
      if (!options.pullEarlier || key == null) return false;
      if ((await this.#pullEarlier(queue, [key], options.startAfterSeconds ?? 0)).waiting.has(key)) return true;
    }
    return false;
  }

  /**
   * Start the jobs waiting under `keys` no later than `seconds` from now, and
   * say which keys have one waiting (moved or already early enough). Only the
   * rows it moves are written; the WHERE is the `short` policy's partial
   * unique index (`job_i1`), so it is an index lookup per key.
   */
  async #pullEarlier(
    queue: QueueName,
    keys: string[],
    seconds: number,
  ): Promise<{ waiting: Set<string> }> {
    const { rows } = await this.#instance.getDb().executeSql(
      `WITH waiting AS (
         SELECT id, singleton_key, start_after > now() + make_interval(secs => $3) AS late
           FROM ${this.#schema}.job
          WHERE name = $1 AND COALESCE(singleton_key, '') = ANY($2::text[])
            AND state = 'created' AND policy = 'short'
       ), moved AS (
         UPDATE ${this.#schema}.job j
            SET start_after = now() + make_interval(secs => $3)
           FROM waiting w
          WHERE j.id = w.id AND w.late AND j.name = $1 AND j.state = 'created'
       )
       SELECT singleton_key AS key FROM waiting`,
      [queue, keys, seconds],
    );
    return { waiting: new Set((rows as { key: string }[]).map((r) => r.key)) };
  }

  /**
   * Many jobs, one statement (`insert` is a single INSERT … SELECT from a JSON
   * array): a fan-out to thousands is one round-trip, not thousands, and it
   * lands whole or not at all. The same retry policy `send` gives a job.
   */
  async sendMany(
    queue: QueueName,
    items: Record<string, unknown>[],
    options: Pick<EnqueueOptions, "startAfterSeconds" | "pullEarlier"> = {},
  ): Promise<void> {
    if (items.length === 0) return;
    await this.#instance.insert(
      queue,
      items.map((data) => ({
        name: queue,
        data,
        // A duplicate key is skipped by the INSERT's ON CONFLICT DO NOTHING,
        // and the rest of the statement still lands.
        ...(SINGLETON_KEYS[queue] ? { singletonKey: SINGLETON_KEYS[queue](data) } : {}),
        // `insert` reads a string not ending in `Z` as an interval from now.
        ...(options.startAfterSeconds
          ? { startAfter: `${options.startAfterSeconds} seconds` }
          : {}),
        retryLimit: 3,
        retryDelay: 30,
        retryBackoff: true,
      })),
    );
    // The keys the INSERT skipped have a job waiting; start those no later.
    // Racing a job that starts meanwhile is left to the caller's next round.
    const keyOf = SINGLETON_KEYS[queue];
    if (options.pullEarlier && keyOf) {
      await this.#pullEarlier(queue, [...new Set(items.map(keyOf))], options.startAfterSeconds ?? 0);
    }
  }
}

/**
 * THE MAIL QUEUES' FETCH OPTIONS — OSO-571, and they are MEASURED.
 *
 * pg-boss's defaults are `batchSize: 1` (`attorney.js` `checkWorkArgs`) and
 * `pollingInterval: 2000` ms (`applyPollingInterval`), and its worker loop is
 * fetch-one → run → sleep out the rest of the interval. So a queue on the
 * defaults moves one job per two seconds, and a job's wait is a uniform draw
 * over the poll rather than anything to do with the work.
 *
 * That is what the numbers say. Every completed job on stage, 2026-08-30,
 * `started_on - start_after` against `completed_on - started_on`:
 *
 *   theta.mail    n=39   wait avg 1.28 s  max 4.35 s   run avg 0.006 s
 *   theta.email   n=17   wait avg 1.17 s  max 2.43 s   run avg 0.024 s
 *   (theta.email: the per-notification mail queue, retired 2026-12-09)
 *   (every other queue, the same ~0.95–1.0 s avg / ~2.0 s max)
 *
 * The wait is ENTIRELY the poll — the run is three orders of magnitude
 * smaller, and the max sits exactly on the interval. `theta.mail`'s 4.35 s is
 * the batch size showing: a second message enqueued in the same window waits
 * out a second poll behind the first.
 *
 * Nobody is queueing behind a slow send at this scale, so this is not a drain
 * problem — it is a second of dead time on the one mail path where a person is
 * actively waiting, the activation mail during signup. So an empty mail queue
 * is polled every second, not two, and — since OSO-948 — the next mail is
 * fetched the moment one is sent, so a signup burst never waits out a poll
 * per message. (It used to be `batchSize: 5`, which pg-boss settled as a
 * unit: one failed mail re-sent the ones before it.)
 *
 * HOW MANY RUN AT ONCE is each pool's own comment: `theta.mail` a Resend
 * batch (TRANSACTIONAL_MAIL_POOL), the notification mail eight (EMAIL_POOL).
 * It was three and one when a serial `theta.mail` at ~0.7 s a message drained
 * a 500-job fan-out in six minutes, with every login code behind it; urgent
 * kinds jump the queue since (`URGENT_MAIL_KINDS`, mail/outbox.ts). Resend's
 * limit, 10 requests a second per team (2026-11), no longer depends on these
 * numbers: `ResendBatchTransport` posts from one paced loop per process, and
 * `ResendApiTransport` waits out a 429 rather than failing the job.
 * Over SMTP (not prod) `maxConnections: 5` gives each of the five possible
 * senders a connection of its own. Five minutes is far past nodemailer's own
 * timeouts (OSO-574): a backstop, not a budget.
 */
const MAIL_POOL: PoolOptions = { concurrency: 1, idleMs: 1_000, timeoutMs: 5 * 60_000 };
/**
 * THE NOTIFICATION MAIL RUNS EIGHT AT ONCE, one per member at a time. On
 * 2026-12-08 the queue before `theta.email-flush`, `theta.email` with one job
 * per notification and worked serially, fell half a day behind on runs that
 * found nothing due. `theta.email-flush` keeps one waiting job per member
 * instead (service.ts `scheduleEmailFlush`).
 *
 * Keyed by member, because `takeEmailBatchForJob` takes a per-member advisory
 * lock: two runs for one member side by side would only hold two connections
 * while one waits. Ten, not more, for the reason the push pool gives below:
 * each run's reads share the process's ten-connection pool. The sends cannot
 * outrun Resend's limit however many run, since `ResendBatchTransport` posts
 * from one paced loop per process.
 */
const EMAIL_POOL: PoolOptions = {
  ...MAIL_POOL,
  concurrency: 8,
  serializeBy: (data) => (data.userId == null ? undefined : String(data.userId)),
};
/**
 * 100 IN FLIGHT since the Resend batch endpoint (2026-12-07): the transport
 * gathers what the pool has in flight into one POST of up to 100
 * (`ResendBatchTransport`, mail/transport.ts), so the pool's concurrency is
 * now the batch size, not the number of HTTP requests. Three in flight would
 * make batches of three.
 */
const TRANSACTIONAL_MAIL_POOL: PoolOptions = {
  ...MAIL_POOL,
  concurrency: 100,
  // One recipient's mails stay in order: a second login code must land above
  // the first, which it cancelled. See `PoolOptions.serializeBy`.
  serializeBy: (data) => (typeof data.to === "string" ? data.to.trim().toLowerCase() : undefined),
};

/**
 * Per-queue fetch options. The default (one job at a time, the default poll
 * interval) is still right for work measured in milliseconds that nobody is
 * sitting and waiting for.
 *
 * `theta.transcode` is measured in MINUTES and in a subprocess's RSS, so it
 * says `batchSize: 1` out loud (media pipeline §3.3) rather than relying on
 * pg-boss's default staying 1. Two 1080p x264 runs at `-threads 2` on a
 * four-core box is the one configuration §4.2 says must not happen, and it
 * would be an invisible one-word change away. Exported so that override is
 * something a test can hold, rather than something a refactor of this table
 * can quietly drop.
 */
export const WORK_OPTIONS: Partial<Record<QueueName, PgBoss.WorkOptions>> = {
  [QUEUES.transcode]: { batchSize: 1 },
  [QUEUES.dataExport]: { batchSize: 1 },
  [QUEUES.messengerImport]: { batchSize: 1 },
};

/**
 * QUEUES WORKED IN A POOL INSTEAD OF BY pg-boss — see jobPool.ts.
 *
 * Push (OSO-945): on pg-boss's defaults it moved one push per two seconds per
 * worker — the loop sleeps out its poll interval even after finding a job, and
 * every push is a job of its own. An @alle to 7,000 members was four hours of
 * queue, with every DM's push behind it. A push job is a few reads and one
 * HTTP send, so twenty run at once: around a hundred a second per worker.
 * Twenty, not more, because each job's reads take a connection from the same
 * ten-connection pool as everything else in the process; the sends, which are
 * most of a job's time, do not.
 *
 * Its idle poll is 250 ms, not pg-boss's two seconds: a push is the one job a
 * person is waiting on with the phone in hand, and the poll was up to two of
 * the five seconds a DM took to arrive (the other two were the commit delay,
 * now gone — service.ts `enqueuePush`). An empty-queue fetch is one indexed
 * query, so four a second per worker is noise to the database.
 */
export const POOLS: Partial<Record<QueueName, PoolOptions>> = {
  [QUEUES.push]: { concurrency: 20, idleMs: 250, timeoutMs: 60_000 },
  [QUEUES.mail]: TRANSACTIONAL_MAIL_POOL,
  [QUEUES.emailFlush]: EMAIL_POOL,
  // OSO-1442: one per member who read something, so a busy @alle's reads
  // would queue for half an hour on pg-boss's one-job-per-poll loop.
  [QUEUES.badgeSync]: { concurrency: 5, idleMs: 1_000, timeoutMs: 30_000 },
  /**
   * OSO-1450 stage 4: one Bunny video at a time, and only while the members'
   * transcode queue has nothing waiting or running. Polled every 15 s, so a
   * member's video that arrives meanwhile waits for at most the ONE migration
   * already running, on cores of its own. Timed out just inside its expiry.
   */
  [QUEUES.bunnyMigration]: {
    concurrency: 1,
    idleMs: 15_000,
    timeoutMs: (MIGRATION_EXPIRE_SECONDS - 5 * 60) * 1000,
    yieldsTo: QUEUES.transcode,
  },
};

/**
 * pg-boss queue options, for the queues that need any. `exclusive` makes the
 * singleton key unique among a queue's queued, retrying and running jobs, so
 * the Bunny migration's `enqueue` (singleton key = upload id) can be re-run
 * without doubling the work of a row whose job is still pending. Applied when
 * the queue is created: pg-boss does not change an existing queue's policy.
 */
export const QUEUE_OPTIONS: Partial<Record<QueueName, Omit<PgBoss.Queue, "name">>> = {
  [QUEUES.bunnyMigration]: { policy: "exclusive" },
  // `short`: unique among the queue's WAITING jobs only. A member whose flush
  // is already running can still get the next one queued behind it.
  [QUEUES.emailFlush]: { policy: "short" },
};

/**
 * THE SINGLETON KEY OF EVERY JOB ON A QUEUE, from its data. Set by
 * `PgBossQueue` on every send to that queue, so no caller can leave it off: a
 * job without one on a `short` queue is keyed '' and would be the only job
 * the whole queue could have waiting.
 */
export const SINGLETON_KEYS: Partial<Record<QueueName, (data: Record<string, unknown>) => string>> = {
  [QUEUES.emailFlush]: (data) => String(data.userId),
};

/** `options` with the queue's own singleton key, when it has one. */
function withSingletonKey(
  queue: QueueName,
  data: Record<string, unknown>,
  options: EnqueueOptions = {},
): EnqueueOptions {
  const key = SINGLETON_KEYS[queue];
  return key ? { ...options, singletonKey: key(data) } : options;
}

/**
 * QUEUES THE MEMBERS' WORKER NEVER TOUCHES. Each is worked by a process of its
 * own, started as `worker.ts --queue=<name>` (`StartOptions.only`), so it gets
 * its own CPU and memory limits. The Bunny migration (OSO-1450 stage 4) is
 * capped at two cores outside the members' six; running it in `theta-worker`
 * would put its ffmpeg beside theirs.
 */
export const DEDICATED_QUEUES: ReadonlySet<QueueName> = new Set([QUEUES.bunnyMigration]);

let pools: JobPool[] = [];

export interface StartOptions {
  /** Consume jobs as well as enqueue them. Default true. */
  work?: boolean;
  /** Install the cron schedules. Default = `work`. */
  schedule?: boolean;
  /**
   * Work this one queue and nothing else: a dedicated worker
   * (`DEDICATED_QUEUES`). Unset, a worker works every queue except those.
   * A dedicated worker reports none of the shared gauges, so they are not
   * reported twice.
   */
  only?: QueueName;
}

/** pg pool options pg-boss passes through; see the note in pgBossOptions. */
const PG_BOSS_POOL = { connectionTimeoutMillis: 10_000, keepAlive: true };

/**
 * The pg-boss constructor options this service runs with — exported so that a
 * test can stand up a SECOND instance identical to the real one rather than a
 * hand-copied approximation of it. See test/worker-horizontal-scaling.test.ts,
 * which is the proof that N worker processes on one queue do not double-process
 * a job; a copy of these options would prove that about the copy.
 */
export function pgBossOptions(
  options: StartOptions = {},
): PgBoss.ConstructorOptions {
  const cfg = config();
  const work = options.work ?? true;
  const ssl = databaseSsl();
  return {
    connectionString: cfg.DATABASE_ADMIN_URL ?? cfg.DATABASE_URL,
    ...(ssl ? { ssl } : {}),
    schema: cfg.PGBOSS_SCHEMA,
    /**
     * Scheduling is a cluster-wide singleton in pg-boss and this is not a
     * belief about the library, it is two guards in the pinned version's
     * source (11.1.2):
     *
     *   1. `Timekeeper.onCron` only runs the cron sweep if
     *      `plans.trySetCronTime` — `UPDATE pgboss.version SET cron_on = now()
     *      WHERE age(cron_on) > 30s RETURNING true` — comes back with a row.
     *      Under READ COMMITTED the second instance blocks on the row lock,
     *      re-evaluates the predicate against the winner's committed value and
     *      updates nothing. One winner per 30 s window, cluster-wide.
     *   2. Even if two instances somehow both swept, every cron enqueue goes
     *      through `__pgboss__send-it` with `singletonKey: name__key` and
     *      `singletonSeconds: 60`, so the duplicate is refused by a unique
     *      index rather than delivered.
     *
     * So N replicas do NOT double-fire the schedules. `schedule` is still
     * gated on `work` because a process that does not consume has no business
     * advancing the clock — and because a web pod holding two extra intervals
     * and a `__pgboss__send-it` worker is cost for nothing.
     */
    schedule: options.schedule ?? work,
    max: 4,
    /**
     * pg's default is to wait for a connection forever. During a switchover
     * the rw Service can point at an instance that is gone, and a connect
     * then hangs for the kernel's SYN timeout (minutes): the boot, or its
     * retry (boot-retry.ts), sits there while the pod has no queue. Fail fast
     * and let the retry try again; keepAlive notices a peer that vanished
     * without a reset. pg-boss hands its whole config to `new pg.Pool()`
     * (pg-boss src/db.js) but its types list only some pool options, hence
     * the spread.
     */
    ...PG_BOSS_POOL,
  };
}

/**
 * THE COLUMNS pg-boss's `send`/`insert` STATEMENT WRITES (`plans.insertJobs`,
 * pg-boss 11.1.2). The request role may insert these and no others, so not
 * `state`, `retry_count`, `started_on`, `completed_on` or `output`: a job it
 * writes is always a new, unstarted one. An upgrade that writes another column
 * fails `test/enqueue-in-tx.test.ts` with "permission denied".
 */
const JOB_INSERT_COLUMNS = [
  "id",
  "name",
  "data",
  "priority",
  "start_after",
  "singleton_key",
  "singleton_on",
  "expire_seconds",
  "deletion_seconds",
  "keep_until",
  "retry_limit",
  "retry_delay",
  "retry_backoff",
  "retry_delay_max",
  "policy",
  "dead_letter",
] as const;

/**
 * WHAT `enqueueInTx` NEEDS FROM THE DATABASE. A request's transaction runs as
 * the unprivileged role (`DATABASE_URL`), and pg-boss's schema belongs to the
 * owner. The request role gets what one send reads and writes: the queue
 * list, INSERT on `JOB_INSERT_COLUMNS` of the job tables, and the new job's id
 * back.
 *
 * WHAT THAT LETS THE REQUEST ROLE DO, said plainly because it is new: put a
 * new job with a payload of its choosing on any existing queue, read the
 * queues' settings, and list job ids. So SQL injected into a request could
 * make a worker, which runs as the owner, act on a forged job (send a mail it
 * composed, say), with a `retry_limit` it chose. It can also take a
 * singleton or debounce slot, so that the real send for that key is dropped
 * without a trace. It cannot read a job's payload (the composed mails and
 * tokens waiting there), change or delete a job, or write one that is already
 * started or finished.
 *
 * Granted here and not in a migration because pg-boss creates its schema at
 * its first start, after the migrations have run, and a queue's table when
 * the queue is created. Under an advisory lock: two processes booting at once
 * would otherwise race on the same catalog rows.
 *
 * THEN CHECKED, because a GRANT by a role that may not grant is only a
 * warning in Postgres. False (reported) means `enqueueInTx` sends after the
 * commit instead: see `PgBossQueue.sendInTx`.
 */
async function grantEnqueueToRequestRole(instance: PgBoss): Promise<boolean> {
  const schema = config().PGBOSS_SCHEMA;
  const columns = JOB_INSERT_COLUMNS.join(", ");
  try {
    const role = await requestRole();
    const db = instance.getDb();
    // NEVER NARROW pg-boss's OWN ROLE. When `DATABASE_URL` logs in as the
    // role pg-boss runs as, or as the owner of its tables, the REVOKE below
    // takes the owner's table-wide INSERT and leaves it the columns a send
    // writes. pg-boss's own re-insert of a job for retry writes every
    // column, so from then on no job could be retried or timed out, in any
    // process on that database (THETA-APP-A8, 2026-12-18: a process booted
    // that way did it to production). That role can already enqueue.
    const { rows: own } = await db.executeSql(
      `SELECT $1::name = current_user
           OR EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = $2 AND tableowner = $1)
           AS is_boss_role`,
      [role, schema],
    );
    if (own[0]?.is_boss_role === true) {
      console.warn(
        `[theta-jobs] DATABASE_URL logs in as "${role}", pg-boss's own role; ` +
          "no enqueue grant is made, and requests run with the owner's rights",
      );
      return true;
    }
    // No values, so one simple query: one implicit transaction, lock included.
    await db.executeSql(
      `SELECT pg_advisory_xact_lock(hashtext('theta:pgboss-grants'));
       DO $grants$
       DECLARE
         app_role text := '${role.replaceAll("'", "''")}';
         job_table text;
       BEGIN
         EXECUTE format('GRANT USAGE ON SCHEMA ${schema} TO %I', app_role);
         EXECUTE format('GRANT SELECT ON ${schema}.queue TO %I', app_role);
         FOR job_table IN SELECT DISTINCT table_name FROM ${schema}.queue LOOP
           -- First: a table-wide INSERT from an earlier build, or a column this list has since lost.
           EXECUTE format('REVOKE INSERT ON ${schema}.%I FROM %I', job_table, app_role);
           EXECUTE format('GRANT INSERT (${columns}), SELECT (id) ON ${schema}.%I TO %I', job_table, app_role);
         END LOOP;
       END
       $grants$;`,
      [],
    );
    const { rows } = await db.executeSql(
      `SELECT has_schema_privilege($1::name, $2::text, 'USAGE')
          AND has_table_privilege($1::name, format('%I.queue', $2::text), 'SELECT')
          AND NOT EXISTS (
                SELECT 1
                  FROM (SELECT DISTINCT table_name FROM ${schema}.queue) q
                 WHERE NOT has_column_privilege($1::name, format('%I.%I', $2::text, q.table_name), 'id', 'SELECT')
                    OR EXISTS (
                         SELECT 1 FROM unnest($3::text[]) AS c (name)
                          WHERE NOT has_column_privilege($1::name, format('%I.%I', $2::text, q.table_name), c.name, 'INSERT')))
              AS ok`,
      [role, schema, [...JOB_INSERT_COLUMNS]],
    );
    if (rows[0]?.ok === true) return true;
    throw new Error(
      `the request role "${role}" cannot enqueue in schema ${schema} after the grant ` +
        "(does the DATABASE_ADMIN_URL role own that schema and its tables?); " +
        "enqueueInTx sends after the commit until this is fixed",
    );
  } catch (err) {
    console.error("[theta-jobs] enqueueInTx is not transactional in this process", err);
    reportError(err, { where: "pg-boss:grant" });
    return false;
  }
}

/**
 * Open the queue and, per `options`, work it and schedule its crons.
 *
 * THE JOB QUEUE IS ARMED PART-WAY THROUGH (see `bootNotificationJobs`), so a
 * boot that throws after that point would leave `jobQueue()` on an instance
 * the caller is about to stop: every enqueue would then throw on a closed
 * pool instead of reaching `UnconfiguredQueue`'s defined drop-and-warn.
 * Whatever was installed before the boot is put back.
 */
export async function startNotificationJobs(
  options: StartOptions = {},
): Promise<PgBoss> {
  const previousQueue = jobQueue();
  try {
    return await bootNotificationJobs(options);
  } catch (err) {
    setJobQueue(previousQueue);
    throw err;
  }
}

async function bootNotificationJobs(options: StartOptions): Promise<PgBoss> {
  if (boss) return boss;

  // This boot's own flag — see `stopRequested`. A stop that was asked for
  // before this call is not an answer about the queue this call opens.
  stopRequested = false;

  const work = options.work ?? true;
  const schedule = options.schedule ?? work;

  const instance = new PgBoss(pgBossOptions({ work, schedule }));

  instance.on("error", (err) => {
    // eslint-disable-next-line no-console
    console.error("[theta-jobs] pg-boss error", err);
    reportError(err, { where: "pg-boss" });
  });

  /**
   * BEFORE `start()`, not after the boot — see the note on `starting` above.
   * Deliberately NOT unset when the boot throws: if `start()` never resolved
   * there is nothing to stop and `stop()` says so itself, and if it resolved
   * and a later step threw, this reference is the only thing that can still
   * close the pool that instance is holding.
   */
  starting = instance;

  await instance.start();

  /**
   * The stop that arrived while the line above was in flight — see
   * `stopRequested`. Nothing has been fetched yet, because nothing polls until
   * `work()` below, so there is no job to drain here: the point is that there
   * never will be one. The instance is stopped for real (it is `#started` now)
   * and the boot ends without declaring a queue, registering a worker or
   * arming `boss`.
   *
   * `process.exit(0)` may well land before that `stop()` finishes, and that is
   * accepted: what it costs is a pool left to the kernel on a process that is
   * exiting anyway, which is not the failure this guard exists for.
   */
  if (stopRequested) {
    // Stopped BEFORE `starting` is let go, for the reason spelled out in
    // `stopNotificationJobs()` below: clearing the reference first means a
    // `stop()` that rejects leaves this instance unreachable with its pool
    // open. This block had the bug it was written beside the fix for.
    await instance.stop({ graceful: true });
    starting = null;
    // Kept simple: THROWN, not returned. Returning the instance made this
    // function's success path a lie — it had opened nothing — and both
    // entrypoints then needed a `shuttingDown` check around their "queue
    // open"/"background jobs started" line to avoid printing it. One throw
    // deletes both of those: the boot did not complete, and each caller's
    // existing `catch` already knows not to treat a stop it asked for as a
    // failure.
    throw new Error("queue stopped during boot");
  }

  // v10+ requires a queue to exist before anything is sent to it.
  for (const queue of Object.values(QUEUES)) {
    await instance.createQueue(queue, QUEUE_OPTIONS[queue]);
  }

  const inTx = await grantEnqueueToRequestRole(instance);
  // BEFORE the first worker or pool, not after the schedules: a job that
  // runs during the rest of the boot and queues a follow-up (the mail
  // flush's come-back) would otherwise reach UnconfiguredQueue, which drops
  // it ("theta.email-flush was enqueued but no queue is configured" on every
  // worker boot, 2026-12-09). Every queue exists by now.
  //
  // `stopRequested` AGAIN, for a stop that landed during the queue
  // declarations or the grant: the check after `start()` cannot see it, and
  // arming after the shutdown is what OSO-667 forbids. If anything below
  // throws, `startNotificationJobs` puts the previous queue back.
  if (stopRequested) throw new Error("queue stopped during boot");
  setJobQueue(new PgBossQueue(instance, { inTx }));

  const works = (queue: QueueName) =>
    options.only ? queue === options.only : !DEDICATED_QUEUES.has(queue);

  if (work) {
    for (const [queue, handler] of Object.entries(HANDLERS) as [
      QueueName,
      (data: Record<string, unknown>) => Promise<unknown>,
    ][]) {
      if (POOLS[queue] || !works(queue)) continue;
      await instance.work<Record<string, unknown>>(
        queue,
        // includeMetadata: startAfter/startedOn for theta_job_wait_seconds.
        { ...WORK_OPTIONS[queue], includeMetadata: true },
        async (jobs) => {
          for (const job of jobs) {
            observeJobWait(queue, job);
            try {
              await timeJob(queue, () => handler(job.data ?? {}));
            } catch (err) {
              /**
               * THE ONLY PLACE A FAILED JOB IS VISIBLE. A throw from here goes
               * to pg-boss, which retries and then dead-letters the job — in
               * the database, silently. Nothing polls that table, so "the
               * digest stopped going out" or "no push ever arrives" has no
               * symptom until somebody says so weeks later. Reported on its
               * last attempt: see `reportJobFailure` (jobPool.ts).
               *
               * RETHROWN IMMEDIATELY, because retry and dead-lettering are
               * pg-boss's job and swallowing here would turn a failed send
               * into a job marked complete.
               */
              reportJobFailure(queue, job, err);
              throw err;
            }
          }
        },
      );
    }

    // After every work() call, so a stop during the boot has already made one
    // of them throw; and not at all once a stop is asked for, because a pool
    // is not a pg-boss worker and `instance.stop()` would not stop it.
    if (!stopRequested) {
      pools = (Object.entries(POOLS) as [QueueName, PoolOptions][])
        .filter(([queue]) => works(queue))
        .map(([queue, options]) => startJobPool(instance, queue, HANDLERS[queue], options));
    }
  }

  if (schedule) {
    const tz = notificationsConfig().THETA_LOCAL_TIME_ZONE;
    for (const entry of SCHEDULES) {
      // The digest's hour-matching reads the same zone, so the sweep and the
      // preference agree about what "08:00" means.
      await instance.schedule(entry.queue, entry.cron, {}, { tz });
    }

    /**
     * AND UNSCHEDULE WHAT WE NO LONGER DECLARE
     *
     * `instance.schedule()` writes a row into `pgboss.schedule`, which LIVES
     * IN THE DATABASE and outlives the deploy that created it. Deleting a
     * queue from `SCHEDULES` therefore does NOT stop it firing: the timekeeper
     * keeps reading its row and keeps enqueuing, forever, into a queue that no
     * longer has a worker.
     *
     * Nothing in a build can see this. It is invisible to `tsc`, to the test
     * suite (which never boots the scheduler against a database that has run
     * before) and to code review, because the evidence is a row somebody
     * else's deploy inserted. It was found by the ruling-O-23 removal review.
     *
     * So retirement is EXPLICIT and it is data, not code: a queue that once
     * existed and is now gone gets named here, and every boot removes its row
     * if it is still there. `unschedule` on an absent queue is a no-op, so
     * this is safe to run forever and safe to run on a fresh database.
     *
     * An entry may be deleted from this list once every environment has booted
     * at least once after it was added — which for this deployment means after
     * the next stage and production deploy, not before.
     */
    for (const queue of RETIRED_SCHEDULES) {
      await instance.unschedule(queue);
    }

    // One rank recompute now, not at the next :40 — a fresh deploy (and a
    // fresh `group_ranks`) would otherwise rank every group at 0 for up to an
    // hour. Per scheduling boot; the job is one statement.
    await instance.send(QUEUES.groupRank, {});
  }

  boss = instance;
  // theta_queue_jobs, from the process that works the queues (src/lib/metrics.ts).
  if (work && !options.only) {
    const names = new Set<string>(Object.values(QUEUES));
    setQueueSource(async () => (await instance.getQueues()).filter((q) => names.has(q.name)));
    // theta_uploads_processing_oldest_seconds (OSO-1450), from the same process.
    setProcessingSource(() => withData(ANONYMOUS, (ctx) => uploadsRepo.oldestProcessingAge(ctx)));
    setScratchSource(() => scratchBytes());
    // theta_bunny_videos_left (OSO-1450 stage 4): the migration's progress,
    // read here so it is reported while the migration worker is scaled to 0.
    setBunnyLeftSource(() => withData(ANONYMOUS, (ctx) => uploadsRepo.bunnyRowsLeft(ctx)));
    // theta_active_users: a count over every member, so the system context.
    setActiveUsersSource(() =>
      notificationsRepo.withSystemData((ctx) => dailyStatsRepo.activeUserCounts(ctx)),
    );
  }
  return instance;
}

export async function stopNotificationJobs(): Promise<void> {
  // Recorded first, and cleared by the NEXT boot rather than by this call —
  // see `stopRequested`. A boot still inside `start()` reads it on its way out,
  // and a boot that has not begun reads it before it opens anything.
  stopRequested = true;
  setQueueSource(undefined);
  setProcessingSource(undefined);
  setScratchSource(undefined);
  setBunnyLeftSource(undefined);
  setActiveUsersSource(undefined);

  // `starting` as well as `boss`, so a stop that lands while the boot is still
  // running stops the instance that boot has already set polling. `boss` first
  // because it is the same object once the boot finished.
  const instance = boss ?? starting;
  if (!instance) return;

  /**
   * EVERY FETCH STOPS FIRST — the pools' and pg-boss's own workers' — so
   * nothing new starts while anything is being waited for. The pools drain
   * before `instance.stop()`, which closes the database their jobs settle
   * through; pg-boss's workers finish their jobs during that wait, and then
   * get pg-boss's own 30 s on top. The worker's grace period is minutes
   * (src/worker.ts) because a transcode is.
   */
  const draining = pools.map((pool) => pool.stop(30_000));
  for (const queue of Object.keys(HANDLERS) as QueueName[]) {
    if (!POOLS[queue]) await instance.offWork(queue);
  }
  await Promise.all(draining);
  pools = [];
  await instance.stop({ graceful: true });

  // CLEARED AFTER THE STOP, NOT BEFORE IT. Clearing first meant that a `stop()`
  // which rejected left the instance unreachable — nothing could retry it, its
  // pool never closed, and the rejection arrived in `src/index.ts`'s shutdown
  // `catch` as `exit 1` on a clean SIGTERM.
  //
  // Kept simple: NOT also serialised behind a shared promise. Two overlapping
  // calls would both reach `stop()` and the second would return immediately on
  // pg-boss's `#stoppingOn` — telling its caller the drain had finished while
  // a job was still in flight. That needs a second caller to exist: both
  // entrypoints call this once, from a `shutdown()` that returns early on its
  // own `shuttingDown` flag. A third caller has to re-read this note anyway.
  boss = null;
  starting = null;
}
