import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { config } from "../../config.ts";
import { signWithKeyId, verifyWithKeyId } from "../../crypto/keys.ts";
import { ANONYMOUS, uploadsRepo, withData } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import type { UploadRow, UploadScope } from "../../data/uploads.ts";
import { TUS_MARKER } from "../../data/uploads.ts";
import { contentTypeForExtension } from "../../lib/mime.ts";
import { appUrl } from "../mail/templates.ts";
import type { VideoUploadTicket } from "../../schemas/uploads.ts";
import { serializeUpload } from "./serialize.ts";
import {
  keyForUrl,
  LocalStore,
  S3Store,
  stagingKey,
  uploadStore,
  urlForKey,
} from "./store.ts";
import { enqueueTranscode, settleReferrers } from "./transcode.ts";

/**
 * OUR OWN RESUMABLE VIDEO UPLOAD — TUS 1.0 (OSO-1450 stage 2)
 *
 * With `VIDEO_HOST=local` (and `VIDEO_LOCAL_TUS`, on by default),
 * `POST /uploads/video` answers what it answers for Bunny — the `processing`
 * row plus `{ endpoint, expires, headers }` — and the client streams the file
 * here instead of to Bunny. When the last byte lands, the row goes on the SAME
 * `theta.transcode` job a multipart upload goes on, at the staging key in its
 * `url`, and nothing downstream can tell the two apart.
 *
 * HAND-WRITTEN, NOT `@tus/server` + `@tus/s3-store`. Those are MIT and would
 * do it, but they bring their own storage layout (an `.info` object and a
 * `.part` object beside every upload), their own id in the URL, a locker that
 * is per process while we run two API replicas, and a third store for the
 * local driver stage runs. What the two clients actually use is four requests
 * (POST create, HEAD, PATCH, DELETE), so this is the protocol on top of the
 * store we already have, about the size of the adapter the library would need.
 *
 * THE PROTOCOL, as both clients drive it (`test/uploads-tus.test.ts` replays
 * each one's exact request sequence):
 *
 *   POST   /api/v1/uploads/tus          Upload-Length, the ticket's header
 *                                       → 201, Location: …/uploads/tus/<id>
 *   HEAD   /api/v1/uploads/tus/<id>     → 200, Upload-Offset, Upload-Length
 *   PATCH  /api/v1/uploads/tus/<id>     Upload-Offset, the bytes
 *                                       → 204, Upload-Offset
 *   DELETE /api/v1/uploads/tus/<id>     → 204 (tus-js-client's abort(true))
 *
 * The row already exists when the client POSTs (the ticket made it), so the
 * create only opens the store's half-written object, the first time. A create
 * on an upload already under way changes nothing: tus-js-client sends one
 * after any HEAD that is not 2xx (a 5xx while a pod restarts is enough), and
 * throwing the bytes away there would re-send the whole file. Its PATCH from
 * 0 then gets a 409, it asks HEAD, and it continues where the bytes are.
 *
 * THE CREDENTIAL. `X-Theta-Upload-Token: <id>.<length>.<exp>.<kid>.<mac>`,
 * HMAC'd with the `video-tus` purpose key (the same key ring and `kid` scheme
 * as the media URLs, `crypto/keys.ts`), bound to the upload id and the
 * declared size. It is the only credential: these routes read no session, so
 * the native client's plain `fetch` and expo-file-system's upload task, which
 * send no cookie and no bearer, are as authorized as the browser. Six hours,
 * for the same reason as Bunny's (`bunny.ts`): it has to outlive a 4 GB upload
 * on a slow phone and the resumes in between.
 *
 * WHERE THE BYTES WAIT. The row's `url` is its staging key from the start, so
 * the existing job finds them there. Until the last byte the object does not
 * exist at that key: the S3 driver holds an open multipart upload, the local
 * driver a `<key>.<handle>.tus` file. The row's `external_id` is `tus:<handle>` while
 * that is so (`data/uploads.ts#TUS_MARKER`), which keeps it out of the
 * thirty-minute stuck sweep and in `runTusSweepJob` instead.
 *
 * THE STAGING KEY IS RANDOM, NOT THE CLIENT'S sha1 — and so is the row's
 * `sha1` until the job rewrites it. The client's hash is only declared, never
 * checked against bytes we hold, and the job's passthrough arm (an audio-only
 * file) stores the bytes at `originalKey(row.sha1, …)`. A declared hash there
 * would let a member write their bytes over somebody else's content-addressed
 * original. The declared hash still keys the idempotency fingerprint, which is
 * all it is for on a Bunny row too.
 */

