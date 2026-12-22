import type { paths } from "@theta/api-client";

type Report = paths["/frontend-metrics"]["post"]["requestBody"]["content"]["application/json"];

// Unlike a member mutation, telemetry must not carry cookies or an idempotency
// key, trigger auth UI, or queue for retry when offline.
export async function reportVideoStartup(elapsedMs: number) {
  try {
    const body: Report = { metric: "video_startup_seconds", seconds: Math.min(elapsedMs / 1000, 120) };
    await fetch("/api/v1/frontend-metrics", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: { "Content-Type": "application/json", "X-Theta-Client": "theta-web" },
      body: JSON.stringify(body),
    });
  } catch {
    // Best effort only. Playback must work even when reporting is blocked.
  }
}
