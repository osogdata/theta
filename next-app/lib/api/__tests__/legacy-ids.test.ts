import { describe, it, expect, vi, afterEach } from "vitest";
import { resolveLegacyId } from "../legacy-ids";

/**
 * `resolveLegacyId` runs in the middleware, in front of the page: it must
 * forward the visitor's cookie (the mapping is viewer-scoped) and address (the
 * backend's rate limits key on it), and must turn
 * EVERY failure into `null`, so an old address that does not resolve is
 * passed through rather than failing the navigation.
 */
function answer(status: number, body: unknown) {
  const fetch = vi.fn<(request: Request) => Promise<Response>>(async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("resolveLegacyId", () => {
  it("asks the backend with the visitor's cookie and address and returns the new id", async () => {
    const fetch = answer(200, { data: { id: 412345678901234 }, meta: { requestId: "r" } });
    const incoming = new Headers({
      cookie: "_t=abc",
      "x-forwarded-for": "198.51.100.9, 203.0.113.7",
      "user-agent": "Mozilla/5.0",
    });
    await expect(resolveLegacyId("group", "havehjaelp", incoming)).resolves.toBe(412345678901234);
    const request = fetch.mock.calls[0][0];
    expect(new URL(request.url).pathname).toBe("/api/v1/legacy-ids/group/havehjaelp");
    expect(request.headers.get("cookie")).toBe("_t=abc");
    // Unchanged, as the browser path forwards it: the backend picks the entry
    // its trusted hops wrote, and a forged one further left is never reached.
    expect(request.headers.get("x-forwarded-for")).toBe("198.51.100.9, 203.0.113.7");
    // Only those two: nothing else about the visitor travels.
    expect(request.headers.get("user-agent")).not.toBe("Mozilla/5.0");
  });

  it("is null for a 404", async () => {
    answer(404, { error: { code: "notFound", message: "x" }, meta: { requestId: "r" } });
    await expect(resolveLegacyId("post", "187", new Headers())).resolves.toBeNull();
  });

  it("is null when the backend cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(resolveLegacyId("post", "187", new Headers())).resolves.toBeNull();
  });
});