/** Where the endpoint lives; the routes and the ticket share it. */
export const TUS_PATH = "/api/v1/uploads/tus";

/** The ticket header both clients pass through unread. */
export const TUS_TOKEN_HEADER = "X-Theta-Upload-Token";

/** Six hours, as Bunny's — see the header. */
export const TUS_TTL_SECONDS = 6 * 60 * 60;

/**
 * The S3 part size, and so the granularity a resume restarts from.
 *
 * Every part is exactly this size except the last, and part N always holds
 * bytes [(N-1)·P, N·P). That fixed grid is what makes two PATCHes for the same
 * upload harmless without a lock across the API replicas: they can only ever
 * write the same bytes to the same part number. A PATCH that ends mid-part
 * (the connection dropped, the proxy cut it) keeps its whole parts and drops
 * the rest; the client asks HEAD where to continue and re-sends at most this
 * much. Above RGW's 5 MiB minimum; 10,000 parts of it is 80 GB, far over the
 * 4 GB cap. One part is the most a PATCH holds in memory.
 */
export const TUS_PART_BYTES = 8 * 1024 * 1024;

/* ------------------------------------------------------------ the credential */

function tokenMessage(uploadId: number, length: number, expires: number): string {
  return `tus:${uploadId}:${length}:${expires}`;
}

export function tusCredentials(
  uploadId: number,
  length: number,
): VideoUploadTicket["tus"] {
  const expires = Math.floor(Date.now() / 1000) + TUS_TTL_SECONDS;
  const sig = signWithKeyId("video-tus", tokenMessage(uploadId, length, expires));
  return {
    // Absolute, because the native client resolves the Location against it
    // and fetches it with no base of its own.
    endpoint: appUrl(TUS_PATH),
    expires,
    headers: { [TUS_TOKEN_HEADER]: `${uploadId}.${length}.${expires}.${sig}` },
  };
}

/** The upload a token authorizes, or null for a forged or expired one. */
export function readTusToken(
  raw: string | undefined,
): { uploadId: number; length: number } | null {
  if (!raw) return null;
  const [id, len, exp, ...rest] = raw.split(".");
  const uploadId = Number(id);
  const length = Number(len);
  const expires = Number(exp);
  if (![uploadId, length, expires].every((n) => Number.isSafeInteger(n) && n > 0)) {
    return null;
  }
  if (expires <= Math.floor(Date.now() / 1000)) return null;
  const ok = verifyWithKeyId(
    "video-tus",
    tokenMessage(uploadId, length, expires),
    rest.join("."),
  );
  return ok ? { uploadId, length } : null;
}

/* ------------------------------------------------------------- the ticket */

/**
 * `POST /uploads/video`'s local arm: the row, `processing`, at a staging key
 * of its own, plus the credential. Runs inside the route's `once()`.
 */
export async function createLocalVideoUpload(
  ctx: DataContext,
  input: {
    userId: number;
    filename: string;
    extension: string;
    filesize: number;
    scopeType: UploadScope;
    scopeId: number | null;
  },
): Promise<VideoUploadTicket> {
  const token = randomBytes(20).toString("hex");
  const row = await uploadsRepo.createUpload(ctx, {
    userId: input.userId,
    sha1: token,
    originalFilename: input.filename,
    url: urlForKey(stagingKey(token, input.extension)),
    extension: input.extension,
    contentType: contentTypeForExtension(input.extension),
    filesize: input.filesize,
    width: null,
    height: null,
    scopeType: input.scopeType,
    scopeId: input.scopeId,
    status: "processing",
    host: "local",
    // No store handle yet: the client's TUS create opens one.
    externalId: TUS_MARKER,
  });
  return {
    upload: serializeUpload(row, { isPublic: false, isReferenced: false, isOwner: true }),
    tus: tusCredentials(row.id, input.filesize),
  };
}

/* --------------------------------------------------------------- the store */

/** Raised when a PATCH carries more than the declared length. */
export class TusTooLong extends Error {}

/**
 * The half-written object, per driver. `handle` is what the row's marker
 * carries: the S3 UploadId, or the local driver's random file name part. Empty means the
 * client never sent its create.
 */
