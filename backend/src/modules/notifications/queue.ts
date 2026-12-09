import type { DataContext } from "../../data/context.ts";
import { afterCommit } from "../../db/after-commit.ts";
import { reportError } from "../../sentry.ts";

/**
 * THE QUEUE, BEHIND ONE INTERFACE
 *
 * Everything that enqueues work goes through `enqueue()`. pg-boss is installed
 * behind it at boot (`jobs.ts#startNotificationJobs`); a test installs a
 * recorder and asserts what would have been enqueued.
 *
 * WHY THE INDIRECTION IS WORTH ONE FILE. Fan-out is the part of a notification
 * system that is hardest to test and easiest to get subtly wrong — the
 * bundling window, the "don't push to someone who is looking at the app"
 * check, the after-commit enqueue. With a real queue in the way, testing
 * any of that means starting pg-boss, waiting on wall-clock time and hoping.
 * With this, the decision and the delivery are separate assertions.
 *
 * A queue that is NOT configured drops the work and says so, rather than
 * throwing: an unconfigured background worker must not turn "post a comment"
 * into a 500.
 *
 * TWO WAYS IN. `enqueue()` writes the job on the queue's own connection, at
 * once. `enqueueInTx()` writes it on the caller's transaction, so the job and
 * the rows it is about commit or roll back together. Which to use is in
 * `src/db/after-commit.ts`.
 */

