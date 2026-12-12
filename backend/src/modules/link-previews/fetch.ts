import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent, buildConnector } from "undici";

/**
 * FETCHING SOMEBODY ELSE'S PAGE — the SSRF surface, in one file
 *
 * This is the one place in the service that makes an outbound HTTP request to
 * an address a USER chose. That is the definition of an SSRF surface, so the
 * rules are collected here rather than spread across the route:
 *
 *   1. http/https only — no `file:`, no `gopher:`, no `data:`.
 *   2. The host must not be a private, loopback, link-local or reserved
 *      address, checked BOTH as a literal and as what DNS actually resolves to
 *      — and enforced AT CONNECT TIME by `guardedDispatcher`, on the address
 *      the socket is actually opened to (see `createGuardedAgent`).
 *   3. Every redirect hop is re-checked against 1 and 2. A public URL is free
 *      to redirect at `169.254.169.254`, and an automatic follow would go.
 *   4. Bounded: a timeout, a redirect cap, and a read cap.
 *   5. Ports 80 and 443 only.
 *
 * WHAT MOVED, AND WHY IT GOT STRICTER. This logic used to live in
 * `next-app/app/api/og/route.ts`. It moved because Expo has no Next.js route to
 * call, which is the reason spec §2.9 gave for putting it in the API. Rule 2's
 * DNS half is NEW: the old check only inspected the hostname STRING, so a name
 * like `evil.example` pointing at `127.0.0.1` passed it — the ordinary way this
 * class of guard is defeated.
 *
 * `isAllowedUrl` AND `guardedDispatcher` ARE EXPORTED, because `image-proxy.ts`
 * fetches a second kind of user-chosen address — the `og:image` this file just
 * read out of somebody's page — and a second copy of rules 1-3 is how the two
 * drift apart.
 */

export interface ExternalPreview {
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  siteName: string | null;
}

const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
/** Enough for any real `<head>`; a page that hides its metadata past this is
 *  hiding it from every other unfurler too. */
const MAX_BYTES = 96 * 1024;

/**
 * HOW THIS SERVICE IDENTIFIES ITSELF TO SOMEBODY ELSE'S SERVER.
 *
 * One string for every outbound crawl — the unfurler and the news ingest both
 * — so an operator who wants to block us, rate-limit us or ask us to stop has
 * one name to match and one address to write to. A crawler that will not say
 * who it is has no answer to give when somebody objects.
 */
export const CRAWLER_USER_AGENT = "ThetaBot/1.0 (+https://theta.dk; link preview)";

/** Literal addresses we refuse before spending a DNS lookup on them. */
function isBlockedLiteral(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  // IPv6 in any form: bracketed, or bare with colons.
  if (h.startsWith("[") || h.includes(":")) return true;
  // An IPv4 literal is judged as itself, not by what a resolver says about it.
  if (isIP(h) === 4) return isPrivateAddress(h);
  return false;
}