interface TusSink {
  begin(key: string, contentType: string | null): Promise<string>;
  offset(key: string, handle: string): Promise<number>;
  write(
    key: string,
    handle: string,
    from: number,
    body: AsyncIterable<Buffer>,
    length: number,
  ): Promise<number>;
  finish(key: string, handle: string): Promise<void>;
  abort(key: string, handle: string): Promise<void>;
}

/**
 * THE LOCAL DRIVER — stage and dev boxes. A `<key>.<handle>.tus` file next to
 * where the object will be, its own per create (`wx`), so a create that lost
 * the race to `setTusState` deletes only its own. Written at absolute
 * positions (no `O_APPEND`), so a stray second PATCH writes the same bytes to
 * the same place rather than appending them twice, and never created by a
 * write: one that finds it gone (renamed into place) fails, and the client's
 * HEAD then reports the upload done. Its size is the offset; the rename is
 * the completion.
 */
function localSink(store: LocalStore): TusSink {
  const partial = (key: string, handle: string) => `${store.pathFor(key)}.${handle}.tus`;
  return {
    async begin(key) {
      const handle = randomBytes(8).toString("hex");
      await mkdir(dirname(partial(key, handle)), { recursive: true });
      await writeFile(partial(key, handle), "", { flag: "wx" });
      return handle;
    },
    async offset(key, handle) {
      // `begin` made the file, so a missing one was renamed into place: see
      // `tusOffset`, which then finds the object at its key.
      return (await stat(partial(key, handle))).size;
    },
    async write(key, handle, from, body, length) {
      const file = await open(partial(key, handle), constants.O_WRONLY);
      let at = from;
      try {
        for await (const chunk of body) {
          if (at + chunk.length > length) throw new TusTooLong();
          await file.write(chunk, 0, chunk.length, at);
          at += chunk.length;
        }
      } finally {
        await file.close();
      }
      return at;
    },
    async finish(key, handle) {
      await rename(partial(key, handle), store.pathFor(key));
    },
    async abort(key, handle) {
      await rm(partial(key, handle), { force: true });
    },
  };
}

/**
 * THE S3 DRIVER — production's Ceph RGW. One multipart upload per attempt, on
 * the fixed part grid described at `TUS_PART_BYTES`; the offset is the run of
 * parts S3 already holds, so it survives a pod restart and is the same answer
 * from either replica. CompleteMultipartUpload puts the object at the staging
 * key, private, like `putStream`.
 */
function s3Sink(store: S3Store): TusSink {
  const s3 = async () => [await import("@aws-sdk/client-s3"), await store.s3()] as const;

  async function parts(key: string, handle: string) {
    const [{ ListPartsCommand }, client] = await s3();
    const all: { PartNumber: number; Size: number; ETag: string }[] = [];
    let marker: string | undefined;
    for (;;) {
      const page = await client.send(
        new ListPartsCommand({
          Bucket: store.bucket,
          Key: key,
          UploadId: handle,
          ...(marker ? { PartNumberMarker: marker } : {}),
        }),
      );
      for (const p of page.Parts ?? []) {
        all.push({ PartNumber: p.PartNumber ?? 0, Size: p.Size ?? 0, ETag: p.ETag ?? "" });
      }
      if (!page.IsTruncated || !page.NextPartNumberMarker) break;
      marker = page.NextPartNumberMarker;
    }
    all.sort((a, b) => a.PartNumber - b.PartNumber);
    // Only the unbroken run from part 1 counts; a short part ends it (it can
    // only be the last one).
    const run: typeof all = [];
    for (const p of all) {
      if (p.PartNumber !== run.length + 1) break;
      run.push(p);
      if (p.Size < TUS_PART_BYTES) break;
    }
    return run;
  }

  return {
    async begin(key, contentType) {
      const [{ CreateMultipartUploadCommand }, client] = await s3();
      const out = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: store.bucket,
          Key: key,
          ...(contentType ? { ContentType: contentType } : {}),
          CacheControl: "private, no-store",
        }),
      );
      if (!out.UploadId) throw new Error("CreateMultipartUpload returned no UploadId");
      return out.UploadId;
    },
    async offset(key, handle) {
      return (await parts(key, handle)).reduce((sum, p) => sum + p.Size, 0);
    },
    async write(key, handle, from, body, length) {
      const [{ UploadPartCommand }, client] = await s3();
      const put = async (bytes: Buffer, at: number) => {
        await client.send(
          new UploadPartCommand({
            Bucket: store.bucket,
            Key: key,
            UploadId: handle,
            PartNumber: at / TUS_PART_BYTES + 1,
            Body: bytes,
            ContentLength: bytes.byteLength,
          }),
        );
      };
      let at = from;
      let pending: Buffer[] = [];
      let pendingBytes = 0;
      for await (const chunk of body) {
        if (at + pendingBytes + chunk.length > length) throw new TusTooLong();
        pending.push(chunk);
        pendingBytes += chunk.length;
        // Awaiting the part before reading on is the backpressure: the socket
        // waits, and memory stays at one part.
        while (pendingBytes >= TUS_PART_BYTES) {
          const joined = Buffer.concat(pending);
          await put(joined.subarray(0, TUS_PART_BYTES), at);
          at += TUS_PART_BYTES;
          const rest = joined.subarray(TUS_PART_BYTES);
          pending = rest.byteLength > 0 ? [rest] : [];
          pendingBytes = rest.byteLength;
        }
      }
      // The short last part goes up only when it IS the last part. Anywhere
      // else it is dropped and re-sent, keeping the grid whole.
      if (pendingBytes > 0 && at + pendingBytes === length) {
        await put(Buffer.concat(pending), at);
        at += pendingBytes;
      }
      return at;
    },
    async finish(key, handle) {
      const [{ CompleteMultipartUploadCommand }, client] = await s3();
      const run = await parts(key, handle);
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: store.bucket,
          Key: key,
          UploadId: handle,
          MultipartUpload: {
            Parts: run.map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag })),
          },
        }),
      );
    },
    async abort(key, handle) {
      const [{ AbortMultipartUploadCommand }, client] = await s3();
      try {
        await client.send(
          new AbortMultipartUploadCommand({ Bucket: store.bucket, Key: key, UploadId: handle }),
        );
      } catch (err) {
        // Already gone is the outcome asked for.
        if ((err as { name?: string }).name !== "NoSuchUpload") throw err;
      }
    },
  };
}

