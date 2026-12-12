import { createThetaClient } from "@theta/api-client";
import { BACKEND_URL } from "@/lib/backend-url";
import { applyForwardedHeaders, pickForwardedHeaders } from "@/lib/api/forwarded-headers";

/** The kinds `GET /legacy-ids/{kind}/{old}` maps (OSO-883). */
export type LegacyKind =
  | "group"
  | "post"
  | "user"
  | "event"
  | "document"
  | "conversation"
  | "notification";

/**
 * A short ceiling: this runs in `middleware.ts`, in front of the page, and a
 * stalled lookup must not hold the navigation. Past it the old address is
 * passed through and 404s exactly as it would have with no lookup at all.
 */
const LOOKUP_TIMEOUT_MS = 2_000;

/**
 * THE ID AN ADDRESS FROM BEFORE OSO-883 POINTS AT NOW, or `null`.
 *
 * For MIDDLEWARE, which has no `headers()` to read and so cannot use
 * `thetaServerApi()`: the caller hands over the incoming request's headers,
 * and the cookie and address in them are passed on (`forwarded-headers.ts`).
 * The cookie must be — the lookup is viewer-scoped, and a member resolving their
 * own Skjult group's old slug is only answered with that member's session.
 * Every failure, a 404 included, is `null`: the caller then passes the request
 * through untouched.
 */
export async function resolveLegacyId(
  kind: LegacyKind,
  old: string,
  incoming: Headers,
): Promise<number | null> {
  const forwarded = pickForwardedHeaders(incoming);
  const api = createThetaClient({
    baseUrl: `${BACKEND_URL}/api/v1`,
    auth: { mode: "cookie" },
    clientId: "theta-web-middleware/0.8.0",
    fetch: (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      applyForwardedHeaders(request, forwarded);
      return globalThis.fetch(request, {
        cache: "no-store",
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      });
    },
  });
  try {
    const { data } = await api.http.GET("/legacy-ids/{kind}/{old}", {
      params: { path: { kind, old } },
    });
    const id = data?.data.id;
    return typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}
