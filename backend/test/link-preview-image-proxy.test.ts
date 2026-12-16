import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * THE ADDRESS FILTER IS REAL, THE NETWORK IS NOT.
 *
 * `isAllowedUrl` resolves the hostname before it will fetch anything, so a test
 * that used a real name would need working DNS in CI and would be asserting
 * Verisign's uptime. The lookup answers with one public address; everything the
 * guard decides from that — protocol, literal form, redirect re-checks — still
 * runs, and `link-preview-ssrf.test.ts` owns the range table itself.
 */
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));

const { buildServer } = await import("../src/server.ts");
const { guardedDispatcher } = await import("../src/modules/link-previews/fetch.ts");
const {
  fetchRemoteImage,
  forgetProxiedImages,
  ImageCache,
  linkCardImages,
  MAX_IMAGE_URL_LENGTH,
  newsImages,
  proxiedImageUrl,
  verifyImageSignature,
} = await import("../src/modules/link-previews/image-proxy.ts");

/**
 * `GET /api/v1/link-previews/image` and its YouTube sibling — OSO-770
 *
 * The reason both routes exist is a privacy one: before them, rendering a feed
 * fetched `og:image` straight from whatever site had been linked to, and a
 * YouTube embed loaded on scroll. Every such request hands a third party the
 * reader's IP address, and can be answered with `Set-Cookie`. So what is
 * asserted here is not "the picture arrives" but WHO FETCHES IT — that the
 * card's `imageUrl` names this service and not the publisher.
 *
 * The second half is the abuse surface that creates. A route that fetches an
 * address from its own querystring is an open proxy unless something bounds the
 * addresses, so the signature is tested the way a credential is: forged,
 * expired, and lifted onto a different URL.
 */

/** A one-pixel GIF. Small enough to inline, real enough to be bytes. */
const GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

const PAGE = `<html><head>
  <meta property="og:title" content="En overskrift">
  <meta property="og:image" content="https://cdn.example.com/hero.jpg">
</head></html>`;

/** What the stubbed network last answered with, for the size/type arms. */
let imageResponse: () => Response;
/** Every address the service actually went out to, in order. */
let fetched: string[] = [];
/** The dispatcher each of those requests was handed. */
let dispatchers: unknown[] = [];

let app: FastifyInstance;

const { NEWS_SOURCES } = await import("../src/experiments/news/sources.ts");
const POLITIKEN_ICON = NEWS_SOURCES.find((s) => s.id === "politiken")!.iconUrl;

