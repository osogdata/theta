import { describe, it, expect } from "vitest";
import { redactQuery } from "../redactQuery";
import { redactBreadcrumb, redactEvent, redactReplayEvent } from "../sentry-redact";

describe("redactQuery", () => {
  it("drops lat/lng on any path, keeps the rest", () => {
    expect(redactQuery("/api/v1/groups/near?lat=55.1&lng=11.2")).toBe("/api/v1/groups/near");
    expect(redactQuery("https://x.dk/api/v1/groups?q=a&lat=1&limit=5#h")).toBe("https://x.dk/api/v1/groups?q=a&limit=5#h");
  });
  it("compares keys decoded", () => {
    expect(redactQuery("/groups/near?%6Cat=1&l%6Eg=2&x=3")).toBe("/groups/near?x=3");
  });
  it("drops q only on /places/search", () => {
    expect(redactQuery("/api/v1/places/search?q=Vej+1&limit=3")).toBe("/api/v1/places/search?limit=3");
    expect(redactQuery("/api/v1/groups?q=strik")).toBe("/api/v1/groups?q=strik");
  });
  it("drops sted only on /begivenheder: it can be an address", () => {
    expect(redactQuery("https://x.dk/begivenheder?sted=Vej+1&lat=56.1&lng=10.2&km=25")).toBe("https://x.dk/begivenheder?km=25");
    expect(redactQuery("/grupper?sted=x")).toBe("/grupper?sted=x");
  });
  it("leaves a url without a query alone", () => {
    expect(redactQuery("/grupper")).toBe("/grupper");
  });
});

describe("redactBreadcrumb", () => {
  it("redacts url, from and to", () => {
    const c = redactBreadcrumb({ category: "fetch", data: { url: "/groups/near?lat=1&lng=2", status_code: 200 } });
    expect(c.data).toEqual({ url: "/groups/near", status_code: 200 });
    const n = redactBreadcrumb({ category: "navigation", data: { from: "/a?lat=1", to: "/b?lng=2&k=1" } });
    expect(n.data).toEqual({ from: "/a", to: "/b?k=1" });
  });
  it("redacts previous", () => {
    expect(redactBreadcrumb({ data: { previous: "/a?lat=1" } }).data).toEqual({ previous: "/a" });
  });
  it("passes a breadcrumb without data", () => {
    const c = { category: "ui.click" };
    expect(redactBreadcrumb(c)).toBe(c);
  });
});

describe("redactReplayEvent", () => {
  it("redacts a network span's name, description and data.url", () => {
    const ev = {
      type: 5,
      data: { tag: "performanceSpan", payload: { op: "resource.fetch", description: "/groups/near?lat=1&lng=2", name: "/groups/near?lat=1", data: { url: "/groups/near?lat=1&lng=2" } } },
    };
    const out = redactReplayEvent(ev);
    expect(out.data.payload).toMatchObject({ description: "/groups/near", name: "/groups/near", data: { url: "/groups/near" } });
  });
  it("redacts a navigation span's previous url", () => {
    const ev = { type: 5, data: { tag: "performanceSpan", payload: { data: { previous: "/kort/naal?lat=1&lng=2", url: "/b" } } } };
    expect(redactReplayEvent(ev).data.payload).toMatchObject({ data: { previous: "/kort/naal", url: "/b" } });
  });
  it("leaves other events alone", () => {
    const ev = { type: 3, data: {} };
    expect(redactReplayEvent(ev)).toBe(ev);
  });
});

describe("redactEvent", () => {
  it("drops the place from an error's page, its Referer and a replay's pages", () => {
    const e = redactEvent({
      request: { url: "https://x.dk/begivenheder?lat=56.1&lng=10.2&sted=Vej+1&km=25", headers: { Referer: "https://x.dk/begivenheder?sted=Vej+1" } },
    });
    expect(e.request).toEqual({ url: "https://x.dk/begivenheder?km=25", headers: { Referer: "https://x.dk/begivenheder" } });
    const r = redactEvent({ type: "replay_event", urls: ["https://x.dk/begivenheder?lat=1&lng=2"] } as never) as { urls: string[] };
    expect(r.urls).toEqual(["https://x.dk/begivenheder"]);
  });
  it("drops it from the server's own query string too", () => {
    const e = redactEvent({ request: { url: "https://x.dk/begivenheder?sted=Vej+1&km=25", query_string: "sted=Vej+1&km=25" } });
    expect(e.request?.query_string).toBe("km=25");
  });
  it("drops it from the server's Next context", () => {
    const e = redactEvent({ contexts: { nextjs: { request_path: "/begivenheder?sted=Vej+1&lat=56.1&lng=10.2&tid=weekend", router_kind: "App Router" } } });
    expect(e.contexts?.nextjs).toEqual({ request_path: "/begivenheder?tid=weekend", router_kind: "App Router" });
  });
  it("leaves an event without either alone", () => {
    const e = { message: "x" };
    expect(redactEvent(e)).toBe(e);
  });
});
