import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "@prometheus-io/client";
import { renderDmMetrics } from "../crypto/dm/metrics.ts";

/**
 * LATENCY AND WAIT TIMES FOR PROMETHEUS, served with the DM counters by
 * src/lib/metrics-server.ts on METRICS_PORT and scraped by PodMonitor
 * `theta-app` (theta-kube-setup monitoring/monitors.yaml).
 *
 * Traefik already times every request at the edge, per class of path
 * (`theta:request_duration_seconds:*` in theta-kube-setup
 * monitoring/alerts.yaml). That says THAT the API is slow; these say WHERE:
 * which route, which outbound call, which queue, and whether the event loop
 * itself was stuck.
 *
 *   theta_http_request_duration_seconds      per route TEMPLATE, never the raw
 *                                            URL (that would be a series per
 *                                            post id)
 *   theta_outbound_request_duration_seconds  per target: s3, openbao, bunny, …
 *                                            (src/lib/outbound-metrics.ts)
 *   theta_job_wait_seconds                   due → picked up, per queue
 *   theta_job_duration_seconds               picked up → settled, per queue
 *   theta_queue_jobs                         per queue and state, worker only
 *                                            (modules/notifications/worker.ts)
 *   theta_video_outcomes_total               per host and outcome (OSO-1450)
 *   theta_video_ready_seconds                upload stored → playable, per host
 *   theta_uploads_processing_oldest_seconds  local queue only, worker only
 *   theta_transcode_scratch_bytes            the job's /tmp use, worker only
 *   theta_bunny_videos_left                  host=bunny rows per status, worker
 *                                            only (OSO-1450 stage 4)
 *   theta_client_video_*                     what the PLAYER saw: startup, failed
 *                                            starts, stalls, seconds played, per
 *                                            platform (OSO-1616 #20; fed by
 *                                            POST /api/v1/client-metrics)
 *   theta_active_users                       people seen per window, worker only
 *   nodejs_eventloop_lag_*, nodejs_gc_*, …   the library's defaults, entry
 *                                            points only (startRuntimeMetrics)
 *
 * ONE REGISTRY PER PROCESS, at module scope. The test suite builds the server
 * hundreds of times; a metric constructed per build would throw on the second
 * ("already registered"). Observing into it from tests is harmless.
 */
export const registry = new Registry();

/**
 * Upper bounds in seconds. Fine at the bottom, where the API lives (p50 30 ms
 * on 2026-10-13), and up to 10 s, past which "slow" no longer needs a finer
 * answer. Fourteen series (11 buckets, +Inf, sum, count) per route, method
 * and status class.
 */
const REQUEST_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export const httpRequestDuration = new Histogram({
  name: "theta_http_request_duration_seconds",
  help: "Time from the request reaching Fastify to its response being ready to send (onSend), per route template.",
  labelNames: ["method", "route", "status_class"] as const,
  buckets: REQUEST_BUCKETS,
  registers: [registry],
});

export const outboundRequestDuration = new Histogram({
  name: "theta_outbound_request_duration_seconds",
  help: "Time from an outbound HTTP request starting to its response headers, per target.",
  labelNames: ["target", "outcome"] as const,
  buckets: REQUEST_BUCKETS,
  registers: [registry],
});

/** Jobs wait seconds to an hour (a backlog after a fan-out), and run up to a transcode's minutes. */
const JOB_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300, 900, 3600];

export const jobWait = new Histogram({
  name: "theta_job_wait_seconds",
  help: "Time from a job becoming due (startAfter) to a worker picking it up, per queue.",
  labelNames: ["queue"] as const,
  buckets: JOB_BUCKETS,
  registers: [registry],
});

export const jobDuration = new Histogram({
  name: "theta_job_duration_seconds",
  help: "Time a job's handler ran, per queue and outcome.",
  labelNames: ["queue", "outcome"] as const,
  buckets: JOB_BUCKETS,
  registers: [registry],
});

/**
 * Request transactions on the read replica, by outcome: `replica` (served
 * there), or the reason it fell back to the primary — `behind` (the instance
 * had not replayed as far as the client had seen, OSO-1924), `write` (the GET
 * wrote: 25006/25P02), `conflict` (a hot-standby recovery conflict cancelled
 * it), `deadlock` (40P01, as with WAL replay during a migration),
 * `unavailable` (no replica to connect to). See src/data/context.ts.
 */
export const replicaTransactions = new Counter({
  name: "theta_db_replica_transactions_total",
  help: "GET/HEAD request transactions on the read replica, by outcome (replica, or the fallback reason).",
  labelNames: ["outcome"] as const,
  registers: [registry],
});

