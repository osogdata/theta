import { redactQuery } from "./http/redact-position.ts";
import { randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { type FastifyContextConfig, type FastifyInstance, LogController } from "fastify";
import { installAuth } from "./auth/plugin.ts";
import { config } from "./config.ts";
import { ANONYMOUS, withData } from "./data/context.ts";
import { pingDatabase } from "./data/health.ts";
import { err as pinoErr } from "pino-std-serializers";
import { installErrorHandler } from "./http/errors.ts";
import { installPasswordWork } from "./auth/password-work.ts";
import { installLocale } from "./http/locale.ts";
import { installNulByteGuard } from "./http/nul.ts";
import { installSurrogateRepair } from "./http/surrogates.ts";
import { installOpenapi } from "./http/openapi.ts";
import { installRateLimit } from "./http/rate-limit.ts";
import { installRequestLog } from "./http/request-log.ts";
import { installRequestMetrics } from "./http/request-metrics.ts";
import { closeNotificationWakeups, openNotificationWakeups } from "./http/notification-wakeups.ts";
import { isInteropEnabled } from "./modules/interop/flag.ts";
import { compatUploadRoutes } from "./routes/compat-uploads.ts";
import { oidcRoutes } from "./routes/oidc.ts";
import { verificationHookRoutes } from "./routes/hooks-verification.ts";
import { bunnyWebhookRoutes } from "./routes/webhooks/bunny.ts";
import { livekitWebhookRoutes } from "./routes/webhooks/livekit.ts";
import { apiV1Routes } from "./routes/v1/index.ts";

/**
 * The Fastify app factory. `buildServer()` returns a fully wired instance that
 * has NOT started listening — `src/index.ts` boots it, and the tests drive it
 * with `app.inject()` so nothing has to bind a port.
 *
 * ORDER MATTERS, top to bottom:
 *   1. content-type parsers  — the form parser must exist before any route.
 *   2. cookie                — auth reads request.cookies in an onRequest hook.
 *   3. CORS                  — must see the request before anything rejects it.
 *   4. auth (direct call)    — decorators + session/CSRF hooks on the ROOT.
 *   5. error handler         — one failure shape for everything above and below.
 *   6. rate limiter          — an onRequest hook, so it must come AFTER auth's
 *                              (its key is request.viewer) and after the error
 *                              handler. Registered on the root with
 *                              `global: true`, which is what makes it cover
 *                              /api/v1 AND the one surviving compatibility
 *                              path without either having to opt in (D19).
 *   7. NUL-byte guard        — preValidation, so the body is parsed and every
 *                              route inherits it. Must be after the error
 *                              handler is installed so its 400 gets the one
 *                              error shape.
 *   8. openapi + /api/v1     — @fastify/swagger's onRoute hook must be
 *                              installed before any route it should see, and
 *                              the v1 scope carries its own compilers and
 *                              error handler.
 *   9. `GET /uploads/*`      — the one compatibility path Step 4 kept. On the
 *                              ROOT, so it inherits the session hooks, the
 *                              error handler and the rate limiter, and nothing
 *                              from the v1 scope. See
 *                              src/routes/compat-uploads.ts for why it is
 *                              still here and what has to be measured before
 *                              it can go.
 */
/**
 * Error serializer for the logs: pino's own `err` serializer (what Fastify
 * uses by default), with the Drizzle bound values removed from its OUTPUT.
 * `DrizzleQueryError` carries them in its message (`\nparams: ...`) and in a
 * `params` property: a position, an address, a name. Each `\nparams:` block
 * is cut up to the next segment (`caused by:` or a stack frame), so cause text
 * after it survives (OSO-1342).
 */
const PARAMS_BLOCK = /\nparams:[\s\S]*?(?=\ncaused by:|\n {4}at |$)/g;

function scrubSerialized(out: Record<string, unknown>): Record<string, unknown> {
  delete out.params;
  for (const key of ["message", "stack"]) {
    if (typeof out[key] === "string") out[key] = (out[key] as string).replace(PARAMS_BLOCK, "");
  }
  if (Array.isArray(out.aggregateErrors)) {
    out.aggregateErrors = out.aggregateErrors.map((e) =>
      e && typeof e === "object" ? scrubSerialized(e as Record<string, unknown>) : e,
    );
  }
  return out;
}

export function serializeErr(error: unknown): unknown {
  const out = pinoErr(error as Error) as Record<string, unknown> | null;
  return out && typeof out === "object" ? scrubSerialized(out) : out;
}

export interface RegisteredRoute {
  method: string;
  url: string;
  config: FastifyContextConfig;
}

declare module "fastify" {
  interface FastifyInstance {
    readonly routeTable: readonly RegisteredRoute[];
  }
}

export async function buildServer(opts: { logStream?: NodeJS.WritableStream } = {}): Promise<FastifyInstance> {
  const cfg = config();

  const app = Fastify({
    logger: {
      level: opts.logStream ? "info" : cfg.LOG_LEVEL,
      ...(opts.logStream ? { stream: opts.logStream } : {}),
      // Fastify's default req serializer, with the position stripped from the url.
      serializers: {
        err: serializeErr as never,
        req: (req) => ({
          method: req.method,
          url: redactQuery(req.url),
          version: req.headers?.["accept-version"] as string,
          host: req.host,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort as number,
        }),
      },
    },
    /**
     * Behind Caddy/nginx: without this, request.ip is the proxy and every
     * session row records the same address. With `true` it was the other
     * failure — the LEFTMOST `X-Forwarded-For` entry, which the CLIENT writes,
     * so D19's per-origin auth bucket had a key the attacker chose. Only our
     * own edge is trusted now; see src/auth/trust-proxy.ts, which is also
     * where `TRUST_PROXY` is documented.
     *
     * WHAT THIS SETTING CANNOT DO, stated here because this is where an
     * operator looks: it decides WHICH HOP may speak for the client, not
     * WHETHER THAT HOP IS OURS. A request handed to us from a trusted hop that
     * did not append an entry of its own carries a header we did not write and
     * is byte-identical to an honest one — no value of `TRUST_PROXY` separates
     * them. The guarantee therefore rests on a deployment property: *nothing
     * but our own edge can open a connection to this service.* Today Next.js
     * binds `*:3000`/`*:3100` with no firewall and proxies to this service
     * without adding a hop, so the property does not hold; the residual and
     * what the code does about it are written out in src/auth/rate-limit.ts.
     */
    trustProxy: cfg.trustProxy,
    // Keep the router relaxed about trailing slashes, so `/api/v1/groups` and
    // `/api/v1/groups/` are not two different cache keys upstream.
    routerOptions: { ignoreTrailingSlash: true },
    bodyLimit: 5 * 1024 * 1024,
    /**
     * `meta.requestId` on every /api/v1 response is this id (§1.1), and a 500
     * carries nothing else a user can quote — so it has to be findable in the
     * log and unique across processes. Fastify's default is a per-process
     * counter ("req-1"), which collides the moment there are two processes and
     * says nothing when someone pastes it into a support thread.
     */
    genReqId: () => `req_${randomBytes(9).toString("base64url")}`,
    // Fastify's two lines per request are replaced by one, with the member's
    // id on it: src/http/request-log.ts. Our error handlers (src/http/errors.ts,
    // problems.ts) log for themselves, so the default handler's lines this also
    // turns off were never written.
    logController: new LogController({ disableRequestLogging: true }),
  });

  /**
   * EVERY ROUTE THIS SERVER REGISTERS, as registered: `app.routeTable`.
   * Recorded here, before anything is registered, because Fastify has no way
   * to list its routes afterwards and the hook is inherited by every scope.
   * Read by `test/verification-required.test.ts`, which holds every WRITE to
   * either `defineRoute`'s verification gate or an explicit list (OSO-1577):
   * the OpenAPI document cannot do that, since a route registered with
   * `app.route` (TUS, the App API, the OIDC provider) is not in it.
   */
  const routeTable: RegisteredRoute[] = [];
  app.decorate("routeTable", routeTable);
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) {
      routeTable.push({ method: String(method), url: route.url, config: route.config ?? {} });
    }
  });

  /**
   * `application/x-www-form-urlencoded`. Fastify only parses JSON out of the
   * box.
   *
   * IT EXISTED FOR `login()` AND `requestPasswordReset()` in
   * next-app/lib/api/session.ts, which posted a `URLSearchParams` because that
   * is what the Discourse endpoints they replaced accepted. Both are now on the
   * generated client and send JSON, so NOTHING IN THE FRONTEND SENDS THIS ANY
   * MORE — but `POST /api/v1/sessions` still accepts it, and a non-browser
   * caller (curl, a form) is the case it is for. Kept, and exercised on purpose
   * by test/server.test.ts's sign-in helper and test/auth-helpers.ts, so a
   * parser nothing else reaches does not quietly stop working.
   */
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      try {
        done(null, Object.fromEntries(new URLSearchParams(body as string)));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  await app.register(cookie);

  /**
   * CORS is OFF unless CORS_ORIGINS names an origin, and that is the correct
   * production configuration: the browser talks to Next.js, which proxies
   * /api/v1/* server-side, so every request is same-origin. An open CORS policy
   * with `credentials: true` would also defeat D6's CSRF design in
   * src/http/client-header.ts, which relies on a cross-origin request with a
   * custom header being unable to survive the preflight.
   */
  if (cfg.corsOrigins.length > 0) {
    await app.register(cors, {
      origin: cfg.corsOrigins,
      credentials: true,
      // X-Theta-Position (OSO-1924, src/db/position.ts): sent and read by the client.
      allowedHeaders: ["Content-Type", "Accept", "X-CSRF-Token", "X-Theta-Position"],
      exposedHeaders: ["X-Theta-Position"],
    });
  }

  // First of the hooks: a request the auth or rate-limit hooks answer (401,
  // 429) is timed too. See src/http/request-metrics.ts.
  installRequestMetrics(app);
  installRequestLog(app);

  /**
   * The bell's long-polls answer at once when the server starts closing
   * (src/http/notification-wakeups.ts). `preClose`, not `onClose`: Fastify
   * runs `onClose` only after in-flight requests have finished, and a parked
   * long-poll would hold a pod's shutdown for its whole wait.
   */
  openNotificationWakeups();
  app.addHook("preClose", (done) => {
    closeNotificationWakeups();
    done();
  });
  installLocale(app);
  installPasswordWork(app);
  await installAuth(app);
  installErrorHandler(app);
  await installRateLimit(app);
  installNulByteGuard(app);
  installSurrogateRepair(app);

  /**
   * THE KUBELET'S PROBE: is this PROCESS alive and answering? Nothing else.
   *
   * It must not touch the database. `/health` below borrows a connection from
   * the same pool the requests use, so under load it queues behind them; the
   * 2026-12-01 launch load test saturated Postgres, every pod's probe timed
   * out at once, and the kubelet took all six out of rotation (Traefik 503s)
   * and restarted three (502s) — turning a slow database into an outage. A
   * database problem is the same for every pod, so taking pods out of
   * rotation or restarting them for it never helps.
   *
   * Outside `/api/v1`, no session, never rate-limited (src/http/rate-limit.ts).
   */
  app.get("/health/live", async (_request, reply) =>
    reply.code(200).send({ status: "ok", uptime_s: Math.round(process.uptime()) }),
  );

  /**
   * The DEEP check, for monitors and humans: answers 200 only when the app
   * connection can actually reach Postgres, with the round-trip time. Not a
   * kubelet probe any more — see `/health/live` above for why.
   *
   * Deliberately outside `/api/v1`, and it needs no session.
   */
  app.get("/health", async (_request, reply) => {
    const started = process.hrtime.bigint();
    let database: "ok" | "error" = "ok";
    try {
      await withData(ANONYMOUS, pingDatabase);
    } catch {
      database = "error";
    }
    const ms = Number(process.hrtime.bigint() - started) / 1e6;

    return reply.code(database === "ok" ? 200 : 503).send({
      status: database === "ok" ? "ok" : "degraded",
      database,
      database_latency_ms: Math.round(ms * 100) / 100,
      uptime_s: Math.round(process.uptime()),
    });
  });

  /**
   * The API, in its own encapsulated scope (see src/routes/v1/index.ts). Since
   * Step 4 deleted `/theta/*` it is the ONLY API surface: `src/routes/` holds
   * `v1/` and one compatibility file, and there is no second wire format,
   * second error handler or second set of serializers left to keep in sync.
   *
   * ORDER: `installOpenapi` must run BEFORE any route is registered, because
   * `@fastify/swagger` collects routes through an `onRoute` hook and a hook
   * only sees what is registered after it. It is on the root because the
   * plugin is `fastify-plugin`-wrapped and would attach there anyway; its
   * transform documents `/api/v1` and hides everything else.
   */
  await installOpenapi(app);
  await app.register(apiV1Routes, { prefix: "/api/v1" });

  /**
   * `GET /uploads/*`, and nothing else — the sole survivor of Step 4's
   * deletion of the legacy surface. It is NOT under `/api/v1`: it has no
   * envelope, no schema and no generated client method, because the only
   * things that hold one of its addresses are `uploads.url` and the bodies of
   * migrated posts. `src/routes/compat-uploads.ts` states the condition under
   * which it may finally be deleted; nobody has measured it yet.
   *
   * Registered AFTER `installOpenapi`, and hidden from the document by the
   * same transform that hides `/health`.
   */
  await app.register(compatUploadRoutes);

  /**
   * Bunny Stream's webhook (OSO-645 V5). A root route with its own raw-body
   * parser and HMAC auth; registered in its own encapsulated scope so that
   * parser override reaches nothing else, and hidden from the OpenAPI document
   * like the two above.
   */
  await app.register(bunnyWebhookRoutes);

  /**
   * LiveKit's room events (OSO-1655, experiment `calls`): what drives a
   * call's state. Its own scope for the raw-body parser, like the Bunny
   * webhook, authenticated by LiveKit's signed JWT.
   */
  await app.register(livekitWebhookRoutes);

  /**
   * Theta as an OIDC provider for connected apps (contracts §3), under
   * `/oidc`. Behind `THETA_INTEROP`: with the flag off nothing is registered
   * and every path under it is a 404. Root routes like the two above, hidden
   * from the OpenAPI document by the same transform.
   */
  if (isInteropEnabled()) await app.register(oidcRoutes);

  /**
   * A verification provider's signed events (contracts §6), behind the same
   * flag. Its own scope, for the raw-body parser, like the Bunny webhook.
   */
  if (isInteropEnabled()) await app.register(verificationHookRoutes);

  return app;
}
