import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  type ReadStream,
} from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "../../config.ts";

/**
 * THE STORAGE ABSTRACTION
 *
 * Two drivers, chosen by `UPLOADS_DRIVER`, because stage and production do not
 * agree and never will:
 *
 *   local  a directory tree. What stage runs (`enable_s3_uploads = false`) and
 *          the only one this host can actually exercise.
 *   s3     an S3-compatible object store. What PRODUCTION runs — SeaweedFS,
 *          reached with PATH-STYLE addressing and fronted by a CDN. The three
 *          patches in `discourse-plugin/plugin.rb:21-48` exist for exactly
 *          those two facts, and both are configuration here rather than code:
 *          `UPLOADS_S3_FORCE_PATH_STYLE` (default ON) and
 *          `UPLOADS_PUBLIC_BASE_URL`.
 *
 * THE KEY IS DRIVER-INDEPENDENT, AND THAT IS THE POINT.
 *
 * `uploads.url` stores a SITE-RELATIVE PATH — `/uploads/default/original/1X/
 * <sha1>.<ext>` — under every driver, and the key is that path with the
 * leading `/uploads/` removed. Discourse instead baked the absolute CDN URL
 * into `uploads.url` when S3 was on, which is why moving a Discourse instance
 * between stores needs `rake uploads:migrate_to_s3` to REWRITE EVERY ROW (and
 * why `plugin.rb` has to patch that rake task too). Here, switching drivers is
 * an environment variable and a file copy; no row changes, and the 76 rows the
 * ETL migrated resolve unchanged under both.
 *
 * Nothing in this file knows what an upload IS. It moves bytes at a key.
 */

export interface StoredObject {
  /** Total size of the object in bytes. */
  size: number;
  contentType: string | null;
  /** Strong-ish validator. The sha1 for originals, a derived tag for variants. */
  etag: string | null;
  /** Byte range actually being returned, when the caller asked for one. */
  range: { start: number; end: number } | null;
  body: Readable;
}

export interface ByteRange {
  start: number;
  /** Inclusive, as in HTTP. */
  end: number;
}

// A range that starts at or past the end of the object. Not "not found": the
// bytes are there, and the caller owes a `416` naming the size. Android's
// video player (Media3) asks for `bytes=<size>-` once it has read to the end,
// and takes only `416` + `Content-Range: bytes */<size>` as end of file.
export class RangeNotSatisfiable extends Error {
  override name = "RangeNotSatisfiable";
  // A plain field, not `constructor(readonly size)`: Node's type stripping,
  // which runs this file in production, refuses parameter properties.
  readonly size: number;
  constructor(size: number) {
    super(`range not satisfiable (object is ${size} bytes)`);
    this.size = size;
  }
}

