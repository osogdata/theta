import type { LookupAddress } from "node:dns";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DNS REBINDING — the name that is public when we check it and private when
 * we connect.
 *
 * `isAllowedUrl` resolves a name and judges the answer; the request used to
 * resolve it AGAIN when it connected. A record with a zero TTL can answer a
 * public address to the first lookup and a loopback one to the second, and the
 * request then went wherever the second answer said. These tests play that DNS
 * server: the pre-check (`node:dns/promises`) is told something public, the
 * connect (`node:dns`, which is what the guarded agent resolves with) is told
 * 127.0.0.1, and a real HTTP server on loopback counts whether anything
 * arrived.
 *
 * NOTHING HERE STUBS `fetch`. The point is the global `fetch` and the undici
 * agent together, so this file is also what fails if a Node upgrade stops
 * honouring the `dispatcher` we hand it.
 */
const prefilter = vi.fn(async (): Promise<LookupAddress[]> => [{ address: "93.184.216.34", family: 4 }]);
vi.mock("node:dns/promises", () => ({ lookup: prefilter }));

vi.mock("node:dns", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns")>();
  return {
    ...real,
    // What the record says by the time the socket asks: loopback.
    lookup: (_host: string, _opts: unknown, cb: (err: null, addrs: LookupAddress[]) => void) =>
      cb(null, [{ address: "127.0.0.1", family: 4 }]),
  };
});

const { createGuardedAgent, fetchExternalPreview, fetchGuarded } = await import(
  "../src/modules/link-previews/fetch.ts"
);
const { fetchRemoteImage, ImageCache } = await import("../src/modules/link-previews/image-proxy.ts");

let server: Server;
let port = 0;
let hits = 0;

beforeAll(async () => {
  server = createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><head><meta property="og:title" content="Internal"></head></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  hits = 0;
  prefilter.mockClear();
});

/** A resolver that answers `addresses` for every name, as `dns.lookup` with `all`. */
function answering(...addresses: string[]) {
  return (_host: string, _opts: unknown, cb: (err: null, addrs: LookupAddress[]) => void) =>
    cb(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
}

/** Request options naming `agent`, cast for the same type skew `guardedDispatcher` documents. */
function through(agent: unknown): RequestInit {
  return { dispatcher: agent } as unknown as RequestInit;
}

/** The reason undici's `fetch failed` gives, so a refusal is told apart from a broken agent. */
async function refusal(promise: Promise<unknown>): Promise<string | undefined> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  return (err as { cause?: { code?: string } } | undefined)?.cause?.code;
}

describe("the guarded agent judges the address it connects to", () => {
  it("refuses a name that resolves to loopback at connect time", async () => {
    const agent = createGuardedAgent(answering("127.0.0.1"));
    const code = await refusal(fetch(`http://rebind.example.com:${port}/`, through(agent)));
    expect(code).toBe("ERR_SSRF_BLOCKED");
    expect(hits).toBe(0);
    await agent.close();
  });

  it("refuses when any one of the answers is private, as the pre-check does", async () => {
    const agent = createGuardedAgent(answering("93.184.216.34", "127.0.0.1"));
    const code = await refusal(fetch(`http://mixed.example.com:${port}/`, through(agent)));
    expect(code).toBe("ERR_SSRF_BLOCKED");
    expect(hits).toBe(0);
    await agent.close();
  });

  it("refuses an IPv4-mapped loopback answer in its hex spelling", async () => {
    const agent = createGuardedAgent(answering("::ffff:7f00:1"));
    const code = await refusal(fetch(`http://mapped.example.com:${port}/`, through(agent)));
    expect(code).toBe("ERR_SSRF_BLOCKED");
    await agent.close();
  });

  it("refuses a literal private IP, which never reaches the lookup", async () => {
    const resolve = vi.fn(answering("93.184.216.34"));
    const agent = createGuardedAgent(resolve);
    const code = await refusal(fetch(`http://127.0.0.1:${port}/`, through(agent)));
    expect(code).toBe("ERR_SSRF_BLOCKED");
    expect(resolve).not.toHaveBeenCalled();
    expect(hits).toBe(0);
    await agent.close();
  });
});

describe("a rebinding name gets past the pre-check and no further", () => {
  /**
   * WHY EACH FETCH'S FAILURE IS RECORDED. The callers answer null for every
   * failure, and without the guarded agent the request would fail anyway —
   * the real resolver has never heard of `rebind.example.com` — so "null" alone
   * would pass against the old code. The cause code is what says it was the
   * guard that refused.
   *
   * ON PORT 80, not the test server's: the pre-check refuses any other port,
   * so these URLs cannot name it. The cause code is the evidence here.
   */
  const realFetch = globalThis.fetch;
  let causes: Array<string | undefined> = [];
  beforeEach(() => {
    causes = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const pending = realFetch(input, init);
      pending.catch((e: { cause?: { code?: string } }) => causes.push(e.cause?.code));
      return pending;
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  it("fetchGuarded refuses it", async () => {
    expect(await fetchGuarded(`http://rebind.example.com/`, { accept: "*/*" })).toBeNull();
    // The pre-check ran and was satisfied — this is the case it cannot catch.
    expect(prefilter).toHaveBeenCalled();
    expect(causes).toEqual(["ERR_SSRF_BLOCKED"]);
    expect(hits).toBe(0);
  });

  it("the preview endpoint's fetch refuses it", async () => {
    expect(await fetchExternalPreview(`http://rebind.example.com/`)).toBeNull();
    expect(prefilter).toHaveBeenCalled();
    expect(causes).toEqual(["ERR_SSRF_BLOCKED"]);
    expect(hits).toBe(0);
  });

  it("the image proxy refuses it", async () => {
    const cache = new ImageCache(1, 1024, 1024);
    expect(await fetchRemoteImage(`http://rebind.example.com/a.gif`, cache)).toBeNull();
    expect(prefilter).toHaveBeenCalled();
    expect(causes).toEqual(["ERR_SSRF_BLOCKED"]);
    expect(hits).toBe(0);
  });
});
