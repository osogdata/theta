import { config } from "./config.ts";
import { startAdaptivePollFloor } from "./http/adaptive-poll-floor.ts";
import { startKeyProviderProbe } from "./crypto/dm/kek.ts";
import { checkMigrationsAtBoot } from "./db/migrations-check.ts";
import { renderMetrics, startRuntimeMetrics } from "./lib/metrics.ts";
import { startMetricsServer } from "./lib/metrics-server.ts";
import { startOutboundMetrics } from "./lib/outbound-metrics.ts";
import { prepareDummyHash } from "./auth/password.ts";
import { passwordWorkSizing } from "./auth/password-work.ts";
import { checkMitidAtBoot } from "./modules/auth/env.ts";
import { closeEmailTransport, selectTransport } from "./modules/mail/index.ts";
import {
  startNotificationJobs,
  stopNotificationJobs,
} from "./modules/notifications/index.ts";
import { retryQueueBoot } from "./modules/notifications/boot-retry.ts";
import { reportError, startErrorTracking, stopErrorTracking } from "./sentry.ts";
import { buildServer } from "./server.ts";

/**
 * Process entry point. Run with:
 *   node --experimental-strip-types src/index.ts
 * (or `pnpm dev`, which is the same thing with --watch).
 *
 * Everything that can fail at boot — a missing env var, an unreachable
 * database — fails HERE, loudly, before the port is bound. A process that
 * accepts connections it cannot serve is worse than one that never started.
 *
 * THE QUEUE IS STARTED HERE AND NOWHERE ELSE. `buildServer()` stays pure — the
 * test suite builds it hundreds of times and must never open pg-boss, connect
 * on a second pool or install a cron schedule. So the background workers are
 * the entry point's job, gated by `THETA_JOBS` (all | enqueue | off). Without
 * it the entire notifications job system — push sends, the bundled email
 * sender, the hourly digest, event reminders, temp-ban expiry, the member
 * snapshot and the broadcast fan-out — is registered code that nothing ever
 * runs.
 */
const cfg = config();

/**
 * BEFORE the server is built, so a crash while wiring it up is reported too.
 * A no-op without SENTRY_DSN — see src/sentry.ts.
 */
const errorTracking = startErrorTracking("web");

// The scrape endpoint (latency, queue waits, runtime, DM counters — see
// src/lib/metrics.ts) and the once-a-minute OpenBao probe behind the "backend
// cannot reach OpenBao" alert. Both are no-ops by default (METRICS_PORT=0,
// local provider): nothing collects or subscribes without a scraper.
if (cfg.METRICS_PORT > 0) {
  startRuntimeMetrics();
  startOutboundMetrics();
  startMetricsServer(cfg.METRICS_PORT, renderMetrics);
}
startKeyProviderProbe();
// THETA_POLL_FLOOR_ADAPTIVE: a no-op unless it is on (src/http/adaptive-poll-floor.ts).
startAdaptivePollFloor();
const app = await buildServer();

/**
 * Set by the FIRST signal, and read in two places — see both notes below.
 * A shutdown is not restartable, so the second signal has nothing to add.
 */
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  /**
   * ONE SHUTDOWN, however many signals arrive. Armed from the first
   * millisecond, this handler now catches the SIGINT-then-SIGTERM a terminal
   * sends, and the second SIGTERM systemd sends after `TimeoutStopSec` — and
   * two concurrent runs of the body below would close the server twice and
   * race two `process.exit`es with different codes.
   */
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "shutting down");
  try {
    await app.close();
    await stopNotificationJobs();
    await closeEmailTransport();
    // Last: an error raised by any of the three above is still worth sending.
    await stopErrorTracking();
    process.exit(0);
  } catch (err) {
    /**
     * REPORTED, like `src/worker.ts`'s shutdown does. This branch became far
     * more reachable when the handler moved above the boot — `shutdown()` can
     * now race `listen()` and close a half-built queue — and a web process
     * that fails to shut down cleanly has no other way of saying so: the log
     * line dies with the pod. `stopErrorTracking()` last, so the event is
     * flushed before the exit that follows it.
     */
    app.log.error({ err }, "shutdown failed");
    reportError(err, { where: "web-shutdown" });
    await stopErrorTracking();
    process.exit(1);
  }
}

/**
 * ARMED BEFORE THE QUEUE OPENS AND BEFORE THE PORT IS BOUND — OSO-667.
 * (Before those two. Not before everything — see the last paragraph.)
 *
 * Node's default action for SIGTERM terminates the process, and it applies
 * until the listener exists. These two lines used to sit below the
 * `startNotificationJobs()` block, which on a cold database is pg-boss's own
 * migration plus eight `createQueue`s — seconds — so a pod signalled inside
 * its boot window died hard rather than shutting down. `src/worker.ts` had
 * the same shape and it is what made its entrypoint test flaky; see the long
 * note there.
 *
 * Both halves of `shutdown` are safe this early: Fastify's `close()` is
 * defined on an instance that has not listened yet, and
 * `stopNotificationJobs()` stops the queue instance from the moment it is
 * constructed rather than from the moment it is ready (see that function).
 *
 * NOT FROM THE FIRST INSTRUCTION, and the gap is worth naming rather than
 * rounding off: `shutdown` closes over `app`, so this cannot be armed above
 * `await buildServer()`, and a SIGTERM during plugin registration still hard-
 * kills the process. That window is bounded by local work — no database, no
 * network — where the one this moves the handler above is pg-boss's migration
 * and sixteen round trips. Closing it too would mean an `app` that may be
 * undefined in the handler, which is a worse trade for a shorter window.
 */
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

