import { isThetaError, type Upload, type UploadScope } from "@theta/api-client";
import * as Sentry from "@sentry/nextjs";
import { browserReadableImage, isHeicFile } from "../heic";
import { thetaApi, dataOf } from "./theta";

export type { Upload };

/**
 * Upload one file WITH A DECLARED INTENT — `POST /api/v1/uploads` (§1.11).
 *
 * WHAT CHANGED, AND IT IS NOT THE TRANSPORT. The old call was
 * `POST /uploads.json` with `type=composer|avatar`, which said nothing about
 * who may read the result: the row got an ACL when something finally
 * referenced it, and until then it was addressable by anyone who guessed the
 * url. v1 AUTHORISES THE SCOPE HERE, so the file has an ACL before a post,
 * a document or a group cover has ever pointed at it — which is also why
 * `scope` is required rather than defaulted. There is no sensible default for
 * "who is allowed to read this"; a caller that does not know is a caller that
 * has not decided.
 *
 * The response is `Upload`, and the ids on it are branded — `attachments:
 * [{uploadId}]` on a post now takes the value straight through with no cast,
 * which is the seam `PostComposer` used to carry.
 *
 * Rejects with an `Error` carrying the SERVER's message when it has one
 * (`fileTooLarge`, `unsupportedFileType` and friends are things a person can
 * act on), falling back to `fallbackMessage` — the caller's, in its locale.
 */
export async function uploadFile(
  file: File,
  {
    scope,
    fallbackMessage,
    squareAt,
  }: {
    scope: UploadScope;
    fallbackMessage: string;
    /** A group's or an event's cover: where its square sits, 0-100 (OSO-1429). */
    squareAt?: number;
  }
): Promise<Upload> {
  // An iPhone photo goes up as JPEG: the server cannot read HEIC (OSO-1759).
  const sent = await browserReadableImage(file).catch(() => file);
  // After the conversion: a slow phone decoding a photo is not a slow upload.
  const started = Date.now();
  const report = uploadReport({ picked: file, sent, scope: scope.type, started });
  const form = new FormData();
  form.append("file", sent);
  form.append("scope", JSON.stringify(scope));
  if (squareAt !== undefined) form.append("squareAt", String(squareAt));

  try {
    const upload = dataOf<Upload>(
      await thetaApi.http.POST("/uploads", {
        /**
         * THE CAST IS THE CONTRACT'S GAP, not a shortcut past the client.
         * `backend/openapi.json` describes this route's `multipart/form-data`
         * body in PROSE and declares no `requestBody`, so `schema.d.ts` types
         * it `never` and a `FormData` cannot be passed without one. Everything
         * else still applies — the path is checked, `X-Theta-Client` and the
         * required `Idempotency-Key` (D13) are added by the client's
         * middleware, and the cookie rides on `credentials: "include"`.
         *
         * `bodySerializer` is the identity so `openapi-fetch` does not JSON
         * the FormData and, crucially, does not set a Content-Type — the
         * browser must write its own multipart boundary.
         */
        body: form as never,
        bodySerializer: (b: unknown) => b as FormData,
      })
    );
    report.ifSlow();
    return upload;
  } catch (err) {
    // A 429 keeps its status and `retryAfter`: a caller sending many files
    // (the Messenger import) waits it out instead of losing the file.
    if (isThetaError(err) && err.status === 429) throw err;
    report.failed(isThetaError(err) ? { status: err.status, code: err.code } : { status: 0, code: "network" });
    if (isThetaError(err) && err.message) throw new Error(err.message);
    throw new Error(fallbackMessage);
  }
}

