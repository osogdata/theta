import type { FastifyInstance } from "fastify";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import {
  clientVideoPlayedSeconds,
  clientVideoStallSeconds,
  clientVideoStartAttempts,
  clientVideoStartupSeconds,
} from "../../lib/metrics.ts";
import { ClientMetricsBodySchema } from "../../schemas/client-metrics.ts";

/**
 * CLIENT MEASUREMENTS INTO PROMETHEUS — OSO-1616 #20.
 *
 * The clients time what only they can see (when a video actually started, how
 * often it stalled) and post it here in small batches; the handler observes it
 * into `theta_client_video_*` (lib/metrics.ts). No table: the numbers are
 * aggregates the moment they arrive, and nothing about who sent them is kept.
 *
 * Signed in, so a stranger cannot write into the graphs, and charged against
 * `AUTH_LIMITS.clientMetrics` per account. Open to an unverified account, like
 * the other private-state writes: it is measurement, not participation, and a
 * 403 here would open the web app's verification sheet from a video player.
 */

/**
 * WHAT ONE BATCH CAN MOVE A SUM BY. Values past the top bucket land in +Inf
 * either way; clamping them keeps one bad clock (a laptop that slept
 * mid-start) or one hostile client from dragging `_sum`, and with it the
 * averages, by hours. `playedSeconds` is per batch and the web client sends one
 * at least every minute while playing, so five minutes is generous.
 */
const STARTUP_CAP_S = 60;
const STALL_CAP_S = 60;
const PLAYED_CAP_S = 300;

export async function clientMetricsRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/client-metrics",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    tier: "internal",
    summary: "Send a batch of predefined client measurements (video playback).",
    description:
      "OSO-1616 #20. Fixed fields only — a platform from a closed list and " +
      "bounded numbers — written straight into Prometheus metrics; nothing is " +
      "stored and nothing identifies the sender or the video. Values above the " +
      "histograms' useful range are clamped, values outside the schema's are " +
      "`422`. Capped per account (`429`). Fire-and-forget: a client must never " +
      "retry or surface a failure.",
    schema: { body: ClientMetricsBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      chargeAuthAttempt(request, "clientMetrics", null);
      const { platform, video } = request.body;
      if (!video) return;

      for (const start of video.starts ?? []) {
        clientVideoStartAttempts.inc({ platform, outcome: start.outcome });
        if (start.outcome === "started" && start.seconds !== undefined) {
          clientVideoStartupSeconds.observe({ platform }, Math.min(start.seconds, STARTUP_CAP_S));
        }
      }
      for (const stall of video.stalls ?? []) {
        clientVideoStallSeconds.observe({ platform }, Math.min(stall, STALL_CAP_S));
      }
      if (video.playedSeconds) {
        clientVideoPlayedSeconds.inc({ platform }, Math.min(video.playedSeconds, PLAYED_CAP_S));
      }
    },
  });
}
