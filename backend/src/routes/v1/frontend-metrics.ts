import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { defineRoute, PUBLIC } from "../../http/define-route.ts";
import { videoStartup } from "../../lib/metrics.ts";

interface Metric {
  name: string;
  value: z.ZodNumber;
  record: (value: number) => void;
}

// Derive validation, the generated client contract and dispatch from the same
// allowlist. Never use a client-supplied name as a Prometheus name or label.
export function frontendMetrics(first: Metric, ...others: Metric[]) {
  const schema = ({ name, value }: Metric) => z.strictObject({ metric: z.literal(name), value });
  const body = z.discriminatedUnion("metric", [schema(first), ...others.map(schema)]);
  const handlers = new Map([first, ...others].map(({ name, record }) => [name, record]));
  return {
    body,
    record({ metric, value }: z.infer<typeof body>) {
      handlers.get(metric)!(value);
    },
  };
}

// Add one entry per metric, including the unit in its name, then regenerate
// OpenAPI and the client. The transport is independent of the instrument type.
const metrics = frontendMetrics({
  name: "video_startup_seconds",
  value: z.number().min(0).max(120),
  record: (seconds) => videoStartup.observe(seconds),
});

export async function frontendMetricsRoutes(app: FastifyInstance) {
  defineRoute(app, {
    method: "POST",
    url: "/frontend-metrics",
    visibility: PUBLIC,
    summary: "Record one observation of a supported frontend metric.",
    schema: { body: metrics.body },
    response: { noContent: true },
    handler: async (request) => metrics.record(request.body),
  });
}
