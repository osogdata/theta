/**
 * KEEP TRYING TO OPEN THE QUEUE, IN THE BACKGROUND, UNTIL IT OPENS.
 *
 * A web pod that boots while Postgres is unavailable (a restart, a switchover)
 * fails `startNotificationJobs()`. It used to log that once and serve on with
 * the default `UnconfiguredQueue`, so every request that sends mail failed
 * until the pod happened to be replaced. On 2026-12-09 the primary's
 * switchover did exactly that: signup requests failed with "no job queue
 * configured" (THETA-APP-5D) on pods that had come up a minute too early,
 * while the database itself was back.
 *
 * Retried here instead, with a backoff up to `maxDelayMs`, for as long as it
 * takes. Each failed attempt first releases what it half-opened
 * (`stopNotificationJobs()` reaches it through `starting`), so a retry does not
 * leak a pg-boss pool per attempt.
 *
 * Not a readiness gate, on purpose: the kubelet probes `/health/live`, which
 * must not depend on the database (src/server.ts), because a database problem
 * is every pod's problem and taking them all out of rotation turns it into an
 * outage. A pod without its queue still serves everything that sends no mail.
 */
export interface QueueBootRetry {
  start: () => Promise<unknown>;
  /** Releases a half-opened queue before the next attempt. */
  release: () => Promise<void>;
  /** True once the process is shutting down: stop retrying. */
  stopping: () => boolean;
  log: {
    info: (obj: object, msg: string) => void;
    warn: (obj: object, msg: string) => void;
  };
  initialDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const unrefSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/** Resolves true once the queue is open, false if the process began stopping first. */
export async function retryQueueBoot(opts: QueueBootRetry): Promise<boolean> {
  const { initialDelayMs = 1_000, maxDelayMs = 30_000, sleep = unrefSleep } = opts;
  let delay = initialDelayMs;
  for (let attempt = 2; ; attempt++) {
    await sleep(delay);
    if (opts.stopping()) return false;
    try {
      await opts.start();
      opts.log.info({ attempt }, "background jobs started after retrying");
      return true;
    } catch (err) {
      if (opts.stopping()) return false;
      opts.log.warn({ err, attempt, nextInMs: Math.min(delay * 2, maxDelayMs) }, "background jobs still failing to start; retrying");
      await opts.release().catch(() => undefined);
      if (opts.stopping()) return false;
    }
    delay = Math.min(delay * 2, maxDelayMs);
  }
}
