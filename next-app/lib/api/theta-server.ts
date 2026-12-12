import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createThetaClient, type ThetaClient } from "@theta/api-client";
import { BACKEND_URL } from "@/lib/backend-url";
import { applyForwardedHeaders, pickForwardedHeaders } from "@/lib/api/forwarded-headers";
import { PAGE_HEADER, twoStepPath } from "@/lib/twoStep";

/**
 * THE /api/v1 CLIENT FOR CODE THAT RUNS ON THE SERVER — spec §5.4
 *
 * `lib/api/theta.ts` is a module-level singleton pointed at the RELATIVE
 * `/api/v1`, which is exactly right in a browser and unusable here: a Node
 * `fetch` has no origin to resolve it against, and `credentials: "include"`
 * means nothing outside a browser — there is no cookie jar to include from.
 * So a server component that imported it would either throw on the URL or,
 * worse, succeed anonymously and render a signed-in viewer's page as a
 * stranger's.
 *
 * TWO THINGS THIS FIXES, AND THEY ARE THE ONLY TWO:
 *
 *  1. **An absolute base URL.** `next.config.ts`'s `/api/v1` rewrite is for the
 *     browser; the server talks to `BACKEND_URL` directly rather than looping
 *     a request back through its own listener.
 *
 *  2. **The visitor's `Cookie` and `X-Forwarded-For`, forwarded** (see
 *     `forwarded-headers.ts`; the address is what the backend's rate limits
 *     key on). For the cookie, §5.4 states the rule flatly
 *     — "server components must forward the incoming Cookie header on every
 *     API fetch" — and names C13 as what happens when one does not: the call
 *     went out with no session, the row-level rules correctly refused, and the
 *     bug read as a permissions failure rather than a missing header. It is a
 *     PER-REQUEST value, which is why this is a function and not a singleton;
 *     a client built once at module scope would pin the first request's cookie
 *     onto everybody else's.
 *
 * AND THE CONSEQUENCE THAT MUST TRAVEL WITH IT: a cookie-bearing response is
 * viewer-specific, so it is fetched `no-store`. It must never land in the
 * shared Data Cache — `next: { revalidate: n }` on a request carrying somebody's
 * session is how one person's document is served to the next visitor.
 */

/**
 * A CEILING ON HOW LONG A SERVER READ MAY HOLD THE HTML.
 *
 * These reads now run BEFORE the response is flushed — `app/grupper/[slug]/
 * layout.tsx` seeds the group document for every route under the slug (OSO-673)
 * — and undici has no default request timeout, so without this a backend that
 * accepts the connection and then stops talking leaves the browser with nothing
 * at all, where before it at least got the shell and a spinner.
 *
 * Five seconds is well past the p99 of these calls (43 ms and 118 ms measured
 * on stage) and well inside how long somebody waits before reloading. It is the
 * budget for the WHOLE request rather than for each read in it — see
 * `requestDeadline` below, and the group page, which makes two reads in
 * sequence because the second needs the first's answer. Past it,
 * the loaders in `lib/api/server-reads.ts` turn the abort into `null`, seed
 * nothing, and the page renders exactly as it did before any of this existed —
 * the client fetches and draws its own loading and error states. Degrading to
 * the old behaviour is the point; this is not an error path.
 *
 * EVERY CALLER DEGRADES, AND NONE OF THEM REPORTS. `app/profil/[id]/page.tsx`
 * catches into `"unavailable"`, `app/opslag/[id]/page.tsx` falls through to
 * `/feed`, `opengraph-image.tsx` and the rest catch broadly, and the loaders
 * above return `null`. A timed-out read therefore looks, from the outside,
 * exactly like a post that does not exist — which is the right thing for the
 * READER and the wrong thing for whoever is on call.
 *
 * (An earlier draft of this comment claimed `app/opslag/[id]/page.tsx`
 * "re-throws a non-`ThetaError` and so answers 500 … at least visible in
 * Sentry". That stopped being true in the same pull request: the broadened
 * catch there was added precisely so a slow backend would stop 500-ing a
 * shared link. Two files in one change, disagreeing about what the third does.)
 *
 * So nothing in this app reports a server read that timed out — there is no
 * manual `captureException` anywhere, only the automatic capture in
 * `instrumentation.ts`, and a swallowed abort never reaches it. Filed as
 * OSO-685 rather than fixed here, because the first hand-written Sentry call
 * site in the tree should not arrive in a performance change's fifth round.
 */
const SERVER_READ_TIMEOUT_MS = 5_000;

/**
 * ONE DEADLINE PER REQUEST, NOT PER READ — and the difference is the whole
 * reason this is a `cache()` and not a constant.
 *
 * The signal used to be built per fetch, so the ceiling above was a promise
 * about a single read while the sentence describing it ("how long a server read
 * may hold the HTML") was about the page. On `/grupper/{slug}` those parted
 * company: the layout's `loadGroup` must resolve before the page renders, and
 * `loadGroupPosts` cannot start until it has, because it needs
 * `can.readContent`. Two sequential reads at 5 s each is a reader watching
 * "Indlæser..." for TEN seconds against a backend that accepts connections and
 * then stalls.
 *
 * `cache()` is per-request, so this fixes one instant for the whole render and
 * every read shares what is left of it. The budget is the page's, which is what
 * the comment above always claimed.
 */
const requestDeadline = cache(() => Date.now() + SERVER_READ_TIMEOUT_MS);

export async function thetaServerApi(): Promise<ThetaClient> {
  const incoming = await headers();
  const forwarded = pickForwardedHeaders(incoming);
  const page = incoming.get(PAGE_HEADER);

  return createThetaClient({
    baseUrl: `${BACKEND_URL}/api/v1`,
    auth: { mode: "cookie" },
    clientId: "theta-web-ssr/0.8.0",
    fetch: async (input, init) => {
      // `openapi-fetch` hands its own `Request` to the injected fetch, so the
      // headers to amend are on the request, not in `init`. Both shapes are
      // accepted because the signature allows both.
      const request = input instanceof Request ? input : new Request(input, init);
      applyForwardedHeaders(request, forwarded);
      // At least 1 ms so an already-spent budget still produces a real abort
      // rather than a signal that was born aborted and throws synchronously.
      const remaining = Math.max(1, requestDeadline() - Date.now());
      const response = await globalThis.fetch(request, {
        cache: "no-store",
        signal: AbortSignal.timeout(remaining),
      });
      /**
       * A SESSION THAT HAS NOT PASSED TWO-STEP (OSO-2225, D4) is refused
       * everything: on a signed-in page load (`middleware.ts` marks it), off
       * to the two-step screen and back after, rather than rendering the page
       * as if it were not found. `redirect` throws Next's own signal, which
       * the loaders re-throw (`server-reads.ts`); a caller that swallows it
       * degrades as before, and the browser's first request goes there instead.
       */
      if (response.status === 403 && page) {
        const body = (await response.clone().json().catch(() => null)) as { error?: { code?: string } } | null;
        if (body?.error?.code === "twoStepRequired") redirect(twoStepPath(page));
      }
      return response;
    },
  });
}
