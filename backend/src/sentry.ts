import { isSensitiveKey, redactQuery } from "./http/redact-position.ts";
import * as Sentry from "@sentry/node";

import { config } from "./config.ts";

/**
 * Error tracking — the one thing `LOG_LEVEL` cannot do.
 *
 * A 500 already produces a log line (`src/http/errors.ts`) and a `requestId`
 * the member can quote (`meta.requestId`, spec §1.1). What neither produces is
 * anybody FINDING OUT. The log is on a pod, the member does not report it, and
 * the first sign is somebody mentioning weeks later that a screen "sometimes
 * doesn't work". This module is what closes that gap: the same errors, pushed
 * somewhere that notices them.
 *
 * INERT WITHOUT `SENTRY_DSN`, AND THAT IS THE DEFAULT. No DSN means `init` is
 * never called, and `Sentry.captureException` on an uninitialised SDK is a
 * no-op — so dev boxes, CI and the test suite report nothing without needing a
 * flag of their own. Nothing else in `src/` imports `@sentry/node`; a caller
 * that wants an error reported calls `reportError` below.
 *
 * What is deliberately off:
 *
 * TRACING. `tracesSampleRate` is unset, so performance monitoring is off.
 * Production is ~50 users and a few hundred posts (see the scale note in
 * docs/); there is no latency problem to find, and a trace on every request
 * would be quota spent on graphs nobody has a reason to open. Turning it on is
 * a deliberate act, not a default.
 *
 * PII. `sendDefaultPii` stays false: this service holds Danish members' names,
 * email addresses and private messages, so the default has to be that nothing
 * about a person leaves the cluster. `beforeSend` then removes what the SDK
 * would otherwise attach anyway — see the scrub below, which is the part that
 * must not rot.
 */

/** Reported alongside every event so the two processes are separable. */
export type ProcessRole = "web" | "worker";

let active = false;

/**
 * Call ONCE, as early in an entry point as possible (`src/index.ts`,
 * `src/worker.ts`). Returns whether reporting is on, so the caller can say so
 * in its boot line — a service that silently reports nothing looks identical
 * to one that has nothing to report.
 */
