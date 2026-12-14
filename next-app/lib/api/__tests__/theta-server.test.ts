import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A page's server-side read carries the visitor's session and address to the
 * backend (`forwarded-headers.ts`). Without the address, every page read
 * arrived from the Next server's own address and all visitors shared one
 * rate-limit bucket per server.
 */
const incoming = { headers: new Headers() };
vi.mock("next/headers", () => ({ headers: async () => incoming.headers }));

const { thetaServerApi } = await import("../theta-server");

function captureFetch() {
  const fetch = vi.fn<(request: Request) => Promise<Response>>(
    async () =>
      new Response(JSON.stringify({ data: { id: 1 }, meta: { requestId: "r" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  incoming.headers = new Headers();
});

describe("thetaServerApi", () => {
  it("forwards the visitor's cookie and X-Forwarded-For, and nothing else of theirs", async () => {
    incoming.headers = new Headers({
      cookie: "_t=abc",
      "x-forwarded-for": "198.51.100.9, 203.0.113.7",
      "user-agent": "Mozilla/5.0",
    });
    const fetch = captureFetch();
    const api = await thetaServerApi();
    await api.http.GET("/legacy-ids/{kind}/{old}", { params: { path: { kind: "group", old: "x" } } });

    const request = fetch.mock.calls[0]![0];
    expect(request.headers.get("cookie")).toBe("_t=abc");
    expect(request.headers.get("x-forwarded-for")).toBe("198.51.100.9, 203.0.113.7");
    expect(request.headers.get("user-agent")).not.toBe("Mozilla/5.0");
  });

  it("sends neither header when the visitor had none", async () => {
    const fetch = captureFetch();
    const api = await thetaServerApi();
    await api.http.GET("/legacy-ids/{kind}/{old}", { params: { path: { kind: "group", old: "x" } } });

    const request = fetch.mock.calls[0]![0];
    expect(request.headers.get("cookie")).toBeNull();
    expect(request.headers.get("x-forwarded-for")).toBeNull();
  });
});