export interface UploadStore {
  readonly kind: "local" | "s3";
  put(key: string, body: Buffer, contentType: string | null): Promise<void>;
  /**
   * `put` for a stream of unknown length, never held in memory or on disk, and
   * PRIVATE: no long-lived cache headers. For the one thing we store that is
   * neither content-addressed nor small — a member's data export (OSO-693),
   * which carries their videos. S3 gets a multipart upload, so no
   * `Content-Length` is needed up front and the 5 GB single-PUT ceiling becomes
   * lib-storage's: 10,000 parts of 5 MB, about 48 GB.
   */
  putStream(
    key: string,
    body: Readable,
    contentType: string | null,
    /**
     * `immutable` for content-addressed bytes we SERVE (the transcode job's
     * MP4, OSO-1450), so the object carries the same `Cache-Control` a `put`
     * gives it. Private by default.
     */
    options?: { immutable?: boolean },
  ): Promise<void>;
  /**
   * Move an object to another key, inside the store (OSO-1450). S3 streams the
   * bytes through this process and then deletes the source (no `CopyObject`:
   * see `S3Store.move`); a directory renames. Throws when `from` is not there.
   */
  move(from: string, to: string): Promise<void>;
  /**
   * The objects directly under `prefix` (one level: it must end in `/`), with
   * their last-modified time. Only the quarantine sweep lists, and only that
   * flat prefix, which holds nothing but uploads in flight.
   */
  list(prefix: string): Promise<{ key: string; modifiedAt: Date }[]>;
  /**
   * `null` when the key does not exist — AND when the key is not one this
   * store would ever have written. Ranges are clamped to the object; one that
   * starts past its end throws `RangeNotSatisfiable`.
   *
   * READING IS TOTAL, WRITING IS NOT. `put` throws for an unsafe key because
   * a caller composing one is a bug in this process; `get` is handed keys
   * derived from stored strings (`uploads.url`, `feedbacks.voice_url`) and its
   * callers all have an answer for "the bytes are not there" — which is what
   * an unsafe key means, since nothing could have stored one. Both drivers
   * answer `null`: the S3 one always did, the local one threw out of
   * `pathFor`, and the divergence turned `502 mediaUnreadable` into an
   * unhandled `500` on two staff routes (review batch 6, finding 4).
   */
  get(key: string, range?: ByteRange | null, signal?: AbortSignal): Promise<StoredObject | null>;
  exists(key: string, signal?: AbortSignal): Promise<boolean>;
  delete(key: string): Promise<void>;
  /**
   * An absolute URL the BROWSER can fetch directly, or `null` when the bytes
   * have to come through this process. Non-null only when
   * `UPLOADS_PUBLIC_BASE_URL` is set — the CDN swap `FileStore::S3Store#url_for`
   * was patched to do.
   *
   * PUBLIC-TIER ONLY. A CDN cannot evaluate the visibility predicate, so this
   * URL must never be handed out for media the media endpoint classified as
   * protected. See `src/data/media.ts`.
   */
  publicUrl(key: string): string | null;
  /**
   * A short-lived URL the BROWSER may fetch directly for bytes it has ALREADY
   * been authorized for, or `null` when the driver cannot mint one.
   *
   * This is what keeps Node out of the data path for protected media: the app
   * evaluates the predicate once, cheaply, and then redirects. Only the S3
   * driver implements it (SigV4 presigned GET); the local driver returns null
   * and the caller streams, which is correct for a dev box.
   */
  presignGet(key: string, expiresInSeconds: number): Promise<string | null>;
}

/* ------------------------------------------------------------------ keys */

/** The one place that knows the tree layout. Mirrors Discourse's on purpose. */
export function originalKey(sha1: string, extension: string | null): string {
  return `default/original/1X/${extension ? `${sha1}.${extension}` : sha1}`;
}

/**
 * WHERE A FILE WAITS WHILE A JOB REWRITES IT — media pipeline §3.2.
 *
 * A video is stored here rather than under `original/`, because the transcode
 * job REPLACES the row: `sha1`, `url`, `extension`, `content_type`, `filesize`
 * and the dimensions all end up describing the MP4 it produced, exactly as
 * HEIC→JPEG already does inside the request. Two things follow, and both are
 * the reason this is a separate prefix rather than a flag on a row:
 *
 *   1. `default/original/1X/<sha1>.<ext>` is the CANONICAL address of stored
 *      bytes — `canonicalStorageUrl`, the legacy `/uploads/*` path route, and
 *      every migrated body that hard-codes one. The member's HEVC `.mov` is
 *      not what we are going to serve, so it must never occupy that address.
 *   2. It makes the cleanup unambiguous. On BOTH job outcomes the staging
 *      object is deleted (§3.5, §3.7 — D2's recommendation), and a delete of a
 *      key under `staging/` cannot take out an original some other row shares.
 *
 * NOT PER-ROW, and that is a deliberate small hole. The key is the content
 * hash, so two members uploading the same video before the first transcode
 * finishes share one staging object, and the first job to finish deletes it
 * out from under the second. The second job then fails its fetch and the
 * second member is asked to try again — annoying, self-healing, and cheaper
 * than the alternative, which would need the row id and therefore the row,
 * which does not exist until after the bytes are stored (see `POST /uploads`).
 */
export function stagingKey(
  sha1: string,
  extension: string | null,
  /**
   * Makes the key per upload (OSO-1450): the streamed `POST /uploads` passes
   * its quarantine token, so the shared-key hole described above is closed for
   * video. The buffered path has no token and keeps the content-addressed key.
   */
  token?: string,
): string {
  const name = token ? `${sha1}-${token}` : sha1;
  return `default/staging/1X/${extension ? `${name}.${extension}` : name}`;
}

