import { afterAll, beforeAll, expect, it, vi } from "vitest";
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

const metric = "video_startup_seconds";

it("observes one sample per valid report, including both bounds, until the global IP limit", async () => {
  const before = await observations();
  for (const [i, seconds] of [0, 120, 0.25, 1, 2].entries()) {
    const res = await report({ metric, seconds }, "192.0.2.1");
    expect(res.statusCode, res.body).toBe(204);
    expect(await observations()).toBe(before + i + 1);
  }
  expect((await report({ metric, seconds: 1 }, "192.0.2.1")).statusCode).toBe(429);
  expect(await observations()).toBe(before + 5);
});

it("rejects unknown metrics, extra fields, missing, non-numeric and out-of-range durations", async () => {
  const before = await observations();
  const invalid = [
    { metric: "other", seconds: 1 }, { metric, seconds: 1, url: "/private" },
    { metric }, { metric, seconds: "1" }, { metric, seconds: null },
    { metric, seconds: -0.01 }, { metric, seconds: 120.01 },
  ];
  for (const [i, body] of invalid.entries()) {
    const res = await report(body, `192.0.2.${i + 2}`);
    expect(res.statusCode, res.body).toBe(422);
  }
  expect(await observations()).toBe(before);
});
