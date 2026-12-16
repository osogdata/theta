// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { ThetaError } from "@theta/api-client";
import { answerCall, cancelCall, declineCall, getCall, startCall } from "../api";

const server = setupServer();
const meta = { requestId: "req_test" };

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("calls api", () => {
  it("startCall posts media with an Idempotency-Key and returns data", async () => {
    let seen: { key: string | null; body: unknown } | null = null;
    server.use(
      http.post("*/api/v1/conversations/7/calls", async ({ request }) => {
        seen = { key: request.headers.get("Idempotency-Key"), body: await request.json() };
        return HttpResponse.json({ data: { call: { id: 3 } }, meta }, { status: 201 });
      }),
    );
    const join = await startCall(7, "video", false);
    expect(join).toEqual({ call: { id: 3 } });
    expect(seen!.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen!.body).toEqual({ media: "video", ring: false });
  });

  it("answerCall sends the device id", async () => {
    let body: unknown;
    server.use(
      http.post("*/api/v1/calls/3/answer", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ data: { call: { id: 3 } }, meta });
      }),
    );
    await answerCall(3);
    expect(body).toEqual({ deviceId: expect.stringMatching(/^web-/) });
  });

  it("getCall sends deviceId and ifChanged and returns unchanged on a hit", async () => {
    let q: URLSearchParams | null = null;
    server.use(
      http.get("*/api/v1/calls/3", ({ request }) => {
        q = new URL(request.url).searchParams;
        return HttpResponse.json({ data: null, meta: { ...meta, unchanged: true, state: "s2" } });
      }),
    );
    const res = await getCall(3, "s1");
    expect(q!.get("ifChanged")).toBe("s1");
    expect(q!.get("deviceId")).toMatch(/^web-/);
    expect(res).toMatchObject({ unchanged: true, state: "s2" });
  });

  it("declineCall resolves on 204", async () => {
    server.use(http.post("*/api/v1/calls/3/decline", () => new HttpResponse(null, { status: 204 })));
    await expect(declineCall(3)).resolves.toBeUndefined();
  });

  it("cancelCall throws ThetaError with code callAlreadyAnswered on 409", async () => {
    server.use(
      http.post("*/api/v1/calls/3/cancel", () =>
        HttpResponse.json(
          { error: { code: "callAlreadyAnswered", message: "x" }, meta },
          { status: 409 },
        ),
      ),
    );
    const err = await cancelCall(3).catch((e) => e);
    expect(err).toBeInstanceOf(ThetaError);
    expect(err.code).toBe("callAlreadyAnswered");
  });
});
