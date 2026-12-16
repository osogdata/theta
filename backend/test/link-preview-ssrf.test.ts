import { describe, expect, it } from "vitest";
import { extractMeta, isAllowedUrl, isPrivateAddress } from "../src/modules/link-previews/fetch.ts";

/**
 * The address filter behind `GET /api/v1/link-previews`.
 *
 * This is the check that decides whether the service will make an outbound
 * request to an address a user chose, so it is tested as a table rather than by
 * exercising the fetch: what matters is that no reserved range is missing, and
 * a list is the only way to see that at a glance.
 */
describe("isPrivateAddress", () => {
  const blocked: Array<[string, string]> = [
    ["127.0.0.1", "loopback"],
    ["127.1.2.3", "the rest of 127/8, which people forget"],
    ["0.0.0.0", "unspecified"],
    ["0.1.2.3", "the rest of 0/8"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private, bottom of the range"],
    ["172.31.255.255", "private, top of the range"],
    ["192.168.1.1", "private"],
    ["169.254.169.254", "cloud metadata — the one that matters most"],
    ["100.64.0.1", "CGNAT, bottom"],
    ["100.127.255.254", "CGNAT, top"],
    ["192.0.0.8", "IETF protocol assignments"],
    ["192.0.2.1", "documentation"],
    ["198.18.0.1", "benchmarking, bottom"],
    ["198.19.255.254", "benchmarking, top"],
    ["198.51.100.7", "documentation"],
    ["203.0.113.7", "documentation"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.250", "multicast (SSDP)"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "broadcast"],
    ["::", "IPv6 unspecified"],
    ["::1", "IPv6 loopback"],
    ["0:0:0:0:0:0:0:1", "IPv6 loopback, uncompressed"],
    ["::127.0.0.1", "IPv4-compatible, deprecated"],
    ["fd00::1", "IPv6 unique-local"],
    ["fc12:3456::1", "IPv6 unique-local, fc half"],
    ["fe80::1", "IPv6 link-local"],
    ["fe80::1%eth0", "IPv6 link-local with a zone"],
    ["febf::1", "IPv6 link-local, top"],
    ["fec0::1", "IPv6 site-local"],
    ["ff02::1", "IPv6 multicast"],
    ["2001:db8::1", "IPv6 documentation"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback, dotted"],
    ["::ffff:7f00:1", "IPv4-mapped loopback, in hex — what the prefix check missed"],
    ["0:0:0:0:0:ffff:7f00:1", "IPv4-mapped loopback, uncompressed"],
    ["::ffff:a9fe:a9fe", "IPv4-mapped metadata address"],
    ["::ffff:10.0.0.1", "IPv4-mapped private"],
    ["64:ff9b::7f00:1", "NAT64 well-known prefix"],
    ["64:ff9b::808:808", "NAT64 is refused outright, even around a public IPv4"],
    ["64:ff9b:1::a00:1", "NAT64 local-use prefix"],
    ["2002:7f00:1::1", "6to4 around loopback"],
    ["2002:a9fe:a9fe::", "6to4 around the metadata address"],
    ["2002:c0a8:101::1", "6to4 around 192.168.1.1"],
    ["2001:0:4136:e378:8000:63bf:3fff:fdd2", "Teredo"],
    ["2001:2::1", "IPv6 benchmarking"],
    ["100::1", "IPv6 discard-only"],
    ["::ffff:0:7f00:1", "IPv4-translated loopback"],
    ["::ffff:0:127.0.0.1", "IPv4-translated loopback, dotted"],
    ["::ffff:0:808:808", "IPv4-translated is refused outright, even around a public IPv4"],
  ];

  for (const [ip, why] of blocked) {
    it(`blocks ${ip} (${why})`, () => {
      expect(isPrivateAddress(ip)).toBe(true);
    });
  }

  const allowed: string[] = [
    "93.184.216.34",
    "8.8.8.8",
    "172.15.0.1", // just outside 172.16/12
    "172.32.0.1", // just outside the other end
    "100.63.255.255", // just below CGNAT
    "100.128.0.1", // just above it
    "198.17.255.255", // just below benchmarking
    "198.20.0.1", // just above it
    "223.255.255.254", // just below multicast
    "2606:2800:220:1:248:1893:25c8:1946",
    "::ffff:93.184.216.34", // mapped, but public inside
    "::ffff:808:808", // the same, in hex
    "2002:808:808::1", // 6to4 around a public IPv4
  ];

  for (const ip of allowed) {
    it(`allows the public address ${ip}`, () => {
      expect(isPrivateAddress(ip)).toBe(false);
    });
  }

  it("rejects a malformed address rather than letting it through", () => {
    // Fail closed: an address we cannot parse is one we cannot vouch for.
    expect(isPrivateAddress("999.1.1.1")).toBe(true);
    expect(isPrivateAddress("nonsense")).toBe(true);
    expect(isPrivateAddress("1.2.3")).toBe(true);
    expect(isPrivateAddress("")).toBe(true);
  });
});

describe("isAllowedUrl", () => {
  it("refuses any port but the web's own, before a lookup", async () => {
    for (const url of ["http://a.example:8080/", "https://a.example:22/", "http://a.example:6379/x"]) {
      expect(await isAllowedUrl(url), url).toBeNull();
    }
  });
});

/**
 * READING SOMEBODY ELSE'S `<head>` — the half of the unfurler that is not
 * about SSRF, and where every mistake is silent.
 */
describe("extractMeta", () => {
  it("decodes HTML entities in the image URL, not just in the text", () => {
    /**
     * THE BUG, from B.T. on 2026-09-03. `<meta content="…">` is HTML, so an
     * ampersand inside the value is written `&amp;` — and an image URL with a
     * query string is mostly ampersands. Stored undecoded, that address asks
     * the CDN for a parameter literally named `amp;accessToken`; the CDN
     * refuses and the card renders with no picture. Nothing reports it: the
     * `<img>` simply does not load.
     *
     * The title and description were decoded from the first version. The URL
     * was not, because it goes through `new URL()` instead and that looks like
     * enough handling to be doing the job.
     */
    const meta = extractMeta(
      `<html><head>
         <meta property="og:title" content="Tysk politi melder om fors&#248;g">
         <meta property="og:image" content="https://cdn.example.dk/a.webp?w=1440&amp;quality=70&amp;token=abc">
       </head></html>`,
      "https://www.bt.dk/udland/en-artikel",
    );

    expect(meta.imageUrl).toBe("https://cdn.example.dk/a.webp?w=1440&quality=70&token=abc");
    expect(meta.imageUrl).not.toContain("&amp;");
    expect(meta.title).toBe("Tysk politi melder om forsøg");
  });

  it("decodes named entities, case and all, in one pass (OSO-1575)", () => {
    // socii.dk's tags, verbatim: named references, which reached the card raw.
    const meta = extractMeta(
      `<meta property="og:site_name" content="socii.dk - Sociale medier (n&aelig;sten) &AElig;&Oslash;&Aring;">
       <meta property="og:title" content="We&rsquo;re launching &ldquo;it&rdquo; &ndash; &hellip;">
       <meta property="og:description" content="Nu &aring;bner p&aring; &oslash;en&nbsp;&#248; &#xe6; &amp;#248; &unknown; &#99999999;">`,
      "https://socii.dk/posts/99808",
    );
    expect(meta.siteName).toBe("socii.dk - Sociale medier (næsten) ÆØÅ");
    expect(meta.title).toBe("We\u2019re launching \u201cit\u201d \u2013 \u2026");
    // `&amp;#248;` is the literal text `&#248;`, decoded once, not twice into ø.
    expect(meta.description).toBe("Nu åbner på øen ø æ &#248; &unknown; \ufffd");
  });

  it("reads numeric references as a browser does: 128-159 as Windows-1252, never a lone surrogate", () => {
    const meta = extractMeta(
      `<meta property="og:title" content="We&#146;re &#150; &#128;5 &#x93;ja&#x94; &#xD800; &#57343; &#0;">`,
      "https://a.dk/x",
    );
    expect(meta.title).toBe("We\u2019re \u2013 \u20ac5 \u201cja\u201d \ufffd \ufffd \ufffd");
  });

  it("resolves a relative image against the address that answered", () => {
    // The FINAL url, not the one asked for: a publisher that redirects
    // http→https→www would otherwise have its images resolved against a host
    // that no longer serves them.
    const meta = extractMeta(
      `<meta property="og:title" content="T"><meta property="og:image" content="/billeder/a.jpg">`,
      "https://www.dr.dk/nyheder/en-artikel",
    );
    expect(meta.imageUrl).toBe("https://www.dr.dk/billeder/a.jpg");
  });

  it("reads a tag in either attribute order, `name=` as well as `property=`, and the first tag wins", () => {
    const meta = extractMeta(
      `<HEAD><META CONTENT="Først" PROPERTY="OG:TITLE"><meta property="og:title" content="Anden">
       <meta name='description' content = 'Vi er her, "og" det er > alt'>
       <meta property="og:site_name" content="">
       <meta property="og:image" content=/a.jpg></HEAD>`,
      "https://a.dk/x",
    );
    expect(meta.title).toBe("Først");
    expect(meta.description).toBe('Vi er her, "og" det er > alt');
    expect(meta.siteName).toBeNull();
    expect(meta.imageUrl).toBe("https://a.dk/a.jpg");
  });

  it("falls back from og: to twitter: to the <title>", () => {
    expect(
      extractMeta(`<meta name="twitter:title" content="Fra Twitter"><title>Titel</title>`, "https://a.dk/").title,
    ).toBe("Fra Twitter");
    expect(extractMeta(`<title></title><TITLE lang="da"> Titel &amp; mere </TITLE>`, "https://a.dk/").title).toBe(
      "Titel & mere",
    );
    // `<metadata>` is not a `<meta>`.
    const meta = extractMeta(`<head><metadata property="og:description" content="Nej"></head>`, "https://a.dk/");
    expect(meta).toEqual({ title: null, description: null, imageUrl: null, siteName: null });
  });

  it("reads metadata Next.js streams into the <body>, and the head's tag still wins", () => {
    // Next.js puts per-request metadata in the body for any user agent it does
    // not list as a bot, ours included.
    const streamed = extractMeta(
      `<head><script>"</head>"</script></head><body><div id="x"></div>
       <title>Next OG</title><meta name="description" content="Next desc">
       <meta property="og:image" content="/og.png"></body>`,
      "https://a.dk/side",
    );
    expect(streamed).toEqual({
      title: "Next OG",
      description: "Next desc",
      imageUrl: "https://a.dk/og.png",
      siteName: null,
    });
    const both = extractMeta(
      `<head><meta property="og:title" content="Hoved"></head><body><meta property="og:title" content="Krop"></body>`,
      "https://a.dk/",
    );
    expect(both.title).toBe("Hoved");
  });

  it("reads a meta tag with a long description", () => {
    const long = "a".repeat(5000);
    expect(extractMeta(`<meta property="og:description" content="${long}">`, "https://a.dk/").description).toBe(long);
  });

  it("reads a page of unclosed tags in linear time", () => {
    // Inputs the patterns this replaced took seconds over. A page is cut at 96 KB.
    for (const unit of ['<meta content="x" ', "<meta ", "<title", "<title>", '<meta name="', "<meta a='x"]) {
      const html = unit.repeat(Math.ceil((96 * 1024) / unit.length));
      const started = performance.now();
      extractMeta(html, "https://a.dk/");
      expect(performance.now() - started, unit).toBeLessThan(100);
    }
  });

  it("answers null for a page that names no image", () => {
    const meta = extractMeta(`<meta property="og:title" content="Kun en titel">`, "https://a.dk/x");
    expect(meta.imageUrl).toBeNull();
    expect(meta.title).toBe("Kun en titel");
  });
});