beforeAll(async () => {
  vi.stubGlobal("fetch", async (input: string | URL, init?: { dispatcher?: unknown }) => {
    const url = typeof input === "string" ? input : input.toString();
    fetched.push(url);
    dispatchers.push(init?.dispatcher);
    if (url.startsWith("https://cdn.example.com/moved/")) {
      // `/moved/<where>` redirects to `<where>`, URL-decoded.
      const location = decodeURIComponent(url.slice("https://cdn.example.com/moved/".length));
      return new Response(null, { status: 302, headers: { location } });
    }
    if (url.startsWith("https://www.example.com/artikel")) {
      return new Response(PAGE, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (url.startsWith("https://cdn.example.com/") || url.includes("img.youtube.com")) {
      return imageResponse();
    }
    if (url === POLITIKEN_ICON) return imageResponse();
    if (url.startsWith("https://www.youtube.com/oembed?")) {
      // A video id with a known answer, one YouTube is down for; any other is private or deleted.
      if (url.includes("dQw4w9WgXcQ")) {
        return Response.json({ title: "Never Gonna Give You Up", author_name: "Rick Astley" });
      }
      return url.includes("downdowndow")
        ? Response.json({ error: "Service Unavailable" }, { status: 503 })
        : new Response("Unauthorized", { status: 401 });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  imageResponse = () =>
    new Response(GIF, { status: 200, headers: { "content-type": "image/gif" } });

  app = await buildServer();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

beforeEach(() => {
  // The image cache is keyed on the remote URL and lives for an hour, which is
  // the point of it — but here the ANSWER for one URL changes from test to test.
  forgetProxiedImages();
  fetched = [];
  dispatchers = [];
});

const get = (url: string) => app.inject({ method: "GET", url });

describe("the card's picture comes from us", () => {
  it("rewrites an external preview's imageUrl to this service", async () => {
    const res = await get(
      `/api/v1/link-previews?url=${encodeURIComponent("https://www.example.com/artikel")}`,
    );
    expect(res.statusCode).toBe(200);
    const { data } = res.json();

    expect(data.kind).toBe("external");
    /**
     * THE WHOLE POINT, IN ONE ASSERTION. A client renders this string in an
     * `<img src>`, so as long as it names cdn.example.com the reader's browser
     * is the thing talking to the publisher.
     */
    expect(data.imageUrl).toMatch(/^\/api\/v1\/link-previews\/image\?url=/);
    expect(data.imageUrl).not.toContain("//cdn.example.com");
    // The original address survives inside it — that is what we go and fetch.
    expect(decodeURIComponent(data.imageUrl)).toContain("https://cdn.example.com/hero.jpg");
  });

  it("serves the remote bytes under a signature it minted", async () => {
    const url = proxiedImageUrl("https://cdn.example.com/hero.jpg")!;
    const res = await get(url);

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/gif");
    expect(res.rawPayload.equals(GIF)).toBe(true);
    // `nosniff` + sandbox, like every other byte route on this origin.
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(res.headers["content-security-policy"])).toContain("sandbox");
  });

  it("does not let a cache outlive the signature that fetched it", async () => {
    const url = proxiedImageUrl("https://cdn.example.com/hero.jpg")!;
    const exp = Number(new URL(url, "http://x").searchParams.get("exp"));
    const res = await get(url);

    const maxAge = Number(
      /max-age=(\d+)/.exec(String(res.headers["cache-control"]))?.[1],
    );
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThan(exp - Math.floor(Date.now() / 1000));
  });
});

describe("the signature is what bounds the addresses", () => {
  const remote = "https://cdn.example.com/hero.jpg";

  it("refuses an unsigned url", async () => {
    const res = await get(
      `/api/v1/link-previews/image?url=${encodeURIComponent(remote)}`,
    );
    // The querystring schema requires both halves of the credential.
    expect(res.statusCode).toBe(400);
  });

  it("refuses a forged signature with a 404, not a 403", async () => {
    const signed = proxiedImageUrl(remote)!;
    const forged = signed.replace(/sig=[^&]+$/, "sig=" + "a".repeat(43));
    const res = await get(forged);
    expect(res.statusCode).toBe(404);
  });

  it("refuses a signature lifted onto a different address", async () => {
    /**
     * THE ATTACK THIS CLOSES: take the credential from a card you were legitimately
     * served and point it at an address of your choosing. The url is inside the
     * MAC, so it does not verify.
     */
    const signed = proxiedImageUrl(remote)!;
    const moved = signed.replace(
      encodeURIComponent(remote),
      encodeURIComponent("https://cdn.example.com/andet.jpg"),
    );
    const res = await get(moved);
    expect(res.statusCode).toBe(404);
  });

  it("refuses an expired signature", () => {
    // Verified directly: minting an expired one means reaching past the builder.
    expect(verifyImageSignature(remote, Math.floor(Date.now() / 1000) - 1, "x".repeat(43)))
      .toBe(false);
  });
});

describe("what it will re-serve from our own origin", () => {
  const url = () => proxiedImageUrl("https://cdn.example.com/hero.jpg")!;

  it("refuses anything that is not a raster image", async () => {
    /**
     * SVG IS THE ONE THAT MATTERS: it is a document that can carry `<script>`,
     * and re-serving one would put attacker-authored markup on theta.dk.
     * `text/html` is here for the same reason in its most obvious form.
     */
    for (const type of ["image/svg+xml", "text/html", "application/octet-stream"]) {
      imageResponse = () =>
        new Response(GIF, { status: 200, headers: { "content-type": type } });
      expect((await get(url())).statusCode, type).toBe(404);
    }
    imageResponse = () =>
      new Response(GIF, { status: 200, headers: { "content-type": "image/gif" } });
  });

  it("refuses a body that outgrows the cap rather than truncating it", async () => {
    /**
     * Streamed, with no `content-length` to warn us — the case the declared
     * length cannot catch, and the one where half an image would otherwise be
     * served as a whole one.
     */
    imageResponse = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < 6; i++) controller.enqueue(new Uint8Array(1024 * 1024));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "image/gif" } },
      );

    expect((await get(url())).statusCode).toBe(404);

    imageResponse = () =>
      new Response(GIF, { status: 200, headers: { "content-type": "image/gif" } });
  });
});

describe("one fetch per image, not one per reader", () => {
  /**
   * Before this route existed the SERVICE made no outbound image request at
   * all — the reader's own browser did. Readdressing it here means one popular
   * post could become one outbound fetch per person who scrolls past, so the
   * cache is not an optimisation, it is what keeps the change from being a
   * regression in outbound load. `Cache-Control: public` is the other half, and
   * it only helps where something shared sits in front of us.
   */
  it("serves a second reader from memory", async () => {
    const url = proxiedImageUrl("https://cdn.example.com/hero.jpg")!;

    expect((await get(url)).statusCode).toBe(200);
    expect((await get(url)).statusCode).toBe(200);
    expect(fetched.filter((u) => u.includes("cdn.example.com"))).toHaveLength(1);
  });

  it("remembers a refusal too — the common failure is the expensive one", async () => {
    /**
     * An `og:image` that answers with an HTML error page is ordinary, and
     * without this every reader pays the full timeout for it.
     */
    imageResponse = () =>
      new Response("<html>nope</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });

    const url = proxiedImageUrl("https://cdn.example.com/hero.jpg")!;
    expect((await get(url)).statusCode).toBe(404);
    expect((await get(url)).statusCode).toBe(404);
    expect(fetched.filter((u) => u.includes("cdn.example.com"))).toHaveLength(1);

    imageResponse = () =>
      new Response(GIF, { status: 200, headers: { "content-type": "image/gif" } });
  });
});

describe("the image caches", () => {
  const image = (bytes: number) => ({ bytes: Buffer.alloc(bytes), contentType: "image/jpeg" });

  it("evicts the least recently used entry, not the oldest", () => {
    const cache = new ImageCache(2, 1024 * 1024, 1024 * 1024);
    cache.set("a", image(10));
    cache.set("b", image(10));
    expect(cache.get("a").hit).toBe(true);
    cache.set("c", image(10));

    expect(cache.get("b").hit).toBe(false);
    expect(cache.get("a").hit).toBe(true);
    expect(cache.get("c").hit).toBe(true);
  });

  it("keeps link cards while the Nyheder tab fills its own cache (OSO-1125)", () => {
    linkCardImages.set("https://cdn.example.com/card.jpg", image(20 * 1024));
    // Past the news cache's 64 MB, with pictures the link-card cache would not even keep.
    for (let i = 0; i < 80; i++) newsImages.set(`https://news.example.dk/${i}.jpg`, image(900 * 1024));

    expect(linkCardImages.get("https://cdn.example.com/card.jpg").hit).toBe(true);
    expect(newsImages.get("https://news.example.dk/79.jpg").hit).toBe(true);
    expect(newsImages.get("https://news.example.dk/0.jpg").hit).toBe(false);
  });
});

describe("the builder and the route agree on a length", () => {
  it("renders no picture rather than minting a url the route would refuse", () => {
    /**
     * They were two numbers, and the mismatch was a silent broken image: a CDN
     * address carrying a signed token can run past 2 KB, and the route answered
     * its own minted URL with a 400.
     */
    const long = "https://cdn.example.com/a.jpg?t=" + "x".repeat(MAX_IMAGE_URL_LENGTH);
    expect(proxiedImageUrl(long)).toBeNull();
    expect(proxiedImageUrl("https://cdn.example.com/a.jpg")).not.toBeNull();
  });
});

describe("the YouTube poster", () => {
  it("serves a thumbnail for a video id, unsigned", async () => {
    const res = await get("/api/v1/link-previews/youtube-thumbnail/dQw4w9WgXcQ");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/");
  });

  it("takes an id, not a url — so the reachable set is YouTube thumbnails", async () => {
    for (const bogus of ["../../etc", "toolongvideoid", "short"]) {
      const res = await get(
        `/api/v1/link-previews/youtube-thumbnail/${encodeURIComponent(bogus)}`,
      );
      expect(res.statusCode, bogus).not.toBe(200);
    }
  });
});

describe("the YouTube title and channel — OSO-899", () => {
  it("answers oEmbed's title and channel, fetched once and then cached", async () => {
    for (let i = 0; i < 2; i++) {
      const res = await get("/api/v1/link-previews/youtube/dQw4w9WgXcQ");
      expect(res.statusCode).toBe(200);
      expect(res.headers["cache-control"]).toBe("public, max-age=3600");
      expect(res.json().data).toEqual({
        title: "Never Gonna Give You Up",
        channel: "Rick Astley",
      });
    }
    expect(fetched.filter((u) => u.includes("/oembed?"))).toHaveLength(1);
  });

  it("is data: null for a video oEmbed will not describe", async () => {
    const res = await get("/api/v1/link-previews/youtube/aaaaaaaaaaa");
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toBeNull();
  });

  it("does not keep a YouTube outage for the hour — the next view asks again", async () => {
    for (let i = 0; i < 2; i++) {
      expect((await get("/api/v1/link-previews/youtube/downdowndow")).json().data).toBeNull();
    }
    expect(fetched.filter((u) => u.includes("/oembed?"))).toHaveLength(2);
  });

  it("takes an id, not a url", async () => {
    const res = await get(`/api/v1/link-previews/youtube/${encodeURIComponent("../../etc")}`);
    expect(res.statusCode).not.toBe(200);
  });
});

describe("the Nyheder tab's outlet icons", () => {
  it("serves an outlet's icon from us, fetched from the outlet's own address", async () => {
    const res = await get("/api/v1/news/sources/politiken/icon");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/gif");
    expect(fetched).toEqual([POLITIKEN_ICON]);
  });

  it("takes an outlet id, not a url, so the reachable set is our own icon list", async () => {
    for (const bogus of ["nope", "https%3A%2F%2Fcdn.example.com%2Fhero.jpg"]) {
      expect((await get(`/api/v1/news/sources/${bogus}/icon`)).statusCode, bogus).toBe(404);
    }
    expect(fetched).toEqual([]);
  });
});

describe("the image fetch re-checks every hop", () => {
  it("follows a public redirect through the connect-time guard", async () => {
    const start = `https://cdn.example.com/moved/${encodeURIComponent("https://cdn.example.com/hero.jpg")}`;
    expect(await fetchRemoteImage(start, new ImageCache(1, 1024, 1024))).not.toBeNull();
    expect(fetched).toEqual([start, "https://cdn.example.com/hero.jpg"]);
    for (const d of dispatchers) expect(d).toBe(guardedDispatcher);
  });

  it("refuses a redirect to the metadata address without requesting it", async () => {
    const start = `https://cdn.example.com/moved/${encodeURIComponent("http://169.254.169.254/latest/meta-data/")}`;
    expect(await fetchRemoteImage(start, new ImageCache(1, 1024, 1024))).toBeNull();
    expect(fetched).toEqual([start]);
  });
});
