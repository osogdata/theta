import * as Sentry from "@sentry/nextjs";

import { isClientAbort } from "./lib/client-abort";
import { redactEvent } from "./lib/sentry-redact";
import { sharedOptions } from "./lib/sentry-shared";

/**
 * THE SERVER HALF — Next's own runtime, NOT the Fastify service
 *
 * Two different processes report to Sentry and it is worth being clear about
 * which is which, because a 500 a member sees could come from either:
 *
 *   backend/src/sentry.ts   the Fastify API. Route handlers, jobs, the queue.
 *   THIS FILE               Next's server: server components, the render, the
 *                           `/api/v1` proxy hop, middleware.
 *
 * They are separate deployments with separate failure modes, so they are told
 * apart by the `runtime` tag below rather than merged into one story.
 *
 * `register()` is Next's instrumentation hook, called once per runtime before
 * anything is served. `NEXT_RUNTIME` says which one is asking — Edge cannot
 * run the Node SDK, so each gets its own init even though the options are the
 * same today.
 */
export function register(): void {
  Sentry.init({
    ...sharedOptions,
    initialScope: { tags: { runtime: process.env.NEXT_RUNTIME ?? "nodejs" } },
  });
  // A page's address can hold a place (Begivenheder's `sted`, `lat`/`lng`): no event keeps it (OSO-2357).
  Sentry.getGlobalScope().addEventProcessor(redactEvent);
}

/**
 * THE HOOK THAT CATCHES WHAT A `try` DOES NOT. A server component that throws
 * during render produces the error page and nothing else — no handler of ours
 * runs, because there is no handler of ours in that path. `onRequestError` is
 * Next's own escape hatch for exactly that, and forwarding it is what makes a
 * broken page report itself.
 */
export const onRequestError: typeof Sentry.captureRequestError = (error, request, context) => {
  // A phone that hung up mid-request (THETA-APP-15): nothing of ours failed.
  if (isClientAbort(error)) return;
  return Sentry.captureRequestError(error, request, context);
};