/**
 * WHAT WE REFUSE TO TALK TO, as parsed ranges rather than string prefixes.
 *
 * The prefix version this replaced matched text, and an address has many
 * spellings: `::ffff:7f00:1` is 127.0.0.1 and matched none of its patterns,
 * and neither did NAT64 or 6to4, both of which carry an IPv4 address inside an
 * IPv6 one. `BlockList` compares the parsed bits, so the spelling stops
 * mattering. Anything not globally routable is here, not only the RFC 1918
 * trio — documentation and benchmarking ranges are not "private", but nothing
 * legitimate lives there and some networks route them internally anyway.
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], //        "this network"; 0.0.0.0 reaches localhost on Linux
  ["10.0.0.0", 8], //       private
  ["100.64.0.0", 10], //    CGNAT — the provider's side of the NAT
  ["127.0.0.0", 8], //      loopback
  ["169.254.0.0", 16], //   link-local, incl. cloud metadata
  ["172.16.0.0", 12], //    private
  ["192.0.0.0", 24], //     IETF protocol assignments
  ["192.0.2.0", 24], //     documentation
  ["192.88.99.0", 24], //   6to4 relay anycast, deprecated
  ["192.168.0.0", 16], //   private
  ["198.18.0.0", 15], //    benchmarking
  ["198.51.100.0", 24], //  documentation
  ["203.0.113.0", 24], //   documentation
  ["224.0.0.0", 4], //      multicast
  ["240.0.0.0", 4], //      reserved, incl. 255.255.255.255
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  // IPv4-compatible (deprecated), which includes :: and ::1. IPv4-MAPPED
  // (::ffff:0:0/96) is not listed: `isPrivateAddress` judges the IPv4 inside.
  ["::", 96],
  // NAT64, well-known and local-use. Refused outright rather than unwrapped:
  // on a network with a NAT64 gateway these reach whatever IPv4 is embedded,
  // and this service runs on IPv4, so nothing legitimate needs them.
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  // IPv4-translated (SIIT, RFC 2765): `::ffff:0:7f00:1` is 127.0.0.1 to a
  // translator. Refused outright for the same reason as NAT64.
  ["::ffff:0:0:0", 96],
  ["100::", 64], //       discard-only
  ["2001::", 32], //      Teredo — an obfuscated IPv4 tunnel endpoint
  ["2001:2::", 48], //    benchmarking
  ["2001:db8::", 32], //  documentation
  ["3fff::", 20], //      documentation (RFC 9637)
  ["fc00::", 7], //       unique-local
  ["fe80::", 10], //      link-local
  ["fec0::", 10], //      site-local, deprecated but still routed by some stacks
  ["ff00::", 8], //       multicast
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv6");
}

/** Sixteen bytes of an address `isIP` already said is IPv6, zone stripped. */
function ipv6Bytes(ip: string): number[] {
  let s = ip.split("%")[0]!;
  // A trailing dotted quad (`::ffff:1.2.3.4`) becomes the two groups it spells.
  const dotted = s.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number];
    s = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left, right] = s.includes("::") ? s.split("::") : [s, undefined];
  const groupsOf = (part: string | undefined) => (part ? part.split(":") : []);
  const l = groupsOf(left);
  const r = groupsOf(right);
  const groups = [...l, ...Array<string>(8 - l.length - r.length).fill("0"), ...r];
  return groups.flatMap((g) => {
    const n = Number.parseInt(g, 16);
    return [n >> 8, n & 0xff];
  });
}

/**
 * Is a resolved address one we must not talk to? Unparseable answers yes:
 * an address we cannot read is one we cannot vouch for.
 */
export function isPrivateAddress(ip: string): boolean {
  const bare = ip.split("%")[0]!;
  const family = isIP(bare);
  if (family === 4) return BLOCKED.check(bare, "ipv4");
  if (family !== 6) return true;

  const b = ipv6Bytes(bare);
  const v4At = (i: number) => b.slice(i, i + 4).join(".");
  // IPv4-mapped, ::ffff:0:0/96, in whatever spelling: the IPv4 inside decides.
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) {
    return BLOCKED.check(v4At(12), "ipv4");
  }
  // 6to4, 2002::/16, routes to the IPv4 in bits 16-47. A public one may pass;
  // `2002:7f00:1::` is loopback in a costume.
  if (b[0] === 0x20 && b[1] === 0x02) return BLOCKED.check(v4At(2), "ipv4");
  return BLOCKED.check(bare, "ipv6");
}

/**
 * May we fetch this URL? Resolves DNS, so it is the check that catches a
 * public-looking name pointing somewhere internal — and the cheap one: it
 * refuses before a socket is opened, and gives the redirect loops a per-hop
 * answer without a request.
 *
 * IT IS A PRE-FILTER, NOT THE GUARD. The name is resolved here and resolved
 * again when the request connects, so a record with a zero TTL can answer a
 * public address now and a private one a millisecond later (DNS rebinding).
 * What closes that is `guardedDispatcher`, which checks the address the socket
 * is actually opened to. Every fetch of a user-chosen address must pass it.
 */
export async function isAllowedUrl(raw: string): Promise<URL | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // The web's own ports only: a page or a picture lives on 80 or 443, and any
  // other port is a service that was never meant to answer a crawler.
  if (url.port !== "" && url.port !== "80" && url.port !== "443") return null;
  if (isBlockedLiteral(url.hostname)) return null;

  try {
    const addrs = await lookup(url.hostname, { all: true });
    if (addrs.length === 0) return null;
    // EVERY address, not just the first: a name with one public and one private
    // record must be refused, or which one we get is luck.
    if (addrs.some((a) => isPrivateAddress(a.address))) return null;
  } catch {
    return null;
  }
  return url;
}

/** `dns.lookup` with `all: true` — the shape `createGuardedAgent` resolves with. */
export type Resolver = (
  hostname: string,
  options: LookupAllOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

function refused(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`refusing to connect to ${target}`), { code: "ERR_SSRF_BLOCKED" });
}

