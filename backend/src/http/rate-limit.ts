import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { config } from "../config.ts";
import { redactQuery } from "./redact-position.ts";
import { rateLimited } from "./errors.ts";
import { t } from "../lib/i18n.ts";
import httpMessages from "../messages/http.ts";

/**
 * The shared rate limiter.
 *
 * ONE hook, on the root instance, keyed on the VIEWER — so it covers
 * `/theta/*` today and `/api/v1/*` the moment those routes exist, without
 * anybody having to remember to opt in. That is spec D19, and D19 is written
 * as a cutover BLOCKER rather than a nicety: the old system's
 * 30-conversations-a-day and 10-reports-a-day limits are the only thing that
 * ever stopped conversation-minting spam, and this backend replaced them with
 * nothing at all.
 *
 * KEYED ON THE VIEWER, NOT THE IP. A signed-in abuser is one key however many
 * addresses they have, and — more importantly — every request from the web app
 * arrives from Next.js's server-side proxy, so IP-keying would put the whole
 * site in one bucket and the first busy minute would take everybody down.
 * Anonymous traffic has no viewer, so it falls back to the address
 * (`trustProxy` is on, so that address is the client's and not Caddy's).
 *
 * It is a blanket ceiling on request VOLUME, not a per-action abuse limit. "30
 * conversations a day" and "10 reports a day" are domain rules about a specific
 * write and live next to that write, in `src/modules/dms/limits.ts`. Do not
 * express them by tightening the number below — a ceiling low enough to stop
 * conversation spam would break scrolling a feed.
 *
 * THE STORE IS PER-PROCESS. `@fastify/rate-limit`'s default in-memory store is
 * correct for the single-box deployment this runs on today and is NOT correct
 * behind two web processes, where each one would grant the full allowance. When
 * that day comes the fix is the plugin's Redis store, not a smaller number —
 * `theta-redis` already exists on this host.
 *
 * OFF IN THE TEST SUITE, ON EVERYWHERE ELSE. `pnpm test` drives hundreds of
 * requests as a handful of users through `app.inject()`, and a suite that
 * starts failing at request 301 would be asserting the limiter by accident in
 * every file. `test/rate-limit.test.ts` turns it on explicitly and proves it
 * refuses, answers 429 with the one error shape, and sets `Retry-After`.
 */

/**
 * The media bucket — a SECOND, much larger allowance, not an exemption.
 *
 * The problem (batch-1 review, a cutover blocker): one feed page is 20-60
 * requests to `/api/v1/media/*` — every avatar, every thumbnail, every grid
 * image — against a 300-per-window ceiling shared with the JSON calls that
 * produced the page. A member scrolling their own feed for a minute 429s their
 * own images, and the failure looks like broken pictures rather than like a
 * rate limit.
 *
 * Not an allowlist. The obvious fix is `path.startsWith("/api/v1/media/")` in
 * `allowList`, and it is wrong for one specific reason:
 * `/api/v1/media/letter-avatars/{letter}/{size}.png` shares that prefix and is
 * UNAUTHENTICATED. Allowlisting the prefix removes the only ceiling that route
 * has ever had. (Its OTHER half — an unbounded Unicode key space thrashing a
 * 512-entry cache to a ~0 hit rate, so each request was a fresh `sharp` render
 * — is fixed at the source in `src/modules/uploads/letter-avatar.ts`, where the
 * glyph alphabet is now closed. Both halves were needed: the closed alphabet
 * stops the CPU amplification, this stops the request flood.)
 *
 * SO: A SEPARATE KEY AND A SEPARATE `max`. Media requests are counted in their
 * own bucket, keyed on the same viewer, with an allowance `MEDIA_BUCKET_FACTOR`
 * times the global one. Consequences, and each is the reason for the shape:
 *
 *  - Images cannot exhaust the JSON allowance, and JSON cannot exhaust the
 *    image allowance. A member who has hit the write limit still sees pictures.
 *  - There is still a CEILING, so a scripted sweep of the letter-avatar route
 *    is refused rather than served forever. An allowlist would have no number
 *    at all.
 *  - It is one plugin registration and one in-memory store, so it stays
 *    correct in the Redis migration the header note describes.
 *
 * The number: 20x, from the ratio the failure is made of — a page is
 * ~1 JSON request and up to ~60 images, so an allowance that keeps a normal
 * scroll comfortable has to be an order of magnitude larger, and 6,000 images a
 * minute is far past any human scroll while still being a bound a fetch loop
 * hits in seconds. It is a knob to turn if the graphs say otherwise; it is NOT
 * a knob to turn to control abuse of a specific action (see the header).
 */
const MEDIA_BUCKET_FACTOR = 20;

const MEDIA_PREFIX = "/api/v1/media/";

/**
 * THE TWO LINK-PREVIEW BYTE ROUTES BELONG IN THIS BUCKET TOO (OSO-770).
 *
 * They are `/api/v1/link-previews/*` by URL and media by behaviour: a feed page
 * with twenty link cards now makes twenty image requests beside the twenty JSON
 * ones that produced them, which is the exact arithmetic the bucket above
 * exists to survive. Left in the JSON bucket they would halve the allowance a
 * link-heavy scroll has, and the failure would surface as a broken page.
 *
 * Spelled as one exact path and one prefix rather than
 * `startsWith("/api/v1/link-previews/")`, because the JSON route itself is
 * `/api/v1/link-previews` — unfurling somebody else's page is exactly the kind
 * of expensive call that must keep the small allowance.
 */