export function tusSink(): TusSink {
  const store = uploadStore();
  if (store instanceof S3Store) return s3Sink(store);
  if (store instanceof LocalStore) return localSink(store);
  throw new Error("no TUS sink for this upload store");
}

/* ------------------------------------------------------------- the upload */

/**
 * What a row says about its TUS transfer: `null` once the bytes are all in
 * (or the row was never ours), else the store handle — empty before the
 * client's create.
 */
export function tusHandle(row: UploadRow): string | null {
  return row.externalId?.startsWith(TUS_MARKER)
    ? row.externalId.slice(TUS_MARKER.length)
    : null;
}

/** The staging key the row's `url` names. Always set on a row we minted. */
export function tusKey(row: UploadRow): string {
  const key = keyForUrl(row.url);
  if (!key) throw new Error(`upload ${row.id} has no staging key`);
  return key;
}

/**
 * Every byte is in: put the object at its key, clear the marker, and queue the
 * job — exactly the enqueue `POST /uploads` makes, after the commit and
 * nowhere earlier (see the note there). Only the call that cleared the marker
 * enqueues.
 */
export async function completeTusUpload(row: UploadRow, handle: string): Promise<void> {
  try {
    await tusSink().finish(tusKey(row), handle);
  } catch (err) {
    // Another request completed it first (two final PATCHes, or a HEAD and a
    // PATCH): the multipart upload or the partial file is gone and the object
    // is in place. That is done, not a failure.
    if (!(await completedOnWriter(row))) throw err;
  }
  await markBytesIn(row);
}

function completedOnWriter(row: UploadRow) {
  const store = uploadStore();
  return store instanceof S3Store ? store.existsDirect(tusKey(row)) : store.exists(tusKey(row));
}

/** Clear the marker and queue the job; only the call that cleared it enqueues. */
async function markBytesIn(row: UploadRow): Promise<void> {
  const won = await withData(ANONYMOUS, (ctx) => uploadsRepo.finishTusBytes(ctx, row.id));
  if (won) await enqueueTranscode(row.id);
}

/**
 * How many bytes the store holds for a row still marked as receiving.
 *
 * A store that no longer has the half-written object but HAS the object at
 * its key was completed by a request that died before it cleared the marker
 * (the database blipped, the pod was killed). Without this the row would
 * answer 500 to every HEAD and PATCH until the six-hour sweep failed it; with
 * it, the next request finishes the job that one started.
 */