/**
 * THE ADDRESS CHECK WHERE IT CANNOT BE RACED: inside the connect.
 *
 * Node's socket asks this lookup for the address it is about to dial, so the
 * address judged here is the one connected to — there is no second resolution
 * for a rebinding record to answer differently. Every address is judged, as in
 * `isAllowedUrl`, because Happy Eyeballs may dial any of them.
 */
function guardedLookup(resolve: Resolver): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "");
      if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
        return callback(refused(hostname), "");
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

/**
 * An undici `Agent` that will only open sockets to addresses `isPrivateAddress`
 * allows. `resolve` is injectable so a test can play the rebinding DNS server.
 *
 * A LITERAL IP NEVER REACHES THE LOOKUP — `net.connect` dials it directly — so
 * the connector checks it first; otherwise `http://127.0.0.1/` would rely on
 * the pre-filter alone.
 */
export function createGuardedAgent(resolve: Resolver = dnsLookup): Agent {
  const connect = buildConnector({ lookup: guardedLookup(resolve) });
  return new Agent({
    connect: (opts, callback) => {
      const host = opts.hostname.replace(/^\[(.*)\]$/, "$1");
      if (isIP(host) && isPrivateAddress(host)) return callback(refused(host), null);
      connect(opts, callback);
    },
  });
}

/**
 * The one dispatcher for every outbound request to a user-chosen address.
 *
 * TYPED AS WHAT THE GLOBAL `fetch` TAKES, by a cast, because `@types/node`
 * declares that through its own copy of undici's types (`undici-types`), which
 * TypeScript will not unify with the `undici` package's even at the same major.
 * The runtime contract is real — the `undici` dependency is pinned to the major
 * Node bundles, and `link-preview-connect-guard.test.ts` drives this agent
 * through the global `fetch`, so a Node upgrade that broke it fails a test.
 */
export const guardedDispatcher = createGuardedAgent() as unknown as NonNullable<RequestInit["dispatcher"]>;

/**
 * NAMED REFERENCES, NOT ONLY NUMERIC ONES — OSO-1575.
 *
 * This used to decode numeric references (publishers write `&#248;` for ø,
 * and every æ, ø and å is a candidate in this language; the same gap is why
 * `feed.ts` sets `htmlEntities`) and only a handful of named ones. socii.dk
 * writes them NAMED: `N&aelig;sten`, `&aring;bner`, `We&rsquo;re`, and those
 * reached the card raw.
 *
 * Latin-1 in full (U+00A0..U+00FF, which is every æøåÆØÅ and the rest of
 * Western Europe's letters) plus the typographic quotes, dashes and the like a
 * headline carries. Still not the full HTML table: those 2,000-odd names are
 * a dependency's worth of data for `<meta>` values where anything beyond this
 * is vanishingly rare. An unknown name is left alone rather than mangled.
 * Names are case-sensitive, as in HTML: `&aelig;` is æ, `&AElig;` is Æ.
 *
 * ONE PASS, which is what makes `&amp;#248;` come out as the literal text
 * `&#248;` its author meant. The old chain of `.replace` calls did `&amp;`
 * first and then the numeric form, so it decoded twice and produced ø.
 */
const LATIN1 = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr " +
  "deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml " +
  "eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
).split(" ");

const NAMED_ENTITIES: Record<string, string> = {
  ...Object.fromEntries(LATIN1.map((name, i) => [name, String.fromCharCode(0xa0 + i)])),
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  // A plain space, as before: a card has no use for a non-breaking one.
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  sbquo: "\u201a",
  ldquo: "\u201c",
  rdquo: "\u201d",
  bdquo: "\u201e",
  lsaquo: "\u2039",
  rsaquo: "\u203a",
  hellip: "\u2026",
  bull: "\u2022",
  euro: "\u20ac",
  trade: "\u2122",
};

/**
 * What a numeric reference to 128-159 means, by HTML's own table: the
 * Windows-1252 character a CMS meant (`&#146;` is ’), where it has one. Not
 * `TextDecoder("windows-1252")`: Node's reads these bytes as Latin-1 controls.
 */
const WINDOWS_1252_C1 =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021" +
  "\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014" +
  "\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

function decodeEntities(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi, (ref, hex?: string, dec?: string, name?: string) => {
    if (name !== undefined) return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : ref;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(dec);
    // As a browser reads them: 128-159 by the table above, and NUL, a lone
    // surrogate or anything past U+10FFFF (where `fromCodePoint` throws) is U+FFFD.
    if (code >= 0x80 && code <= 0x9f) return WINDOWS_1252_C1[code - 0x80]!;
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
    return String.fromCodePoint(code);
  });
}

