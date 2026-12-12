import { apiFetch, uploadFile } from "../auth/http";
import { isStepUpRequired, isTwoStepRequired } from "../auth/twoStep";
import { copyFromLibrary, isLibraryAsset, toSdrIfHdr } from "../../modules/theta-video";
import { deleteQuietly, fileSize, sha1OfFile, tusUpload, type TusTicket } from "./video";

/**
 * How native code reaches `/api/v1`: directly, with the app's own session
 * token as a bearer (src/auth). The screens only see `Transport`, so tests and
 * the web preview swap in the fixture server (fixtures.ts).
 */

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type ApiRequest = {
  method: Method;
  path: string;
  query?: Record<string, string | number | undefined | null>;
  body?: unknown;
  /**
   * Required on creating POSTs (D13: messages, conversations, reports,
   * uploads). A retry of the same logical write must send the SAME key, so a
   * first attempt that did land is replayed rather than repeated.
   */
  idempotencyKey?: string;
  /** Aborts the request — a search the reader has typed past. */
  signal?: AbortSignal;
};

/** A fresh key for one logical write. */
export const newIdempotencyKey = () => `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export type ApiResponse = { status: number; body: unknown };

/** A file on the device, ready to upload. */
export type LocalFile = { uri: string; name: string; type: string };

/** What an upload is doing (OSO-1473): the tile says it, "Konverterer 34 %". */
export type UploadPhase = "converting" | "preparing" | "uploading";

/** The whole upload's fraction, which never goes back, and the phase it is in. */
export type OnProgress = (fraction: number, phase: UploadPhase) => void;

export interface Transport {
  request(req: ApiRequest): Promise<ApiResponse>;
  /** `POST /uploads` (multipart: `file` + JSON `scope`, plus any `fields`); `signal` cancels the transfer. */
  upload(file: LocalFile, scope: object, onProgress?: OnProgress, signal?: AbortSignal, fields?: Record<string, string>): Promise<ApiResponse>;
  /**
   * A video: `POST /uploads/video` for a ticket, then the bytes over TUS to
   * Bunny or the server's own endpoint (src/dm/video.ts). Answers like
   * `upload`, with the `processing` Upload row. Progress covers hashing (15%),
   * then the transfer. `videoHost` is `/meta`'s: a server that is not `local`
   * (or did not say) gets an HDR clip converted to SDR first.
   */
  uploadVideo(file: LocalFile, scope: object, onProgress?: OnProgress, signal?: AbortSignal, videoHost?: string): Promise<ApiResponse>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`API ${status}`);
  }
}

export function withQuery(path: string, query?: ApiRequest["query"]): string {
  if (!query) return path;
  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  return qs ? `${path}?${qs}` : path;
}

/**
 * What the transport tells the app about two-step (OSO-2226): `required`, the
 * session is pending (the owner turned two-step on elsewhere): the two-step
 * card, not the login. `stepUp`, the act needs a fresh second factor: true once
 * the sheet has passed one, and the request goes once more.
 */
export type TwoStepHooks = { required: () => void; stepUp: () => Promise<boolean> };

/**
 * The real transport. `getToken` reads the current session; `onUnauthorized`
 * is told about a 401 so the app can return to the login screen.
 */
export function createNativeTransport(getToken: () => string | null, onUnauthorized: () => void, twoStep?: TwoStepHooks): Transport {
  const check = (r: ApiResponse) => {
    if (r.status === 401) onUnauthorized();
    else if (twoStep && isTwoStepRequired(r.status, r.body)) twoStep.required();
    return r;
  };
  return {
    async request({ method, path, query, body, idempotencyKey, signal }) {
      const send = () =>
        apiFetch(withQuery(path, query), {
          method,
          body,
          signal,
          token: getToken(),
          headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        });
      let res = await send();
      // Refused before it acted, so the same request (and key) goes once more after the step-up.
      if (twoStep && isStepUpRequired(res.status, res.body) && (await twoStep.stepUp())) res = await send();
      return check(res);
    },
    async upload(file, scope, onProgress, signal, fields) {
      const post = async (f: LocalFile, progress?: OnProgress) =>
        check(
          await uploadFile("/uploads", f, { ...fields, scope: JSON.stringify(scope) }, { token: getToken(), idempotencyKey: newIdempotencyKey(), onProgress: (x) => progress?.(x, "uploading"), signal }),
        );
      // A strip video that the server does not send to Bunny comes this way.
      return isLibraryAsset(file.uri) ? viaCopy(file, onProgress, signal, post) : post(file, onProgress);
    },
    async uploadVideo(original, scope, onProgress, signal, videoHost) {
      // The bar holds rather than jump back — a conversion that fails halfway
      // has already shown its half. The phase moves on regardless.
      let shown = 0;
      const hold: OnProgress = (f, phase) => {
        shown = Math.max(shown, f);
        onProgress?.(shown, phase);
      };
      const send = async (file: LocalFile, progress: OnProgress): Promise<ApiResponse> => {
        const size = fileSize(file.uri);
        const sha1 = await sha1OfFile(file.uri, (f) => progress(f * 0.15, "preparing"), signal, videoHost === "local");
        // Removed while hashing: no ticket, so no Upload row and no Bunny video.
        if (signal?.aborted) throw new Error("afbrudt");
        const res = check(
          await apiFetch("/uploads/video", {
            method: "POST",
            body: { filename: file.name, sha1, filesize: size, scope },
            token: getToken(),
            headers: { "Idempotency-Key": newIdempotencyKey() },
          }),
        );
        if (res.status < 200 || res.status >= 300) return res;
        const ticket = (res.body as { data: { upload: unknown; tus: TusTicket } }).data;
        if (signal?.aborted) throw new Error("afbrudt");
        await tusUpload(file.uri, { filename: file.name, type: file.type, size }, ticket.tus, {
          onProgress: (f) => progress(0.15 + 0.85 * f, "uploading"),
          signal,
        });
        return { status: 201, body: { data: ticket.upload, meta: {} } };
      };

      // A video from the DM's recent strip is a Photos library id. Its copy
      // out of the library is already SDR if it was HDR: no second conversion.
      if (isLibraryAsset(original.uri)) return viaCopy(original, hold, signal, send);

      // Our own server tone-maps HDR itself and keeps the original (OSO-1450):
      // converting here too only doubles the wait (OSO-1473).
      if (videoHost === "local") return send(original, hold);

      // For Bunny, or a server that did not say, an HDR clip becomes SDR first
      // (OSO-1157, iOS) and takes the first half of the bar; every other video
      // goes as it is.
      const sdr = await toSdrIfHdr(original.uri, (f) => hold(f * 0.5, "converting"), signal);
      if (!sdr) return send(original, hold);
      try {
        const res = await send(renamed(original, sdr), (f, phase) => hold(0.5 + 0.5 * f, phase));
        // The copy can come out larger than the original; over the cap, the
        // original still goes rather than nothing.
        return res.status === 413 ? send(original, hold) : res;
      } finally {
        deleteQuietly(sdr);
      }
    },
  };
}

/** `file` as its native copy: the same name with the copy's extension (an SDR one is MP4). */
function renamed(file: LocalFile, uri: string): LocalFile {
  const ext = uri.split(".").pop()!.toLowerCase();
  return { uri, name: file.name.replace(/\.[^.]+$/, "") + "." + ext, type: ext === "mov" ? "video/quicktime" : "video/mp4" };
}

/**
 * A Photos library video (the DM's recent strip, OSO-1444) goes as a copy the
 * app owns: the library's own file is refused once its path reaches JS. The
 * copy (an iCloud fetch, and the HDR to SDR export when it is HDR) takes the
 * first half of the bar as "converting", and is deleted after the upload, or
 * when the draft is removed (its abort ends up here too). It converts even for
 * a server that tone-maps itself: the export decides that natively, and an
 * update over the air cannot change native code (OSO-1473).
 */
async function viaCopy(
  file: LocalFile,
  onProgress: OnProgress | undefined,
  signal: AbortSignal | undefined,
  go: (copy: LocalFile, progress: OnProgress) => Promise<ApiResponse>,
): Promise<ApiResponse> {
  const copy = await copyFromLibrary(file.uri, (f) => onProgress?.(f * 0.5, "converting"), signal);
  try {
    return await go(renamed(file, copy), (f, phase) => onProgress?.(0.5 + 0.5 * f, phase));
  } finally {
    deleteQuietly(copy);
  }
}
