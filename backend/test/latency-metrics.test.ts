import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registry, renderMetrics, setQueueSource, statusClass } from "../src/lib/metrics.ts";
import { startMetricsServer } from "../src/lib/metrics-server.ts";
import { startOutboundMetrics, targetOf } from "../src/lib/outbound-metrics.ts";
import { observeJobWait, timeJob } from "../src/modules/notifications/job-metrics.ts";
import { buildServer } from "../src/server.ts";

/**
 * The latency metrics (src/lib/metrics.ts and its three feeders). What is
 * asserted is the exposition text Prometheus scrapes, because the queries in
 * theta-kube-setup monitoring/alerts.yaml are written against exactly those
 * names and labels.
 */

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

describe("request metrics", () => {
  it("times a response by route template, and an unmatched path as `unmatched`", async () => {
    const app = await buildServer();
    try {
      const before =
        (await sample("theta_http_request_duration_seconds_count", { route: "/health" })) ?? 0;
      await app.inject({ method: "GET", url: "/health" });
      await app.inject({ method: "GET", url: "/no/such/path/4711" });

      expect(
        await sample("theta_http_request_duration_seconds_count", {
          method: "GET",
          route: "/health",
          status_class: "2xx",
        }),
      ).toBe(before + 1);
      expect(
        await sample("theta_http_request_duration_seconds_count", {
          route: "unmatched",
          status_class: "4xx",
        }),
      ).toBeGreaterThanOrEqual(1);
      // Never the raw URL: that would be a series per id.
      expect(await registry.metrics()).not.toContain("4711");
    } finally {
      await app.close();
    }
  });

  it("times a streamed body to when it is ready, not to the client's download", async () => {
    const app = await buildServer();
    app.get("/test/stream", async (_request, reply) => {
      let chunks = 0;
      const body = new Readable({
        read() {
          setTimeout(() => this.push(chunks++ < 4 ? Buffer.alloc(100) : null), 100);
        },
      });
      return reply.type("application/octet-stream").send(body);
    });
    try {
      const res = await app.inject({ method: "GET", url: "/test/stream" });
      expect(res.rawPayload.length).toBe(400); // the body took ~500 ms to arrive
      expect(await sample("theta_http_request_duration_seconds_sum", { route: "/test/stream" })).toBeLessThan(0.25);
    } finally {
      await app.close();
    }
  });

  it("times a request whose client hung up before the handler finished", async () => {
    const app = await buildServer();
    app.get("/test/hang", async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { ok: true };
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const { port } = app.server.address() as AddressInfo;
      const req = http.get(`http://127.0.0.1:${port}/test/hang`);
      req.on("error", () => {});
      setTimeout(() => req.destroy(), 50);
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(await sample("theta_http_request_duration_seconds_count", { route: "/test/hang" })).toBe(1);
      // The handler's 300 ms, give or take timer granularity (CI measured 299.4).
      expect(await sample("theta_http_request_duration_seconds_sum", { route: "/test/hang" })).toBeGreaterThan(0.25);
    } finally {
      await app.close();
    }
  });

  it("buckets status codes into classes", () => {
    expect([200, 204, 302, 404, 503].map(statusClass)).toEqual(["2xx", "2xx", "3xx", "4xx", "5xx"]);
  });
});

describe("outbound metrics", () => {
  let server: http.Server;
  let origin: string;

  beforeAll(async () => {
    startOutboundMetrics();
    server = http.createServer((_req, res) => res.writeHead(201).end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it("times fetch() and node:http alike, under a target name rather than the host", async () => {
    const before =
      (await sample("theta_outbound_request_duration_seconds_count", { target: "other", outcome: "2xx" })) ?? 0;
    await (await fetch(`${origin}/a`)).text();
    await new Promise<void>((resolve) =>
      http.get(`${origin}/b`, (res) => {
        res.resume();
        res.on("end", resolve);
      }),
    );
    expect(
      await sample("theta_outbound_request_duration_seconds_count", { target: "other", outcome: "2xx" }),
    ).toBe(before + 2);
    expect(await registry.metrics()).not.toContain("127.0.0.1");
  });

  it("counts a refused node:http request as an error", async () => {
    const before =
      (await sample("theta_outbound_request_duration_seconds_count", { target: "other", outcome: "error" })) ?? 0;
    await new Promise<void>((resolve) => http.get("http://127.0.0.1:1/").on("error", () => resolve()));
    expect(
      await sample("theta_outbound_request_duration_seconds_count", { target: "other", outcome: "error" }),
    ).toBe(before + 1);
  });

  it("names the services it knows and folds every other host into `other`", () => {
    expect(targetOf("video.bunnycdn.com")).toBe("bunny");
    expect(targetOf("fcm.googleapis.com")).toBe("webpush");
    expect(targetOf("jmt17.google.com")).toBe("webpush");
    expect(targetOf("updates.push.services.mozilla.com")).toBe("webpush");
    expect(targetOf("exp.host")).toBe("expo");
    expect(targetOf("o123.ingest.de.sentry.io")).toBe("sentry");
    expect(targetOf("www.example.org")).toBe("other");
  });
});

describe("job metrics", () => {
  it("measures wait from when the job was due, not from when it was created", async () => {
    const queue = "test.latency-wait";
    observeJobWait(queue, {
      createdOn: new Date("2026-10-13T10:00:00Z"),
      startAfter: new Date("2026-10-13T12:00:00Z"),
      startedOn: new Date("2026-10-13T12:00:03Z"),
    });
    expect(await sample("theta_job_wait_seconds_sum", { queue })).toBe(3);
    // A job fetched without metadata is skipped, not recorded as zero.
    observeJobWait(queue, {});
    expect(await sample("theta_job_wait_seconds_count", { queue })).toBe(1);
  });

  it("records a handler's time as completed or failed, and rethrows", async () => {
    const queue = "test.latency-run";
    await timeJob(queue, async () => "ok");
    await expect(
      timeJob(queue, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await sample("theta_job_duration_seconds_count", { queue, outcome: "completed" })).toBe(1);
    expect(await sample("theta_job_duration_seconds_count", { queue, outcome: "failed" })).toBe(1);
  });
});

describe("queue gauge", () => {
  afterAll(() => setQueueSource(undefined));

  it("reports ready as queued minus deferred, per queue", async () => {
    setQueueSource(async () => [{ name: "theta.push", queuedCount: 7, deferredCount: 2, activeCount: 3 }]);
    expect(await sample("theta_queue_jobs", { queue: "theta.push", state: "ready" })).toBe(5);
    expect(await sample("theta_queue_jobs", { queue: "theta.push", state: "deferred" })).toBe(2);
    expect(await sample("theta_queue_jobs", { queue: "theta.push", state: "active" })).toBe(3);
  });

  it("leaves the gauge empty when the read fails, and the scrape still renders", async () => {
    setQueueSource(async () => {
      throw new Error("database unreachable");
    });
    const text = await renderMetrics();
    expect(text).not.toMatch(/^theta_queue_jobs\{/m);
    expect(text).toContain("theta_dm_unwraps_total");
  });

  it("is absent where no queue is worked (the web pods)", async () => {
    setQueueSource(undefined);
    expect(await registry.metrics()).not.toMatch(/^theta_queue_jobs\{/m);
  });
});

describe("metrics server", () => {
  it("serves this registry and the DM counters in one scrape", async () => {
    const server = startMetricsServer(0, renderMetrics, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    try {
      const port = (server.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${port}/metrics`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("# TYPE theta_http_request_duration_seconds histogram");
      expect(text).toContain("# TYPE theta_dm_unwraps_total counter");
    } finally {
      server.close();
    }
  });
});