/** A `<meta>` tag longer than this is not one a page meant to be read. */
const MAX_TAG_CHARS = 4 * 1024;

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";

/**
 * One tag's attributes, read from `start` (just past its name) to its `>`, as
 * a browser tokenizes them: names lowercased, values quoted or bare, a `>`
 * inside quotes not the end, the first of a repeated name kept. Never reads
 * past `limit`. Returns where the tag ended, so the caller resumes there.
 */
function readAttributes(html: string, start: number, limit: number): { attrs: Map<string, string>; end: number } {
  const attrs = new Map<string, string>();
  let i = start;
  while (i < limit) {
    const c = html[i];
    if (isSpace(c) || c === "/") {
      i++;
      continue;
    }
    if (c === ">") return { attrs, end: i + 1 };
    let j = i + 1;
    while (j < limit && !isSpace(html[j]) && html[j] !== "/" && html[j] !== ">" && html[j] !== "=") j++;
    const name = html.slice(i, j).toLowerCase();
    while (j < limit && isSpace(html[j])) j++;
    let value = "";
    if (j < limit && html[j] === "=") {
      j++;
      while (j < limit && isSpace(html[j])) j++;
      const quote = html[j];
      const from = quote === '"' || quote === "'" ? j + 1 : j;
      if (from > j) {
        j = from;
        while (j < limit && html[j] !== quote) j++;
        if (j >= limit) break;
        value = html.slice(from, j++);
      } else {
        while (j < limit && !isSpace(html[j]) && html[j] !== ">") j++;
        value = html.slice(from, j);
      }
    }
    if (!attrs.has(name)) attrs.set(name, value);
    i = j;
  }
  return { attrs, end: limit };
}

/**
 * The `content` of every `<meta>` in `head`, keyed by its `property` and its
 * `name` (lowercased), the first tag in the page winning.
 *
 * A SCAN, NOT A REGEX. The patterns this replaced (`<meta[^>]+…content=…`)
 * backtracked, and on a page of unclosed tags each one re-read the rest of
 * the document: the time grew with the square of the page, to seconds within
 * the size we download. Here a tag is read once, up to its `>` or
 * `MAX_TAG_CHARS`, and the search resumes where it ended.
 */
function metaContents(head: string, lower: string): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;
  for (;;) {
    const open = lower.indexOf("<meta", at);
    if (open === -1) return found;
    const after = open + "<meta".length;
    // `<meta ` or `<meta/`, not `<metadata`.
    if (!isSpace(head[after]) && head[after] !== "/") {
      at = after;
      continue;
    }
    const { attrs, end } = readAttributes(head, after, Math.min(head.length, after + MAX_TAG_CHARS));
    at = end;
    const content = attrs.get("content");
    if (content === undefined) continue;
    for (const key of [attrs.get("property"), attrs.get("name")]) {
      const k = key?.toLowerCase();
      if (k && !found.has(k)) found.set(k, content);
    }
  }
}

/**
 * The text of the first non-empty `<title>…</title>`. A candidate that fails
 * is skipped past its `>`, so no stretch of the page is read twice.
 */
function firstTitle(head: string, lower: string): string | null {
  let at = 0;
  for (;;) {
    const open = lower.indexOf("<title", at);
    if (open === -1) return null;
    const gt = head.indexOf(">", open + "<title".length);
    if (gt === -1) return null;
    const lt = head.indexOf("<", gt + 1);
    if (lt === -1) return null;
    if (lt > gt + 1 && lower.startsWith("</title>", lt)) return head.slice(gt + 1, lt);
    at = gt + 1;
  }
}

/**
 * The four fields, out of a page's `<head>`.
 *
 * EXPORTED FOR ITS TESTS, which is a claim worth defending: every failure here
 * is silent. A mangled title renders as mangled text, an undecoded image URL
 * renders as no image at all, and neither produces an error anywhere. The
 * fetch around it needs a network; this does not.
 *
 * ONLY THE HEAD IS READ: up to the first `</head>`, never past `MAX_BYTES`
 * characters, which is where the metadata lives.
 */
