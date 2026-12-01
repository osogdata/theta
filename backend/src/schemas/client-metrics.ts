import { z } from "zod";
import { CLIENT_PLATFORMS, VIDEO_START_OUTCOMES } from "../lib/metrics.ts";

/**
 * A BATCH OF PREDEFINED CLIENT MEASUREMENTS — OSO-1616 #20.
 *
 * Strict all the way down, and only enums and numbers: no free text, no ids,
 * no URLs, so nothing in it can name a person or a video, and nothing a client
 * sends can become a new Prometheus series. A new measurement is a new field
 * here, not a name the client picks.
 *
 * The numeric ceilings refuse what no real client sends (a negative time, an
 * hour-long startup, a thousand stalls in one batch). They are deliberately
 * loose: the tighter bound on what one batch can move a histogram's sum by is
 * the clamp in the route.
 */
export const CLIENT_METRICS_MAX_SECONDS = 3600;

const seconds = z.number().min(0).max(CLIENT_METRICS_MAX_SECONDS);

export const ClientMetricsBodySchema = z
  .strictObject({
    platform: z.enum(CLIENT_PLATFORMS),
    video: z
      .strictObject({
        /** One per press of Play on a video that had not started; `seconds` only on `started`. */
        starts: z
          .array(z.strictObject({ outcome: z.enum(VIDEO_START_OUTCOMES), seconds: seconds.optional() }))
          .max(20)
          .optional(),
        /** Each stall's duration, in seconds. */
        stalls: z.array(seconds).max(50).optional(),
        /** Media seconds played since the client's last batch. */
        playedSeconds: seconds.optional(),
      })
      .optional(),
  })
  .meta({ id: "ClientMetrics" });
