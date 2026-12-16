import type { Breadcrumb, Event } from "@sentry/nextjs";
import { redactQuery } from "./redactQuery";

const URL_KEYS = ["url", "from", "to", "previous"] as const;

/** Fetch, xhr and navigation breadcrumbs carry full URLs: a position in one is dropped (OSO-1344). */
export function redactBreadcrumb(crumb: Breadcrumb): Breadcrumb {
  const data = crumb.data;
  if (!data) return crumb;
  const next = { ...data };
  for (const key of URL_KEYS) {
    if (typeof next[key] === "string") next[key] = redactQuery(next[key] as string);
  }
  return { ...crumb, data: next };
}

type Loose = { type?: number; data?: { payload?: Record<string, unknown> } };

/**
 * Replay's recorded network and navigation spans name the URL too (`name`,
 * `description`, `data.url`): the same rule, for custom events (type 5).
 */
export function redactReplayEvent<T>(event: T): T {
  const e = event as unknown as Loose;
  const payload = e.type === 5 ? e.data?.payload : undefined;
  if (!payload) return event;
  const next: Record<string, unknown> = { ...payload };
  for (const key of ["name", "description", "message"]) {
    if (typeof next[key] === "string") next[key] = redactQuery(next[key] as string);
  }
  if (next.data && typeof next.data === "object") {
    const d = { ...(next.data as Record<string, unknown>) };
    for (const key of URL_KEYS) if (typeof d[key] === "string") d[key] = redactQuery(d[key] as string);
    next.data = d;
  }
  return { ...e, data: { ...e.data, payload: next } } as unknown as T;
}

/**
 * An error's own record of the page (`request.url`, `query_string`, its
 * `Referer`, the server's `contexts.nextjs.request_path`) and a replay's list
 * of pages (`urls`) carry the page's address too: Begivenheder's
 * place is in it (OSO-2357). The same rule, for every event the browser sends.
 */
export function redactEvent<T extends Event>(event: T): T {
  const request = event.request;
  const urls = (event as { urls?: unknown }).urls;
  // Next's server SDK names the page again, query and all, in its own context.
  const nextjs = event.contexts?.nextjs as { request_path?: unknown } | undefined;
  if (!request && !Array.isArray(urls) && typeof nextjs?.request_path !== "string") return event;
  const next: T = { ...event };
  if (nextjs && typeof nextjs.request_path === "string") {
    next.contexts = { ...event.contexts, nextjs: { ...nextjs, request_path: redactQuery(nextjs.request_path) } };
  }
  if (request) {
    const headers = request.headers ? { ...request.headers } : undefined;
    for (const key of ["Referer", "referer"]) {
      if (headers && typeof headers[key] === "string") headers[key] = redactQuery(headers[key]);
    }
    // The server's record keeps the query apart too (`query_string`): the same rule, read against the page's path.
    const path = (request.url ?? "").split(/[?#]/, 1)[0]!;
    const qs = typeof request.query_string === "string" ? redactQuery(`${path}?${request.query_string}`).split("?")[1] ?? "" : undefined;
    next.request = {
      ...request,
      ...(request.url ? { url: redactQuery(request.url) } : {}),
      ...(headers ? { headers } : {}),
      ...(qs !== undefined ? { query_string: qs } : {}),
    };
  }
  if (Array.isArray(urls)) {
    (next as { urls?: unknown[] }).urls = urls.map((u) => (typeof u === "string" ? redactQuery(u) : u));
  }
  return next;
}
