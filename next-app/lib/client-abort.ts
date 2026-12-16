/**
 * A REQUEST THE CLIENT GAVE UP ON IS NOT OUR ERROR (Sentry THETA-APP-15).
 *
 * A phone that loses signal or leaves the page mid-POST closes the socket, and
 * Node's server rejects the half-read body with `Error: aborted` (code
 * ECONNRESET). Next hands that to `onRequestError` like any other failure,
 * so about 150 a month reached Sentry with nothing to fix. Matched narrowly:
 * the exact message, or a reset/premature-close code; nothing that merely
 * mentions "abort".
 */
export function isClientAbort(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (e == null || typeof e !== "object") return false;
  if (e.code === "ECONNRESET" || e.code === "ERR_STREAM_PREMATURE_CLOSE") return true;
  return e.message === "aborted";
}