/**
 * GET/HEAD session lookups the in-process cache answered (`hit`) or sent to
 * the database (`miss`: not cached, expired, or a last-seen stamp was due).
 * Requests that never consult it (writes, `GET /me`, cache off) are not
 * counted. See src/auth/session-cache.ts.
 */
export const sessionCacheLookups = new Counter({
  name: "theta_session_cache_lookups_total",
  help: "GET/HEAD session lookups answered by the in-process session cache (hit) or by the database (miss).",
  labelNames: ["outcome"] as const,
  registers: [registry],
});
for (const outcome of ["hit", "miss"]) sessionCacheLookups.inc({ outcome }, 0);

export const slowRequests = new Counter({
  name: "theta_http_slow_requests_total",
  help: "Requests slower than SLOW_REQUEST_MS, each also logged at warn with its route.",
  labelNames: ["route"] as const,
  registers: [registry],
});

export interface QueueCounts {
  name: string;
  queuedCount: number;
  deferredCount: number;
  activeCount: number;
}

let queueSource: (() => Promise<QueueCounts[]>) | undefined;

/**
 * Where theta_queue_jobs reads from: pg-boss's `getQueues()`, set by the
 * process that WORKS the queues (modules/notifications/worker.ts) and cleared
 * when it stops. The web pods enqueue only and leave it unset, so the backlog
 * is reported once, not once per pod.
 */
export function setQueueSource(source: (() => Promise<QueueCounts[]>) | undefined): void {
  queueSource = source;
}

/**
 * Jobs per queue and state, read at scrape time. pg-boss's supervisor
 * refreshes these counts every 60 s, so this costs one small query and lags
 * by up to a minute.
 *   ready     due and not picked up — the backlog the wait histogram is about
 *   deferred  not due yet (a scheduled reminder, a retry backing off)
 *   active    being worked
 * A failed read leaves the gauge empty for that scrape rather than failing it.
 */
new Gauge({
  name: "theta_queue_jobs",
  help: "Jobs per pg-boss queue and state (ready, deferred, active), as of pg-boss's last count.",
  labelNames: ["queue", "state"] as const,
  registers: [registry],
  async collect() {
    if (!queueSource) return;
    let queues: QueueCounts[];
    try {
      queues = await queueSource();
    } catch (err) {
      this.reset();
      // eslint-disable-next-line no-console
      console.error(`[theta-metrics] queue counts: ${(err as Error).message}`);
      return;
    }
    this.reset();
    for (const q of queues) {
      this.set({ queue: q.name, state: "ready" }, Math.max(0, q.queuedCount - q.deferredCount));
      this.set({ queue: q.name, state: "deferred" }, q.deferredCount);
      this.set({ queue: q.name, state: "active" }, q.activeCount);
    }
  },
});

/**
 * HOW EACH VIDEO ENDED — OSO-1450. Counted by whoever won the row's one
 * transition (`observeVideoSettled` in modules/uploads/transcode.ts), so a
 * redelivered job or a duplicate webhook never counts twice.
 *   ready    playable; `refused` the file could not be made playable and the
 *   member was told; `failed` lost (the stuck sweep, or Bunny said so).
 * The queue's depth, wait and run time are NOT repeated here: they are
 * `theta_queue_jobs`, `theta_job_wait_seconds` and `theta_job_duration_seconds`
 * with `queue="theta.transcode"`.
 */
export const videoOutcomes = new Counter({
  name: "theta_video_outcomes_total",
  help: "Videos that left processing, per host (local, bunny) and outcome (ready, refused, failed).",
  labelNames: ["host", "outcome"] as const,
  registers: [registry],
});
// Every series exists from the start, at 0. A counter series born at 1 by the
// first failure after a restart shows no `increase()`, and the failure alerts
// would miss it (review of #896).
for (const host of ["local", "bunny"]) {
  for (const outcome of ["ready", "refused", "failed"]) videoOutcomes.inc({ host, outcome }, 0);
}

/**
 * TIME UNTIL SENT, server side: the row is created once the last byte is
 * stored, and this is observed when the row turns `ready` (OSO-1450). The
 * spec's target is 15-30 s for a one-minute clip, Bunny's measured median was
 * 85 s, so the buckets are fine there and coarse past ten minutes.
 *
 * Bunny rows are observed too, but from a different start: a Bunny row is
 * created by the TUS ticket, BEFORE the bytes travel, so `host="bunny"`
 * includes the upload itself and is an upper bound on the comparable number.
 */