app.log.info(
  { enabled: errorTracking, environment: cfg.sentry?.environment, release: cfg.THETA_BUILD },
  errorTracking ? "error tracking enabled" : "error tracking off (no SENTRY_DSN)",
);

// Say, once, at boot, what will happen to an email. The blocker this replaced
// was mail that went nowhere with nothing to show for it; a service that can
// only log its mail should say so on the first line of its log, not in the
// 400th.
app.log.info(
  {
    transport: selectTransport().reason,
    enabled: cfg.THETA_EMAILS_ENABLED,
    from: cfg.THETA_EMAIL_FROM,
    replyTo: cfg.THETA_EMAIL_REPLY_TO,
    links: cfg.frontendUrl,
  },
  cfg.THETA_EMAILS_ENABLED ? "mail enabled" : "mail DISABLED (THETA_EMAILS_ENABLED=0)",
);

// Once, at boot, before a member finds out the hard way — OSO-567.
checkMitidAtBoot(app.log);

// Unset on purpose on some deployments: GET /places/search then answers 503 without paging anyone.
if (!cfg.DATAFORSYNINGEN_TOKEN) {
  app.log.warn("DATAFORSYNINGEN_TOKEN unset: address search (GET /places/search) answers 503 placesUnavailable");
}

// Before the first query does it for us, as a 500 three layers down.
await checkMigrationsAtBoot(app.log);

if (cfg.THETA_JOBS !== "off") {
  const work = cfg.THETA_JOBS === "all";
  try {
    await startNotificationJobs({ work, schedule: work });
    app.log.info({ mode: cfg.THETA_JOBS }, "background jobs started");
  } catch (err) {
    /**
     * A queue that will not open is a real failure, but not one that should
     * take the API down with it: reads and writes keep working and only the
     * deferred delivery is lost. Loud, not fatal.
     *
     * UNLESS WE ASKED IT TO STOP — OSO-667, the same guard `src/worker.ts`
     * has on its own boot. `shutdown()` closes pg-boss's pool, so whatever of
     * the boot is still in flight rejects — and a boot that noticed the stop
     * itself throws on purpose. Logging either as "background jobs failed to
     * start" would put an error in the log of every rolling restart that
     * happens to catch a pod booting, and the one thing worse than a silent
     * failure is an alarm that is usually wrong.
     */
    if (!shuttingDown) {
      app.log.error({ err }, "background jobs failed to start; retrying in the background");
      // Not awaited: the API comes up meanwhile. See boot-retry.ts.
      void stopNotificationJobs()
        .catch(() => undefined)
        .then(() =>
          retryQueueBoot({
            start: () => startNotificationJobs({ work, schedule: work }),
            release: stopNotificationJobs,
            stopping: () => shuttingDown,
            log: app.log,
          }),
        )
        .catch((retryErr: unknown) => reportError(retryErr, { where: "queue-boot-retry" }));
    }
  }
}

/**
 * DO NOT OPEN THE PORT WE ARE IN THE MIDDLE OF CLOSING — OSO-667.
 *
 * Arming the handler above the queue boot means `shutdown()` can now run
 * while this module is still suspended inside `await startNotificationJobs()`.
 * It calls `app.close()` first and then has three more awaits to get through
 * (the queue's graceful drain, the mail transport, Sentry's flush), which is
 * easily long enough for the boot to resume and reach this line — and
 * `listen()` on a closed instance throws `FST_ERR_REOPENED_CLOSE_SERVER`, so
 * the catch below would turn a clean SIGTERM into `exit 1`. Under
 * `Restart=on-failure` that is a drain recorded as a crash and answered with a
 * restart.
 */
if (!shuttingDown) {
  try {
    // OSO-1616: what the password work limiter was sized from, and the dummy
    // hash made before the first request can need it.
    app.log.info(passwordWorkSizing, "password work limiter");
    // Not worth failing the boot over: the first miss makes it instead.
    await prepareDummyHash().catch((err: unknown) => app.log.warn({ err }, "dummy password hash not made at boot"));
    await app.listen({ port: cfg.PORT, host: cfg.HOST });
  } catch (err) {
    /**
     * AND THE SAME GUARD AGAIN, because the check above is not enough on its
     * own: a SIGTERM delivered after it passes but while `listen()` is still
     * binding runs `shutdown()`'s `await app.close()` alongside it, `listen()`
     * rejects, and this would answer a clean stop with `exit 1` — the outcome
     * the four lines above exist to prevent — plus a second concurrent
     * `stopErrorTracking()`. `shutdown()` owns the exit code whenever it is
     * running.
     */
    if (!shuttingDown) {
      app.log.error({ err }, "failed to start");
      await stopErrorTracking();
      process.exit(1);
    }
  }
}
