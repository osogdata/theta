import { createHash, randomUUID } from "node:crypto";
import { Transform, Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { MultipartFields, MultipartFile } from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../../config.ts";
import { mediaRepo, uploadsRepo } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import {
  AUTHENTICATED,
  defineRoute,
  VIEWER_SCOPED,
} from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import {
  beginOnce,
  finishOnce,
  forgetOnce,
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import {
  bunnyApi,
  tusCredentials,
} from "../../modules/uploads/bunny.ts";
import { sanitiseFilename } from "../../modules/uploads/hygiene.ts";
import { createLocalVideoUpload } from "../../modules/uploads/tus.ts";
import {
  mediaUrlV1,
  RENDITIONS,
  type Rendition,
} from "../../modules/media/sign-url.ts";
import {
  extensionOf,
  RASTER_EXTENSIONS,
  VIDEO_EXTENSIONS,
  contentTypeForExtension,
} from "../../lib/mime.ts";
import { prepareUpload, UploadRejected } from "../../modules/uploads/hygiene.ts";
import {
  initialStatus,
  needsProcessing,
} from "../../modules/uploads/processing.ts";
import { enqueueTranscode } from "../../modules/uploads/transcode.ts";
import { serializeUpload } from "../../modules/uploads/serialize.ts";
import {
  canWriteToScope,
  storedScope,
  UploadScopeSchema,
  type UploadScopeInput,
} from "../../modules/uploads/scope.ts";
import {
  originalKey,
  quarantineKey,
  stagingKey,
  uploadStore,
  urlForKey,
} from "../../modules/uploads/store.ts";
import {
  type Upload,
  UploadSchema,
  VideoUploadTicketSchema,
  type VideoUploadTicket,
} from "../../schemas/uploads.ts";
import { t } from "../../lib/i18n.ts";
import uploadMessages from "../../messages/uploads.ts";

/**
 * UPLOADS — spec §2.9 #80 / #81, §1.11, D16
 *
 *   POST /uploads              multipart, with a DECLARED, AUTHORIZED scope
 *   GET  /uploads/{id}         the metadata resource
 *   GET  /uploads/{id}/content the stable, session-checked 302
 *
 * Why the scope exists (§1.11). `src/data/media.ts` derives an upload's
 * visibility from whatever REFERENCES it, which is the right rule and has one
 * hole: between this POST and the write that consumes the id, NOTHING
 * references it, and the only available classification is "the uploader, or
 * staff". The scope closes that window from the other end — the caller says
 * what the file is for, this route AUTHORIZES the claim, and `POST /posts` then
 * refuses an id minted for a different group.
 *
 * The multipart parser is registered here, in this scope. `@fastify/multipart`
 * is registered inside `routes/uploads.ts` today, which is a SIBLING
 * encapsulated scope — so `request.file()` does not exist under `/api/v1` at
 * all. Registering it here rather than in `routes/v1/index.ts` keeps it off
 * every other v1 route: a body parser that only one operation needs should not
 * be reachable from forty that do not, and two registrations in nested scopes
 * would collide on the decorator.
 *
 * Status codes change, and that is §1.5 (see `UploadRejectionReason`):
 *   oversized             422 -> 413 payloadTooLarge
 *   disallowed extension  422 -> 415 unsupportedMediaType
 *   corrupt / empty       422 validationFailed, unchanged
 *
 * THE LEGACY SERVING PATHS, AND WHAT HAPPENS TO EACH AT STEP 4
 *
 * `src/routes/uploads.ts` keeps a set of compatibility routes and argues for
 * each that it is kept BECAUSE it is "sitting in browser caches and in
 * already-sent email". That argument is still true on the day Step 4 runs, and
 * until now none of them appeared in ANY document: not in §2.14, not in §4's
 * "Deleted ~13" bucket, not in ROUTE-INVENTORY's removed list. The Step 4
 * completeness audit found FOUR of them unaccounted; there are five. They are accounted for here,
 * because this is the file that replaces them and a decision recorded only in
 * a plan is a decision nobody enforces.
 *
 * 1. `GET /uploads/short-url/:token` — DELETED. No v1 twin, none needed.
 *
 * It resolves `upload://<base62>.<ext>`, and the only live constructor is
 * `next-app/lib/postRaw.ts#imagePreviewUrl`, which the composer calls to
 * preview a file it has just uploaded but not yet attached.
 *
 * THE V1 CONTRACT ALREADY ANSWERS THAT, and answers it better: `POST /uploads`
 * returns the `Upload` with `url` AND `renditions.thumb` on it, so the
 * composer holds a renderable address the moment the file lands and never
 * round-trips a token through markdown at all. That is not a workaround — it
 * is §1.12/C1, which deletes `postRaw.ts` and the `upload://` scheme with it,
 * and it is why `UploadSchema` deliberately omits `short_url` / `short_path`.
 * Building a v1 resolver would re-admit a scheme the contract removed on
 * purpose, to serve a caller that is scheduled for deletion.
 *
 * NOTHING ELSE HOLDS A TOKEN. `POST /uploads` never emits one; the ETL removed
 * every `upload://` from `posts.body_raw` and `src/etl/verify.ts` asserted it
 * ("posts: no body still contains an upload:// token"). Pinned below in
 * test/api-v1-uploads.test.ts — "the composer preview, on v1 alone".
 *
 * 2. `GET /uploads/*` — must survive step 4. Not a cache.
 *
 * The ONLY one of the four that is not merely a cached address, so the audit's
 * "browser caches and already-sent email" framing gets it wrong.
 * `/uploads/default/original/1X/<sha1>.<ext>` is the form stored in
 * `uploads.url` AND written inside migrated post bodies: the ETL's body
 * transform (`src/etl/transform/body.ts`) strips `upload://` tokens and the
 * anonymity marker and NOTHING ELSE, so a migrated body that linked an image
 * by plain path still carries that path — and `PostCard.bodyHtml` re-renders
 * it verbatim to every reader. `splitAttachments` accepting "a plain
 * `/uploads/...` path (older posts being edited)" is the same fact seen from
 * the write side.
 *
 * Deleting the route therefore does not expire a cache; it permanently breaks
 * images inside historical posts, for everyone, with no way back short of
 * rewriting bodies. **DECISION: it stays**, registered and session-checked, as
 * a named compatibility surface rather than as a leftover. It is not under
 * `/theta/*`, so §2.14 does not reach it and Step 4 must not take it by
 * association when `src/routes/uploads.ts` is deleted around it.
 *
 * IT IS RETIRED ONLY AFTER SOMEBODY MEASURES IT: an ETL/verify derivation
 * counting `posts.body_raw LIKE '%/uploads/%'` in the production corpus, and,
 * if that count is non-zero, a body-rewrite migration to `/api/v1/media/<id>`.
 * Handed off; nobody has run that count.
 *
 * 3, 4. `GET /user_avatar/…` (both shapes) — DELETED at Step 4.
 *
 * `GET /user_avatar/:size/:file` and Discourse's four-segment
 * `GET /user_avatar/:site/:username/:size/:file`.
 *
 * NOTHING IN THIS BACKEND HAS EVER MINTED ONE. The v1 avatar is a concrete
 * `{small, medium, large}` object built by `http/serialize.ts#avatarObject`,
 * whose both arms already point inside `/api/v1`; the `/theta/*` serializers
 * emit `avatar_template` as `/theta/media/<id>/s{size}`; `src/modules/mail`
 * sends no `<img>` at all. The only URLs of this shape in existence were
 * produced by the PRE-PORT Discourse instance.
 *
 * WHO IS AFFECTED, precisely: (a) somebody re-opening a Discourse-era
 * notification email sees a broken avatar image where today they see a
 * rendered one; (b) a browser holding a stale cache entry gets a 404 on
 * revalidation instead of a 304. No product surface, no data, no v1 caller.
 *
 * AND THE FOUR-SEGMENT SHAPE COULD NOT HAVE SURVIVED ANYWAY: it addresses a
 * person by USERNAME, and rulings O-21/O-21a/O-22 dropped that column
 * (drizzle/0023). Keeping it would have been a new dependency on a column
 * that no longer exists.
 *
 * 5. `GET /letter_avatar_proxy/*` (two registrations) — DELETED too.
 *
 * The fifth the audit missed: `/letter_avatar_proxy/v4/letter/:letter/:rest`
 * and its colour-segment twin, on exactly the same footing as
 * `/user_avatar/*`: the only live
 * constructor was the LEGACY `http/serialize.ts#avatarTemplate`, which died
 * with `/theta/*`, while `avatarObject`'s no-picture arm emits
 * `/api/v1/media/letter-avatars/{letter}/{size}.png` — inside `/api/v1`,
 * served by `routes/v1/media.ts`, and unaffected. Same affected population:
 * pre-port mail and stale caches. It has nothing to authorize either way.
 */

const UploadIdParams = z.object({ id: z.coerce.number().int().positive() });

/**
 * The body of `POST /uploads/video` (OSO-645 V4). No bytes: the client has the
 * file and is asking where to stream it.
 *
 * `sha1` is CLIENT-COMPUTED and trusted only as far as it needs to be. On a
 * `bunny` row it is the idempotency fingerprint and nothing else — the bytes
 * are addressed by `externalId`, never by this hash, so a client that lies
 * about it can only collide its own uploads. The Phase 0 spike measured
 * hashing a 2 GB file at ~13 s on a phone, so requiring it costs the member
 * nothing they notice.
 */
const VideoUploadBody = z.object({
  filename: z.string().min(1).max(512),
  sha1: z.string().regex(/^[0-9a-f]{40}$/, { error: () => t(uploadMessages).sha1Format }),
  filesize: z.number().int().positive(),
  scope: UploadScopeSchema,
});

const ContentQuery = z.strictObject({
  /**
   * A SPEC EXTENSION, and a necessary one. §2.9 #81 describes this operation
   * as "the stable link" and says nothing about renditions — but the
   * signature covers `(id, rendition, expiry)`, so a content link that could
   * only ever reach `full` cannot serve a thumbnail, which is exactly what a
   * notification email wants. Defaulting to `full` leaves every caller that
   * does not care with §2.9's shape unchanged.
   */
  rendition: z.enum(RENDITIONS).optional(),
});

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  const cfg = config();

  /**
   * `fileSize` is the HARD stop, enforced while the body is still being read,
   * so an oversized upload costs us the limit and not the file. It is the
   * LARGEST of the limits this route can actually honour, because the per-type
   * limit depends on the extension, which is not known until the part header
   * arrives — `prepareUpload` then applies the exact one.
   *
   * THE VIDEO LIMIT IS NOT ONE OF THEM IN BUNNY MODE. This route refuses video
   * bytes there (the `unsupportedMediaType` below), so its cap is not a size
   * this handler will ever accept — and `VIDEO_HOST=bunny` comes with
   * `UPLOADS_MAX_VIDEO_SIZE_KB` at ~4 GB, because Bunny takes the bytes over
   * TUS and never through here. Including it would set the stop to 4 GB for
   * files nothing may send: `part.toBuffer()` holds the whole upload in memory
   * and the API pod has 1 GiB, so the number that guards that has to be one of
   * the classes the route stores.
   */
  const maxBytes =
    Math.max(
      cfg.UPLOADS_MAX_IMAGE_SIZE_KB,
      cfg.UPLOADS_MAX_ATTACHMENT_SIZE_KB,
      cfg.VIDEO_HOST === "bunny" ? 0 : cfg.UPLOADS_MAX_VIDEO_SIZE_KB,
    ) * 1024;

  /** The largest file the BUFFERED path may hold: every class but video. */
  const bufferedMaxBytes =
    Math.max(cfg.UPLOADS_MAX_IMAGE_SIZE_KB, cfg.UPLOADS_MAX_ATTACHMENT_SIZE_KB) * 1024;

  await app.register(import("@fastify/multipart"), {
    limits: { fileSize: maxBytes, files: 1, fields: 10 },
  });

  /*
   * NO PER-MEMBER LIMIT ON STREAMING VIDEOS (owner's call, 2026-11-06). The
   * spec had one, with a 429 for a second video. Dropped: a streamed upload
   * costs ~20 MB of API memory and no disk, and the installed apps upload
   * the files a member picks in parallel, so two videos in one post would
   * have cost a refusal and a re-send. The size cap (enforced while
   * streaming) and the general upload rate limiter remain.
   */

  /**
   * A video this route STREAMS instead of buffering (OSO-1450): local mode, an
   * allowlisted video extension. Anything else takes the buffered path exactly
   * as before, including a video in Bunny mode (refused there) and a video
   * extension the allowlist refuses (`prepareUpload` says so, as before).
   */
  const streamableVideo = (rawName: string | undefined) => {
    if (cfg.VIDEO_HOST === "bunny") return null;
    const filename = sanitiseFilename(rawName ?? "fil");
    const extension = extensionOf(filename);
    if (
      !extension ||
      !VIDEO_EXTENSIONS.has(extension) ||
      !cfg.uploadsAuthorizedExtensions.has(extension)
    ) {
      return null;
    }
    return { filename, extension, contentType: contentTypeForExtension(extension) };
  };

  /* the write */

  defineRoute(app, {
    method: "POST",
    url: "/uploads",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Upload én fil med en erklæret hensigt.",
    description:
      "`multipart/form-data` with a `file` part and a `scope` field holding " +
      "JSON — `{\"type\":\"group\",\"id\":1487}`, `{\"type\":\"avatar\"}`, " +
      "`{\"type\":\"conversation\",\"id\":31}`, " +
      "`{\"type\":\"document\",\"groupId\":1487}` and the three later kinds. " +
      "The scope is AUTHORIZED here (§1.11), so the file has an ACL before " +
      "anything references it. Requires an `Idempotency-Key` (D13). " +
      "A cover may also send `squareAt`, a whole number 0-100: where its " +
      "square thumbnail sits along the longer side (0 left or top, 100 right " +
      "or bottom; absent is the centre). Fixed with the bytes (OSO-1429).",
    /**
     * NO BODY SCHEMA, deliberately. The payload is a multipart stream this
     * handler consumes itself; a Zod body schema would be validated against
     * `undefined` and would publish a `requestBody` the wire does not match.
     * The `description` above is what the document carries instead, and
     * `packages/api-client` needs a hand-written `uploadFile()` wrapper for
     * the same reason — `openapi-fetch` will not build a FormData body from a
     * generated schema.
     */
    response: { data: UploadSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      /**
       * Drain the whole body before reading a single field. This used to be
       * `request.file()` followed by `parseScopeField(part.fields)` and only
       * THEN `part.toBuffer()`. It passed every test in the suite and failed
       * for every real photo.
       *
       * `part.fields` is @fastify/multipart's shared body object, populated as
       * parts ARRIVE. @fastify/busboy applies genuine backpressure — `onData`
       * does `if (!file.push(data)) self._pause = true` and the parser then
       * withholds the write callback — so parsing STOPS mid-file until the
       * file stream is consumed. A browser's `FormData` puts the file part
       * first and `scope` after it, and the kernel hands us ~64 KB per read,
       * so for anything bigger than one read the `scope` field had not been
       * parsed yet: the server answered `422` naming a field the client had
       * demonstrably sent. Every upload over ~64 KB failed, and the 413 path
       * was swallowed by the same 422.
       *
       * `app.inject` delivers a body in ONE write and busboy parses a whole
       * chunk synchronously, which is why 35 tests were structurally unable to
       * see it. `test/api-v1-uploads.test.ts`'s "over a real socket" block
       * posts a 1.2 MB PNG in chunks through `app.listen()` and is the only
       * shape of test that can.
       *
       * The fix is not "read the field later" but "read NOTHING until the body
       * is exhausted": iterating `request.parts()` to completion means busboy
       * has emitted every part, so FIELD ORDER STOPS MATTERING — a client that
       * sends `scope` first, last, or between two files is treated the same.
       */
      /**
       * THE SIZE ANSWER IS THE WRONG ONE FOR A VIDEO IN BUNNY MODE (found by
       * review of archive PR 399). The stop above leaves the video class out there, so
       * a 200 MB clip posted here trips it and would be told the limit is 100
       * MB — while `/meta` advertises 4 GB and the bytes belong on
       * `POST /uploads/video`. A caller that shrinks the file to obey would
       * still be refused. Same refusal as the one further down, by extension,
       * because the size was decided before anything parsed the filename.
       */
      const refuseVideoHere = (name: string | undefined) => {
        if (cfg.VIDEO_HOST !== "bunny") return;
        const ext = (name ?? "").split(".").pop()?.toLowerCase() ?? "";
        if (!VIDEO_EXTENSIONS.has(ext)) return;
        throw new Problem("unsupportedMediaType", {
          message: t(uploadMessages).videoGoesElsewhere,
        });
      };

      let filePart: MultipartFile | undefined;
      let fields: MultipartFields = {};
      let bytes: Buffer = Buffer.alloc(0);
      let truncated = false;
      /** A video streamed to `quarantine` (OSO-1450) instead of into `bytes`. */
      let streamed:
        | (NonNullable<ReturnType<typeof streamableVideo>> & StreamedBytes & { token: string })
        | null = null;
      /** A buffered part over `bufferedMaxBytes`: drained, then 413. */
      let overBufferedCap = false;
      /** The quarantine object while it is this request's to delete. */
      let quarantine: string | null = null;

      try {
        try {
          for await (const part of request.parts()) {
            // `fields` is the same shared object on every part; re-reading it
            // from the LAST one is what guarantees it is complete.
            fields = part.fields;
            if (part.type !== "file") continue;
            if (filePart) {
              // `limits.files` is 1, so busboy refuses a second file before we
              // get here — but if that ever changes, an undrained stream stalls
              // the parse forever. Drain and ignore, without holding it.
              await pipeline(part.file, discard());
              continue;
            }
            filePart = part;

            /**
             * A VIDEO IS STREAMED, NEVER BUFFERED (OSO-1450). At the 4 GB cap
             * `toBuffer()` is an OOM, so the part goes straight to a quarantine
             * key with its sha1 and size counted on the way. The scope has not
             * been authorized yet, and cannot be: installed mobile builds send
             * the file part BEFORE the `scope` field
             * (`mobile/src/auth/http.ts`), so the field arrives after the last
             * byte. Quarantine is a prefix no route serves; what happens to the
             * object is decided below, once every field is in.
             */
            const video = streamableVideo(part.filename);
            if (video) {
              const token = randomUUID();
              quarantine = quarantineKey(token, video.extension);
              streamed = {
                ...video,
                token,
                ...(await streamToStore(
                  part.file,
                  quarantine,
                  video.contentType,
                  cfg.UPLOADS_MAX_VIDEO_SIZE_KB * 1024,
                )),
              };
              truncated = part.file.truncated;
              continue;
            }

            /**
             * EVERYTHING ELSE IS BUFFERED, BUT ONLY UP TO ITS OWN CLASS'S CAP
             * (OSO-1450 review). In local mode busboy's stop (`maxBytes`) is
             * the VIDEO cap, 4 GB in prod, so a 3 GB `.pdf` or a video the
             * allowlist refuses would be read into memory whole before
             * `prepareUpload` refused it. Past the largest buffered class the
             * bytes are counted and dropped, and the answer is the 413 below.
             */
            const kept = await readCapped(part.file, bufferedMaxBytes);
            if (kept) bytes = kept;
            else overBufferedCap = true;
            truncated = part.file.truncated;
          }
        } catch (err) {
          // The store failed under a streamed video: our fault, a 500, not
          // the client's malformed body.
          if (err instanceof StoreFailure) throw err.cause;
          /**
           * @fastify/multipart throws for a body that is not multipart at all
           * AND for one that blew the size limit. They are different answers,
           * and the second is now a 413 rather than the legacy 422.
           */
          if ((err as { code?: string } | null)?.code === "FST_REQ_FILE_TOO_LARGE") {
            refuseVideoHere(filePart?.filename);
            throw new Problem("payloadTooLarge", {
              message: t(uploadMessages).fileTooLarge(Math.floor(maxBytes / 1024 / 1024)),
            });
          }
          throw new Problem("badRequest", {
            message: t(uploadMessages).expectedFile,
          });
        }

        if (!filePart) {
          throw new Problem("badRequest", { message: t(uploadMessages).noFileSent });
        }
        if (truncated) {
          refuseVideoHere(filePart.filename);
          throw new Problem("payloadTooLarge", {
            message: t(uploadMessages).fileTooLarge(Math.floor(maxBytes / 1024 / 1024)),
          });
        }
        if (overBufferedCap) {
          refuseVideoHere(filePart.filename);
          throw new Problem("payloadTooLarge", {
            message: t(uploadMessages).fileTooLarge(Math.floor(bufferedMaxBytes / 1024 / 1024)),
          });
        }

        if (streamed) {
          const video = streamed;
          /**
           * THE SAME ANSWERS `prepareUpload` GIVES A BUFFERED VIDEO, in the
           * same order: too big, then empty, then the scope field, then the
           * scope check. Every refusal leaves through the `finally` below,
           * which deletes the quarantine object.
           */
          if (video.tooLarge) {
            throw new Problem("payloadTooLarge", {
              message: t(uploadMessages).fileTooLarge(
                Math.floor(cfg.UPLOADS_MAX_VIDEO_SIZE_KB / 1024),
              ),
            });
          }
          if (video.size === 0) {
            throw new Problem("validationFailed", { message: t(uploadMessages).fileEmpty });
          }
          const scope = parseScopeField(fields);
          const { scopeType, scopeId } = storedScope(scope);
          if (!(await request.data((ctx) => canWriteToScope(ctx, scopeType, scopeId)))) {
            throw scopeRefused();
          }

          // The same fingerprint as the buffered path below; see the note there.
          const contentHash = createHash("sha256")
            .update(video.sha1)
            .update("\n")
            .update(video.filename)
            .update("\n")
            .update(`${scopeType}:${scopeId ?? ""}`)
            .digest("hex");
          const key = requireIdempotencyKey(request);
          const requestHash = requestFingerprint(request, contentHash);

          /**
           * `beginOnce`/`finishOnce`, NOT `once()`: the move out of quarantine
           * is a store call (an S3 copy of up to 4 GB), and `once()` would hold
           * a pooled connection open across it. It also keeps a replay from
           * re-writing the staging object of a video whose job already moved
           * it on: a replay answers from the record and drops its quarantine.
           */
          const claim = await request.data((ctx) =>
            beginOnce<Upload>(ctx, { userId: user.id, key, requestHash }),
          );
          if (claim.state === "replay") {
            // Re-enqueued, as the buffered path does: the job is a no-op for a
            // row that is no longer `processing`.
            await enqueueTranscode(claim.result.id);
            void reply.header("Location", claim.location ?? `/api/v1/uploads/${claim.result.id}`);
            return ok(claim.result, { idempotentReplay: true });
          }
          if (claim.state === "inFlight") {
            throw new Problem("conflict", { message: t(uploadMessages).videoInFlight });
          }

          let created: Upload;
          try {
            // Per upload, with the quarantine token in it: the same clip sent
            // twice while the first job runs must not share one staging object.
            const staging = stagingKey(video.sha1, video.extension, video.token);
            await uploadStore().move(quarantine!, staging);
            quarantine = null;
            created = await request.data(async (ctx) => {
              // Re-checked INSIDE the transaction that writes the row, as below.
              // A refusal here leaves the staging object unreferenced: a
              // membership revoked in the last second, accepted as an orphan.
              if (!(await canWriteToScope(ctx, scopeType, scopeId))) {
                throw scopeRefused();
              }
              const row = await uploadsRepo.createUpload(ctx, {
                userId: user.id,
                sha1: video.sha1,
                originalFilename: video.filename,
                url: urlForKey(staging),
                extension: video.extension,
                contentType: video.contentType,
                filesize: video.size,
                // Probed by the job, which rewrites the row to the MP4's.
                width: null,
                height: null,
                scopeType,
                scopeId,
                status: "processing",
              });
              const result = serializeUpload(row, {
                isPublic: false,
                isReferenced: false,
                isOwner: true,
              });
              await finishOnce(ctx, {
                userId: user.id,
                key,
                status: 201,
                body: result,
                location: `/api/v1/uploads/${row.id}`,
              });
              return result;
            });
          } catch (err) {
            // Give the key back, so the member's retry is a first attempt.
            await request.data((ctx) => forgetOnce(ctx, { userId: user.id, key }));
            throw err;
          }

          // After the commit, for the reason the buffered path's enqueue gives.
          await enqueueTranscode(created.id);
          void reply.header("Location", `/api/v1/uploads/${created.id}`);
          return ok(created);
        }

        let prepared;
        try {
          prepared = await prepareUpload({
            filename: filePart.filename ?? "fil",
            bytes,
          });
        } catch (err) {
          if (err instanceof UploadRejected) throw fromRejection(err);
          throw err;
        }

        /**
         * THE SIZE REFUSAL COMES FIRST, THE FIELD CHECK SECOND. A caller who
         * sent an 11 MB PDF should be told the file is too big, not that a field
         * they did send is missing — see §1.5's three answers.
         */
        const scope = parseScopeField(fields);
        const squareAt = parseSquareAtField(fields);

        const { scopeType, scopeId } = storedScope(scope);

        /**
         * AUTHORIZE BEFORE A BYTE IS STORED. It costs one index probe and it is
         * what stops a refused caller filling our disk one 10 MB file at a time.
         * The check is made AGAIN inside the insert's own transaction below —
         * this one is a gate, that one is the guarantee.
         */
        if (!(await request.data((ctx) => canWriteToScope(ctx, scopeType, scopeId)))) {
          throw scopeRefused();
        }

        /**
         * THE FINGERPRINT IS THE CONTENT HASH, AND THIS IS NOT OPTIONAL
         * `requestFingerprint()` hashes `JSON.stringify(request.body ?? null)`,
         * and `request.body` is UNDEFINED for a multipart request — the parts
         * are a stream this handler consumed. Left to the default, every upload
         * under one `Idempotency-Key` hashes to the same string, so D13's "same
         * key, different body is a 409" would instead REPLAY THE FIRST FILE'S
         * RESPONSE for the second file: a silently wrong image attached to a
         * post, with a 201 and a plausible id.
         *
         * It is the single most likely thing in this domain to ship broken and
         * pass every test that uploads one fixture file, which is why
         * `test/api-v1-uploads.test.ts` sends two DIFFERENT files under one key
         * and asserts a 409.
         *
         * The hash covers the CONTENT, the FILENAME and the SCOPE: two identical
         * images published under different names, or into different groups, are
         * different acts.
         */
        const contentHash = createHash("sha256")
          .update(prepared.sha1)
          .update("\n")
          .update(prepared.filename)
          .update("\n")
          .update(`${scopeType}:${scopeId ?? ""}`)
          // A cover's square is part of the act (OSO-1429): the same picture
          // with its square moved is a different upload, never a replay.
          .update(squareAt == null ? "" : `\nsquare:${squareAt}`)
          .digest("hex");

        const key = requireIdempotencyKey(request);
        const requestHash = requestFingerprint(request, contentHash);

        /**
         * STORE FIRST, THEN INSERT. The other order can leave a row whose bytes
         * were never written, which is a broken image forever; this order can
         * leave bytes with no row, which is a few kilobytes the reaper collects.
         * The key is the content hash, so writing it twice writes the same
         * thing twice.
         */
        /**
         * A file that still needs work goes to a staging key (§3.2). A video's
         * row is about to be REWRITTEN by `theta.transcode` — sha1, url,
         * extension, content type, size and dimensions all move onto the MP4 it
         * produces. `default/original/1X/<sha1>.<ext>` is the canonical address
         * of the bytes we serve, and the member's HEVC `.mov` is not that file,
         * so it must not occupy that address even for the twenty seconds the job
         * takes. `stagingKey()` carries the rest of the reasoning.
         *
         * `urlForKey(storeKey)` below therefore puts the STAGING path in
         * `uploads.url` while the job runs, which is exactly what the job reads
         * to find the bytes (`keyForUrl(row.url)`) and what the media route
         * would serve to the uploader if they asked. Nobody else can: a fresh
         * upload is unreferenced, so `src/data/media.ts` answers only the
         * uploader, through the protected tier.
         */
        const processing = needsProcessing(prepared);

        /**
         * IN BUNNY MODE, THIS ROUTE DOES NOT TAKE VIDEO BYTES — OSO-645 V4. A
         * video goes to `POST /uploads/video`, which streams it to Bunny; letting
         * it fall through here would transcode it locally as a `host=local` row
         * and quietly defeat the rollout (`meta.uploads.videoHost` promises the
         * client the other path). The bytes are already drained, so this refuses
         * rather than half-accepts.
         */
        if (processing && cfg.VIDEO_HOST === "bunny") {
          throw new Problem("unsupportedMediaType", {
            message: t(uploadMessages).videoGoesElsewhere,
          });
        }

        const storeKey = processing
          ? stagingKey(prepared.sha1, prepared.extension)
          : originalKey(prepared.sha1, prepared.extension);
        await uploadStore().put(storeKey, prepared.bytes, prepared.contentType);

        const created = await request.data(async (ctx) =>
          once(
            ctx,
            { userId: user.id, key, requestHash, status: 201 },
            async () => {
              // Re-checked INSIDE the transaction that writes the row: a claim
              // authorized in one transaction and written in another guarantees
              // nothing, which is the warning `once()` itself carries.
              if (!(await canWriteToScope(ctx, scopeType, scopeId))) {
                throw scopeRefused();
              }

              const row = await uploadsRepo.createUpload(ctx, {
                userId: user.id,
                sha1: prepared.sha1,
                originalFilename: prepared.filename,
                url: urlForKey(storeKey),
                extension: prepared.extension,
                contentType: prepared.contentType,
                filesize: prepared.bytes.byteLength,
                width: prepared.width,
                height: prepared.height,
                scopeType,
                scopeId,
                /**
                 * THE SEAM (`modules/uploads/processing.ts`). Today this is
                 * `ready` for every file, because nothing in this service does
                 * work after the request returns; a transcoder makes it
                 * `processing` for a video and this line does not change. See
                 * that module for the two other things slice 4 has to do at the
                 * same commit — the staging key and the enqueue.
                 */
                status: initialStatus(prepared),
                squareAt,
              });

              /**
               * A FRESH UPLOAD IS PROTECTED TIER AND UNREFERENCED, BY
               * CONSTRUCTION — nothing points at it yet, so `referencedAndVisible`
               * is false for everybody including its owner, and it is served
               * through the uploader arm. Asserting that here rather than asking
               * the database saves two statements on the hottest write in the
               * domain and cannot drift: the row was created microseconds ago
               * inside this transaction.
               */
              return serializeUpload(row, {
                isPublic: false,
                isReferenced: false,
                // The caller just uploaded it, so they are the uploader.
                isOwner: true,
              });
            },
          ),
        );

        /**
         * Enqueue after the commit, and not one line earlier (§3.2).
         * `request.data()` has returned, so the transaction that inserted the row
         * is committed and a worker can see it. Inside the transaction this would
         * be a race the worker loses roughly every time: pg-boss's poll is ~2 s
         * but its `send` writes through a DIFFERENT connection, so a job can be
         * fetched before the insert commits — the handler then reads no row,
         * answers `skipped: "gone"` and never comes back, and the upload sits
         * `processing` forever while the composer spins to its five-minute
         * timeout. Nothing logs an error. That is the trap
         * `modules/uploads/processing.ts` names, and this is the line that avoids
         * it.
         *
         * ENQUEUED ON AN IDEMPOTENT REPLAY TOO. `once()` may answer from the
         * stored response of a request that crashed between its commit and this
         * line, and re-enqueuing is how that upload gets unstuck; a duplicate
         * job is harmless because `finishProcessing`'s `WHERE status =
         * 'processing'` makes the second one a no-op.
         *
         * `retryLimit: 2` rather than the default 3 (§3.3): a transcode that
         * failed twice for a reason worth retrying — the queue came up before
         * the store did — has had its chance, and every retry is minutes of CPU
         * on a four-core box. A file we simply cannot decode never gets here at
         * all: the job marks it `failed` and returns normally.
         *
         * AND IT IS NOT SWALLOWED. A queue that will not take the job means this
         * video is never going to become playable, so the upload fails now, with
         * the member still looking at the tray — rather than answering 201 and
         * leaving them to discover it five minutes later when the poll gives up.
         * The row and its staging object are already committed; nothing points
         * at them, so `expiresUnusedAt` collects both.
         */
        if (processing) await enqueueTranscode(created.result.id);

        void reply.header("Location", `/api/v1/uploads/${created.result.id}`);
        return ok(
          created.result,
          created.replay ? { idempotentReplay: true } : {},
        );
      } finally {
        // Every way out that did not move it: a refusal, a replay, a throw.
        if (quarantine) {
          await uploadStore()
            .delete(quarantine)
            .catch((err: unknown) => {
              // The quarantine sweep collects it within the hour.
              request.log.warn({ err, key: quarantine }, "quarantine delete failed");
            });
        }
      }
    },
  });

  /* the video ticket — OSO-645 V4 for Bunny; OSO-1450 for our own TUS endpoint */

  defineRoute(app, {
    method: "POST",
    url: "/uploads/video",
    visibility: AUTHENTICATED,
    // Their own file, as `POST /uploads`; where it is posted is checked there.
    vouched: "anywhere",
    status: 201,
    summary: "Bed om et sted at lægge en video (TUS).",
    description:
      "When `meta.uploads.videoHost` is `bunny`, a video is NOT posted to " +
      "`POST /uploads`; the client sends its `filename`, client-computed " +
      "`sha1`, `filesize` and the same `scope` here, gets back the `Upload` " +
      "row (already `processing`) plus TUS credentials, and streams the bytes " +
      "straight to Bunny with `tus-js-client`. The post publishes when Bunny " +
      "reports the first resolution ready (OSO-490). With `videoHost` " +
      "`local` and `meta.uploads.videoTus` true, the same ticket points at " +
      "this service's own TUS endpoint (`/api/v1/uploads/tus`) instead, and " +
      "the bytes go through the local transcode (OSO-1450). Requires an " +
      "`Idempotency-Key` (D13).",
    schema: { body: VideoUploadBody },
    response: { data: VideoUploadTicketSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      /**
       * ROUTE OFF IN LOCAL MODE. `notFound` and not a 4xx that explains
       * itself, so the endpoint's existence tracks the flag: a client that
       * read `videoHost: "local"` from `/meta` has no reason to be here, and a
       * probe of the path learns nothing about the rollout state.
       */
      if (cfg.VIDEO_HOST !== "bunny" && !cfg.VIDEO_LOCAL_TUS) {
        throw new Problem("notFound");
      }

      const { filename: rawName, sha1, filesize, scope } = request.body;
      const filename = sanitiseFilename(rawName);
      const extension = extensionOf(filename);
      if (!extension || !VIDEO_EXTENSIONS.has(extension)) {
        throw new Problem("unsupportedMediaType", {
          message: t(uploadMessages).onlyVideos,
        });
      }
      if (filesize > cfg.UPLOADS_MAX_VIDEO_SIZE_KB * 1024) {
        throw new Problem("payloadTooLarge", {
          message: t(uploadMessages).videoTooLarge(
            Math.floor(cfg.UPLOADS_MAX_VIDEO_SIZE_KB / 1024),
          ),
        });
      }

      const { scopeType, scopeId } = storedScope(scope);

      // The gate, exactly as `POST /uploads`: authorize before anything is
      // minted on Bunny's side. Re-checked in the insert transaction below.
      if (!(await request.data((ctx) => canWriteToScope(ctx, scopeType, scopeId)))) {
        throw scopeRefused();
      }

      /**
       * The fingerprint is the DECLARED content, not bytes we hold — there are
       * none. sha1 + filename + scope, the same three facts `POST /uploads`
       * hashes, so "the same video into the same place" replays rather than
       * minting a second Bunny video.
       */
      const contentHash = createHash("sha256")
        .update(sha1)
        .update("\n")
        .update(filename)
        .update("\n")
        .update(`${scopeType}:${scopeId ?? ""}`)
        .digest("hex");
      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request, contentHash);

      /**
       * OUR OWN TUS ENDPOINT (OSO-1450). Nothing leaves the process, so the
       * plain `once()` shape `POST /uploads` uses, with the scope re-checked
       * inside the insert's transaction exactly as there. No job yet: the
       * TUS completion enqueues it when the last byte lands.
       */
      if (cfg.VIDEO_HOST === "local") {
        const created = await request.data((ctx) =>
          once(
            ctx,
            {
              userId: user.id,
              key,
              requestHash,
              status: 201,
              location: (r: VideoUploadTicket) => `/api/v1/uploads/${r.upload.id}`,
            },
            async () => {
              if (!(await canWriteToScope(ctx, scopeType, scopeId))) throw scopeRefused();
              return createLocalVideoUpload(ctx, {
                userId: user.id,
                filename,
                extension,
                filesize,
                scopeType,
                scopeId,
              });
            },
          ),
        );
        void reply.header("Location", `/api/v1/uploads/${created.result.upload.id}`);
        return ok(created.result, created.replay ? { idempotentReplay: true } : {});
      }

      /**
       * THE OUTBOUND-CALL IDEMPOTENCY SHAPE (`beginOnce`/`finishOnce`), NOT
       * `once()`. Creating the Bunny video is a network call, and
       * `http/idempotency.ts` is explicit that wrapping one in `once()` holds a
       * pooled connection open across it. So: claim in one short transaction,
       * create the video with nothing held, then insert the row and record the
       * answer in a second.
       */
      const claim = await request.data((ctx) =>
        beginOnce<VideoUploadTicket>(ctx, {
          userId: user.id,
          key,
          requestHash,
        }),
      );
      if (claim.state === "replay") {
        void reply.header("Location", claim.location ?? "");
        return ok(claim.result, { idempotentReplay: true });
      }
      if (claim.state === "inFlight") {
        // A concurrent request under the same key is still creating the video.
        // Retryable: the winner's answer will be a replay a moment later.
        throw new Problem("conflict", {
          message: t(uploadMessages).videoInFlight,
        });
      }

      let video;
      try {
        video = await bunnyApi().createVideo(filename);
      } catch (err) {
        // Give the key back so the member's retry is a first attempt, then show
        // the composer's upload error (V15). The bytes never left the device.
        await request.data((ctx) => forgetOnce(ctx, { userId: user.id, key }));
        // eslint-disable-next-line no-console
        console.error("[theta-bunny] createVideo failed:", err);
        throw new Problem("videoHostUnavailable");
      }

      /**
       * The scope re-check, its own transaction BEFORE the write — parity with
       * `POST /uploads`, which re-checks inside the insert. It cannot share the
       * insert's transaction here: forgetting the key on refusal has to COMMIT,
       * and a `forgetOnce` in a transaction that then throws is rolled back with
       * everything else — leaving the key claimed-but-unanswered (a 409 on
       * retry) and the Bunny video orphaned. So the refusal path forgets the key
       * in its own committed transaction, exactly as the createVideo-failure
       * path above does.
       */
      if (!(await request.data((ctx) => canWriteToScope(ctx, scopeType, scopeId)))) {
        await request.data((ctx) => forgetOnce(ctx, { userId: user.id, key }));
        throw scopeRefused();
      }

      const ticket = await request.data(async (ctx): Promise<VideoUploadTicket> => {
        const row = await uploadsRepo.createUpload(ctx, {
          userId: user.id,
          sha1,
          originalFilename: filename,
          /**
           * The inert Bunny marker. `keyForUrl` answers null for it, so no
           * local-store arm ever tries to serve these bytes; the real address
           * is `externalId` + the Phase 2 delivery routes.
           */
          url: `bunny://${video.guid}`,
          extension,
          contentType: contentTypeForExtension(extension),
          filesize,
          // The server never saw the bytes. The dimensions arrive with the
          // first webhook (applyBunnyStatus fills them from Bunny's metadata).
          width: null,
          height: null,
          scopeType,
          scopeId,
          status: "processing",
          host: "bunny",
          externalId: video.guid,
        });
        const result: VideoUploadTicket = {
          upload: serializeUpload(row, {
            isPublic: false,
            isReferenced: false,
            isOwner: true,
          }),
          tus: tusCredentials(video.guid),
        };
        await finishOnce(ctx, {
          userId: user.id,
          key,
          status: 201,
          body: result,
          location: `/api/v1/uploads/${row.id}`,
        });
        return result;
      });

      void reply.header("Location", `/api/v1/uploads/${ticket.upload.id}`);
      return ok(ticket);
    },
  });

  /* the reads */

  defineRoute(app, {
    method: "GET",
    url: "/uploads/:id",
    /**
     * "PER SCOPE" in §2.9's auth column: anonymous is a viewer (§1.6) and the
     * RESOLVER decides. A denied read is a 404 byte-identical to a missing one
     * (D7) — this endpoint must not become the place where you find out that
     * an id exists.
     */
    visibility: VIEWER_SCOPED,
    summary: "Én fils metadata.",
    description:
      "Dimensions, size, declared scope, renditions and `expiresUnusedAt`. " +
      "Exists because a composer or a retry queue holds an id and needs to " +
      "re-read it; a file the viewer may not have answers 404, identically " +
      "to one that does not exist.",
    schema: { params: UploadIdParams },
    response: { data: UploadSchema },
    handler: async (request) => {
      const id = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          const resolved = await requireVisibleUpload(ctx, id);
          return serializeUpload(resolved.row, {
            isPublic: resolved.verdict.tier === "public",
            isReferenced: await uploadsRepo.isReferenced(ctx, id),
            /**
             * ONLY THE UPLOADER LEARNS THE SCOPE. See the note on `isOwner` in
             * the serializer: `scope` names a raw group or conversation id, and
             * an upload can become readable by people who may not know that
             * subject exists (a file minted in a secret group and attached to a
             * public post). `ctx.viewer.id` is `null` for anonymous, and
             * `resolved.row.userId` is never null, so anonymous is never the
             * owner by accident.
             */
            isOwner:
              ctx.viewer.id != null && resolved.row.userId === ctx.viewer.id,
          });
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/uploads/:id/content",
    visibility: VIEWER_SCOPED,
    summary: "Det stabile link til filens bytes: 302 til den aktuelle URL.",
    description:
      "D16's stable authenticated redirect — the link for emails and " +
      "`<a href>`, while a representation's `url` is the fast path. Checks " +
      "the VIEWER and 302s to whatever the current signed (or public) media " +
      "URL is. `?rendition=` defaults to `full`.",
    schema: { params: UploadIdParams, querystring: ContentQuery },
    response: { bytes: true },
    handler: async (request, reply) => {
      const id = request.params.id;
      const rendition: Rendition = request.query.rendition ?? "full";

      const target = await request.data(async (ctx) => {
        const resolved = await requireVisibleUpload(ctx, id);

        /**
         * Do not 302 a caller into a 404 we minted ourselves.
         * `?rendition=thumb` on a 40 MB scanned PDF used to pass the enum, mint
         * `/api/v1/media/{id}/thumb?exp=…&sig=…` and answer 302 — and the byte
         * route then refused it, on purpose: a `thumb` signature that resolved
         * to the ORIGINAL would be a credential widening (see the `keyFor` note
         * in routes/v1/media.ts). So the redirect was a guaranteed dead end,
         * and the caller had followed a Location header this server produced.
         *
         * Refused HERE instead, where the row is already in hand and the
         * answer can say why. NOT silently downgraded to `full`: the caller
         * asked for a preview and `full` is the whole 40 MB file, which is the
         * exact substitution `serializeUpload` refuses to make when it emits
         * `renditions: null` for the same rows.
         */
        const raster =
          resolved.row.extension != null &&
          RASTER_EXTENSIONS.has(resolved.row.extension);
        if (rendition !== "full" && !raster) {
          throw new Problem("validationFailed", {
            message: t(uploadMessages).noSmallerRendition,
            fields: [
              {
                path: "rendition",
                code: "validationFailed",
                message: t(uploadMessages).onlyFullRendition,
              },
            ],
          });
        }

        return mediaUrlV1(id, rendition, resolved.verdict.tier === "public");
      });

      /**
       * THE REDIRECT MUST NOT OUTLIVE WHAT IT POINTS AT. The signed URL is
       * good for between one and two windows; caching this 302 for longer
       * would have a browser replay a dead link and show a broken image
       * instead of re-asking. `private` because the ANSWER depends on the
       * session — a shared cache holding this redirect would hand a
       * signed-in member's link to the next person through the proxy.
       *
       * Half a window, floored at a minute: short enough to always be inside
       * the signature's life, long enough that a page with the same file on it
       * twice does not ask twice.
       */
      const maxAge = Math.max(60, Math.floor(cfg.MEDIA_SIGNED_WINDOW_SECONDS / 2));
      return reply
        .header("cache-control", `private, max-age=${maxAge}`)
        .redirect(target, 302);
    },
  });
}

/* helpers */

/**
 * The upload, or a 404 that is byte-identical to a missing one.
 *
 * `resolveMedia` is THE SAME predicate the byte route and every legacy path
 * run — `src/data/media.ts`, derived from `src/db/visibility.ts` rather than
 * restating it. A media resource that distinguished "does not exist" from "not
 * yours" would leak the existence of every secret group's file.
 */
async function requireVisibleUpload(ctx: DataContext, id: number) {
  const resolved = await mediaRepo.resolveMedia(ctx, id);
  if (!resolved || !resolved.verdict.visible) throw new Problem("notFound");
  return resolved;
}

/**
 * A REFUSED SCOPE IS ONE ANSWER, whether the subject refuses the caller or
 * does not exist.
 *
 * 403 because this is a WRITE (§1.5) and the caller is signed in. Splitting it
 * into 403-for-refused and 404-for-absent would make this endpoint an
 * existence oracle for exactly the groups and conversations D7 protects — you
 * could enumerate secret groups by watching which scope claims come back 403.
 */
function scopeRefused(): Problem {
  return new Problem("forbidden", {
    message: t(uploadMessages).scopeRefused,
  });
}

/** §1.5's three answers, from the one reason `prepareUpload` recorded. */
function fromRejection(err: UploadRejected): Problem {
  switch (err.reason) {
    case "tooLarge":
      return new Problem("payloadTooLarge", { message: err.message });
    case "unsupportedType":
      return new Problem("unsupportedMediaType", { message: err.message });
    case "unprocessable":
      return new Problem("validationFailed", { message: err.message });
  }
}

/**
 * The `scope` field, out of the multipart part's sibling fields.
 *
 * IT IS A JSON STRING, because multipart has no notion of a nested object and
 * §1.11 writes the scope as one (`scope={"type":"group","id":1487}`). The
 * alternative — `scopeType` and `scopeId` as two flat fields — would put the
 * discriminated union's invariants (a `document` scope names a `groupId`, an
 * `avatar` scope names nothing) in the handler instead of in a schema.
 *
 * A MISSING OR MALFORMED SCOPE IS A 422 AND NEVER A DEFAULT. Defaulting to
 * `avatar`, or to `legacy`, would mean an upload with no authorized ACL —
 * which is the hole this whole mechanism exists to close.
 */
function parseScopeField(fields: unknown): UploadScopeInput {
  const raw = (fields as Record<string, { value?: unknown } | undefined> | undefined)
    ?.scope;
  const value = raw && typeof raw === "object" ? raw.value : undefined;

  if (typeof value !== "string" || value.trim() === "") {
    throw new Problem("validationFailed", {
      message: t(uploadMessages).scopeMissing,
      fields: [
        {
          path: "scope",
          code: "validationFailed",
          message: t(uploadMessages).scopeHint,
        },
      ],
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Problem("validationFailed", {
      message: t(uploadMessages).scopeNotJson,
      fields: [
        { path: "scope", code: "validationFailed", message: t(uploadMessages).invalidJson },
      ],
    });
  }

  const result = UploadScopeSchema.safeParse(parsed);
  if (!result.success) {
    throw new Problem("validationFailed", {
      message: t(uploadMessages).scopeInvalid,
      fields: result.error.issues.map((issue) => ({
        path: ["scope", ...issue.path.map(String)].join("."),
        code: "validationFailed" as const,
        message: issue.message,
      })),
    });
  }
  return result.data;
}

/**
 * THE `squareAt` FIELD (OSO-1429): where a cover's square sits, a whole number
 * 0-100, or absent for the centre. Anything else is refused by name rather
 * than quietly centred: a client that sent it meant a place.
 */
function parseSquareAtField(fields: unknown): number | null {
  const raw = (fields as Record<string, { value?: unknown } | undefined> | undefined)?.squareAt;
  const value = raw && typeof raw === "object" ? raw.value : undefined;
  if (value === undefined || value === "") return null;
  const n = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  if (!(n >= 0 && n <= 100)) {
    throw new Problem("validationFailed", {
      message: t(uploadMessages).squareAtInvalid,
      fields: [{ path: "squareAt", code: "validationFailed", message: t(uploadMessages).squareAtInvalid }],
    });
  }
  return n;
}

/** What `streamToStore` learned on the way past. */
interface StreamedBytes {
  sha1: string;
  /** Bytes the member sent, counted up to one past the limit. */
  size: number;
  /** Over the video limit: the rest was dropped, and the object is junk. */
  tooLarge: boolean;
}

/**
 * Stream one multipart file part into the store at `key`, hashing and counting
 * as it goes (OSO-1450). Nothing is held: memory is the store driver's (lib-
 * storage's 5 MB parts, four in flight) and busboy's chunk.
 *
 * OVER THE LIMIT, IT KEEPS READING AND STOPS WRITING. Ending the part early
 * would stall busboy, which still has the rest of the body to parse (the
 * `scope` field included), so the remaining bytes are consumed and dropped,
 * exactly as busboy's own `fileSize` truncation does. The caller refuses the
 * upload and deletes what was stored.
 *
 * Both halves are awaited to the end (`allSettled`), so when this throws the
 * store has finished with `key` and the caller's delete is final. A store
 * that fails destroys the part, which ends the multipart parse with an error.
 */
async function streamToStore(
  file: Readable,
  key: string,
  contentType: string | null,
  limitBytes: number,
): Promise<StreamedBytes> {
  const hash = createHash("sha1");
  let size = 0;
  let tooLarge = false;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (tooLarge) return done();
      size += chunk.byteLength;
      if (size > limitBytes) {
        tooLarge = true;
        return done();
      }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const [fed, stored] = await Promise.allSettled([
    pipeline(file, meter),
    uploadStore().putStream(key, meter, contentType),
  ]);
  if (stored.status === "rejected") {
    /**
     * WHOSE FAULT. A client that hangs up ends the part early, and the store
     * then fails with a premature close (or an abort) of the body it was
     * reading: the client's problem, answered like any other broken body. A
     * store that fails on its own (RGW down, a full disk) fails with its own
     * error, and that is ours.
     */
    const reason = stored.reason as { code?: string; name?: string } | null;
    const fromTheBody =
      reason?.code === "ERR_STREAM_PREMATURE_CLOSE" || reason?.name === "AbortError";
    if (!fromTheBody) throw new StoreFailure(stored.reason);
    throw stored.reason;
  }
  if (fed.status === "rejected") throw fed.reason;
  return { sha1: hash.digest("hex"), size, tooLarge };
}

/** A store error under a streamed upload, carried past the multipart catch. */
class StoreFailure extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown) {
    super("upload store failed");
    this.name = "StoreFailure";
    this.cause = cause;
  }
}

/**
 * A part's bytes, or `null` once they pass `cap`. Past it nothing more is
 * kept, but the part is still read to its end so busboy can go on parsing.
 */
async function readCapped(file: Readable, cap: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  for await (const chunk of file as AsyncIterable<Buffer>) {
    if (over) continue;
    size += chunk.byteLength;
    if (size > cap) {
      over = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  return over ? null : Buffer.concat(chunks);
}

/** A sink, for a part this route has decided not to keep. */
function discard(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}
