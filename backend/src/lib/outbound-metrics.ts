import dc from "node:diagnostics_channel";
import { config } from "../config.ts";
import { outboundRequestDuration, statusClass } from "./metrics.ts";
import { isWebPushHost } from "./webpush-endpoint.ts";

/**
 * EVERY OUTBOUND HTTP CALL, TIMED WITHOUT TOUCHING A CALL SITE.
 *
 * Node publishes the life of each client request on diagnostics channels:
 * `undici:request:*` for `fetch()` (OpenBao, Bunny, Expo, MitID via Idura,
 * the LLM, syv.ai, Linear, link previews) and `http.client.*` for `node:http`/`node:https`
 * (the AWS SDK's S3 client against RGW, web-push). Verified on the image's
 * Node 22.23 on 2026-10-13. Subscribing here times all of them, and a new
 * integration is timed the day it lands.
 *
 * The time is start → RESPONSE HEADERS, both stacks alike: for a streamed S3
 * object that is RGW's (and OpenBao's, for the SSE key) latency, not the
 * client's download speed.
 *
 * The label is a TARGET NAME, not a host. Link previews fetch whatever host a
 * member pasted, and a label per host would grow without bound; anything not
 * named below is `other`.
 *
 * Not covered: a `fetch()` that fails to connect publishes nothing on the
 * request channels (no request object is ever created). That failure is an
 * exception at the call site, and Sentry already sees it.
 */
let started = false;

export function startOutboundMetrics(): void {
  if (started) return;
  started = true;

  const fetchStarts = new WeakMap<object, number>();
  dc.subscribe("undici:request:create", (m) => {
    fetchStarts.set((m as { request: object }).request, performance.now());
  });
  dc.subscribe("undici:request:headers", (m) => {
    const { request, response } = m as { request: { origin: string }; response: { statusCode: number } };
    observe(fetchStarts, request, hostOf(request.origin), statusClass(response.statusCode));
  });
  dc.subscribe("undici:request:error", (m) => {
    const { request } = m as { request: { origin: string } };
    observe(fetchStarts, request, hostOf(request.origin), "error");
  });

  const httpStarts = new WeakMap<object, number>();
  dc.subscribe("http.client.request.start", (m) => {
    httpStarts.set((m as { request: object }).request, performance.now());
  });
  dc.subscribe("http.client.response.finish", (m) => {
    const { request, response } = m as { request: { host: string }; response: { statusCode: number } };
    observe(httpStarts, request, request.host, statusClass(response.statusCode));
  });
  dc.subscribe("http.client.request.error", (m) => {
    const { request } = m as { request: { host: string } };
    observe(httpStarts, request, request.host, "error");
  });
}

function observe(starts: WeakMap<object, number>, request: object, host: string, outcome: string): void {
  const t0 = starts.get(request);
  if (t0 === undefined) return;
  starts.delete(request); // an error after the headers must not count twice
  outboundRequestDuration.observe({ target: targetOf(host), outcome }, (performance.now() - t0) / 1000);
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return "";
  }
}

/** The configured services, by their configured host. Built once; config is fixed per process. */
let configured: Map<string, string> | undefined;

function configuredHosts(): Map<string, string> {
  if (configured) return configured;
  const cfg = config();
  configured = new Map();
  const add = (url: string, target: string) => {
    const host = url ? hostOf(url.includes("://") ? url : `https://${url}`) : "";
    if (host) configured!.set(host, target);
  };
  add(cfg.UPLOADS_S3_ENDPOINT, "s3");
  for (const provider of cfg.s3Fallbacks) add(provider.UPLOADS_S3_ENDPOINT, "s3");
  add(cfg.OPENBAO_ADDR, "openbao");
  add(cfg.transcription?.baseUrl ?? "", "syv");
  add(cfg.THETA_LLM_BASE_URL, "llm");
  add(cfg.THETA_EXPO_PUSH_URL, "expo");
  add(cfg.BUNNY_CDN_HOST, "bunny");
  add(cfg.IDURA_DOMAIN ?? "", "mitid");
  add(cfg.livekit?.apiUrl ?? "", "livekit");
  add(cfg.apnsVoip?.url ?? "", "apns");
  return configured;
}

/** Exported for the tests. */
export function targetOf(host: string): string {
  const named = configuredHosts().get(host);
  if (named) return named;
  if (host === "video.bunnycdn.com" || host.endsWith(".b-cdn.net")) return "bunny";
  if (host === "exp.host") return "expo";
  if (host === "api.linear.app") return "linear";
  if (host === "api.resend.com") return "resend";
  // Sentry's own error reports (src/sentry.ts), so they do not crowd `other`.
  if (host.endsWith(".sentry.io")) return "sentry";
  // Web push goes to whichever service the member's browser registered with.
  if (isWebPushHost(host)) return "webpush";
  return "other";
}
