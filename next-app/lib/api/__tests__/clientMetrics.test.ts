// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { sendClientMetrics } from "../clientMetrics";

/**
 * OSO-1616 #20. A keepalive fetch rather than a beacon, because a beacon
 * cannot carry `X-Theta-Client` and the cookie surface refuses a POST without
 * it; and it never throws, because its caller is a video player.
 */

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const body = { platform: "web" as const, video: { stalls: [1.5] } };

describe("sendClientMetrics", () => {
  it("posts the batch with the client header, kept alive past the page", async () => {
    let seen: Request | undefined;
    server.use(
      http.post("/api/v1/client-metrics", async ({ request }) => {
        seen = request.clone();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    expect(await sendClientMetrics(body)).toBe(true);
    expect(seen!.headers.get("x-theta-client")).toMatch(/^theta-web\//);
    expect(seen!.keepalive).toBe(true);
    expect(await seen!.json()).toEqual(body);
  });

  it("answers false when signed out, and swallows a network failure", async () => {
    server.use(http.post("/api/v1/client-metrics", () => new HttpResponse(null, { status: 401 })));
    expect(await sendClientMetrics(body)).toBe(false);
    server.use(http.post("/api/v1/client-metrics", () => HttpResponse.error()));
    expect(await sendClientMetrics(body)).toBe(true);
  });
});