/**
 * WHERE A VIDEO LANDS BEFORE ANYBODY HAS AUTHORIZED IT (OSO-1450).
 *
 * `POST /uploads` streams a video to the store as it arrives, and installed
 * mobile builds send the file part BEFORE the `scope` field, so the bytes are
 * stored before the scope check can run. They go here, under a random name:
 * no row's `url` ever points into this prefix, so no media route can resolve
 * it (`/api/v1/media` and `GET /uploads/*` both find bytes through a row).
 * An accepted upload is moved to `stagingKey()`; a refused one is deleted;
 * one a crash left behind is deleted by `runSweepQuarantineJob` after an hour.
 */
export const QUARANTINE_PREFIX = "default/quarantine/";

export function quarantineKey(token: string, extension: string): string {
  return `${QUARANTINE_PREFIX}${token}.${extension}`;
}

/**
 * THE MEMBER'S OWN VIDEO, KEPT AFTER THE TRANSCODE (OSO-1450, decision 5), so
 * it can be re-processed later.
 *
 * DERIVED FROM THE ROW ID, NOT RECORDED IN A COLUMN, and that is honest
 * because nothing else ever lives here: the transcode job is the only writer,
 * it writes the source of exactly that row, and the id is never reused. So
 * "delete the row's kept original" is `delete(sourceKey(row.id))` for every
 * video row the reaper collects, and a row that never had one (an image, a
 * video from before this key existed, a Bunny row) costs a delete of a key
 * that is not there.
 *
 * NO MEDIA ROUTE CAN SERVE IT. Serving a raw original is OSO-437's black
 * rectangle; every route reaches bytes through `keyFor(row)`, which knows
 * only `row.url`, the poster and the renditions, and no row's `url` points
 * here. Not per sha1, unlike everything else in the tree: two rows with the
 * same bytes are still two originals with two lifetimes.
 */
export function sourceKey(uploadId: number): string {
  return `default/source/${uploadId}`;
}

/**
 * The three columns of an `uploads` row that address its bytes.
 *
 * THIS IS THE CONTRACT BETWEEN A ROW AND A URL, and it deliberately does NOT
 * include `url`. Anything that builds a media URL — the serializers here, and
 * the media endpoint on `feat/media-endpoint` — should take this and call
 * `uploadKey`, so that no caller has to know whether the column it is reading
 * came from Discourse's S3 store, Discourse's local store, this service's
 * upload route or the ETL. They all reduce to the same key.
 */
export interface UploadRef {
  id: number;
  sha1: string;
  extension: string | null;
}

/**
 * An `uploads` row -> its storage key. Total: every row has one, because the
 * ETL refused to migrate a row that did not (src/etl/transform/upload-url.ts)
 * and the upload route computes the key before it writes the row. The ETL is
 * deleted; every row it wrote still satisfies that rule.
 */
export function uploadKey(row: UploadRef): string {
  return originalKey(row.sha1, row.extension);
}

/**
 * A derived, cacheable rendition — a resized avatar or a feed thumbnail.
 *
 * Discourse named these `default/optimized/1X/<sha1>_<version>_<w>x<h>.<ext>`
 * and tracked each one as an `optimized_images` row. There is no row here: the
 * key is a pure function of (upload, size), so "does the variant exist" is a
 * HEAD against the store and a lost variant regenerates instead of dangling.
 */
export function variantKey(
  sha1: string,
  size: number,
  extension: string,
): string {
  return `default/optimized/1X/${sha1}_${size}.${extension}`;
}

/**
 * A cover's square (OSO-1429): `side` px, cut at `at` (0-100) along the longer
 * side. The position is in the key because two uploads of the same bytes may
 * put their squares in different places; the key is still a pure function of
 * the row, which never changes its `squareAt`.
 */
export function squareKey(sha1: string, side: number, at: number, extension: string): string {
  return `default/optimized/1X/${sha1}_sq${side}_${at}.${extension}`;
}

/** The transcode job's JPEG still for a video. Same `optimized/` prefix as a
 *  rendition, keyed on the MP4's sha1, so it moves with the row it belongs to. */
export function posterKey(sha1: string): string {
  return `default/optimized/1X/${sha1}_poster.jpg`;
}