export function startErrorTracking(role: ProcessRole): boolean {
  const cfg = config();
  if (!cfg.sentry) return false;

  Sentry.init({
    dsn: cfg.sentry.dsn,
    environment: cfg.sentry.environment,
    /**
     * `THETA_BUILD` is already the deploy's commit sha (config.ts) and is
     * already what `GET /api/v1/meta` reports as `build`. Reusing it means the
     * release an event is tagged with and the build a member is looking at are
     * the same string, with nothing to keep in sync.
     */
    release: cfg.THETA_BUILD,
    /**
     * This service is `node --experimental-strip-types src/index.ts` — no
     * build step, TypeScript stripped at load. The SDK's ESM loader hooks
     * exist to auto-instrument libraries for TRACING, which is off; leaving
     * them to wrap a module loader that is itself experimental buys nothing
     * and is one more thing that can fail at boot.
     */
    registerEsmLoaderHooks: false,
    /**
     * REQUEST BODIES ARE NEVER CAPTURED (OSO-852). The SDK's default buffers
     * each incoming body ("medium") and attaches it to any event
     * raised while handling it — which on this service means a password, a
     * MitID id token or authorization code. "none" keeps it out of memory;
     * `scrubEvent` deletes it again in case a later default puts it back.
     */
    integrations: [Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" })],
    beforeSend: scrubEvent,
  });

  active = true;
  Sentry.setTag("process", role);
  return true;
}

/** `beforeSend`: strip credentials and request bodies from every event. Exported for the test. */
export function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  /**
   * THE SCRUB. `sendDefaultPii: false` already keeps the SDK from
   * attaching cookies and IPs, but it is a setting, and a setting can be
   * flipped by somebody who wants a username on an event. These three
   * headers are session credentials: `cookie` carries `_t`, which IS the
   * session (see src/auth/session.ts), so an event carrying one is an
   * account takeover sitting in an issue tracker. Deleted unconditionally,
   * after the SDK has finished building the event, so no other setting can
   * put them back.
   */
  const headers = event.request?.headers;
  if (headers) {
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase();
      if (lower === "cookie" || lower === "authorization" || lower === "x-csrf-token") {
        delete headers[name];
      }
    }
  }
  delete event.request?.cookies;
  /**
   * AND THE BODY, for the same reason as the headers: it is where passwords,
   * MitID id tokens (the CPR `sub`) and authorization codes travel. The
   * integration above is told not to capture it; this makes that a property
   * of the event rather than of one setting (OSO-852).
   */
  delete event.request?.data;
  /**
   * Personal query parameters (position, address search) are never stored or logged (OSO-1342): `GET /groups/near`
   * carries it in the query string, which the SDK puts on the event twice.
   */
  const request = event.request;
  if (request) {
    const url = request.url ?? "";
    if (request.url) request.url = redactQuery(request.url);
    const qs = request.query_string;
    if (typeof qs === "string") {
      const redacted = redactQuery(`${url.split(/[?#]/, 1)[0]}?${qs}`);
      const at = redacted.indexOf("?");
      request.query_string = at === -1 ? "" : redacted.slice(at + 1);
    } else if (Array.isArray(qs)) {
      request.query_string = qs.filter(([k]) => !isSensitiveKey(k, url));
    } else if (qs) {
      request.query_string = Object.fromEntries(Object.entries(qs).filter(([k]) => !isSensitiveKey(k, url)));
    }
  }
  /**
   * OUTGOING CALLS CARRY SECRETS IN THE QUERY (OSO-1342): the SDK's fetch
   * integration records every call as an `http` breadcrumb with
   * `data["http.query"]`, which for the address search is the typed address
   * and the provider token. Drop the query from every http breadcrumb.
   */
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.category !== "http" || !crumb.data) continue;
    delete crumb.data["http.query"];
    if (typeof crumb.data.url === "string") crumb.data.url = crumb.data.url.replace(/[?#].*$/s, "");
  }
  /** Drizzle appends `\nparams: <values>` to a failed query's message: personal data. */
  for (const ex of event.exception?.values ?? []) {
    if (typeof ex.value === "string") ex.value = stripQueryParams(ex.value);
  }
  return event;
}

/** Cuts a Drizzle "Failed query" message at its `\nparams:` tail. */
export function stripQueryParams(text: string): string {
  const i = text.indexOf("\nparams:");
  return i === -1 ? text : text.slice(0, i);
}

/**
 * Report an error, with the `requestId` the caller was given.
 *
 * The id is a TAG rather than a note in the message because that is what makes
 * the support path work in one step: a member quotes `req_xk3…` from the error
 * screen, and searching that tag lands on the one event with its stack. It is
 * random per request (`genReqId` in src/server.ts) and identifies nobody.
 *
 * A no-op when error tracking is off, including in the test suite — which is
 * why callers do not have to guard.
 */
export function reportError(
  error: unknown,
  /** `tags`: more of the same, searchable; Sentry refuses a value past 200 characters. */
  context: { requestId?: string; where: string; tags?: Record<string, string> },
): void {
  if (!active) return;
  Sentry.captureException(error, {
    tags: { ...context.tags, request_id: context.requestId, where: context.where },
  });
}

/**
 * Flush pending events on the way down. Sentry batches over HTTP, so a
 * SIGTERM'd process drops whatever has not gone out yet — and the errors most
 * worth having are the ones a crash-then-restart produces.
 *
 * Bounded, and failure is ignored: shutdown must not hang on a reachable-but-
 * slow ingest endpoint.
 */
export async function stopErrorTracking(): Promise<void> {
  if (!active) return;
  try {
    await Sentry.flush(2000);
  } catch {
    // Nothing useful to do here — we are already shutting down.
  }
}
