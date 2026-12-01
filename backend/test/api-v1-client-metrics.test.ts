import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUTH_LIMITS, resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { resetConfig } from "../src/config.ts";
import { registry } from "../src/lib/metrics.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * POST /api/v1/client-metrics — OSO-1616 #20. What is asserted is the
 * exposition text Prometheus scrapes, as in latency-metrics.test.ts, because
 * the dashboards are written against exactly those names and labels.
 */

let app: FastifyInstance;
let viewer: SeededUser;
let cookie: string;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  viewer = await createUser({ name: "Måler Marie" });
  cookie = await signIn(viewer.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function post(body: unknown, headers: Record<string, string> = { ...CLIENT, cookie }) {
  return app.inject({ method: "POST", url: "/api/v1/client-metrics", headers, payload: body as object });
}

/** The value of one sample line, or undefined when the series is absent. */
async function sample(name: string, labels: Record<string, string>): Promise<number | undefined> {
  const text = await registry.metrics();
  for (const line of text.split("\n")) {
    if (!line.startsWith(`${name}{`)) continue;
    const ok = Object.entries(labels).every(([k, v]) => line.includes(`${k}="${v}"`));
    if (ok) return Number(line.slice(line.lastIndexOf(" ") + 1));
  }
  return undefined;
}

describe("client metrics", () => {
  it("exists at 0 for every platform and outcome before anything is reported", async () => {
    for (const platform of ["web", "ios", "android"]) {
      for (const outcome of ["started", "failed", "abandoned"]) {
        expect(
          await sample("theta_client_video_start_attempts_total", { platform, outcome }),
        ).toBeTypeOf("number");
      }
      expect(await sample("theta_client_video_played_seconds_total", { platform })).toBeTypeOf("number");
      expect(await sample("theta_client_video_stall_seconds_count", { platform })).toBeTypeOf("number");
      expect(await sample("theta_client_video_startup_seconds_count", { platform })).toBeTypeOf("number");
    }
  });

  it("observes a batch and answers 204", async () => {
    const before = {
      started: (await sample("theta_client_video_start_attempts_total", { platform: "ios", outcome: "started" }))!,
      failed: (await sample("theta_client_video_start_attempts_total", { platform: "ios", outcome: "failed" }))!,
      startups: (await sample("theta_client_video_startup_seconds_count", { platform: "ios" }))!,
      fast: (await sample("theta_client_video_startup_seconds_bucket", { platform: "ios", le: "1" }))!,
      stalls: (await sample("theta_client_video_stall_seconds_count", { platform: "ios" }))!,
      played: (await sample("theta_client_video_played_seconds_total", { platform: "ios" }))!,
    };
    const res = await post({
      platform: "ios",
      video: {
        starts: [{ outcome: "started", seconds: 0.8 }, { outcome: "failed" }],
        stalls: [1.5, 0.3],
        playedSeconds: 42,
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");

    expect(await sample("theta_client_video_start_attempts_total", { platform: "ios", outcome: "started" })).toBe(before.started + 1);
    expect(await sample("theta_client_video_start_attempts_total", { platform: "ios", outcome: "failed" })).toBe(before.failed + 1);
    expect(await sample("theta_client_video_startup_seconds_count", { platform: "ios" })).toBe(before.startups + 1);
    expect(await sample("theta_client_video_startup_seconds_bucket", { platform: "ios", le: "1" })).toBe(before.fast + 1);
    expect(await sample("theta_client_video_stall_seconds_count", { platform: "ios" })).toBe(before.stalls + 2);
    expect(await sample("theta_client_video_played_seconds_total", { platform: "ios" })).toBe(before.played + 42);
  });

  it("clamps a value past the useful range instead of letting it drag the sum", async () => {
    const sum = (await sample("theta_client_video_stall_seconds_sum", { platform: "android" }))!;
    const played = (await sample("theta_client_video_played_seconds_total", { platform: "android" }))!;
    expect((await post({ platform: "android", video: { stalls: [3000], playedSeconds: 3000 } })).statusCode).toBe(204);
    expect(await sample("theta_client_video_stall_seconds_sum", { platform: "android" })).toBe(sum + 60);
    expect(await sample("theta_client_video_played_seconds_total", { platform: "android" })).toBe(played + 300);
  });

  it("refuses anything that is not a predefined measurement, and mints no series", async () => {
    const refused = [
      { platform: "windows", video: {} },
      { platform: "web", video: { stalls: [-1] } },
      { platform: "web", video: { stalls: [999_999] } },
      { platform: "web", video: { playedSeconds: "10" } },
      { platform: "web", video: { starts: [{ outcome: "exploded" }] } },
      { platform: "web", video: { starts: [{ outcome: "started", seconds: 1, url: "https://x" }] } },
      { platform: "web", video: { stalls: Array.from({ length: 51 }, () => 1) } },
      { platform: "web", userId: 7 },
    ];
    for (const body of refused) expect((await post(body)).statusCode, JSON.stringify(body)).toBe(422);
    const text = await registry.metrics();
    expect(text).not.toContain("windows");
    expect(text).not.toContain("exploded");
  });

  it("refuses somebody signed out, and a cookie without X-Theta-Client", async () => {
    expect((await post({ platform: "web" }, CLIENT)).statusCode).toBe(401);
    expect((await post({ platform: "web" }, { cookie })).statusCode).toBe(403);
  });
});

describe("client metrics rate limit", () => {
  beforeAll(() => {
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
  });
  afterAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
    resetConfig();
    resetAuthRateLimits();
  });
  beforeEach(() => resetAuthRateLimits());

  it("caps one account, and not another", async () => {
    const max = AUTH_LIMITS.clientMetrics.perOriginTotal;
    for (let i = 0; i < max; i++) expect((await post({ platform: "web" })).statusCode).toBe(204);
    const refused = await post({ platform: "web" });
    expect(refused.statusCode).toBe(429);
    expect(refused.headers["retry-after"]).toBeDefined();

    const other = await createUser({ name: "Anden Anders" });
    const otherCookie = await signIn(other.id);
    expect((await post({ platform: "web" }, { ...CLIENT, cookie: otherCookie })).statusCode).toBe(204);
  });
});