export const videoReadySeconds = new Histogram({
  name: "theta_video_ready_seconds",
  help: "Time from a video upload being stored to it being playable, per host.",
  labelNames: ["host"] as const,
  buckets: [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 1200, 1800, 3600],
  registers: [registry],
});

let processingSource: (() => Promise<number | null>) | undefined;

/**
 * Where theta_uploads_processing_oldest_seconds reads from — set by the worker
 * process, like `setQueueSource`, so the age is reported once and not per pod.
 */
export function setProcessingSource(source: (() => Promise<number | null>) | undefined): void {
  processingSource = source;
}

/**
 * The age of the oldest upload waiting on our processing (local, not still
 * receiving bytes; `uploadsRepo.oldestProcessingAge`), read at scrape time.
 * 0 when nothing waits, so `> 600` is "a video has waited ten minutes".
 */
new Gauge({
  name: "theta_uploads_processing_oldest_seconds",
  help: "Age of the oldest local upload waiting on processing (0 when none).",
  registers: [registry],
  async collect() {
    this.reset();
    if (!processingSource) return;
    try {
      this.set((await processingSource()) ?? 0);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[theta-metrics] processing ages: ${(err as Error).message}`);
    }
  },
});

let scratchSource: (() => Promise<number>) | undefined;

/** Where theta_transcode_scratch_bytes reads from — the worker, like the two above. */
export function setScratchSource(source: (() => Promise<number>) | undefined): void {
  scratchSource = source;
}

/**
 * Bytes the transcode job has on local disk right now: the source and the MP4
 * (OSO-1450). The worker's `/tmp` is an `emptyDir` with a `sizeLimit`, which
 * no standard exporter reports usage against, and going over it gets the pod
 * evicted mid-encode; the alert compares this to that limit.
 */
new Gauge({
  name: "theta_transcode_scratch_bytes",
  help: "Bytes in the transcode job's scratch directories under TMPDIR.",
  registers: [registry],
  async collect() {
    this.reset();
    if (!scratchSource) return;
    try {
      this.set(await scratchSource());
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[theta-metrics] scratch bytes: ${(err as Error).message}`);
    }
  },
});

let bunnyLeftSource: (() => Promise<{ status: string; count: number }[]>) | undefined;

/** Where theta_bunny_videos_left reads from — the members' worker, like the three above. */
export function setBunnyLeftSource(
  source: (() => Promise<{ status: string; count: number }[]>) | undefined,
): void {
  bunnyLeftSource = source;
}

/**
 * THE STAGE 4 PROGRESS BAR (OSO-1450): uploads still on Bunny, per status.
 * Every status is set, to 0 when there is none, so "done" is a series reading
 * 0 rather than an absent one. Done means all three are 0 (the spec's "zero
 * `host='bunny'` rows"); `ready` left over once the migration queue has
 * drained is the rows the migration could not move (see the rollout doc).
 */