export function extractMeta(html: string, finalUrl: string): ExternalPreview {
  const window = html.slice(0, MAX_BYTES);
  // ASCII-only lowercasing keeps every index the same in both strings;
  // `toLowerCase` can lengthen a non-ASCII character.
  const lowerWindow = window.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  const headEnd = lowerWindow.indexOf("</head>");
  const head = headEnd === -1 ? window : window.slice(0, headEnd);
  const lower = headEnd === -1 ? lowerWindow : lowerWindow.slice(0, headEnd);

  const metas = metaContents(head, lower);
  const get = (prop: string): string | null => metas.get(prop)?.trim() || null;

  const decode = (s: string | null): string | null => (s ? decodeEntities(s) : null);

  const title = get("og:title") ?? get("twitter:title") ?? firstTitle(head, lower)?.trim() ?? null;

  /**
   * DECODED LIKE EVERY OTHER FIELD, and it was not — which broke the picture
   * on any card whose image URL carried a query string.
   *
   * `<meta content="…">` is HTML, so an ampersand inside the value is written
   * `&amp;`. B.T.'s og:image is
   * `…/160747819.webp?t[strip]=true&amp;t[quality]=70&amp;accessToken=…`, and
   * used undecoded that address asks the CDN for a parameter literally named
   * `amp;accessToken`. The CDN refuses, the card renders with no image, and
   * nothing anywhere reports a failure — the `<img>` simply does not load.
   *
   * The title, description and site name went through `decode` from the start;
   * the URL did not, because it goes through `new URL()` instead and that looks
   * like enough handling to be doing the job.
   */
  const image = decode(get("og:image") ?? get("twitter:image"));
  let imageUrl: string | null = null;
  if (image) {
    try {
      imageUrl = new URL(image, finalUrl).toString();
    } catch {
      imageUrl = null;
    }
  }

  return {
    title: decode(title),
    description: decode(
      get("og:description") ?? get("twitter:description") ?? get("description"),
    ),
    imageUrl,
    siteName: decode(get("og:site_name")),
  };
}

/**
 * Fetch and parse one external page, or null if we will not or cannot.
 *
 * NULL IS THE ONLY FAILURE. A refused hop, a timeout, a 500 and a page with no
 * metadata all answer the same, because a caller that could tell them apart
 * could use this endpoint to map an internal network one address at a time.
 */
export async function fetchExternalPreview(raw: string): Promise<ExternalPreview | null> {
  const res = await fetchGuarded(raw, {
    accept: "text/html,application/xhtml+xml",
    acceptsType: (type) => type.includes("html"),
  });
  if (!res || res.status < 200 || res.status >= 300) return null;

  const meta = extractMeta(res.body, res.finalUrl);
  return meta.title ? meta : null;
}

/** What a guarded fetch came back with. The body is already read and capped. */
export interface GuardedResponse {
  status: number;
  /** The address the last hop actually answered from — resolve relative URLs
   *  against this, never against the one that was asked for. */
  finalUrl: string;
  headers: Headers;
  /** Empty unless the status is 2xx: nobody reads an error page. */
  body: string;
}

/**
 * FETCH SOMEBODY ELSE'S URL UNDER RULES 1–4 AT THE TOP OF THIS FILE.
 *
 * Extracted from `fetchExternalPreview` when the news ingest needed to fetch
 * RSS: it follows redirects itself so that EVERY hop is re-checked, and a
 * second copy of that loop elsewhere in the service would be a second place
 * for the DNS check to be forgotten. One loop, both callers.
 *
 * WHAT IT DELIBERATELY DOES NOT DECIDE is whether the status is acceptable:
 * `fetchExternalPreview` wants only 2xx; the news poller wants to see a
 * **304** and treat it as good news. Collapsing both into "null unless it's a
 * page" is what made this unusable for a conditional request in the first
 * place. What it does decide is WHETHER TO DOWNLOAD: only a 2xx body is read,
 * and only when `acceptsType` (if given) likes its `Content-Type` — a link to
 * a video must not cost us the video before we find out it is not a page.
 *
 * `null` still means REFUSED OR BROKEN — a blocked address, a DNS failure, a
 * timeout, a redirect loop, a malformed `Location`. The caller cannot tell
 * which, on purpose: a caller that could would be able to map an internal
 * network one address at a time.
 */
