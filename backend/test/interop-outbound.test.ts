import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * REQUESTS TO A CONNECTED APP OR A VERIFICATION PROVIDER (`interop/outbound.ts`):
 * in production they go through the same connect-time address guard as link
 * previews, and every answer is read through a byte cap.
 *
 * Production is the one thing faked here: outside it the guard is off, so the
 * rest of the interop suite can talk to its servers on 127.0.0.1.
 */
const mode = vi.hoisted(() => ({ production: true }));
vi.mock("../src/config.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/config.ts")>();
  return { ...original, config: () => ({ ...original.config(), isProduction: mode.production }) };
});

const { guardedDispatcher } = await import("../src/modules/link-previews/fetch.ts");
const { postSignedEvent } = await import("../src/modules/interop/apps/events.ts");
const { clearProviderCaches, discover } = await import("../src/modules/interop/verification/flow.ts");
const { MAX_ANSWER_BYTES } = await import("../src/modules/interop/outbound.ts");

const event = { specversion: "1.0", id: "e-1", source: "https://theta.example", type: "dk.theta.test", time: "", data: {} };

let server: Server;
let answer = "{}";
let base = "";

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(answer);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  mode.production = true;
  answer = "{}";
  vi.unstubAllGlobals();
  clearProviderCaches();
});

describe("interop outbound requests", () => {
  it("in production, refuse to open a socket to a private address", async () => {
    const result = await postSignedEvent({ url: `${base}/hook`, secret: "s" }, event as never);
    expect(result).toMatchObject({ kind: "failed", reason: "network" });
    await expect(discover(base)).rejects.toThrow();
  });

  it("outside production, reach a server on this machine", async () => {
    mode.production = false;
    answer = JSON.stringify({ ok: true });
    const result = await postSignedEvent({ url: `${base}/hook`, secret: "s" }, event as never);
    expect(result).toEqual({ kind: "answered", status: 200, body: { ok: true } });
  });

  it("pass the guarded dispatcher on every request in production", async () => {
    const seen: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        seen.push(init?.dispatcher);
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }),
    );
    await postSignedEvent({ url: "https://app.example/hook", secret: "s" }, event as never);
    await discover("https://idp.example").catch(() => {});
    expect(seen).toHaveLength(2);
    for (const d of seen) expect(d).toBe(guardedDispatcher);
  });

  it("read no more than the cap of an answer: a longer one does not parse", async () => {
    mode.production = false;
    answer = JSON.stringify({ pad: "x".repeat(MAX_ANSWER_BYTES) });
    // Just within the cap, the same shape still parses.
    const within = { pad: "x".repeat(MAX_ANSWER_BYTES - 20) };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(within))));
    expect(await postSignedEvent({ url: "https://app.example/hook", secret: "s" }, event as never)).toEqual({
      kind: "answered",
      status: 200,
      body: within,
    });
    vi.unstubAllGlobals();
    const result = await postSignedEvent({ url: `${base}/hook`, secret: "s" }, event as never);
    expect(result).toEqual({ kind: "answered", status: 200, body: null });
  });
});
