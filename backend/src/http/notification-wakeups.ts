import { Counter, Gauge } from "@prometheus-io/client";
import type { FastifyReply } from "fastify";
import { listenOnPrimary } from "../db/listen.ts";
import { registry } from "../lib/metrics.ts";

/**
 * THE WAKE HUB FOR THE BELL'S LONG-POLL (THETA_NOTIFICATIONS_LONG_POLL).
 *
 * `GET /notifications?ifChanged=…&wait=N` that is unchanged parks here until
 * a notification for that member is written, the wait runs out, the client
 * hangs up or the server shuts down. The signal is drizzle/0226's trigger:
 * `pg_notify('theta_notifications', <user id>)` on every bell-relevant write,
 * from the web pods and the worker alike.
 *
 * ONE LISTEN PER PROCESS, ON THE PRIMARY (`listenOnPrimary` in
 * src/db/listen.ts: DATABASE_URL, the read-write service; a replica never
 * delivers NOTIFY). postgres.js keeps the LISTEN on a dedicated connection of
 * its own (not one of the pool's) and re-issues it after a reconnect, calling
 * `onlisten` again. A notification
 * committed while the connection was down is lost, so every (re)listen wakes
 * EVERY waiter: each re-reads once and answers what it finds.
 *
 * Started lazily, by the first wait with the flag on, so with the flag off
 * this module opens nothing. Until the LISTEN is confirmed a wait returns
 * at once (`unavailable`), and the route answers as it always has.
 *
 * NOTHING HERE HOLDS A DATABASE CONNECTION OR TRANSACTION. The route has
 * finished its `request.data()` before it waits; see the handler.
 */

export const CHANNEL = "theta_notifications";

/**
 * Waiters per process. Each is an open HTTP request and a timer, nothing
 * more; past this the route answers at once, as without the flag, so a crowd
 * degrades to today's polling rather than to an unbounded heap.
 */
export const MAX_WAITERS = 5_000;

/**
 * Why a wait ended.
 *   notify       a notification for this member was written
 *   reconnect    the LISTEN was re-established; anything may have been missed
 *   timeout      the wait ran out
 *   abort        the client hung up
 *   shutdown     the server is closing
 * And why one never started (answered at once):
 *   unavailable  the LISTEN is not up (yet)
 *   full         MAX_WAITERS reached
 */
export type WakeReason =
  | "notify"
  | "reconnect"
  | "timeout"
  | "abort"
  | "shutdown"
  | "unavailable"
  | "full";

type Wake = (reason: WakeReason) => void;

const waiters = new Map<number, Set<Wake>>();
let waiting = 0;
let listening: Promise<unknown> | null = null;
let unlisten: (() => Promise<unknown>) | null = null;
let ready = false;
let closed = false;

const wakeups = new Counter({
  name: "theta_notification_long_poll_wakeups_total",
  help: "Bell long-polls ended (or refused at once), by reason: notify, reconnect, timeout, abort, shutdown, unavailable, full.",
  labelNames: ["reason"] as const,
  registers: [registry],
});

new Gauge({
  name: "theta_notification_long_poll_waiters",
  help: "Bell long-polls parked on this process right now.",
  registers: [registry],
  collect() {
    this.set(waiting);
  },
});

function wakeAll(reason: WakeReason): void {
  for (const set of [...waiters.values()]) {
    for (const wake of [...set]) wake(reason);
  }
}

function onNotify(payload: string): void {
  const set = waiters.get(Number(payload));
  if (!set) return;
  for (const wake of [...set]) wake("notify");
}

function ensureListening(): void {
  if (listening || closed) return;
  listening = listenOnPrimary(CHANNEL, onNotify, () => {
    if (closed) return;
    ready = true;
    wakeAll("reconnect");
  }).then(
    (meta) => {
      // Closed while connecting: drop it straight away.
      if (closed) void meta.unlisten().catch(() => {});
      else unlisten = meta.unlisten;
    },
    () => {
      // Not up: waits keep answering `unavailable`, and the next one retries.
      listening = null;
      ready = false;
    },
  );
}

/**
 * Parks until a notification for `userId` is written, `ms` pass, `signal`
 * aborts or the hub closes. Never rejects.
 */
export function waitForNotification(
  userId: number,
  ms: number,
  signal: AbortSignal,
): Promise<WakeReason> {
  if (closed) return settled("shutdown");
  ensureListening();
  if (!ready) return settled("unavailable");
  if (waiting >= MAX_WAITERS) return settled("full");
  if (signal.aborted) return settled("abort");

  return new Promise<WakeReason>((resolve) => {
    let set = waiters.get(userId);
    if (!set) waiters.set(userId, (set = new Set()));
    const mine = set;
    const wake: Wake = (reason) => {
      if (!mine.delete(wake)) return;
      if (mine.size === 0 && waiters.get(userId) === mine) waiters.delete(userId);
      waiting -= 1;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      wakeups.inc({ reason });
      resolve(reason);
    };
    const onAbort = () => wake("abort");
    const timer = setTimeout(() => wake("timeout"), ms);
    mine.add(wake);
    waiting += 1;
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function settled(reason: WakeReason): Promise<WakeReason> {
  wakeups.inc({ reason });
  return Promise.resolve(reason);
}

/**
 * An AbortSignal that fires when the client hangs up before the response is
 * written: the response closing unfinished is the hang-up, the same test as
 * `GET /search` (OSO-1117). Frees the waiter at once instead of at its timeout.
 */
export function hangUpSignal(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once("close", () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}

/**
 * SHUTDOWN: every waiter answers now (each answers "unchanged"), new waits
 * answer at once, and the LISTEN is dropped. Called from the server's
 * `preClose` hook, so Fastify's close, which waits for in-flight requests,
 * does not wait out a 25 s long-poll. Synchronous and idempotent: the
 * UNLISTEN is not awaited, since the pool's own `end()` closes that
 * connection and a database that is down must not hold the shutdown.
 */
export function closeNotificationWakeups(): void {
  closed = true;
  wakeAll("shutdown");
  listening = null;
  ready = false;
  const drop = unlisten;
  unlisten = null;
  void drop?.().catch(() => {});
}

/**
 * (Re)opens the hub. `buildServer` calls it, so a process that builds a
 * second server after closing the first (the test suite does) can wait again.
 * Starts nothing: the LISTEN still waits for the first long-poll.
 */
export function openNotificationWakeups(): void {
  closed = false;
}

/** Tests and the metric: long-polls parked right now. */
export function waitingNotificationLongPolls(): number {
  return waiting;
}

/** Tests: whether the LISTEN is confirmed. */
export function notificationWakeupsReady(): boolean {
  return ready;
}