export async function fetchGuarded(
  raw: string,
  options: {
    accept: string;
    /** Extra request headers — `If-Modified-Since` is why this exists. */
    headers?: Record<string, string>;
    maxBytes?: number;
    timeoutMs?: number;
    /** Checked against `Content-Type` BEFORE the body is read; false answers
     *  null. Absent, any type is read. */
    acceptsType?: (contentType: string) => boolean;
  },
): Promise<GuardedResponse | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);

  try {
    let current = raw;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const url = await isAllowedUrl(current);
      if (!url) return null;

      const res = await fetch(url, {
        signal: controller.signal,
        redirect: "manual",
        dispatcher: guardedDispatcher,
        headers: {
          "User-Agent": CRAWLER_USER_AGENT,
          Accept: options.accept,
          ...options.headers,
        },
      });

      /**
       * 304 IS AN ANSWER, NOT A REDIRECT, even though it is in the 3xx range —
       * it carries no `Location` and means "you already have this". Reading it
       * as a hop is how a conditional request turns into a null.
       */
      if (res.status !== 304 && res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return null;
        try {
          current = new URL(location, url).toString();
        } catch {
          return null;
        }
        continue;
      }

      const answer = { status: res.status, finalUrl: url.toString(), headers: res.headers };
      const ok = res.status >= 200 && res.status < 300;
      const wanted = !options.acceptsType || options.acceptsType(res.headers.get("content-type") ?? "");
      if (!ok || !wanted) {
        // Release the connection without downloading what nobody will read.
        await res.body?.cancel().catch(() => {});
        return ok ? null : { ...answer, body: "" };
      }
      return { ...answer, body: await readCapped(res, options.maxBytes) };
    }

    // Too many hops is a loop, not a page.
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Read at most MAX_BYTES, so a hostile server cannot stream us out of memory. */
export async function readCapped(res: Response, maxBytes = MAX_BYTES): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
      if (total >= maxBytes) {
        await reader.cancel();
        break;
      }
    }
  }
  // The last chunk can overshoot the cap; the cap is the cap.
  const bytes = Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, maxBytes);
  return decodeBody(bytes, res.headers.get("content-type"));
}

/**
 * BYTES TO TEXT, IN THE ENCODING THE SERVER ACTUALLY USED.
 *
 * This was a hard-coded `utf-8`, which is right for most of the web and wrong
 * for a surprising amount of Danish media: Politiken's RSS is served as
 * `application/rss+xml;charset=ISO-8859-1`, and decoding that as UTF-8 turns
 * every æ, ø and å in every headline into a replacement character. It is not a
 * crash and not a log line — it is just wrong text, in the one language this
 * product is written in.
 *
 * A BYTE-ORDER MARK FIRST, then three places to look, in this order. The
 * `Content-Type` header wins over the rest because
 * it is what the server is asserting right now. Failing that, an XML document
 * may declare its own encoding in the prolog, which is the only statement a
 * feed served as `text/xml` with no charset makes — and reading it is safe
 * because the prolog is ASCII in every encoding we could be looking at. Last,
 * an HTML page's own `<meta charset>` or `<meta http-equiv="Content-Type">`
 * (OSO-1489): plenty of older Danish sites send `text/html` with no charset
 * and declare windows-1252 only there. Browsers look for it in the first 1024
 * bytes; we look a little further, since the tag is ASCII either way.
 *
 * An unknown or unsupported label falls back to UTF-8 rather than throwing:
 * `fatal: false` means the worst case is the mojibake we had before, on one
 * document, instead of a fetch that fails.
 */
function decodeBody(bytes: Buffer, contentType: string | null): string {
  const fromHeader = contentType?.match(/charset=["']?([\w-]+)/i)?.[1];
  const prolog = bytes.subarray(0, 128).toString("ascii");
  const fromProlog = prolog.match(/<\?xml[^>]*encoding=["']([\w-]+)["']/i)?.[1];
  const head = bytes.subarray(0, 4096).toString("latin1");
  const meta = head.match(/<meta\b[^>]*?charset\s*=\s*["']?\s*([\w-]+)/i)?.[1];
  // A meta tag we could read as ASCII is not UTF-16, whatever it says: the
  // HTML spec reads such a label as UTF-8.
  const fromMeta = meta && /^utf-16/i.test(meta) ? "utf-8" : meta;
  // A byte-order mark beats every label, as it does in a browser.
  const fromBom =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? "utf-8"
      : bytes[0] === 0xff && bytes[1] === 0xfe
        ? "utf-16le"
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? "utf-16be"
          : undefined;

  for (const label of [fromBom, fromHeader, fromProlog, fromMeta]) {
    if (!label) continue;
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes);
    } catch {
      // An encoding label Node does not know. Try the next one, then UTF-8.
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}
