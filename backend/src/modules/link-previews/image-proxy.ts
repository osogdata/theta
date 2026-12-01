import { signWithKeyId, verifyWithKeyId } from "../../crypto/keys.ts";
import { signatureExpiry } from "../media/sign-url.ts";
import { guardedDispatcher, isAllowedUrl } from "./fetch.ts";

/**
 * THE PICTURE ON A LINK CARD, FETCHED BY US INSTEAD OF BY THE READER — OSO-770
 *
 * A link card used to render `og:image` as the address the target site gave us,
 * so every feed render pulled images straight off dr.dk, tv2.dk or whatever
 * anybody had pasted. Arbitrary third-party hosts, on scroll, with no click:
 * each one collects the reader's IP and may answer with `Set-Cookie`. The
 * privacy policy's "Indhold fra andre" described exactly that, which is how we
 * know it was deliberate — it was just not worth it, because the server is
 * already fetching the page the image came from.
 *
 * So `imageUrl` on an external preview now names THIS route, and the bytes
 * arrive from theta.dk. The same route carries the YouTube poster behind the
 * click-to-play facade (`YouTubeEmbed.tsx`), so a post with a video contacts
 * Google for the first time when the reader asks it to.
 *
 * WHY THE URL IS SIGNED, AND WHAT THAT IS AND IS NOT WORTH. An unsigned
 * `?url=` would be a plainly open image proxy: any address that answers with
 * bytes, from anyone, forever. The signature makes the reachable set "images
 * this service unfurled", which is narrower — but NOT the bound it first looks
 * like, and the difference is worth writing down rather than discovering.
 * `GET /link-previews` is `viewerScoped`, so ANONYMOUS may call it, and
 * `extractMeta` takes `og:image` verbatim. Anybody willing to host one page can
 * therefore mint a signed URL for an address of their choosing, at the cost of
 * one extra request and with an hour or two of life on it.
 *
 * So the signature buys a round-trip, an expiry and an audit trail — not
 * unreachability. What actually bounds the damage is everything else in this
 * file and around it: `isAllowedUrl` on every hop and `guardedDispatcher` on
 * every connect, the content-type allowlist,
 * the byte cap, the response cache below, and the media rate-limit bucket these
 * routes are counted in (`http/rate-limit.ts`). Removing the signature would
 * still be a downgrade — it is the difference between "one page and a request"
 * and "a curl" — but do not read it as the whole defence.
 *
 * The YouTube poster needs no signature, and that one IS a real bound: its
 * route takes an 11-character video id and builds the address itself, so the
 * reachable set is "YouTube thumbnails" and nothing else.
 *
 * The scheme is the house one (`modules/media/sign-url.ts`): HMAC over the
 * payload with the `link-preview-image` purpose key (`sig` is `<kid>.<mac>`,
 * src/crypto/keys.ts), an hour-rounded expiry so every viewer in a
 * window shares one cacheable address, and a distinct payload prefix —
 * `previewimg:` — so a token minted here cannot verify against `mediav1:` or
 * `bunnyv1:`.
 *
 * SSRF IS NOT RE-SOLVED HERE. `isAllowedUrl` and `guardedDispatcher` from
 * `fetch.ts` are the one set of rules for fetching an address a user chose,
 * and every hop goes through both,
 * signature or no signature: a signed URL is a statement about who asked, not
 * about where it points, and the site whose `og:image` we signed an hour ago is
 * free to redirect it at `169.254.169.254` today.
 */

/** The path the signed URL names. The builder and the route share it. */
export const IMAGE_PROXY_PATH = "/api/v1/link-previews/image";

/** A YouTube video id, as it appears in a watch URL. */
export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/**
 * THE LONGEST `og:image` WE WILL READDRESS, and the route's querystring bound
 * is this same constant — they have to be one number.
 *
 * They were two, and the mismatch is a silent broken picture: the builder
 * minted whatever length the publisher wrote, while `ImageQuery` capped `url`
 * at 2048, so a CDN address carrying a signed `accessToken` (see `fetch.ts` on
 * B.T.'s, already most of the way here) produced a URL that our OWN route
 * answered 400 to. Past the cap the card now renders with no picture, which is
 * the same thing a missing `og:image` does and is already handled everywhere.
 */
export const MAX_IMAGE_URL_LENGTH = 2048;

