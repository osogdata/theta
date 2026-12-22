import type { paths } from "@theta/api-client";

type Report = paths["/frontend-metrics"]["post"]["requestBody"]["content"]["application/json"];

export type FrontendMetric = Report["metric"];

// Unlike a member mutation, telemetry must not carry cookies or an idempotency
// key, trigger auth UI, or queue for retry when offline.
export async function reportFrontendMetric(metric: FrontendMetric, value: number) {
  try {
    await fetch("/api/v1/frontend-metrics", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: { "Content-Type": "application/json", "X-Theta-Client": "theta-web" },
      body: JSON.stringify({ metric, value }),
    });
  } catch {
    // Best effort only. Playback must work even when reporting is blocked.
  }
}
