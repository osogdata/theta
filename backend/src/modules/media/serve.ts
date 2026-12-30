import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../../config.ts";
import type { UploadRow } from "../../data/uploads.ts";
import { notFound } from "../../http/errors.ts";
import {
  contentTypeForExtension,
  RASTER_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "../../lib/mime.ts";
import { renderSquare, renderVariant } from "../uploads/hygiene.ts";
import {
  keyForUrl,
  posterKey,
  RangeNotSatisfiable,
  squareKey,
  uploadStore,
  variantKey,
  type ByteRange,
} from "../uploads/store.ts";
import type { MediaTier } from "../../data/media.ts";
import type { SquareSize, VariantSize } from "./variants.ts";

/** A size that is rendered on demand: a long side, or a cover's square. */
type RenderedSize = number | SquareSize;

function isRendered(size: VariantSize): size is RenderedSize {
  return typeof size === "number" || (size != null && typeof size === "object");
}

/** The centre, for a square nobody placed (OSO-1429: no backfill). */
const SQUARE_CENTRE = 50;

/**
 * DELIVERY — how authorized bytes actually reach the browser
 *
 * AUTHORIZE, THEN GET OUT OF THE WAY. The predicate in `src/data/media.ts` runs
 * in this
 * process; the BYTES should not. This box has four cores and a pool of ten
 * connections, and twenty concurrent `/theta/groups` requests already saturate
 * it — piping every avatar, cover and photo through Node on top of that is not
 * a performance question, it is an availability one. So the default answer to
 * an authorized media request is a 302, and the object store does the work.
 *
 * The decision, in order:
 *
 *   1. PUBLIC tier with a CDN configured → 302 to the CDN URL, cached
 *      `immutable`. The key is a content hash, so the bytes at it cannot
 *      change; both the browser AND the shared cache may keep the redirect
 *      itself, so the steady-state cost of a public image is zero requests to
 *      this service.
 *
 *   2. PROTECTED tier on the s3 driver, `MEDIA_PROTECTED_DELIVERY=presign` →
 *      302 to a presigned GET, `Cache-Control: private`, cached for slightly
 *      less than the signature's own lifetime so the browser never reuses an
 *      expired one. NEVER to the public CDN URL: a CDN cannot evaluate the
 *      predicate, and that is the entire distinction between the two tiers.
 *
 *   3. Everything else → stream it. The local driver has nothing to redirect
 *      to (correct for dev and stage), and `MEDIA_PROTECTED_DELIVERY=stream`
 *      is the one-variable fallback if production's SeaweedFS turns out not to
 *      honour presigned GETs.
 *
 * VARIANTS ARE GENERATED AT MOST ONCE. The key is a pure function of
 * (sha1, size) drawn from a CLOSED set of sizes (see `variants.ts`), so a miss
 * renders once and every later request — including the redirect paths, which
 * must confirm the object is there before pointing a browser at it — hits the
 * stored object.
 */

/** A year. The key is the content hash, so the bytes at it cannot change. */
export const IMMUTABLE_PUBLIC = "public, max-age=31536000, immutable";

/**
 * Protected media, cached by the BROWSER only.
 *
 * `no-store` would be the paranoid choice and it is the wrong one: it would
 * re-fetch every DM photo on every scroll, through the authorization path,
 * from the phone that is already showing it. `private` keeps it out of every
 * shared cache, which is what "protected" actually requires. An hour, because
 * a revoked membership should stop showing new content quickly but the copy
 * already in the reader's browser was theirs to see when they got it.
 *
 * THIS CONSTANT IS THE NO-CREDENTIAL ARM ONLY — the legacy `/theta/media/:id`
 * and `/uploads/*` routes, which authorize by SESSION and have nothing that
 * expires. `/api/v1/media` authorizes by a signature with an `exp` in it, and
 * caching that for a flat hour is how a browser ends up revalidating with a
 * credential the byte route has already started refusing. See
 * `privateCacheFor`.
 */
export const PRIVATE_CACHE = "private, max-age=3600";

/**
 * `Cache-Control` for a delivery AUTHORIZED BY A CREDENTIAL THAT EXPIRES.
 *
 * A cache entry must never outlive the credential that fetched it. The old
 * value was `private, max-age=3600` against a default
 * `MEDIA_SIGNED_WINDOW_SECONDS` of 3600 — i.e. exactly the FLOOR of the
 * signature's remaining life, so a URL minted on a window boundary (the floor
 * case: `signatureExpiry` rounds up past a full window, so life at mint is
 * between one and two windows) has a browser revalidating it at the very
 * second `verifyMediaSignature` starts answering 404, and an image the reader
 * is still entitled to breaks.
 *
 * So it is the credential's OWN remaining life, less a second for the
 * boundary — the same rule the presigned-GET arm below already applies to its
 * own signature. `null` (no credential) keeps the flat hour, which is correct
 * for a session-authorized legacy delivery.
 */
export function privateCacheFor(
  expiresAt: number | null,
  now: number = Date.now(),
): string {
  if (expiresAt == null) return PRIVATE_CACHE;
  const remaining = expiresAt - Math.floor(now / 1000) - 1;
  return `private, max-age=${Math.max(0, remaining)}`;
}

/**
 * `nosniff` and the sandbox CSP are the SVG defence. SVG is in the extension
 * allowlist, it is served from this origin, and an SVG opened as a top-level
 * document runs its own `<script>`. `sandbox` with no keywords strips
 * scripting, same-origin credentials and form submission from that document,
 * while leaving `<img src="…svg">` — which never runs scripts anyway —
 * working. See quirk U3.
 */
export function hardenedHeaders(reply: FastifyReply): void {
  reply.header("x-content-type-options", "nosniff");
  reply.header("content-security-policy", "sandbox; default-src 'none'");
}

/**
 * A DOCUMENT THAT CARRIES SCRIPT IS NEVER REDIRECTED — IT IS STREAMED (OSO-464)
 *
 * `hardenedHeaders` is the whole SVG defence, and on a 302 IT DEFENDS NOTHING.
 * The browser reads the headers on the redirect, then leaves that response
 * behind and fetches the object from the CDN or the presigned store URL, which
 * serves it as `image/svg+xml` with neither `nosniff` nor the sandbox CSP.
 * Both redirect arms below did exactly that: public tier with
 * `UPLOADS_PUBLIC_BASE_URL` set, and protected tier under
 * `MEDIA_PROTECTED_DELIVERY=presign` — which is the DEFAULT.
 *
 * The consequence is stored XSS on whatever origin the store answers from. In
 * this deployment that is `cdn.theta.dk` against an app on `app.theta.dk`: a
 * different ORIGIN but the same SITE, so it is contained by the session cookie
 * being host-only (`COOKIE_DOMAIN` unset, config.ts:125) and by `CORS_ORIGINS`
 * not naming the CDN — three separate things all having to stay true for a
 * hole this size. Streaming is one condition instead.
 *
 * ONLY THE ORIGINAL IS EVER AT RISK and it is not an accident: `svg` is absent
 * from `RASTER_EXTENSIONS`, so `keyFor` never mints a variant key for one — a
 * thumbnail of an SVG IS the SVG. There is no derived, already-rasterised copy
 * that could safely take the redirect.
 *
 * The cost is that this process carries SVG bytes. They are the smallest
 * things in the store and the rarest — zero of the 83 uploads on stage — so
 * the availability argument the redirect exists for does not apply to them.
 */
function servesActiveContent(row: UploadRow): boolean {
  return row.extension === "svg" || row.contentType === "image/svg+xml";
}

/**
 * A single `Range: bytes=a-b` header, or null.
 *
 * Video attachments are a first-class kind in the composer
 * (`next-app/lib/postRaw.ts#kindForFile`), and Chrome will not let a member
 * seek — or, for a large file, play at all — unless the server answers 206.
 * Multi-range requests are ignored deliberately: nothing sends them and
 * assembling a multipart/byteranges body to satisfy nobody is dead code.
 */
export function rangeOf(request: FastifyRequest): ByteRange | null {
  const header = request.headers.range;
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;
  if (rawStart === "") {
    // `bytes=-500`: the LAST 500 bytes. Needs the size, which the store knows
    // and we do not — answer the whole file rather than guess.
    return null;
  }
  const start = Number(rawStart);
  const end = rawEnd === "" ? Number.MAX_SAFE_INTEGER : Number(rawEnd);
  if (!Number.isFinite(start) || start < 0 || end < start) return null;
  return { start, end };
}

export async function bufferOf(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function sendObject(
  request: FastifyRequest,
  reply: FastifyReply,
  object: {
    size: number;
    contentType: string | null;
    range: { start: number; end: number } | null;
    body: NodeJS.ReadableStream;
  },
  meta: {
    contentType: string | null;
    filename: string;
    etag: string;
    cacheControl: string;
    /** Saved rather than shown: `?download=1` (OSO-1628). */
    attachment?: boolean;
  },
) {
  hardenedHeaders(reply);
  reply.header("cache-control", meta.cacheControl);
  reply.header("accept-ranges", "bytes");
  reply.header("etag", `"${meta.etag}"`);
  reply.header(
    "content-disposition",
    `${meta.attachment ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(meta.filename)}`,
  );

  const type = meta.contentType ?? object.contentType;
  if (type) reply.type(type);

  // A 304 is the whole point of sending an ETag: the feed re-requests every
  // avatar on every navigation.
  const inm = request.headers["if-none-match"];
  if (inm && inm.replaceAll('"', "") === meta.etag) {
    // CLOSE THE BODY WE WILL NOT SEND. It is an open S3 response holding one
    // of the client's 50 sockets; left unread, the socket is never given back.
    // Fifty 304s and the pod's every later media request queued behind a full
    // pool (2026-12-11/12: two pods, ~28,000 queued, clients gave up after 30 s).
    (object.body as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
    return reply.code(304).send();
  }

  if (object.range) {
    const length = object.range.end - object.range.start + 1;
    return reply
      .code(206)
      .header(
        "content-range",
        `bytes ${object.range.start}-${object.range.end}/${object.size}`,
      )
      .header("content-length", length)
      .send(object.body);
  }

  return reply.header("content-length", object.size).send(object.body);
}

/* ---------------------------------------------------------------- delivery */

/**
 * What is actually going to be served: the storage key, and the size that key
 * really represents.
 *
 * The two travel together because they can DISAGREE with what was asked for. A
 * `thumb` of a PDF has no rendition — the variant vocabulary is shared by every
 * kind of upload and asking for a thumbnail of a document is not an error — so
 * the answer is the original, at size `null`. Returning the key alone made the
 * caller carry a `size` that no longer described it, which showed up as a
 * wrong ETag and as a render attempt sharp would have thrown on.
 *
 * `null` for "there is nothing to serve": a `/images/...` url is one of the six
 * negative-id Discourse system uploads the ETL carried over, and nothing
 * references them (verified against the migrated corpus). Quirk U7.
 */
export function keyFor(
  row: Pick<UploadRow, "url" | "sha1" | "extension"> & { squareAt?: number | null },
  size: VariantSize,
): { key: string; size: VariantSize } | null {
  const original = keyForUrl(row.url);
  if (!original) return null;
  if (size == null) return { key: original, size: null };
  if (size === "poster") {
    // A video's still, written by the job. Any other kind of upload has no
    // poster and the honest answer is "no such thing", not the original.
    if (!row.extension || !VIDEO_EXTENSIONS.has(row.extension)) return null;
    return { key: posterKey(row.sha1), size: "poster" };
  }
  if (!row.extension || !RASTER_EXTENSIONS.has(row.extension)) {
    return { key: original, size: null };
  }
  if (typeof size === "object") {
    return { key: squareKey(row.sha1, size.square, row.squareAt ?? SQUARE_CENTRE, row.extension), size };
  }
  return { key: variantKey(row.sha1, size, row.extension), size };
}

/**
 * Render a variant into the store if it is not there yet.
 *
 * ONLY EVER CALLED FOR A VARIANT. The original's presence is not checked and
 * must not be: `POST /uploads.json` writes the bytes BEFORE inserting the row
 * (see the note there), so a row implies its object, and a HEAD against the
 * object store before every redirect would put a network round trip back on
 * the path this whole design exists to keep clear.
 */
/**
 * VARIANT KEYS SEEN TO EXIST, so the next request for one skips the S3 HEAD
 * (2026-12-07). Every image request asked the store whether its variant was
 * rendered yet; on the launch evening that was most of RGW's ~1,300
 * requests a second, on three 4-core control planes at 100%, and the SDK's
 * 50 sockets per pod queued thousands of HEADs behind each other — images
 * took 10 s. A rendered variant is never re-rendered under the same key, so
 * "it exists" stays true; it is remembered for ten minutes, not forever, so a
 * variant removed with its upload is asked about again soon after.
 * Insertion-order eviction, as `rememberPublicMedia` (./cache.ts).
 */
const KNOWN_VARIANT_TTL_MS = 10 * 60_000;
const KNOWN_VARIANT_MAX = 50_000;
const knownVariants = new Map<string, number>();

async function variantExists(key: string, signal?: AbortSignal): Promise<boolean> {
  const until = knownVariants.get(key);
  if (until != null && until > Date.now()) return true;
  const exists = await uploadStore().exists(key, signal);
  if (exists) rememberVariant(key);
  else knownVariants.delete(key);
  return exists;
}

function rememberVariant(key: string): void {
  if (knownVariants.size >= KNOWN_VARIANT_MAX) {
    const oldest = knownVariants.keys().next();
    if (!oldest.done) knownVariants.delete(oldest.value);
  }
  knownVariants.set(key, Date.now() + KNOWN_VARIANT_TTL_MS);
}

/** Test helper. */
export function forgetKnownVariants(): void {
  knownVariants.clear();
}

/**
 * ORIGINALS THAT CANNOT BE RENDERED (Sentry THETA-APP-6R, 2026-12-08): a
 * truncated PNG made libvips throw "libpng read error" on every request for
 * its card, and every one became a 500 and a Sentry event. The bytes will not
 * get better, so the first failure is logged at warn and remembered (by sha1,
 * per pod, insertion-order capped like `knownVariants`), and the rendition
 * answers 404 from then on, as a variant that cannot exist does. NOT the
 * original: a rendition's signature must not serve more than the rendition
 * (test/media.test.ts, "refuses a RENDITION of something unresizable").
 */
const unrenderable = new Set<string>();
const UNRENDERABLE_MAX = 1_000;

/** Test helper. */
export function forgetUnrenderable(): void {
  unrenderable.clear();
}

type VariantOutcome = "ready" | "missing" | "unrenderable";

async function ensureVariant(
  row: UploadRow,
  key: string,
  size: RenderedSize,
  log?: Pick<FastifyRequest["log"], "warn">,
  signal?: AbortSignal,
): Promise<VariantOutcome> {
  const store = uploadStore();
  if (unrenderable.has(row.sha1)) return "unrenderable";
  if (await variantExists(key, signal)) return "ready";

  const originalStoreKey = keyForUrl(row.url);
  if (!originalStoreKey) return "missing";
  const original = await store.get(originalStoreKey, null, signal);
  if (!original) return "missing";

  const bytes = await bufferOf(original.body);
  let rendered: Buffer;
  try {
    rendered =
      typeof size === "number"
        ? await renderVariant(bytes, row.extension!, size)
        : await renderSquare(bytes, row.extension!, size.square, row.squareAt ?? SQUARE_CENTRE);
  } catch (err) {
    if (unrenderable.size >= UNRENDERABLE_MAX) {
      const oldest = unrenderable.values().next();
      if (!oldest.done) unrenderable.delete(oldest.value);
    }
    unrenderable.add(row.sha1);
    log?.warn({ err, sha1: row.sha1, key }, "original cannot be rendered; its renditions answer 404");
    return "unrenderable";
  }
  await store.put(key, rendered, row.contentType);
  rememberVariant(key);
  return "ready";
}

/**
 * The bytes of an AUTHORIZED upload's `size` rendition, rendering it first if
 * need be — for a server-side composite (the conversation avatar, OSO-949)
 * rather than a response. `null` when there is nothing to read.
 */
export async function variantBytes(row: UploadRow, size: number): Promise<Buffer | null> {
  const target = keyFor(row, size);
  if (!target) return null;
  if (typeof target.size === "number" && (await ensureVariant(row, target.key, target.size)) !== "ready") {
    return null;
  }
  const object = await uploadStore().get(target.key);
  return object ? bufferOf(object.body) : null;
}

/**
 * Serve an AUTHORIZED upload. Every caller has already run the predicate; this
 * function makes no access decision and must never be reachable without one.
 */
export async function deliverMedia(
  request: FastifyRequest,
  reply: FastifyReply,
  row: UploadRow,
  size: VariantSize,
  tier: MediaTier,
  /**
   * The `exp` of the signature that authorized this request, when one did.
   * Only `/api/v1/media` has it; the legacy routes authorize by session and
   * pass nothing. It bounds how long the browser may keep the bytes — see
   * `privateCacheFor`.
   */
  credentialExpiry: number | null = null,
  /**
   * `?download=1` (OSO-1628): streamed from this origin under its own name
   * and `attachment`, never redirected. A redirect hands the response to the
   * CDN or the store, whose headers are not ours and which answer the page's
   * `fetch` without CORS; an iPad home-screen web app reads the file that way
   * to offer it to the share sheet, since opening it there leaves the member
   * with no way back.
   */
  download = false,
) {
  const cfg = config();
  const store = uploadStore();
  const target = keyFor(row, size);
  if (!target) throw notFound();

  /**
   * A redirect points a browser at a key, so the object has to BE there first —
   * a 302 to a key that has not been rendered yet is a broken image, not a slow
   * one. Rendering happens at most once; the key is a pure function of
   * (sha1, size) over a closed set of sizes.
   */
  if (isRendered(target.size)) {
    const outcome = await ensureVariant(row, target.key, target.size, request.log, request.signal);
    if (outcome !== "ready") throw notFound();
  }
  const { key } = target;
  // `ensureVariant` is NOT extended to posters: a missing still 404s, and
  // `<video poster>` with a 404 degrades to today's behaviour (§3.6).
  if (target.size === "poster" && !(await variantExists(key, request.signal))) {
    throw notFound();
  }

  const cacheControl =
    tier === "public" ? IMMUTABLE_PUBLIC : privateCacheFor(credentialExpiry);

  /* 1. Public tier: hand it to the CDN and stop being involved — unless the
        bytes are a document that runs script, which no 302 can harden. */
  if (tier === "public" && !servesActiveContent(row) && !download) {
    const direct = store.publicUrl(key);
    if (direct) {
      return reply.header("cache-control", cacheControl).redirect(direct, 302);
    }
  }

  /* 2. Protected tier on an object store: a signature, not a proxy. */
  if (
    tier === "protected" &&
    store.kind === "s3" &&
    cfg.MEDIA_PROTECTED_DELIVERY === "presign" &&
    !servesActiveContent(row) &&
    !download
  ) {
    const ttl = cfg.MEDIA_SIGNED_URL_TTL_SECONDS;
    const signed = await store.presignGet(key, ttl);
    if (signed) {
      return reply
        // Shorter than the signature, so the browser never replays a dead one.
        .header("cache-control", `private, max-age=${Math.max(0, ttl - 60)}`)
        .redirect(signed, 302);
    }
  }

  /* 3. Stream. Correct everywhere, and the only option on the local driver. */
  let object;
  try {
    // Range is GET-only (RFC 9110 §14.2); Fastify answers HEAD with this handler.
    object = await store.get(key, request.method === "GET" ? rangeOf(request) : null, request.signal);
  } catch (err) {
    if (!(err instanceof RangeNotSatisfiable)) throw err;
    hardenedHeaders(reply);
    return reply
      .code(416)
      .header("accept-ranges", "bytes")
      .header("content-range", `bytes */${err.size}`)
      .send();
  }
  if (!object) throw notFound();

  return sendObject(request, reply, object, {
    // THE ONE VARIANT WHOSE TYPE DIFFERS FROM ITS ORIGINAL (§1.3(b)). Every
    // resized rendition keeps the original's Content-Type; the poster is a
    // JPEG of an MP4, so it gets an explicit arm, not a general mechanism.
    contentType:
      target.size === "poster"
        ? "image/jpeg"
        : (row.contentType ?? contentTypeForExtension(row.extension)),
    filename: target.size === "poster" ? `${row.sha1}_poster.jpg` : row.originalFilename,
    etag:
      target.size == null
        ? row.sha1
        : typeof target.size === "object"
          ? `${row.sha1}-sq${target.size.square}-${row.squareAt ?? SQUARE_CENTRE}`
          : `${row.sha1}-${target.size}`,
    cacheControl,
    attachment: download,
  });
}