new Gauge({
  name: "theta_bunny_videos_left",
  help: "Uploads still on Bunny Stream (host=bunny), per status (ready, processing, failed).",
  labelNames: ["status"] as const,
  registers: [registry],
  async collect() {
    this.reset();
    if (!bunnyLeftSource) return;
    try {
      const counts = new Map((await bunnyLeftSource()).map((r) => [r.status, r.count]));
      for (const status of ["ready", "processing", "failed"]) {
        this.set({ status }, counts.get(status) ?? 0);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[theta-metrics] bunny videos left: ${(err as Error).message}`);
    }
  },
});

/**
 * WHAT THE PLAYER SAW — OSO-1616 #20. A fast `/media` answer says nothing about
 * when a video started playing, so the clients measure it and post it to
 * `POST /api/v1/client-metrics` (routes/v1/client-metrics.ts), which observes
 * into these. The data that decides whether self-hosted video needs an HLS
 * ladder (OSO-1616 #22, reviewed in OSO-1649).
 *
 * ONE LABEL, `platform`, FROM A CLOSED LIST. The body is a strict schema of
 * enums and bounded numbers, so a client cannot mint a series; and nothing
 * names a person, a video or a URL.
 *
 *   theta_client_video_start_attempts_total  per outcome: started, failed
 *                                            (an error before the first frame),
 *                                            abandoned (paused or left first)
 *   theta_client_video_startup_seconds       Play pressed → first frame shown
 *   theta_client_video_stall_seconds         each stall after playback began;
 *                                            its _count is the number of stalls
 *   theta_client_video_played_seconds_total  media seconds actually played, the
 *                                            denominator of stalls per minute
 *
 * A client's own pauses and seeks are not stalls; that is decided where it is
 * measured (next-app/lib/videoPlaybackMetrics.ts).
 */
export const CLIENT_PLATFORMS = ["web", "ios", "android"] as const;
export const VIDEO_START_OUTCOMES = ["started", "failed", "abandoned"] as const;

export const clientVideoStartAttempts = new Counter({
  name: "theta_client_video_start_attempts_total",
  help: "Presses of Play on a video that had not started yet, per platform and outcome (started, failed, abandoned).",
  labelNames: ["platform", "outcome"] as const,
  registers: [registry],
});

/** A tenth of a second (cached, close by) to the half minute past which nobody is still waiting. */
export const clientVideoStartupSeconds = new Histogram({
  name: "theta_client_video_startup_seconds",
  help: "Time from Play pressed to the first video frame shown, as the client measured it, per platform.",
  labelNames: ["platform"] as const,
  buckets: [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 30],
  registers: [registry],
});

/** Anything under a quarter second is a hiccup; the question is how many reach seconds. */
export const clientVideoStallSeconds = new Histogram({
  name: "theta_client_video_stall_seconds",
  help: "Duration of each stall (buffering after playback began, not a pause or a seek), per platform.",
  labelNames: ["platform"] as const,
  buckets: [0.25, 0.5, 1, 2, 3, 5, 10, 20, 30],
  registers: [registry],
});

export const clientVideoPlayedSeconds = new Counter({
  name: "theta_client_video_played_seconds_total",
  help: "Media seconds of video actually played, as the client measured it, per platform.",
  labelNames: ["platform"] as const,
  registers: [registry],
});
// At 0 from the start, as `videoOutcomes` above and for its reason.
for (const platform of CLIENT_PLATFORMS) {
  for (const outcome of VIDEO_START_OUTCOMES) clientVideoStartAttempts.inc({ platform, outcome }, 0);
  clientVideoPlayedSeconds.inc({ platform }, 0);
  clientVideoStartupSeconds.zero({ platform });
  clientVideoStallSeconds.zero({ platform });
}

/** "200" → "2xx". A label per status code would multiply every route's series by a dozen. */
export function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

let runtimeStarted = false;

/**
 * Event-loop lag, GC pauses, heap — the "wait" a request spends queued behind
 * other JavaScript, which no per-route timer can show. Called by the two
 * entry points, not by `buildServer()`: the collectors start timers, and the
 * test suite has no use for them.
 */
export function startRuntimeMetrics(): void {
  if (runtimeStarted) return;
  runtimeStarted = true;
  collectDefaultMetrics({ register: registry });
}

/** The whole scrape: this registry, then the DM counters (src/crypto/dm/metrics.ts). */
export async function renderMetrics(): Promise<string> {
  return (await registry.metrics()) + renderDmMetrics();
}

let activeUsersSource:
  | (() => Promise<{ kind: string; window: string; count: number }[]>)
  | undefined;

/** Where theta_active_users reads from: the members' worker, like the four above. */
export function setActiveUsersSource(
  source: (() => Promise<{ kind: string; window: string; count: number }[]>) | undefined,
): void {
  activeUsersSource = source;
}

/**
 * HOW MANY ARE HERE RIGHT NOW: people seen within each window (2m, 5m, 15m,
 * 60m), from `users.last_seen_at` (`dailyStatsRepo.activeUserCounts`), read at
 * scrape time. Counted in the database and reported by ONE process, because a
 * member's requests land on any of the web pods: a per-pod count of distinct
 * users would count the same person once per pod.
 *
 * Added for the launch on 2026-12-04, to read "where are we" against the load
 * test's ceiling. `2m` is "has the app open" (the column is stamped at most
 * once a minute); the wider windows smooth it. `kind="synthetic"` is the load
 * test's accounts (`ActiveKind` in src/data/daily-stats.ts).
 */
new Gauge({
  name: "theta_active_users",
  help: "People (no bots, no review accounts) seen within the window, from users.last_seen_at, per kind (member, synthetic = load test accounts).",
  labelNames: ["kind", "window"] as const,
  registers: [registry],
  async collect() {
    this.reset();
    if (!activeUsersSource) return;
    try {
      for (const { kind, window, count } of await activeUsersSource()) {
        this.set({ kind, window }, count);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[theta-metrics] active users: ${(err as Error).message}`);
    }
  },
});