/**
 * A VIDEO IS NOT WAITED FOR — OSO-490 REVERSED D1
 *
 * `POST /uploads` answers `processing` for a video and `ready` for everything
 * else, and THAT ANSWER IS THE END OF THE COMPOSER'S INTEREST. There used to
 * be an `awaitUploadReady` here that polled `GET /uploads/{id}` every 2 s for
 * up to five minutes and kept "Slå op" disabled the whole time; it is gone,
 * with its two timing constants and its injectable clock.
 *
 * WHY IT WENT. `theta-internal/port/media-pipeline.md` §3.4 argued that waiting was
 * cheaper than the alternative: a pending state in the serializer, a
 * placeholder in three components, and a `?ifChanged=` token that has to move
 * when the transcode lands. Every one of those now exists — slices 1–3 built
 * them for the row rather than for the attachment — so the cost the wait was
 * avoiding has already been paid, and all the wait still bought was a member
 * staring at a disabled button. The post goes out when the video does.
 *
 * WHAT DID NOT GO: `failed` IS STILL REFUSED AT ATTACH TIME. A transcode that
 * has already failed by the time the 201 lands has nothing to attach — the
 * server refuses it in `findUploads` too — and falling back to the original is
 * the black rectangle OSO-437 reported. `videoProcessingFailed` (messages/lib)
 * is what the tray shows for it.
 *
 * THE FIVE-MINUTE TIMEOUT was the queue-is-down case, and the SERVER owns that
 * now: `theta.reap-stuck-uploads` marks anything `processing` for over 30 min
 * as `failed` every five minutes, which routes to the author as a
 * `media_failed` notification. A client-side deadline could only ever have
 * covered a member who kept the tab open.
 */

/**
 * A file link's address with `?download=1`: `/api/v1/media` (and the
 * `/uploads/…` address in a migrated body) then answers from this origin as
 * an `attachment`, instead of redirecting to the CDN or the store, whose
 * answers a page's `fetch` cannot read (no CORS) and whose headers are not
 * ours (OSO-1628, `components/FileLink.tsx`).
 */
export function downloadUrl(href: string): string {
  const url = new URL(href, window.location.origin);
  url.searchParams.set("download", "1");
  return url.pathname + url.search;
}

/** A file's bytes, as a `File` the share sheet can take. Rejects on anything but a 2xx. */
export async function fetchFile(href: string, name: string, signal?: AbortSignal): Promise<File> {
  const res = await fetch(downloadUrl(href), { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  return new File([blob], name, { type: blob.type });
}

/** An upload that took longer than this is reported even when it worked. */
const SLOW_UPLOAD_MS = 30_000;

/**
 * WHY AN UPLOAD FAILED, IN SENTRY (OSO-1759). Thirteen members could not set a
 * picture on launch day and nothing anywhere said why: a refused file is a
 * 4xx, which the server does not report, and this function turned every
 * failure into a message on screen. Each failure, and each upload slower than
 * `SLOW_UPLOAD_MS`, is now one Sentry event grouped by status and code, with
 * the file's type and size but not its name.
 */
function uploadReport({ picked, sent, scope, started }: { picked: File; sent: File; scope: string; started: number }) {
  const send = (message: string, level: "warning" | "error", tags: Record<string, string>) =>
    Sentry.withScope((s) => {
      s.setLevel(level);
      s.setTags({ "upload.scope": scope, ...tags });
      s.setFingerprint([message, ...Object.values(tags)]);
      s.setExtras({
        pickedType: picked.type || "(none)",
        pickedExtension: /\.([^.]+)$/.exec(picked.name)?.[1]?.toLowerCase() ?? "",
        heic: isHeicFile(picked),
        sentType: sent.type || "(none)",
        sizeKb: Math.round(sent.size / 1024),
        ms: Date.now() - started,
      });
      Sentry.captureMessage(message);
    });
  return {
    // A refusal the member can act on (too big, wrong type) is a warning; the server or the network failing is an error.
    failed: ({ status, code }: { status: number; code: string }) =>
      send("[upload] failed", status >= 400 && status < 500 ? "warning" : "error", {
        "upload.status": String(status),
        "upload.code": code,
      }),
    ifSlow: () => {
      if (Date.now() - started > SLOW_UPLOAD_MS) send("[upload] slow", "warning", {});
    },
  };
}