const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;
/**
 * A card thumbnail is 120x90 and a YouTube poster is 480x360, so this is a
 * refusal threshold and not a budget: publishers routinely put a 2 MB hero
 * image in `og:image`, and something claiming 8 MB is not a thumbnail.
 */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * WHAT WE WILL RE-SERVE FROM OUR OWN ORIGIN, and SVG is deliberately absent.
 *
 * Everything else here is inert raster data. An SVG is a document that can
 * carry `<script>`, and proxying one would put attacker-authored markup on
 * theta.dk under an address any post can cause a reader to load. `og:image`
 * pointing at an SVG is rare and the card simply renders without a picture.
 * (The `hardenedHeaders` the route sets are the second line of that defence,
 * not the first — see `modules/media/serve.ts` for why one is not enough.)
 */
const ALLOWED_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  // Favicons: the police's, TV 2 Fyn's and KNR's news icons are only `.ico`.
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

function payload(url: string, expiresAt: number): string {
  return `previewimg:${url}:${expiresAt}`;
}


/**
 * The address a client should load for a remote image, or `null` for `null`.
 *
 * MINTED AT SERIALIZATION TIME, NEVER CACHED. `routes/v1/link-previews.ts`
 * keeps the raw `og:image` in its hour-long preview cache and calls this on the
 * way out, because a signature stored alongside the preview would be handed out
 * with as little as a second of life left on it — a cached card whose picture
 * 404s. The same reasoning as `privateCacheFor`, one layer up.
 */
export function proxiedImageUrl(remote: string | null): string | null {
  if (!remote || remote.length > MAX_IMAGE_URL_LENGTH) return null;
  const exp = signatureExpiry();
  const sig = signWithKeyId("link-preview-image", payload(remote, exp));
  return `${IMAGE_PROXY_PATH}?url=${encodeURIComponent(remote)}&exp=${exp}&sig=${sig}`;
}

/**
 * Verify a proxy signature over the DECODED url, which is what Fastify hands
 * the route and what `proxiedImageUrl` signed before encoding it.
 *
 * Constant-time, and a failure is a 404 at the call site rather than a 403 —
 * the rule `verifyMediaSignature` follows, for the same reason: a status that
 * distinguished "forged" from "expired" would confirm the address was one we
 * had unfurled.
 */
export function verifyImageSignature(
  url: string,
  expiresAt: number,
  signature: string,
): boolean {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return false;
  if (expiresAt <= Math.floor(Date.now() / 1000)) return false;

  return verifyWithKeyId("link-preview-image", payload(url, expiresAt), signature);
}

/**
 * Where a video's poster lives. `hqdefault.jpg` rather than `maxresdefault.jpg`
 * because YouTube generates it for every video — maxres exists only for uploads
 * above 720p, and a 404 there would blank the facade for older posts.
 */