export const QUEUES = {
  /** Deliver one notification to one user's devices. */
  push: "theta.push",
  /**
   * One summary push for the signups `theta.push` held back this hour
   * (OSO-1271, `runPushSummaryJob`). Its own queue so its payload is never
   * mistaken for a notification id; enqueued per held row, and the extra runs
   * for one key find nothing left to send.
   */
  pushSummary: "theta.push-summary",
  /**
   * Send ONE summary the job above settled (OSO-1616, `runPushSummarySendJob`).
   * Written by the transaction that stamps the summary's rows, so the stamp
   * and the send exist together; safe to retry, because the job takes its
   * summary once before it asks a push service.
   */
  pushSummarySend: "theta.push-summary-send",
  /**
   * The app icon's number on one user's iPhones, after a read elsewhere
   * (OSO-1442, `badge-sync.ts`). Debounced per user, so a run of reads is one push.
   */
  badgeSync: "theta.badge-sync",
  /**
   * Flush one user's bundled notification email: AT MOST ONE WAITING JOB PER
   * MEMBER. The queue's pg-boss policy is `short` with the member as the
   * singleton key (`QUEUE_OPTIONS` and `SINGLETON_KEYS`, worker.ts), so a send
   * while the member already has a job waiting is dropped in the INSERT
   * itself. The window comment in service.ts says why one job is enough.
   */
  emailFlush: "theta.email-flush",
  /**
   * The same job, ONE PER NOTIFICATION: what `emailFlush` replaced
   * (2026-12-09). Nothing sends to it any more; it is still worked, by the
   * same handler, so the jobs queued before the switch run. Delete it once
   * it is empty in production.
   */
  email: "theta.email",
  /**
   * Every ten minutes: a flush for every member with a queued row past its
   * hour (`runEmailFlushSweepJob`). The backstop for a flush that was never
   * queued: a send after the commit that failed, or a process that died
   * before it. Ones already waiting are dropped by pg-boss.
   */
  emailFlushSweep: "theta.email-flush-sweep",
  /**
   * Deliver ONE already-composed message — see src/modules/mail/outbox.ts.
   *
   * Distinct from `theta.email`, which decides WHETHER there is anything to
   * say to one member and composes it; this one only sends what it is given,
   * and it is the queue every transactional mail (invitation, activation,
   * password reset) rides. It lives in this enum rather than in the mail
   * module because there is one queue abstraction in this service and this is
   * where it is declared.
   */
  mail: "theta.mail",
  /** The hourly digest sweep. */
  digest: "theta.digest",
  /** Remind attendees of events starting within the hour. */
  eventReminder: "theta.event-reminder",
  /** Restore memberships whose temporary ban has run out. */
  expireTempBans: "theta.expire-temp-bans",
  /**
   * Read the Linear state of every open, linked feedback and apply the
   * terminal ones (completed → solved + "Fikset – mangler svar") —
   * `modules/feedback/linear-sync.ts`. The admin's button runs the same pass.
   */
  feedbackLinearSync: "theta.feedback-linear-sync",
  /** Monthly member-count snapshot per group. */
  memberSnapshot: "theta.member-snapshot",
  /**
   * Yesterday's platform-wide counts into `daily_stats` (drizzle/0159), for
   * the team's Slack stats bot. Nightly at 00:05 local.
   */
  dailyStats: "theta.daily-stats",
  /** Fan a broadcast out into its target sub-groups. */
  broadcastFanout: "theta.broadcast-fanout",
  /**
   * Turn one uploaded video into the H.264/AAC MP4 we can actually serve —
   * `modules/uploads/transcode.ts`, media pipeline §3.
   *
   * Not a notification, and it is here for the reason the `theta.mail` comment
   * above already gives: there is ONE queue abstraction in this service and
   * this enum is where it is declared. It is also the only queue whose work is
   * measured in minutes and in a subprocess's RSS, which is why the worker
   * declares it `batchSize: 1` (`worker.ts`) and why the worker runs in its own
   * process at all (§4.3, D7).
   */
  transcode: "theta.transcode",
  /**
   * Move one existing Bunny video to our own storage (OSO-1450 stage 4) —
   * `modules/uploads/bunny-migration.ts`. Enqueued by an operator, never
   * cron'd, and worked ONLY by its own worker process (`worker.ts
   * --queue=theta.bunny-migration`), never by the members' worker: see
   * `DEDICATED_QUEUES` in `worker.ts`.
   */
  bunnyMigration: "theta.bunny-migration",
  /**
   * Mark an upload that has been `processing` for half an hour as `failed`,
   * and settle whatever was waiting on it — `modules/uploads/transcode.ts`,
   * OSO-490 §3.
   *
   * The counterpart to `transcode` above, and the only reason the pair needs
   * two queues: a transcode is enqueued once per video and takes minutes,
   * while this runs on a schedule, holds no subprocess, and must not queue
   * behind an encode. It is what replaces the composer's five-minute
   * client-side timeout now that the composer no longer waits.
   */
  reapStuckUploads: "theta.reap-stuck-uploads",
  /**
   * Measure sound clips' waves (`modules/uploads/audioWave.ts`): every minute,
   * the newest few not yet measured. OSO-1339, Thea 2026-11-30.
   */
  audioWave: "theta.audio-wave",
  /**
   * Generate and post a group bot's reply to a feed mention or a DM —
   * `modules/llm-bot/job.ts`. Async for the reason every job here is: the
   * triggering write (a post, a message) must not hold its own HTTP
   * response open for a multi-second LLM round-trip.
   */
  botReply: "theta.bot-reply",
  /**
   * Poll the Danish media RSS feeds — `experiments/news/ingest.ts`.
   *
   * Not a notification either, and here for the same reason every other
   * outlier in this enum is: one queue abstraction, one place it is declared.
   * It is the only queue whose work is mostly SOMEBODY ELSE'S SERVER, which is
   * why it runs hourly rather than on the fifteen- and five-minute cadences
   * around it — a tick is seven outbound requests to seven newspapers, and the
   * feed it fills is a bootstrap, not a news wire.
   */
  newsIngest: "theta.news-ingest",
  /**
   * Delete sessions and emailed links that ended more than 30 days ago, and
   * idempotency claims past their 24 hours; empty the copies closed reports
   * keep, 90 days on — `runPurgeExpiredDataJob` in jobs.ts, OSO-697 and
   * OSO-699. Not a notification either;
   * it is here for the reason `theta.mail` gives above.
   */
  purgeExpiredData: "theta.purge-expired-data",
  /**
   * Build one member's data export (OSO-693) — `modules/notifications/
   * data-export.ts`. Enqueued by `POST /me/data-exports` after its commit,
   * never cron'd; one at a time per worker (a zip with videos is disk and
   * network, not CPU).
   */
  dataExport: "theta.data-export",
  /** The nightly clean-up of exports past their seven days, or whose member is gone. */
  expireDataExports: "theta.expire-data-exports",
  /**
   * Land one committed Messenger import in its group's chat (OSO-1018) —
   * `modules/notifications/messenger-import.ts`. Enqueued by
   * `POST /messenger-imports/{id}/commit`, never cron'd, one at a time.
   */
  messengerImport: "theta.messenger-import",
  /**
   * Deliver one signed event to a connected app's webhook (contracts §5) —
   * `modules/interop/apps/events.ts`. Enqueued after the commit of whatever
   * caused it, never cron'd; it schedules its own retries on the contract's
   * 10 s / 1 min / 5 min / 30 min ladder, so every send is `retryLimit: 0`.
   */
  appWebhook: "theta.app-webhook",
  /**
   * Recompute every group's stored "Anbefalet" score (OSO-1430) —
   * `groupsRepo.recomputeGroupRanks`. Hourly, and once at every scheduling
   * boot so a fresh deploy does not list on an empty `group_ranks` for an
   * hour. Not a notification; here for the reason `theta.mail` gives above.
   */
  groupRank: "theta.group-rank",
  /**
   * Mail the mandatory-verification announcement to everybody unverified
   * (OSO-1577) — `verification-announcement.ts`. Enqueued once per
   * announced date by an admin's button, never cron'd, `retryLimit: 0`.
   */
  verificationAnnouncement: "theta.verification-announcement",
  /**
   * Run the kept joins and launch-page groups of anybody who is verified and
   * still has some (OSO-1577) — `held-sweep.ts`. Every ten minutes; the
   * backstop for a completion interrupted after its verification committed.
   */
  completeHeld: "theta.complete-held",
  /**
   * End the calls nobody answered and the ones whose LiveKit room is gone
   * (OSO-1655, experiment `calls`) — `call-sweep.ts`. Every minute.
   */
  callSweep: "theta.call-sweep",
  /**
   * The operator's morning mail: every feedback and request for the
   * verification meeting since the last one (`notifications/operator-digest.ts`).
   * Weekdays at 08:30.
   */
  operatorDigest: "theta.operator-digest",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface EnqueueOptions {
  /** Do not run before this many seconds have passed. */
  startAfterSeconds?: number;
  /** pg-boss's per-key dedupe; the data export uses it against a double submit. */
  singletonKey?: string;
  /**
   * On a queue with a singleton key (`SINGLETON_KEYS`, worker.ts): when the
   * send is dropped because the key already has a job waiting, move that
   * job's start up to this send's, if it is later. A come-back that must run
   * in a minute is not then held for an hour by a job queued for later.
   */
  pullEarlier?: boolean;
  retryLimit?: number;
  /**
   * pg-boss's debounce with `singletonKey`: at most one job per key per this
   * many seconds, started after the window, so it runs after every send in it.
   */
  debounceSeconds?: number;
  /** How long one run may take before pg-boss fails it. Its default is 15 minutes. */
  expireInSeconds?: number;
  /**
   * pg-boss fetches higher first (`ORDER BY priority desc, created_on`); the
   * default is 0. The mail outbox uses it so a login code is not queued behind
   * a fan-out — `URGENT_MAIL_KINDS` in `mail/outbox.ts`.
   */
  priority?: number;
}

export interface JobQueue {
  /**
   * `false` when the queue dropped the job as a duplicate (a pg-boss singleton
   * key already pending); anything else means it was enqueued, or that the
   * queue does not say.
   */
  send(
    queue: QueueName,
    data: Record<string, unknown>,
    options?: EnqueueOptions,
  ): Promise<boolean | void>;
  /**
   * The same send, written by `ctx`'s transaction: see `enqueueInTx`. Only the
   * real queue has one. For any other, `enqueueInTx` sends once the
   * transaction has committed, which is what a test double can observe of it.
   */
  sendInTx?(
    ctx: DataContext,
    queue: QueueName,
    data: Record<string, unknown>,
    options?: EnqueueOptions,
  ): Promise<boolean | void>;
  /** Many jobs on one queue in one statement, all with the same start. */
  sendMany(
    queue: QueueName,
    items: Record<string, unknown>[],
    options?: Pick<EnqueueOptions, "startAfterSeconds" | "pullEarlier">,
  ): Promise<void>;
}

/** Drops work, loudly, once per queue. The default until pg-boss is started. */
export class UnconfiguredQueue implements JobQueue {
  private warned = new Set<string>();
  private reported = new Set<string>();

  /**
   * Dropped too, and REPORTED, once per queue per process: a caller of
   * `enqueueInTx` was promised a job that exists if its write does.
   */
  async sendInTx(_ctx: DataContext, queue: QueueName): Promise<void> {
    if (!this.reported.has(queue)) {
      this.reported.add(queue);
      reportError(
        new Error(`${queue}: enqueueInTx with no queue configured; the job is dropped`),
        { where: "queue:unconfigured" },
      );
    }
    return this.send(queue);
  }

  async sendMany(queue: QueueName): Promise<void> {
    return this.send(queue);
  }

  async send(queue: QueueName): Promise<void> {
    if (this.warned.has(queue)) return;
    this.warned.add(queue);
    // eslint-disable-next-line no-console
    console.warn(
      `[theta-jobs] ${queue} was enqueued but no queue is configured; the work is dropped.`,
    );
  }
}

/** Remembers everything. Tests install this and read `jobs`. */
export class RecordingQueue implements JobQueue {
  readonly jobs: {
    queue: QueueName;
    data: Record<string, unknown>;
    options?: EnqueueOptions | undefined;
  }[] = [];

  async send(
    queue: QueueName,
    data: Record<string, unknown>,
    options?: EnqueueOptions,
  ): Promise<void> {
    this.jobs.push({ queue, data, options });
  }

  async sendMany(
    queue: QueueName,
    items: Record<string, unknown>[],
    options?: Pick<EnqueueOptions, "startAfterSeconds" | "pullEarlier">,
  ): Promise<void> {
    for (const data of items) this.jobs.push({ queue, data, options });
  }

  clear(): void {
    this.jobs.length = 0;
  }

  /** Everything sent to one queue, oldest first. */
  for(queue: QueueName): Record<string, unknown>[] {
    return this.jobs.filter((j) => j.queue === queue).map((j) => j.data);
  }
}

let current: JobQueue = new UnconfiguredQueue();

export function setJobQueue(queue: JobQueue): void {
  current = queue;
}

export function jobQueue(): JobQueue {
  return current;
}

export function enqueueMany(
  queue: QueueName,
  items: Record<string, unknown>[],
  options?: Pick<EnqueueOptions, "startAfterSeconds" | "pullEarlier">,
): Promise<void> {
  if (items.length === 0) return Promise.resolve();
  return current.sendMany(queue, items, options);
}

export function enqueue(
  queue: QueueName,
  data: Record<string, unknown>,
  options?: EnqueueOptions,
): Promise<boolean | void> {
  return current.send(queue, data, options);
}

/**
 * ENQUEUE AS PART OF `ctx`'s TRANSACTION.
 *
 * The job row is written by the transaction itself, so it exists exactly when
 * the transaction's other writes do: rolled back, there is no job; committed,
 * there is one, and no worker can see it earlier. What it costs:
 *
 * - A failure to enqueue is a failed statement in the caller's transaction,
 *   which Postgres then aborts. That is the point, and it means this is for
 *   work the write is not complete without. An unknown queue is refused
 *   before any statement is sent.
 * - A send with a `singletonKey` or `debounceSeconds` waits for another open
 *   transaction holding the same slot, and holds it until its own ends. Two
 *   such transactions that also take another lock in the opposite order
 *   deadlock (40P01, one is aborted). So a transaction makes at most ONE
 *   keyed or debounced `enqueueInTx`, as its LAST statement, or the send
 *   stays on the post-commit path.
 * - "Now" is the transaction's start: `startAfterSeconds` counts from there,
 *   and two jobs sent in one transaction have the same `created_on`, so
 *   pg-boss hands them out in no particular order. A debounce mixes clocks:
 *   its slot is cut from the transaction's start, its moved start time from
 *   this process's clock.
 *
 * WHEN IT IS NOT TRANSACTIONAL, the job is sent once the transaction has
 * committed instead, as `afterCommit` callers send theirs: when the request
 * role could not be granted INSERT on the queue's tables (reported at boot,
 * `grantEnqueueToRequestRole`; from a savepoint it then throws, before any
 * statement, see `PgBossQueue.sendInTx`), and for a test double. With NO queue
 * configured (a web process whose queue would not open, `THETA_JOBS=off`, a
 * tool) the job is dropped and reported, as `enqueue` drops it with a
 * warning. Every caller that moves here inherits that.
 */
export function enqueueInTx(
  ctx: DataContext,
  queue: QueueName,
  data: Record<string, unknown>,
  options?: EnqueueOptions,
): Promise<boolean | void> {
  const queued = current;
  if (queued.sendInTx) return queued.sendInTx(ctx, queue, data, options);
  const send = async () => void (await queued.send(queue, data, options));
  return afterCommit(ctx.tx, send) ? Promise.resolve() : send();
}
