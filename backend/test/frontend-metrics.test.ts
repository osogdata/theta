import { Counter, Gauge, Registry } from "@prometheus-io/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";
import { frontendMetrics } from "../src/routes/v1/frontend-metrics.ts";
import { resetConfig } from "../src/config.ts";
import { registry } from "../src/lib/metrics.ts";
import { buildServer } from "../src/server.ts";

let app: Awaited<ReturnType<typeof buildServer>>;
beforeAll(async () => {
  vi.stubEnv("RATE_LIMIT_ENABLED", "1");
  vi.stubEnv("RATE_LIMIT_MAX", "5");
  resetConfig();
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
  resetConfig();
});

function report(payload: Record<string, unknown>, remoteAddress: string) {
  return app.inject({
    method: "POST", url: "/api/v1/frontend-metrics", remoteAddress,
    headers: { "x-theta-client": "theta-web" }, payload,
  });
}

async function observations() {
  const text = await registry.metrics();
  return Number(text.match(/^theta_frontend_video_startup_seconds_count (\d+)/m)?.[1] ?? 0);
}

it("validates each metric independently, incrementing counters and replacing gauges", async () => {
  const registers = [new Registry()];
  const clicks = new Counter({ name: "clicks_total", help: "Clicks", registers });
  const progress = new Gauge({ name: "progress_ratio", help: "Last progress", registers });
  const metrics = frontendMetrics(
    { name: "clicks_total", value: z.number().int().min(1).max(10), record: (n) => clicks.inc(n) },
    { name: "progress_ratio", value: z.number().min(0).max(1), record: (n) => progress.set(n) },
  );
  for (const value of [1, 2]) metrics.record(metrics.body.parse({ metric: "clicks_total", value }));
  for (const value of [0.5, 0.25]) metrics.record(metrics.body.parse({ metric: "progress_ratio", value }));
  expect(metrics.body.safeParse({ metric: "progress_ratio", value: 2 }).success).toBe(false);
  expect(metrics.body.safeParse({ metric: "clicks_total", value: 0.5 }).success).toBe(false);
  expect((await clicks.get()).values[0]?.value).toBe(3);
  expect((await progress.get()).values[0]?.value).toBe(0.25);
});

const metric = "video_startup_seconds";

it("observes one sample per valid report, including both bounds, until the global IP limit", async () => {
  const before = await observations();
  for (const [i, value] of [0, 120, 0.25, 1, 2].entries()) {
    const res = await report({ metric, value }, "192.0.2.1");
    expect(res.statusCode, res.body).toBe(204);
    expect(await observations()).toBe(before + i + 1);
  }
  expect((await report({ metric, value: 1 }, "192.0.2.1")).statusCode).toBe(429);
  expect(await observations()).toBe(before + 5);
});

it("rejects unknown metrics, extra fields, missing, non-numeric and out-of-range durations", async () => {
  const before = await observations();
  const invalid = [
    { metric: "other", value: 1 }, { metric, value: 1, url: "/private" },
    { metric }, { metric, value: "1" }, { metric, value: null },
    { metric, value: -0.01 }, { metric, value: 120.01 },
  ];
  for (const [i, body] of invalid.entries()) {
    const res = await report(body, `192.0.2.${i + 2}`);
    expect(res.statusCode, res.body).toBe(422);
  }
  expect(await observations()).toBe(before);
});
