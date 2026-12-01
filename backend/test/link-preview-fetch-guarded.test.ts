import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `fetchGuarded` READS A BODY ONLY WHEN SOMEBODY WILL USE IT (OSO-854): a 2xx
 * of a wanted type. The network is stubbed and each body counts its own
 * reads; the DNS answer is public so the SSRF guard runs as it does live.
 */
vi.mock("node:dns/promises", () => ({
  // One name that resolves inside, for the redirect re-checks; every other public.
  lookup: async (host: string) => [
    { address: host === "internal.example.com" ? "10.0.0.5" : "93.184.216.34", family: 4 },
  ],
}));

const { fetchExternalPreview, fetchGuarded, guardedDispatcher } = await import(
  "../src/modules/link-previews/fetch.ts"
);

let reads = 0;
function body(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull(controller) {
      reads += 1;
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  }, { highWaterMark: 0 }); // no pull until somebody reads
}

let answer: (url: string) => Response;
/** Every request that went out: where, and through which dispatcher. */
let calls: Array<{ url: string; dispatcher: unknown }> = [];
vi.stubGlobal("fetch", async (input: string | URL, init?: { dispatcher?: unknown }) => {
  const url = input.toString();
  calls.push({ url, dispatcher: init?.dispatcher });
  return answer(url);
});

beforeEach(() => {
  reads = 0;
  calls = [];
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe("fetchGuarded", () => {
  it("does not download a non-HTML link to preview it", async () => {
    answer = () => new Response(body("x".repeat(1000)), { status: 200, headers: { "content-type": "video/mp4" } });
    expect(await fetchExternalPreview("https://www.example.com/film.mp4")).toBeNull();
    expect(reads).toBe(0);
  });

  it("does not read the body of an error status, but still answers it", async () => {
    answer = () => new Response(body("<html>Not found</html>"), { status: 404, headers: { "content-type": "text/html" } });
    const res = await fetchGuarded("https://www.example.com/rss", { accept: "*/*" });
    expect(res).toMatchObject({ status: 404, body: "" });
    expect(reads).toBe(0);
  });

  it("reads a 2xx of a wanted type", async () => {
    answer = () =>
      new Response(body(`<html><head><meta property="og:title" content="Overskrift"></head></html>`), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    expect((await fetchExternalPreview("https://www.example.com/a"))?.title).toBe("Overskrift");
    expect(reads).toBeGreaterThan(0);
  });

  it("decodes a page that declares windows-1252 only in its own meta tag (OSO-1489)", async () => {
    const page = (meta: string) =>
      Buffer.from(`<html><head>${meta}<meta property="og:title" content="Rødgrød på Ærø"></head></html>`, "latin1");
    for (const meta of [
      `<meta charset="windows-1252">`,
      `<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">`,
    ]) {
      answer = () => new Response(page(meta), { status: 200, headers: { "content-type": "text/html" } });
      expect((await fetchExternalPreview("https://www.example.com/b"))?.title).toBe("Rødgrød på Ærø");
    }
  });

  it("lets the Content-Type header win over the page's meta charset", async () => {
    const html = `<html><head><meta charset="iso-8859-1"><meta property="og:title" content="Rødgrød"></head></html>`;
    answer = () =>
      new Response(new TextEncoder().encode(html), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    expect((await fetchExternalPreview("https://www.example.com/c"))?.title).toBe("Rødgrød");
  });

  it("reads a meta utf-16 label as utf-8, and lets a BOM beat a stale meta (OSO-1489)", async () => {
    const html = (meta: string) => `<html><head>${meta}<meta property="og:title" content="Rødgrød"></head></html>`;
    const utf8 = (text: string) => new TextEncoder().encode(text);
    answer = () =>
      new Response(utf8(html(`<meta charset="utf-16">`)), { status: 200, headers: { "content-type": "text/html" } });
    expect((await fetchExternalPreview("https://www.example.com/d"))?.title).toBe("Rødgrød");
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(html(`<meta charset="windows-1252">`))]);
    answer = () => new Response(bom, { status: 200, headers: { "content-type": "text/html" } });
    expect((await fetchExternalPreview("https://www.example.com/e"))?.title).toBe("Rødgrød");
  });

  it("still refuses a private address before any request", async () => {
    answer = () => {
      throw new Error("must not be fetched");
    };
    expect(await fetchGuarded("http://127.0.0.1/", { accept: "*/*" })).toBeNull();
  });

  it("sends every hop through the connect-time guard", async () => {
    answer = (url) =>
      url.endsWith("/start")
        ? new Response(null, { status: 302, headers: { location: "/end" } })
        : new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
    expect(await fetchGuarded("https://www.example.com/start", { accept: "*/*" })).toMatchObject({ status: 200 });
    expect(calls.map((c) => c.url)).toEqual(["https://www.example.com/start", "https://www.example.com/end"]);
    // The pre-check is not the guard (see `isAllowedUrl`); the dispatcher is.
    for (const call of calls) expect(call.dispatcher).toBe(guardedDispatcher);
  });

  for (const [target, why] of [
    ["http://169.254.169.254/latest/meta-data/", "a private literal"],
    ["http://[::ffff:7f00:1]/", "an IPv6 literal"],
    ["http://internal.example.com/", "a name that resolves inside"],
  ] as const) {
    it(`refuses a redirect to ${why} without requesting it`, async () => {
      answer = (url) =>
        url.startsWith("https://www.example.com/")
          ? new Response(null, { status: 302, headers: { location: target } })
          : new Response("internal", { status: 200, headers: { "content-type": "text/html" } });
      expect(await fetchGuarded("https://www.example.com/go", { accept: "*/*" })).toBeNull();
      expect(calls.map((c) => c.url)).toEqual(["https://www.example.com/go"]);
    });
  }
});
