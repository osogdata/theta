import type { components } from "@theta/api-client";
import { thetaApi } from "./theta";

/** A batch of predefined measurements (OSO-1616 #20): enums and bounded numbers, nothing else. */
export type ClientMetrics = components["schemas"]["ClientMetricsInput"];

/**
 * Post one batch, and resolve to whether the session is signed in.
 *
 * `keepalive: true` lets the request outlive the page it was sent from, which
 * is what `navigator.sendBeacon` is usually for — but a beacon cannot set
 * headers, and `/api/v1` refuses a cookie-authenticated POST without
 * `X-Theta-Client` (D6, backend/src/http/client-header.ts). A keepalive fetch
 * through the ordinary client carries it like every other call, so the CSRF
 * rule needs no exception for this route.
 *
 * NEVER THROWS: the caller is a video player, and a failed report must not
 * reach it. `false` only for a 401 — signed out, so there is no point trying
 * again on this page.
 */
export async function sendClientMetrics(body: ClientMetrics): Promise<boolean> {
  try {
    const { response } = await thetaApi.http.POST("/client-metrics", { body, keepalive: true });
    return response.status !== 401;
  } catch {
    return true;
  }
}