export function youtubeThumbnailSource(videoId: string): string {
  return `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
}

export interface RemoteImage {
  bytes: Buffer;
  contentType: string;
}

/**
 * ONE FETCH PER IMAGE PER HOUR, NOT ONE PER READER.
 *
 * Before this module the reader's own browser fetched the picture, so the
 * SERVICE made no outbound request at all; readdressing it here turns one
 * popular post into one outbound fetch per person who scrolls past. The
 * response is `public` and byte-identical for everybody inside a signature
 * window precisely so a cache in front can absorb that — but whether one exists
 * is a deployment fact, and this must not depend on it.
 *
 * NEGATIVE RESULTS ARE CACHED TOO, and that is the half worth stating: an
 * `og:image` pointing at an HTML error page, or at a host that times out, is
 * the COMMON failure, and without this every reader pays the full 5-second
 * timeout for it.
 *
 * Three bounds, because an unbounded Map holding image bytes is a memory leak
 * with a nicer name: entries, total bytes, and a per-entry ceiling. Least
 * recently used first on eviction: a hit moves the entry to the back.
 *
 * TWO CACHES, NOT ONE. The Nyheder tab (OSO-1125) serves hundreds of article
 * pictures of 35-700 KB each, far past what link-card thumbnails need; sharing
 * one cache would have news scrolling evict every link card, and most news
 * pictures would not fit at all.
 */
const CACHE_TTL_MS = 60 * 60 * 1000;

export class ImageCache {
  private readonly entries = new Map<string, { value: RemoteImage | null; expires: number }>();
  private bytes = 0;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly maxEntryBytes: number;
  private readonly ttlMs: number;

  // Plain fields, not parameter properties: `--experimental-strip-types` refuses those.
  constructor(maxEntries: number, maxTotalBytes: number, maxEntryBytes: number, ttlMs = CACHE_TTL_MS) {
    this.maxEntries = maxEntries;
    this.maxTotalBytes = maxTotalBytes;
    this.maxEntryBytes = maxEntryBytes;
    this.ttlMs = ttlMs;
  }

  get(url: string): { hit: true; value: RemoteImage | null } | { hit: false } {
    const entry = this.entries.get(url);
    if (!entry) return { hit: false };
    if (entry.expires < Date.now()) {
      this.drop(url);
      return { hit: false };
    }
    // To the back of the Map's insertion order, which is what eviction reads.
    this.entries.delete(url);
    this.entries.set(url, entry);
    return { hit: true, value: entry.value };
  }

  set(url: string, value: RemoteImage | null): void {
    // A big image is served, just never remembered: caching one 4 MB hero would
    // evict everything the cache is actually for.
    const size = value?.bytes.length ?? 0;
    if (size > this.maxEntryBytes) return;
    // Two readers missing at once both land here; the second replaces the first.
    this.drop(url);

    while (this.entries.size >= this.maxEntries || this.bytes + size > this.maxTotalBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.drop(oldest.value);
    }

    this.entries.set(url, { value, expires: Date.now() + this.ttlMs });
    this.bytes += size;
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  private drop(url: string): void {
    const entry = this.entries.get(url);
    if (!entry) return;
    this.bytes -= entry.value?.bytes.length ?? 0;
    this.entries.delete(url);
  }
}

/** Link-card thumbnails and YouTube posters: tens of kilobytes each. */
export const linkCardImages = new ImageCache(256, 16 * 1024 * 1024, 512 * 1024);
/**
 * The Nyheder tab's article pictures and outlet icons. 50 minutes, so that with
 * the image route's ten minutes of client cache a takedown is gone within the hour.
 */
export const newsImages = new ImageCache(1024, 64 * 1024 * 1024, 1024 * 1024, 50 * 60 * 1000);

/** Empty the caches. For tests, which must not inherit each other's answers. */
export function forgetProxiedImages(): void {
  linkCardImages.clear();
  newsImages.clear();
}

/**
 * Fetch one remote image, or null if we will not or cannot.
 *
 * NULL IS THE ONLY FAILURE, exactly as in `fetchExternalPreview`: a refused
 * hop, a timeout, a 500, an HTML error page served as `text/html` and a 9 MB
 * response all answer the same, so that the route cannot be used to tell one
 * address apart from another.
 */
export async function fetchRemoteImage(
  raw: string,
  cache: ImageCache = linkCardImages,
): Promise<RemoteImage | null> {
  const cached = cache.get(raw);
  if (cached.hit) return cached.value;

  const fetched = await fetchRemoteImageUncached(raw);
  cache.set(raw, fetched);
  return fetched;
}

async function fetchRemoteImageUncached(raw: string): Promise<RemoteImage | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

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
          "User-Agent": "ThetaBot/1.0 (+https://theta.dk; link preview)",
          Accept: "image/*",
        },
      });

      /**
       * EVERY BODY WE DO NOT READ IS CANCELLED, NOT ABANDONED. Under undici an
       * unread stream keeps its socket until the garbage collector gets to it,
       * and the rejection arms below are the COMMON path, not the rare one — an
       * `og:image` that answers with an HTML error page is ordinary. Dropping
       * them on the floor leaks sockets at request rate.
       */
      const discard = async (): Promise<null> => {
        await res.body?.cancel().catch(() => {});
        return null;
      };

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await discard();
        if (!location) return null;
        try {
          current = new URL(location, url).toString();
        } catch {
          return null;
        }
        continue;
      }

      if (!res.ok) return discard();

      const contentType = (res.headers.get("content-type") ?? "")
        .split(";")[0]!
        .trim()
        .toLowerCase();
      if (!ALLOWED_CONTENT_TYPES.has(contentType)) return discard();

      /**
       * THE DECLARED LENGTH IS A SHORTCUT, NOT THE CHECK. A server is free to
       * lie about it or omit it, so `readCapped` counts what actually arrives;
       * this only avoids reading 50 MB we were told about up front.
       */
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) return discard();

      const bytes = await readCapped(res);
      if (!bytes) return null;
      return { bytes, contentType };
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read the body, or null once it exceeds the cap.
 *
 * REFUSING BEATS TRUNCATING, which is the one place this differs from
 * `fetch.ts`'s namesake: half a `<head>` still parses into a usable title,
 * while half a JPEG is a broken image that the browser will re-request.
 */
async function readCapped(res: Response): Promise<Buffer | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.length;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  }
  return total > 0 ? Buffer.concat(chunks) : null;
}
