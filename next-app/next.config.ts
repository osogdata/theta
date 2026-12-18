import path from "node:path";
import { withSentryConfig } from "@sentry/nextjs";
import type { NextConfig } from "next";

import { BACKEND_URL } from "./lib/backend-url";
import { PROXY_MAX_BODY_BYTES } from "./lib/upload-limits";


const nextConfig: NextConfig = {
  // No "N" button in the corner of a dev server: it sat over the bottom-left
  // of every page on a phone, over the menu's own buttons. Build errors still
  // show as the full-screen overlay.
  devIndicators: false,
  // No `X-Powered-By: Next.js` on every response: it tells a scanner which
  // framework's advisories to try first (ZAP baseline, issue #958).
  poweredByHeader: false,
  /**
   * The dev boxes (dev-<name>.theta.dk) serve `next dev` behind Caddy. Since
   * Next 16.4 the dev server refuses its HMR websocket and dev resources to
   * any origin not listed here, and without the socket the page never
   * hydrates: it renders, but nothing can be clicked. Dev-only; a build
   * ignores it. `*.local` is a designer's Mac seen from their iPhone on the
   * same wifi (`http://<mac>.local:3000`; theta-internal/design/figma.md).
   * When the name does not resolve, put the Mac's address in
   * THETA_DEV_ORIGINS (bare hosts; see .env.example). No address wildcards:
   * Next matches patterns label by label without checking for an IP, so
   * `192.168.*.*` also lets in a page at `192.168.evil.com`. `*.local` is
   * kept: only a device on the same network can answer to such a name.
   */
  allowedDevOrigins: [
    "*.theta.dk",
    "*.local",
    ...(process.env.THETA_DEV_ORIGINS?.split(",")
      .map((o) => o.trim())
      .filter(Boolean) ?? []),
  ],
  /**
   * Nothing imports `next/image`, so the built-in optimiser at `/_next/image`
   * served no page of ours and was only surface: an anonymous endpoint that
   * decodes whatever image bytes it is pointed at. `unoptimized` makes
   * `next-server.js#handleNextImageRequest` answer 404 before any decoding.
   * Image variants are rendered by the backend (`modules/media/serve.ts`).
   */
  images: { unoptimized: true },
  // Self-contained server bundle for the container image (see Containerfile).
  output: "standalone",
  /**
   * The workspace root is the repo root because `@theta/api-client` lives in
   * `packages/`. Next infers this from the lockfile, which a bare `next-app/`
   * build context and the e2e runner do not have. Stating it pins the
   * standalone layout to `.next/standalone/next-app/server.js`, the path the
   * Containerfile's CMD hardcodes.
   */
  outputFileTracingRoot: path.join(__dirname, ".."),
  // `@theta/api-client` ships TypeScript source (no build step, so no `dist`
  // to go stale), so Next must compile it like app code.
  transpilePackages: ["@theta/api-client"],
  /**
   * The in-build typecheck is the deploy build's memory peak. `next build` runs
   * `tsc --noEmit` in a worker AFTER the Turbopack compile, while the main
   * process still holds ~0.9 GB of module graph; that overlap sets the
   * high-water mark — not the compile alone, and not the static-generation
   * pool, whose three children peak at 80-170 MB each. Measured on the stage
   * host (4 cores / 7.7 GB) as the transient systemd scope's cgroup
   * `memory.peak` over the process tree, arms interleaved run-by-run:
   *
   *     with the typecheck     1694 MB peak (anon 1614 MB) / 27.1 s   n=10
   *     without                1544 MB peak (anon 1417 MB) / 18.0 s   n=7
   *
   * Skipping is only safe where something else already typechecked the commit,
   * so only `redeploy-stage.sh` deploying `origin/main` sets the variable —
   * main got there through CI's `typecheck` job. A local `pnpm build`, a CI
   * build, and a stage deploy of any other commit-ish still typecheck.
   *
   * Rejected: `experimental.memoryBasedWorkersCount` (its formula floors the
   * pool at 4, so on this 4-core host it raises the count from the default 3
   * and moves peak memory by nothing measurable), `experimental.cpus` (peak is
   * one process, not the pool), and `experimental.webpackMemoryOptimizations`
   * (inert — this build is Turbopack).
   */
  typescript: { ignoreBuildErrors: process.env.NEXT_SKIP_TYPECHECK === "1" },
  /**
   * The proxy's own body ceiling, 10 MB by default, and past it Next truncates
   * silently rather than refusing: `next-server.js#attachRequestMeta` builds
   * the cloneable body with this value as its ceiling and
   * `lib/router-server.js` calls `cloneBodyStream()` before proxying. The
   * origin then waits for the bytes `Content-Length` promised, the socket hangs
   * up, and the caller gets an opaque 500. At 10 MB that was every video shot
   * on a phone.
   *
   * `experimental.middlewareClientMaxBodySize` is the name the warning prints,
   * and it is deprecated in 16.1.6 — `server/config.js` renames it into
   * `proxyClientMaxBodySize`, and setting both is a hard error.
   *
   * `lib/upload-limits.ts` has the number's derivation: this is a ceiling to
   * stay out of the way of the backend's own refusal, not a limit of its own.
   */
  experimental: { proxyClientMaxBodySize: PROXY_MAX_BODY_BYTES },
  /**
   * The proxy table after the cutover — completeness-audit blocker 6.
   *
   * A rewrite here is what makes a backend path reachable from the browser's
   * origin, so it is also what keeps an unmigrated caller working: while
   * `/theta/:path*` was proxied, a screen still speaking the legacy surface
   * behaved perfectly in dev, CI and stage and would have broken only at
   * Step 4, in production, with no test having exercised it. Removing the rule
   * turns that from a deploy-day discovery into a 404 on the first run.
   *
   * Gone: `/theta/:path*` and every non-prefixed sibling of the legacy API —
   * `/posts.json`, `/session*`, `/uploads.json`, `/notifications.json`,
   * `/notifications/*`, `/polls/*` and the two `/u/*.json` auth callbacks.
   * `/images/*` goes for a different reason: it proxied Discourse's
   * `public/images` system avatars and the port backend has no route for it,
   * so it has been answering 404 with an extra hop since the swap. Evidence:
   * `grep -rl legacyApi` over app/, components/ and lib/ returns nothing,
   * `lib/legacy-api.ts` is deleted, and the last hand-written caller
   * (app/om/page.tsx's `/theta/info`) is on `GET /api/v1/meta`.
   * `scripts/check-ratchets.mjs` fails the build if any of it comes back.
   *
   * `/uploads/*` stays, because it serves BYTES baked into data rather than
   * API baked into code — nothing here FETCHES it; it is an `<img src>` and
   * `<a href>` target inside server-rendered content.
   * `/uploads/default/original/1X/<sha1>.<ext>` is in ten thousand migrated
   * post bodies and in every `uploads.url`; `/uploads/short-url/*` is the
   * composer preview. `backend/src/routes/v1/uploads.ts` keeps serving it past
   * Step 4, under the visibility predicate now — the one behaviour change.
   *
   * `/user_avatar/*` AND `/letter_avatar_proxy/*` USED TO BE ON THAT LIST, on
   * the same argument: already-sent mail and browser caches hold those URLs,
   * and a letter avatar renders a coloured square from the URL itself, so
   * there is nothing behind it to authorize. The argument was sound and the
   * premise stopped being true — `backend/src/routes/v1/uploads.ts:131-163`
   * records that Step 4 DELETED both (all five registrations), so the rules
   * forwarded a request one extra hop to reach the same 404 it would have got
   * without them. Verified against stage before removing them: both answer 404.
   *
   * Which is the same complaint this comment makes two paragraphs up about
   * `/images/*`. A proxy rule to a route that no longer exists is not a
   * compatibility promise; it is a 404 with a detour.
   *
   * `/theta/media/*` is deliberately not in that list.
   * `backend/src/modules/media/url.ts` enumerates who holds such a URL — no
   * mail (none is ever minted), stored columns (relocated at read time by
   * `modules/media/relocate.ts`), and browser caches belonging to the `/theta`
   * frontend the same step deletes — and accepts the breakage rather than
   * minting a signed credential for a population of zero holders.
   */
  /**
   * SECURITY HEADERS ON EVERY PAGE (lib/__tests__/frame-headers.test.ts).
   *
   * CLICKJACKING. No page of Theta's needs to be framed by anybody, and the
   * consent page `/forbind/[uid]` — where a person says "Tillad" to a
   * connected app — must never be: framed under another site, a click meant
   * for that site could land on the button. This used to cover `/forbind/*`
   * only, until the ZAP baseline scan (issue #958) found `/feed` and
   * `/grupper` frameable.
   * `frame-ancestors` is the standard, `X-Frame-Options` the older browsers'
   * spelling of it. `/oidc/*` is proxied, and the backend sets the same two
   * headers on it itself (src/routes/oidc.ts). Framing OTHERS (the YouTube
   * embeds) is unaffected: these headers govern who may frame US.
   *
   * PERMISSIONS-POLICY. Microphone for the feedback button's voice memos, to
   * Theta's own origin only, so an embedded YouTube frame cannot ask. The
   * camera likewise, for calls. Location to Theta only, for Begivenheder's
   * Nær mig (OSO-2357), asked for on a press and never stored; /grupper's
   * Nærmest still uses the profile area.
   *
   * NOT HERE: HSTS and `X-Content-Type-Options: nosniff`. `/api/v1/*` goes
   * from Traefik straight to the backend and never passes through Next, so
   * those two belong on a Traefik middleware that covers all of app.theta.dk:
   * `security-headers` in theta-kube-setup's theta/theta-next.yaml (added in
   * theta-kube-setup PR #25).
   *
   * Next lets the LAST matching rule win per header key. No other rule may
   * set these keys, or it would loosen them for its paths; the test pins
   * that (for this config only, not for headers set in middleware.ts or a
   * route handler).
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), geolocation=(self), payment=(), usb=()",
          },
        ],
      },
      // The reaction faces (OSO-1293): the same file for everybody, asked
      // for on every feed. Days, not immutable: the names carry no hash, so a
      // regenerated set has to reach browsers within the week.
      {
        source: "/emoji/noto/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=259200" }],
      },
    ];
  },
  async redirects() {
    return [
      // "Send som besked" on a phone was Ny besked's `?del=`; it is a page of
      // its own (OSO-1311). Sent on before anything renders, so an old link
      // never flashes an empty Ny besked with the keyboard up. The query
      // (`del`, `blandt`) goes along.
      {
        source: "/beskeder/ny",
        has: [{ type: "query", key: "del" }],
        destination: "/beskeder/send",
        permanent: false,
      },
      // Ofte stillede spørgsmål was `/om/greatest-feedback` until 2026-12-18:
      // old links and bookmarks reach `/om/faq`, its form `/om/faq/rediger`.
      { source: "/om/greatest-feedback", destination: "/om/faq", permanent: true },
      { source: "/om/greatest-feedback/rediger", destination: "/om/faq/rediger", permanent: true },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [
        // The new API (spec D1). Same-origin for the browser, proxied to the
        // port backend — so no CORS, and the session cookie is a first-party
        // cookie. Only `/api/v1/*` is proxied: any Next route handler under
        // /api keeps working because it does not match this prefix.
        { source: "/api/v1/:path*", destination: `${BACKEND_URL}/api/v1/:path*` },
        // Legacy BYTES, not legacy API. See the note above.
        { source: "/uploads/:path*", destination: `${BACKEND_URL}/uploads/:path*` },
        // Bunny Stream's webhook (OSO-645). A backend ROOT route, not under
        // /api/v1, so it needs its own rewrite to be reachable from outside —
        // Bunny POSTs here and the browser never does. The backend verifies the
        // HMAC, so an unsigned request that reaches it is a 401, not a hole.
        { source: "/hooks/bunny-stream", destination: `${BACKEND_URL}/hooks/bunny-stream` },
        // LiveKit's webhook (OSO-1655), for a LiveKit outside the cluster that
        // reaches the backend through this app (a dev box sharing prod's
        // LiveKit). Signed with the API key; an unsigned request is a 401.
        { source: "/hooks/livekit", destination: `${BACKEND_URL}/hooks/livekit` },
        // Theta as an OIDC provider for connected apps (backend
        // src/routes/oidc.ts): discovery, authorize, token, userinfo, JWKS,
        // logout, and the interaction routes the consent page `/forbind/[uid]`
        // calls. The backend answers 404 for all of it unless THETA_INTEROP is
        // on. The proxy passes the browser's Host as `x-forwarded-host`; the
        // backend does not rely on it — every URL it prints is the issuer's.
        { source: "/oidc/:path*", destination: `${BACKEND_URL}/oidc/:path*` },
        // A verification provider's signed events (contracts §6, backend
        // src/routes/hooks-verification.ts) — a root route like Bunny's
        // webhook. 404 unless THETA_INTEROP is on; the backend checks the HMAC.
        {
          source: "/hooks/verification/:slug",
          destination: `${BACKEND_URL}/hooks/verification/:slug`,
        },
        // No /t/:path* rewrite. Core topic JSON ignores Theta's group privacy —
        // categories are never read_restricted, so core's guardian treats every
        // group as public — and proxying it served private- and secret-group
        // posts to anonymous callers. Nothing in the app fetches /t/; it only
        // ever appears as a link target.
      ],
      afterFiles: [],
      fallback: [
        // Kept: `/u/<handle>` is still a link TARGET in migrated content, and
        // `fallback` fires only when no Next route matched, so the pages under
        // app/u/ (activate-account, password-reset) take precedence. It is not
        // an API path — nothing in this app fetches it.
        { source: "/u/:path*", destination: `${BACKEND_URL}/u/:path*` },
      ],
    };
  },
};

/**
 * Sentry's BUILD half (the runtime half is `instrumentation.ts` /
 * `instrumentation-client.ts`). It exists to upload source maps, so a browser
 * stack trace names `SiteHeader.tsx:42` instead of `4f8c2.js:1:88214`.
 *
 * Upload is gated on `SENTRY_AUTH_TOKEN` rather than always-on because (1)
 * absent the credential the plugin would warn on every local `pnpm build` for
 * a step it cannot run, and (2) uploading a source map uploads THE SOURCE —
 * this repository is private, so sending it to a third party is an act
 * somebody performs by minting a token, not one a merge turns on quietly.
 * `deleteSourcemapsAfterUpload` keeps the maps out of the served bundle, so
 * shipping them to Sentry does not also publish them at theta.dk.
 * `telemetry: false` withholds build metadata this project never agreed to
 * send.
 *
 * The wrapper's own cost, measured the way the typecheck block above was
 * (same host, interleaved, `/usr/bin/time -f %M`, upload off as by default):
 *
 *     without this wrapper   1688 MB max RSS / 29.9 s
 *     with it                1889 MB max RSS / 34.1 s
 *
 * If the deploy build starts OOMing, this ~200 MB is one of the two things
 * that changed.
 */
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;

/**
 * A token without an org or project uploads nothing and says nothing.
 * `@sentry/bundler-plugin-core` guards release creation and upload with
 * `if (!options.org) { logger.warn(...); return false; }` (5.3.0, lines
 * 5746/5996), and `silent: true` gates that logger — plus `logger.error`
 * (5214/5217). So an empty `SENTRY_ORG` is a silent skip: green build, prod
 * with no maps, nothing in the log, surfacing only when somebody opens a
 * minified stack trace.
 *
 * Assert what the plugin merely warns about. Having a token is the deliberate
 * act; once it is made, a build that cannot act on it is broken, not quiet.
 */
if (sentryAuthToken && !(process.env.SENTRY_ORG && process.env.SENTRY_PROJECT)) {
  throw new Error(
    "SENTRY_AUTH_TOKEN is set but SENTRY_ORG and/or SENTRY_PROJECT is empty. " +
      "The Sentry plugin would skip the source map upload silently. Set both, " +
      "or unset SENTRY_AUTH_TOKEN to build without uploading.",
  );
}

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: sentryAuthToken,
  /**
   * The release name must be stated. Left unset, the plugin asks git and gets
   * the full 40-character SHA, while the browser reports
   * `NEXT_PUBLIC_BUILD_ID` — the short one (`git rev-parse --short HEAD`, see
   * Jenkinsfile.build-image). Sentry treats those as two releases, so the maps
   * would file under one no event ever names. And the container build has no
   * git at all: the Containerfile copies `next-app/`, `packages/` and the root
   * manifests, never `.git`. Debug IDs keep symbolication working across a
   * mismatch; release association, which is what answers "which deploy
   * introduced this", does not.
   *
   * Commit association is on regardless, and cannot be turned off supportably:
   * `normalizeUserOptions` fills an unset `setCommits` with
   * `{ auto: true, shouldNotThrowOnFailure: true, ignoreEmpty, ignoreMissing }`
   * whenever `VERCEL` is absent (bundler-plugin-core 5.3.0, line 5157), and
   * `createRelease` then runs `sentry-cli releases set-commits --auto`, which
   * needs the git checkout the container build does not have. It fails on every
   * prod build and `shouldNotThrowOnFailure` swallows it — harmless, but this
   * config does not "not associate commits", it tries and fails. The runtime
   * honours `setCommits: false` (line 5778) but the published type does not
   * admit it, and a cast contradicting a third-party's own types is how the
   * next SDK bump regresses silently. One swallowed no-op per build is cheaper.
   */
  release: { name: process.env.NEXT_PUBLIC_BUILD_ID },
  telemetry: false,
  // Quiet unless something is actually wrong, and quiet in CI logs too.
  silent: true,
  /**
   * A Sentry outage must not block shipping prod. Without a handler the plugin
   * rethrows, so any upload failure — 5xx, rate limit, revoked token, egress to
   * sentry.io blocked from the build agent — fails `next build`, therefore
   * `buildah build`, therefore the prod image. The Jenkins stage wraps that in
   * `retry(3)` with `--pull-always --no-cache`, so one third-party outage costs
   * three full rebuilds (pnpm install, typecheck, vitest, Next build each) and
   * will likely hit the job's 30-minute timeout before reporting failure.
   *
   * Before source map upload existed the container build had no dependency on
   * sentry.io being reachable; reintroducing one to protect a debugging
   * convenience is the wrong way round.
   *
   * `console.error`, not the plugin's logger, because `silent: true` above
   * swallows that logger's `error` too. Misconfiguration we control still fails
   * hard — see the SENTRY_ORG assertion above.
   */
  errorHandler: (err) => {
    console.error(
      "\n[sentry] SOURCE MAP UPLOAD FAILED — continuing without maps.\n" +
        "Browser stack traces from this build will be minified.\n",
      err,
    );
  },
  sourcemaps: {
    disable: !sentryAuthToken,
    deleteSourcemapsAfterUpload: true,
  },
  // Strips the SDK's own debug logging — a few kB of strings that only ever
  // print in development — from the production bundle.
  disableLogger: true,
});