export async function tusOffset(row: UploadRow, handle: string, length: number): Promise<number> {
  try {
    return await tusSink().offset(tusKey(row), handle);
  } catch (err) {
    if (!(await completedOnWriter(row))) throw err;
    await markBytesIn(row);
    return length;
  }
}

/**
 * The member gave up (tus-js-client's `abort(true)`), or nobody came back:
 * the half-written object goes, and the row is `failed` through the one
 * failure path every other upload takes.
 */
export async function abandonTusUpload(row: UploadRow, handle: string): Promise<boolean> {
  if (handle) await tusSink().abort(tusKey(row), handle);
  const won = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.finishProcessing(ctx, row.id, "failed"),
  );
  if (won) await settleReferrers(row.id);
  return won;
}

/* --------------------------------------------------------------- the sweep */

/**
 * Multipart uploads nobody has finished in this long are aborted, whoever
 * started them. Nothing in this service holds one open for a day: a TUS
 * credential dies after six hours, and `putStream` finishes or aborts its own.
 */
const STALE_MULTIPART_HOURS = 24;

/**
 * `theta.reap-stuck-uploads`' TUS arm, beside the local and Bunny sweeps.
 *
 *  1. A row still waiting for bytes once its credential has expired cannot be
 *     finished by anyone, so it is failed and its half-written object
 *     deleted. The extension of the abandoned-upload rule the Bunny sweep has.
 *  2. With `VIDEO_HOST=local` on S3, every incomplete multipart upload under
 *     `default/` older than a day is aborted: an upload whose row was reaped
 *     or deleted, a pod killed mid-`putStream`, anything else. RGW keeps their
 *     parts (and bills the disk) until somebody does; a bucket lifecycle rule
 *     with `AbortIncompleteMultipartUpload` would do the same, and this needs
 *     no access to the bucket's configuration. Not under Bunny, so the deploy
 *     of this code changes nothing on prod, and never allowed to throw: it
 *     shares `theta.reap-stuck-uploads` with the repair arm that publishes
 *     posts, and an RGW that refuses the listing must not stop that.
 */
export async function runTusSweepJob(): Promise<{ abandoned: number; aborted: number }> {
  const rows = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.abandonedTusRows(ctx, TUS_TTL_SECONDS),
  );
  let abandoned = 0;
  for (const row of rows) {
    try {
      if (await abandonTusUpload(row, tusHandle(row) ?? "")) abandoned += 1;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[theta-tus] could not abandon upload ${row.id}:`, err);
    }
  }

  let aborted = 0;
  const store = uploadStore();
  if (store instanceof S3Store && config().VIDEO_HOST === "local") {
    try {
      aborted = await abortStaleMultipartUploads(store);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[theta-tus] could not sweep stale multipart uploads:", err);
    }
  }

  if (abandoned > 0 || aborted > 0) {
    // eslint-disable-next-line no-console
    console.warn(`[theta-tus] sweep: ${abandoned} abandoned upload(s), ${aborted} stale multipart upload(s) aborted`);
  }
  return { abandoned, aborted };
}

async function abortStaleMultipartUploads(store: S3Store): Promise<number> {
  const { ListMultipartUploadsCommand, AbortMultipartUploadCommand } = await import(
    "@aws-sdk/client-s3"
  );
  const client = await store.s3();
  const cutoff = Date.now() - STALE_MULTIPART_HOURS * 60 * 60 * 1000;
  let aborted = 0;
  let keyMarker: string | undefined;
  let idMarker: string | undefined;
  for (;;) {
    const page = await client.send(
      new ListMultipartUploadsCommand({
        Bucket: store.bucket,
        Prefix: "default/",
        ...(keyMarker ? { KeyMarker: keyMarker } : {}),
        ...(idMarker ? { UploadIdMarker: idMarker } : {}),
      }),
    );
    for (const u of page.Uploads ?? []) {
      if (!u.Key || !u.UploadId || !u.Initiated || u.Initiated.getTime() >= cutoff) continue;
      await client.send(
        new AbortMultipartUploadCommand({ Bucket: store.bucket, Key: u.Key, UploadId: u.UploadId }),
      );
      aborted += 1;
    }
    // A truncated page with no marker to continue from would list it again forever.
    if (!page.IsTruncated || !page.NextKeyMarker) break;
    keyMarker = page.NextKeyMarker;
    idMarker = page.NextUploadIdMarker;
  }
  return aborted;
}
