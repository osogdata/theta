import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { reportError } from "../src/sentry.ts";
import { resetConfig } from "../src/config.ts";
import { fromUtm32, searchPlaces } from "../src/modules/places/search.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-1342: `GET /places/search`, a proxy for Klimadatastyrelsen's Bifrost
 * `/resolve`. fetch is always stubbed; the provider is never called from here.
 * The fixture is a real Bifrost answer for "Rådhuspladsen 1, 1550 København V".
 */

vi.mock("../src/sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sentry.ts")>()),
  reportError: vi.fn(),
}));

const FIXTURE = readFileSync(new URL("./fixtures/bifrost-resolve.json", import.meta.url), "utf8");
const CLIENT = { "x-theta-client": "theta-test/1.0" };

const ok = (body: string = FIXTURE) =>
  vi.fn(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }));

let app: FastifyInstance;
const savedToken = process.env.DATAFORSYNINGEN_TOKEN;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await closeFactories();
});
beforeEach(() => {
  process.env.DATAFORSYNINGEN_TOKEN = "test-token";
  resetConfig();
});
afterEach(() => {
  if (savedToken === undefined) delete process.env.DATAFORSYNINGEN_TOKEN;
  else process.env.DATAFORSYNINGEN_TOKEN = savedToken;
  resetConfig();
  vi.unstubAllGlobals();
});