const PREVIEW_IMAGE_PATH = "/api/v1/link-previews/image";
const PREVIEW_THUMBNAIL_PREFIX = "/api/v1/link-previews/youtube-thumbnail/";

/** An outlet's icon and an article's picture in the Nyheder tab, one each per
 *  card: media by behaviour too. */
const NEWS_ICON_PATTERN = /^\/api\/v1\/news\/sources\/[^/]+\/icon$/;
const NEWS_IMAGE_PATTERN = /^\/api\/v1\/news\/\d+\/image$/;

/**
 * Is this request for media BYTES?
 *
 * Exported for `test/media-matrix.test.ts`, which pins the two properties this
 * function has to have: the byte route and the letter-avatar route are both in
 * the bucket, and nothing else is — in particular `/api/v1/media` with no
 * trailing slash, and any path that merely CONTAINS the prefix later on, are
 * not. A prefix test that a caller can satisfy from the query string would hand
 * the large bucket to every endpoint.
 */
export function isMediaBytesPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return (
    path.startsWith(MEDIA_PREFIX) ||
    path === PREVIEW_IMAGE_PATH ||
    path.startsWith(PREVIEW_THUMBNAIL_PREFIX) ||
    NEWS_ICON_PATTERN.test(path) ||
    NEWS_IMAGE_PATTERN.test(path)
  );
}

/**
 * The plugin THROWS whatever this returns, so it must be something
 * `installErrorHandler` recognises — an `ApiError`, which is what gives the
 * refusal the same `{error, errors, error_code}` body as every other failure.
 * Returning a bare body object here produces a 500, which is exactly the
 * shape of bug this indirection exists to avoid.
 */
function rateLimitedError(retryAfterSeconds: number): Error {
  const err = rateLimited(t(httpMessages).tooManyRequests(retryAfterSeconds));
  // Carry the number, not just the sentence. /api/v1's envelope has a
  // `retryAfter` field (spec D19) and the /theta/* handler sets the Retry-After
  // header from the plugin — but a value that exists only inside a Danish
  // message string cannot be read by either. See readRetryAfterSeconds().
  (err as { retryAfterSeconds?: number }).retryAfterSeconds = retryAfterSeconds;
  return err;
}

/**
 * Never counted:
 *
 *  - `/health`, `/health/live`: liveness and readiness must answer even while a caller is
 *    being throttled; a limiter that takes the instance out of rotation has
 *    turned an abuse control into an outage.
 *  - `/hooks/livekit` (OSO-1655): every LiveKit event arrives from the one
 *    LiveKit pod, so it would share one anonymous IP bucket, and a busy minute
 *    of calls would 429 a `room_finished` or a last `participant_left` and
 *    leave a call stuck `active`. Each request is a JWT signed with the
 *    LiveKit API secret (verified first thing in the route), so only LiveKit
 *    can make them.
 */
const UNLIMITED_PATHS = new Set(["/health", "/health/live", "/hooks/livekit"]);

export async function installRateLimit(app: FastifyInstance): Promise<void> {
  const cfg = config();
  if (!cfg.rateLimitEnabled) {
    app.log.info("rate limiting DISABLED (RATE_LIMIT_ENABLED=0)");
    return;
  }

  await app.register(rateLimit, {
    global: true,
    timeWindow: cfg.RATE_LIMIT_WINDOW_MS,

    /**
     * The viewer, or the client address for anonymous traffic. `request.viewer`
     * is set by `installAuth`'s `onRequest` hook, which runs first because
     * this plugin is registered after it — see the order comment in
     * src/server.ts.
     */
    keyGenerator: (request: FastifyRequest) => {
      const id = request.viewer.id;
      const who = id == null ? `ip:${request.ip}` : `u:${id}`;
      // The second bucket: same principal, different counter — see the note
      // above `MEDIA_BUCKET_FACTOR`. The suffix is what makes it a separate
      // allowance rather than a shared one; `max` below gives it its size.
      return isMediaBytesPath(request.url) ? `${who}|media` : who;
    },

    /**
     * A FUNCTION, because the two buckets have different sizes. It is called
     * with the same request the key was generated from, so the two cannot
     * disagree about which bucket this is.
     */
    max: (request: FastifyRequest) =>
      isMediaBytesPath(request.url)
        ? cfg.RATE_LIMIT_MAX * MEDIA_BUCKET_FACTOR
        : cfg.RATE_LIMIT_MAX,

    /** The health probes and the LiveKit webhook: see `UNLIMITED_PATHS`. */
    allowList: (request: FastifyRequest) => UNLIMITED_PATHS.has(request.url.split("?")[0] ?? ""),

    /**
     * `Retry-After` is set by the plugin (it is part of the 429 contract and
     * spec D5 names it); `x-ratelimit-*` are added so a client can back off
     * before it is refused rather than after.
     */
    addHeaders: {
      "x-ratelimit-limit": true,
      "x-ratelimit-remaining": true,
      "x-ratelimit-reset": true,
      "retry-after": true,
    },

    errorResponseBuilder: (_request, context) =>
      rateLimitedError(Math.max(1, Math.ceil(context.ttl / 1000))),

    onExceeded: (request, key) => {
      // Loud, once per refusal: an abuse control nobody can see firing is one
      // nobody can tune.
      request.log.warn({ key, url: redactQuery(request.url) }, "rate limit exceeded");
    },
  });
}