/*
 * `thumbnailUrl()` USED TO LIVE HERE and is deleted with its last caller.
 * It turned a stored path into the path of a derived rendition — an operation
 * only a serializer wanted, and only so that the browser could address a
 * rendition directly. Renditions are named variants of a ROW now
 * (`mediaUrl(id, "card")`), the caller no longer chooses a pixel size, and a
 * function that produces an unauthorizable storage path is the wrong tool
 * whoever picks it up. See src/modules/media/variants.ts.
 */

/** `/uploads/<key>` — what goes in `uploads.url` and comes back on the wire. */
export function urlForKey(key: string): string {
  return `/uploads/${key}`;
}

/**
 * THE CANONICAL VALUE OF `uploads.url` — one definition, two callers
 *
 * A pure function of the content hash and the extension. It carries no
 * hostname, no bucket, no scheme, no CDN and no shard depth, so it is
 * identical under both storage drivers and survives a store migration.
 *
 *   canonicalStorageUrl({ sha1: "abc…", extension: "png" })
 *     -> "/uploads/default/original/1X/abc….png"
 *
 * WHY IT LIVES HERE. Two independent pieces of work needed it and each wrote
 * its own — `canonicalStorageUrl` in `modules/media/url.ts` for the serving
 * layer and `canonicalUploadUrl` in `etl/transform/upload-url.ts` for the
 * loader — with byte-identical bodies. Two spellings of the storage layout is
 * exactly the drift blocker F-1 is made of, so the definition is here, next to
 * `originalKey` and `urlForKey` it is composed from, and both call it.
 *
 * NOTE WHAT THIS IS NOT. It is not what goes on the wire — `mediaUrl()` is.
 * `uploads.url` is an internal storage pointer that only this module and the
 * legacy compatibility routes read.
 */
export function canonicalStorageUrl(upload: {
  sha1: string;
  extension: string | null;
}): string {
  return urlForKey(originalKey(upload.sha1, upload.extension));
}

/** The inverse. `null` for a url that is not one of ours (e.g. `/images/...`). */
export function keyForUrl(url: string): string | null {
  return url.startsWith("/uploads/") ? url.slice("/uploads/".length) : null;
}

/**
 * Reject anything that could escape the root or address a hidden file.
 *
 * The serving routes take the key from the URL path, so this is the boundary
 * between "a request" and "a filesystem read". `..` is the obvious one; a
 * leading `/`, a backslash (Windows separators survive a Linux path join as
 * ordinary characters but not everywhere downstream), a NUL byte and an
 * absolute path are the rest.
 */
