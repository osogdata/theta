import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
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
 * final.
 *
 * A CLIENT THAT HUNG UP BEFORE ANY RESPONSE STARTED gets a "client gone" line
 * instead, with the same fields and `aborted: true`, and no status (none went
 * out). It was logged nowhere: a write to a destroyed socket emits no 'finish',
 * so onResponse never runs, and Fastify's `onRequestAbort` fires only while
 * the message is still incomplete, not for a POST whose body was read before
 * the handler started (password-work.ts has the same finding). The app's MitID
 * completion is exactly that POST: the phone is suspended behind the MitID
 * app, the 201 goes to nobody, and the member's verification had no line with
 * their id on it (THETA-APP-24). The raw response's 'close' is the one event
 * every ending has, after 'finish' for an answer that went out and by itself
 * when the socket went first; the line is written for the second case only,
 * so an ordinary request is still logged once. Not once the headers have gone
 * out: a reader scrolling past an image or a video segment mid-download, or
 * a stream of ours failing after its 200, closes the same way, many times a
 * minute, and says nothing a "client gone" line would add.
 */
const PROBES = new Set(["/health", "/health/live"]);

export function installRequestLog(app: FastifyInstance): void {
  const fieldsOf = (request: FastifyRequest, reply: FastifyReply) => ({
    req: request,
    route: request.routeOptions.url ?? "unmatched",
    ms: Math.round(reply.elapsedTime * 10) / 10,
    ...(request.authUser ? { userId: request.authUser.id } : {}),
    ...withPlatform(request.headers["user-agent"]),
  });
  app.addHook("onResponse", async (request, reply) => {
    const status = reply.statusCode;
    if (status < 300 && PROBES.has(request.routeOptions.url ?? "")) return;
    const fields = { ...fieldsOf(request, reply), res: { statusCode: status } };
    if (status >= 500) request.log.error(fields, "request completed");
    else request.log.info(fields, "request completed");
  });
  app.addHook("onRequest", async (request, reply) => {
    reply.raw.once("close", () => {
      if (reply.raw.writableFinished || reply.raw.headersSent) return;
      request.log.warn({ ...fieldsOf(request, reply), aborted: true }, "client gone");
    });
  });
}

function withPlatform(userAgent: string | undefined): { platform?: string } {
  const platform = appPlatform(userAgent);
  return platform ? { platform } : {};
}
