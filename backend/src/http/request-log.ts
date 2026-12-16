import type { FastifyInstance } from "fastify";
import { appPlatform } from "./app-platform.ts";

/**
 * ONE LOG LINE PER REQUEST, written when the response has gone out.
 *
 * Fastify's own request logging writes two lines per request: "incoming
 * request" (the `req`) and "request completed" (the `res` and the time).
 * Together they are nearly all of the backend's output, and half of it is the
 * first line, which says nothing the second could not. `logController` in
 * server.ts turns both off and this writes the one line that is left, with
 * what the first line had and four things neither had:
 *
 *   userId   the signed-in member, or absent. Without it a support case
 *            ("MitID fails every time") could only be matched by IP address.
 *   route    the route TEMPLATE (`/api/v1/groups/:ref`), so a query can group
 *            by endpoint without parsing urls.
 *   ms       the same `elapsedTime` Fastify's line carried as `responseTime`.
 *   platform `ios` or `android` for a request from the app, absent otherwise
 *            (`appPlatform`), so a flow can be split by platform (MitID in the
 *            app: does Android finish as often as iOS?).
 *
 * `req` goes through the logger's own serializer (server.ts), so the url keeps
 * its sensitive query parameters stripped by `redactQuery`.
 *
 * THE KUBELET'S PROBES ARE NOT LOGGED WHEN THEY PASS: every pod answers
 * `/health` and `/health/live` every few seconds and a passing probe is not
 * news. A failing one is, so anything but a 2xx is still written.
 *
 * Registered on the root, so it sees every route; onResponse, so the status is
 * final. A request whose client hung up mid-handler never reaches onResponse
 * and is not logged here; the "slow request" line (request-metrics.ts) covers
 * the slow ones of those.
 */
const PROBES = new Set(["/health", "/health/live"]);

export function installRequestLog(app: FastifyInstance): void {
  app.addHook("onResponse", async (request, reply) => {
    const status = reply.statusCode;
    if (status < 300 && PROBES.has(request.routeOptions.url ?? "")) return;
    const fields = {
      req: request,
      res: { statusCode: status },
      route: request.routeOptions.url ?? "unmatched",
      ms: Math.round(reply.elapsedTime * 10) / 10,
      ...(request.authUser ? { userId: request.authUser.id } : {}),
      ...withPlatform(request.headers["user-agent"]),
    };
    if (status >= 500) request.log.error(fields, "request completed");
    else request.log.info(fields, "request completed");
  });
}

function withPlatform(userAgent: string | undefined): { platform?: string } {
  const platform = appPlatform(userAgent);
  return platform ? { platform } : {};
}