export function isSafeKey(key: string): boolean {
  if (key.length === 0 || key.length > 512) return false;
  if (key.includes("\0") || key.includes("\\")) return false;
  if (key.startsWith("/") || isAbsolute(key)) return false;
  return key.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/* ----------------------------------------------------------- local driver */

export class LocalStore implements UploadStore {
  readonly kind = "local" as const;
  private readonly root: string;
  private readonly publicBase: string | null;

  constructor(root: string, publicBase: string | null) {
    this.root = resolve(root);
    this.publicBase = publicBase;
  }

  /**
   * Resolve a key inside the root, or throw. `isSafeKey` already rejects the
   * traversal forms; this is the belt to that braces — the check that survives
   * somebody adding a new caller that forgets the first one.
   */
  pathFor(key: string): string {
    if (!isSafeKey(key)) throw new Error(`unsafe upload key: ${key}`);
    const full = resolve(join(this.root, key));
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new Error(`upload key escapes the root: ${key}`);
    }
    return full;
  }

  async put(key: string, body: Buffer, _contentType: string | null) {
    const full = this.pathFor(key);
    await mkdir(dirname(full), { recursive: true });
    // Write to a sibling temp file and rename, so a concurrent reader never
    // sees a half-written image (two members uploading the same photo produce
    // the same key — the sha1 — and both will write it).
    const temp = `${full}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, body);
    await rename(temp, full);
  }

  async putStream(key: string, body: Readable, _contentType: string | null) {
    let full: string;
    try {
      full = this.pathFor(key);
    } catch (error) {
      body.destroy();
      throw error;
    }
    await mkdir(dirname(full), { recursive: true });
    const temp = `${full}.${process.pid}.${Date.now()}.tmp`;
    try {
      await pipeline(body, createWriteStream(temp));
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    await rename(temp, full);
  }

  async move(from: string, to: string) {
    const source = this.pathFor(from);
    const target = this.pathFor(to);
    await mkdir(dirname(target), { recursive: true });
    await rename(source, target);
  }

  async list(prefix: string): Promise<{ key: string; modifiedAt: Date }[]> {
    const dir = this.pathFor(prefix.replace(/\/$/, ""));
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const found: { key: string; modifiedAt: Date }[] = [];
    for (const name of names) {
      try {
        const info = await stat(join(dir, name));
        if (info.isFile()) found.push({ key: `${prefix}${name}`, modifiedAt: info.mtime });
      } catch {
        /* gone since the readdir */
      }
    }
    return found;
  }

  async get(key: string, range?: ByteRange | null): Promise<StoredObject | null> {
    // BEFORE `pathFor`, WHICH THROWS. An unsafe key is a key this store never
    // wrote, so "not here" is the true answer and it is the one the interface
    // documents — `S3Store.get` has always given it. See the note on `get`.
    if (!isSafeKey(key)) return null;
    const full = this.pathFor(key);
    let size: number;
    let mtimeMs: number;
    try {
      const info = await stat(full);
      if (!info.isFile()) return null;
      size = info.size;
      mtimeMs = info.mtimeMs;
    } catch {
      return null;
    }

    const clamped = clampRange(range, size);
    if (clamped === "unsatisfiable") throw new RangeNotSatisfiable(size);

    const stream: ReadStream = clamped
      ? createReadStream(full, { start: clamped.start, end: clamped.end })
      : createReadStream(full);

    return {
      size,
      // The local driver stores no metadata; the caller knows the content type
      // from the `uploads` row, which is the authoritative copy anyway.
      contentType: null,
      etag: createHash("sha1").update(`${key}:${size}:${mtimeMs}`).digest("hex"),
      range: clamped,
      body: stream,
    };
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.pathFor(key))).isFile();
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    // `S3Store.delete` returns silently for an unsafe key, and there is
    // nothing at one to remove here either.
    if (!isSafeKey(key)) return;
    await rm(this.pathFor(key), { force: true });
  }

  publicUrl(key: string): string | null {
    return this.publicBase ? `${this.publicBase}/uploads/${key}` : null;
  }

  /**
   * A directory has nothing to sign against. The caller streams instead, which
   * is exactly right for the driver stage and dev run: there is no object
   * store in front of it to offload to.
   */
  async presignGet(): Promise<string | null> {
    return null;
  }
}

/* -------------------------------------------------------------- s3 driver */

/**
 * The S3-compatible driver.
 *
 * `@aws-sdk/client-s3` rather than a hand-rolled SigV4 signer, deliberately:
 * this host cannot reach production and has no SeaweedFS to test against, so
 * the one thing that must not be homemade is the part that would fail silently
 * and only there. `forcePathStyle` is the SDK's name for what
 * `S3Helper#s3_options` is patched to force in `plugin.rb`.
 *
 * The SDK is loaded LAZILY, on first use, so a stage or dev boot with
 * `UPLOADS_DRIVER=local` never pays for it.
 */
export interface S3StoreOptions {
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  publicBase: string | null;
}

type Client = import("@aws-sdk/client-s3").S3Client;

function httpStatus(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}

// Only a successful fallback can replace the primary result. In particular,
// an empty second bucket must never turn a primary 403 into a missing object.
class OrderedReader {
  private readonly providers: S3Store[];

  constructor(providers: S3Store[]) {
    this.providers = providers;
  }

  async read<T>(run: (client: Client, bucket: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let primaryError: unknown;
    for (const [index, provider] of this.providers.entries()) {
      signal?.throwIfAborted();
      try {
        return await run(await provider.s3(), provider.bucket);
      } catch (error) {
        signal?.throwIfAborted();
        const status = httpStatus(error);
        if (index === 0) primaryError = error;
        else console.warn("S3 fallback failed", { provider: index + 1, status });
        if (status === undefined || status < 400 || status > 599) break;
      }
    }
    throw primaryError;
  }
}

export class S3Store implements UploadStore {
  readonly kind = "s3" as const;
  readonly bucket: string;
  private readonly publicBase: string | null;
  private client: Promise<import("@aws-sdk/client-s3").S3Client> | null = null;

  /**
   * NOTE THE PLAIN ASSIGNMENT. A TypeScript *parameter property*
   * (`constructor(private readonly options: …)`) would be the shorter spelling
   * and DOES NOT RUN: the service is started with
   * `node --experimental-strip-types` (see package.json `start`/`dev`), which
   * erases types without transforming syntax, and a parameter property is a
   * transform. It throws ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX at import time —
   * the whole process fails to boot. Vitest transpiles properly and would
   * never have told us.
   */
  private readonly options: S3StoreOptions;

  private readonly reader: OrderedReader | undefined;
  private readonly singleAttempt: boolean;

  constructor(options: S3StoreOptions, fallbacks: S3StoreOptions[] = [], singleAttempt = false) {
    this.options = options;
    this.singleAttempt = singleAttempt;
    if (fallbacks.length) {
      this.reader = new OrderedReader([this, ...fallbacks.map((o) => new S3Store(o, [], true))]);
    }
    this.bucket = options.bucket;
    this.publicBase = options.publicBase;
  }

  s3(): Promise<import("@aws-sdk/client-s3").S3Client> {
    this.client ??= import("@aws-sdk/client-s3").then(
      ({ S3Client }) =>
        new S3Client({
          ...(this.singleAttempt ? { maxAttempts: 1 } : {}),
          region: this.options.region,
          endpoint: this.options.endpoint,
          forcePathStyle: this.options.forcePathStyle,
          credentials: {
            accessKeyId: this.options.accessKeyId,
            secretAccessKey: this.options.secretAccessKey,
          },
          /**
           * PINNED FOR NON-AWS STORES.
           *
           * Since v3.729 the SDK defaults to `WHEN_SUPPORTED` and adds
           * `x-amz-sdk-checksum-algorithm: CRC32` plus `x-amz-checksum-crc32`
           * to every PutObject. MEASURED, against this exact SDK version with a
           * Buffer body: the body goes out unencoded either way — the feared
           * `aws-chunked` re-framing does not happen — and the only difference
           * is those two headers.
           *
           * They are pinned off regardless, because they are the headers
           * S3-compatible servers most often mishandle, and we gain nothing
           * from them: every object here is content-addressed by a sha1 we
           * computed ourselves.
           *
           * NOT VERIFIED AGAINST SEAWEEDFS — no S3 server is reachable from
           * the host this was built on. If production ever rejects a
           * PutObject, this pair is the first thing to flip.
           */
          requestChecksumCalculation: "WHEN_REQUIRED",
          responseChecksumValidation: "WHEN_REQUIRED",
        }),
    );
    return this.client;
  }

  async put(key: string, body: Buffer, contentType: string | null) {
    if (!isSafeKey(key)) throw new Error(`unsafe upload key: ${key}`);
    const [{ PutObjectCommand }, client] = await Promise.all([
      import("@aws-sdk/client-s3"),
      this.s3(),
    ]);
    await client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentLength: body.byteLength,
        ...(contentType ? { ContentType: contentType } : {}),
        // Immutable content at a content-addressed key.
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );
  }

  async putStream(
    key: string,
    body: Readable,
    contentType: string | null,
    options: { immutable?: boolean } = {},
  ) {
    if (!isSafeKey(key)) {
      body.destroy();
      throw new Error(`unsafe upload key: ${key}`);
    }
    const [{ Upload }, client] = await Promise.all([
      import("@aws-sdk/lib-storage"),
      this.s3(),
    ]);
    // 5 MB parts, four in flight: ~20 MB of memory whatever the size. A body
    // shorter than one part goes up as a single PutObject. A failed upload
    // aborts itself, so no orphaned parts are left behind — and destroys its
    // body, as `pipeline` does for the local driver, so the source stops too.
    await new Upload({
      client,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ...(contentType ? { ContentType: contentType } : {}),
        CacheControl: options.immutable
          ? "public, max-age=31536000, immutable"
          : "private, no-store",
      },
    })
      .done()
      .catch((error: unknown) => {
        body.destroy();
        throw error;
      });
  }

  get(key: string, range?: ByteRange | null, signal?: AbortSignal) {
    return this.fetchObject(key, range, this.reader, signal);
  }

  getDirect(key: string) {
    return this.fetchObject(key);
  }

  private async fetchObject(key: string, range?: ByteRange | null, reader?: OrderedReader, signal?: AbortSignal): Promise<StoredObject | null> {
    if (!isSafeKey(key)) return null;
    const [{ GetObjectCommand, HeadObjectCommand }, client] = await Promise.all([
      import("@aws-sdk/client-s3"),
      this.s3(),
    ]);
    const options = signal ? { abortSignal: signal } : {};
    const run = (origin: Client, bucket: string) => origin.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      }), options,
    );
    try {
      const out = await (reader ? reader.read(run, signal) : run(client, this.bucket));
      const size = Number(out.ContentLength ?? 0);
      return {
        // With a Range request ContentLength is the RANGE's length; ContentRange
        // carries the total, which is what the caller has to echo.
        size: totalFromContentRange(out.ContentRange) ?? size,
        contentType: out.ContentType ?? null,
        etag: out.ETag?.replaceAll('"', "") ?? null,
        range: range ? { start: range.start, end: range.start + size - 1 } : null,
        body: out.Body as Readable,
      };
    } catch (err) {
      if (isNotFound(err)) return null;
      if (range && isInvalidRange(err)) {
        // S3 knows the size but the SDK does not hand it over; ask.
        const head = await client
          .send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }), options)
          .catch((headErr: unknown) => {
            if (isNotFound(headErr)) return null;
            throw headErr;
          });
        if (!head) return null;
        throw new RangeNotSatisfiable(Number(head.ContentLength ?? 0));
      }
      throw err;
    }
  }

  async move(from: string, to: string): Promise<void> {
    if (!isSafeKey(from) || !isSafeKey(to)) {
      throw new Error(`unsafe upload key: ${from} -> ${to}`);
    }
    /**
     * NOT A SERVER-SIDE COPY. Ceph RGW 19.2 answers `CopyObject` with 501
     * NotImplemented when the source object is SSE-S3 encrypted, and the
     * production uploads bucket encrypts every object by default — so every
     * video's move failed there (2026-11-21). The bytes go through this
     * process instead: read, stream up (lib-storage, ~20 MB of memory whatever
     * the size), then delete the source. Written before deleted, so a failure
     * part-way leaves the source where it was.
     */
    const source = await this.getDirect(from);
    if (!source) throw new Error(`upload to move is not there: ${from}`);
    await this.putStream(to, source.body, source.contentType);
    await this.delete(from);
  }

  async list(prefix: string): Promise<{ key: string; modifiedAt: Date }[]> {
    const [{ ListObjectsV2Command }, client] = await Promise.all([
      import("@aws-sdk/client-s3"),
      this.s3(),
    ]);
    const found: { key: string; modifiedAt: Date }[] = [];
    let token: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          Delimiter: "/",
          ...(token ? { ContinuationToken: token } : {}),
        }),
      );
      for (const object of page.Contents ?? []) {
        if (object.Key && object.LastModified) {
          found.push({ key: object.Key, modifiedAt: object.LastModified });
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return found;
  }

  exists(key: string, signal?: AbortSignal) {
    return this.checkObject(key, this.reader, signal);
  }

  existsDirect(key: string) {
    return this.checkObject(key);
  }

  private async checkObject(key: string, reader?: OrderedReader, signal?: AbortSignal): Promise<boolean> {
    if (!isSafeKey(key)) return false;
    const [{ HeadObjectCommand }, client] = await Promise.all([
      import("@aws-sdk/client-s3"),
      this.s3(),
    ]);
    const run = (origin: Client, bucket: string) => origin.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }), signal ? { abortSignal: signal } : {},
    );
    try {
      await (reader ? reader.read(run, signal) : run(client, this.bucket));
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    if (!isSafeKey(key)) return;
    const [{ DeleteObjectCommand }, client] = await Promise.all([
      import("@aws-sdk/client-s3"),
      this.s3(),
    ]);
    await client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /**
   * The CDN URL, path-style, INCLUDING the bucket segment — which is what
   * `FileStore::S3Store#cdn_url` produces for a path-style SeaweedFS setup and
   * what `plugin.rb` swaps in place of a presigned URL pointing at the
   * cluster-internal filer hostname.
   *
   * Returns null when no CDN base is configured, and the serving routes then
   * stream the object through this process instead. That is slower, but it is
   * correct with no configuration at all, which a redirect to an internal
   * hostname would not be.
   */
  publicUrl(key: string): string | null {
    if (!this.publicBase) return null;
    return this.options.forcePathStyle
      ? `${this.publicBase}/${this.bucket}/${key}`
      : `${this.publicBase}/${key}`;
  }

  /**
   * A SigV4 presigned GET, valid for `expiresInSeconds`.
   *
   * UNVERIFIED AGAINST SEAWEEDFS, AND THAT IS NOT A DETAIL. No S3-compatible
   * server is reachable from the host this was written on, so this path is
   * exercised against the SDK's own signer and against an S3-shaped fake, and
   * never against the store production actually runs. SeaweedFS's S3 gateway
   * implements presigned URLs, but whether THIS deployment's build and its
   * `forcePathStyle` + CDN rewriting accept one is a production question.
   *
   * If it turns out it does not, the fallback is one environment variable —
   * `MEDIA_PROTECTED_DELIVERY=stream` — and no code changes. Signing failures
   * are swallowed into `null` here for the same reason: a store that cannot
   * presign must degrade to streaming, not to a broken image.
   *
   * NOTE the URL is signed against `endpoint`, not against
   * `UPLOADS_PUBLIC_BASE_URL`: a signature is over the host it was signed for,
   * so a CDN rewrite would invalidate it. Protected bytes do not go through
   * the public CDN anyway — that is what makes them protected.
   */
  async presignGet(key: string, expiresInSeconds: number): Promise<string | null> {
    if (!isSafeKey(key)) return null;
    try {
      const [{ GetObjectCommand }, { getSignedUrl }, client] = await Promise.all([
        import("@aws-sdk/client-s3"),
        import("@aws-sdk/s3-request-presigner"),
        this.s3(),
      ]);
      return await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { expiresIn: expiresInSeconds },
      );
    } catch {
      return null;
    }
  }
}