describe("searchPlaces", () => {
  it("maps matches to a label and a point in degrees", async () => {
    const fetchImpl = ok();
    const hits = await searchPlaces("Rådhuspladsen 1", fetchImpl as unknown as typeof fetch);
    expect(hits.map((h) => h.label)).toEqual([
      "Rådhuspladsen 1, 1550 København V",
      "Rådhuspladsen 11, 1550 København V",
      "Rådhuspladsen 14, 1550 København V",
    ]);
    // Copenhagen's city hall, from EPSG:25832 (724434.93, 6175755.61).
    expect(hits[0]!.point).toEqual({ lat: 55.675627, lng: 12.569578 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://bifrost.dataforsyningen.dk/resolve");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-token");
    expect(JSON.parse(String(init.body))).toEqual({ input: "Rådhuspladsen 1", limit: 8 });
  });

  it("converts UTM 32N to degrees across Denmark, and refuses what is outside it", () => {
    expect(fromUtm32([456955.1, 6267360.55])).toMatchObject({ lat: expect.closeTo(56.54861, 5), lng: expect.closeTo(8.29986, 5) });
    expect(fromUtm32([870000, 6125000])).toMatchObject({ lat: expect.closeTo(55.13303, 5), lng: expect.closeTo(14.80676, 5) });
    expect(fromUtm32([0, 0])).toBeNull();
    expect(fromUtm32(["724434.93", 6175755.61])).toBeNull();
    expect(fromUtm32(null)).toBeNull();
  });

  it("returns [] for fewer than 2 characters after trimming, without a fetch", async () => {
    const fetchImpl = ok();
    expect(await searchPlaces("  a ", fetchImpl as unknown as typeof fetch)).toEqual([]);
    expect(await searchPlaces("", fetchImpl as unknown as typeof fetch)).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("drops matches without a usable point or label instead of failing", async () => {
    const [first] = JSON.parse(FIXTURE).matches;
    const body = JSON.stringify({
      matches: [{ result: "Ingen punkt 1", point: null }, { result: "Udenfor 2", point: { type: "Point", coordinates: [0, 0] } }, { ...first, result: "" }, first],
    });
    const hits = await searchPlaces("Rådhus", ok(body) as unknown as typeof fetch);
    expect(hits.map((h) => h.label)).toEqual(["Rådhuspladsen 1, 1550 København V"]);
  });

  it("keeps addresses and roads, not towns or areas", async () => {
    const [first] = JSON.parse(FIXTURE).matches;
    const as = (kind: string, result: string) => ({ ...first, ref: { kind, id: "x" }, refs: { [kind]: "x" }, result });
    const body = JSON.stringify({
      matches: [as("city", "Odense C"), as("kommune", "Odense"), as("postcode", "5000"), as("street", "Vestergade, 5000 Odense C"), as("unit", "Vestergade 1, 1. th, 5000 Odense C"), first],
    });
    const hits = await searchPlaces("Odense", ok(body) as unknown as typeof fetch);
    expect(hits.map((h) => h.label)).toEqual(["Vestergade, 5000 Odense C", "Vestergade 1, 1. th, 5000 Odense C", "Rådhuspladsen 1, 1550 København V"]);
  });

  it("returns [] when nothing matches", async () => {
    expect(await searchPlaces("Xyzzy", ok(JSON.stringify({ input: "Xyzzy", matches: [] })) as unknown as typeof fetch)).toEqual([]);
  });

  it("answers placesUnavailable on a provider 500", async () => {
    const fetchImpl = vi.fn(async () => new Response("boom", { status: 500 }));
    await expect(searchPlaces("Rådhus", fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
      code: "placesUnavailable",
      cause: { message: "Bifrost 500" },
    });
  });

  it("answers placesUnavailable on a network error or timeout", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(searchPlaces("Rådhus", fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
      code: "placesUnavailable",
      cause: { message: "Bifrost unreachable: TimeoutError" },
    });
  });

  it("says why in the cause, without the token or the address", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    const cases: [() => Promise<Response>, string][] = [
      [async () => new Response("slow down", { status: 429 }), "Bifrost 429"],
      [async () => new Response("<html>", { status: 200 }), "Bifrost 200: body SyntaxError"],
      [async () => new Response("[]", { status: 200 }), "Bifrost 200: no matches list"],
      [async () => Promise.reject(refused), "Bifrost unreachable: TypeError ECONNRESET"],
    ];
    for (const [impl, why] of cases) {
      const err = await searchPlaces("Vestergade 12", vi.fn(impl) as unknown as typeof fetch).catch((e: Error) => e);
      expect(err).toMatchObject({ code: "placesUnavailable", cause: { message: why } });
      expect(String((err as Error).cause)).not.toMatch(/test-token|Vestergade/);
    }
  });

  it("answers placesUnavailable without a token, and does not fetch", async () => {
    delete process.env.DATAFORSYNINGEN_TOKEN;
    resetConfig();
    const fetchImpl = ok();
    await expect(searchPlaces("Rådhus", fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
      code: "placesUnavailable",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("GET /places/search", () => {
  it("is 401 for an anonymous caller", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/places/search?q=Rådhus", headers: CLIENT });
    expect(res.statusCode).toBe(401);
  });

  it("returns the hits to a signed-in caller", async () => {
    vi.stubGlobal("fetch", ok());
    const cookie = await signIn((await createUser()).id);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/places/search?q=${encodeURIComponent("Rådhuspladsen 2")}`,
      headers: { ...CLIENT, cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toHaveLength(3);
    expect(res.json().data[0].label).toBe("Rådhuspladsen 1, 1550 København V");
  });

  it("is 503 placesUnavailable when no token is configured", async () => {
    vi.mocked(reportError).mockClear();
    const logged: string[] = [];
    const quiet = await buildServer({ logStream: { write: (m: string) => void logged.push(m) } as never });
    await quiet.ready();
    delete process.env.DATAFORSYNINGEN_TOKEN;
    resetConfig();
    const fetchSpy = ok();
    vi.stubGlobal("fetch", fetchSpy);
    const cookie = await signIn((await createUser()).id);
    const res = await quiet.inject({
      method: "GET",
      url: "/api/v1/places/search?q=R%C3%A5dhus",
      headers: { ...CLIENT, cookie },
    });
    await quiet.close();
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("placesUnavailable");
    expect(reportError).not.toHaveBeenCalled();
    expect(logged.join("")).not.toContain("api/v1 error");
  });

  it("never logs the typed address", async () => {
    vi.stubGlobal("fetch", ok());
    const lines: string[] = [];
    const logged = await buildServer({ logStream: { write: (l: string) => void lines.push(l) } as never });
    await logged.ready();
    const cookie = await signIn((await createUser()).id);
    await logged.inject({
      method: "GET",
      url: "/api/v1/places/search?q=Vestergade%2012",
      headers: { ...CLIENT, cookie },
    });
    await logged.close();
    expect(lines.some((l) => l.includes("/places/search"))).toBe(true);
    expect(lines.filter((l) => l.includes("Vestergade") || l.includes("q="))).toEqual([]);
  });
});