function isNotFound(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  const status = (err as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata?.httpStatusCode;
  return name === "NoSuchKey" || name === "NotFound" || status === 404;
}

function isInvalidRange(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  const status = (err as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata?.httpStatusCode;
  return name === "InvalidRange" || status === 416;
}

/** `bytes 0-1023/4096` -> 4096. */
function totalFromContentRange(header: string | undefined): number | null {
  const total = header?.split("/")[1];
  const parsed = total ? Number(total) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** Clamp a requested range to the object, or say it cannot be satisfied. */
function clampRange(
  range: ByteRange | null | undefined,
  size: number,
): ByteRange | null | "unsatisfiable" {
  if (!range) return null;
  if (size === 0 || range.start >= size) return "unsatisfiable";
  return { start: range.start, end: Math.min(range.end, size - 1) };
}

/* --------------------------------------------------------------- selection */

let cached: UploadStore | null = null;

/** The configured driver. One instance per process. */
export function uploadStore(): UploadStore {
  if (cached) return cached;
  const cfg = config();
  const options = (provider: (typeof cfg.s3Fallbacks)[number]): S3StoreOptions => ({
    bucket: provider.UPLOADS_S3_BUCKET,
    endpoint: provider.UPLOADS_S3_ENDPOINT,
    region: provider.UPLOADS_S3_REGION,
    accessKeyId: provider.UPLOADS_S3_ACCESS_KEY_ID,
    secretAccessKey: provider.UPLOADS_S3_SECRET_ACCESS_KEY,
    forcePathStyle: provider.UPLOADS_S3_FORCE_PATH_STYLE,
    publicBase: cfg.uploadsPublicBase,
  });
  cached =
    cfg.UPLOADS_DRIVER === "s3"
      ? new S3Store(options(cfg), cfg.s3Fallbacks.map(options))
      : new LocalStore(cfg.UPLOADS_LOCAL_ROOT, cfg.uploadsPublicBase);
  return cached;
}

/** Test helper: forget the driver so the next call re-reads the config. */
export function resetUploadStore(): void {
  cached = null;
}
