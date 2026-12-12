import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { THETA_URL } from "../config";
import { currentPosition, notePosition, POSITION_HEADER } from "./position";

/**
 * The app's own line to `/api/v1`, authenticated with the session token as a
 * bearer (D6: `POST /sessions` hands the same session out as the `_t` cookie
 * AND as a token; a request may present either — see `carrierToken` in
 * backend/src/auth/session.ts). No WebView is involved.
 */

export const API_BASE = `${THETA_URL}/api/v1`;

/** Shown in "Mine aktive logins" on the web, so the app's session is recognisable. */
const USER_AGENT = `Theta-app/${Constants.expoConfig?.version ?? "0"} (${Platform.OS} ${Platform.Version})`;

/**
 * The app names itself on every call (backend/src/http/client-header.ts). The
 * number is what the app can do: 2 shows the two-step screen (OSO-2226), and
 * the server refuses a sign-in into an account with two-step to an app that
 * says less (`appUpdateRequired`) rather than hand it a session it cannot use.
 */
export const THETA_CLIENT = "theta-mobile/2";

export type HttpResult = { status: number; body: unknown };

export async function apiFetch(
  path: string,
  init: { method?: string; body?: unknown; token?: string | null; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": USER_AGENT,
    // Mutations must name their client (backend/src/http/client-header.ts). A
    // bearer request does not strictly need it; sending it keeps one rule.
    "X-Theta-Client": THETA_CLIENT,
    ...init.headers,
  };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const seen = currentPosition();
  if (seen) headers[POSITION_HEADER] = seen;
  try {
    const res = await fetch(API_BASE + path, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
    notePosition(res.headers.get(POSITION_HEADER));
    const text = await res.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { status: res.status, body };
  } catch (e) {
    return { status: 0, body: String(e) };
  }
}

/** `{ error: { code } }` → the code, for mapping to a Danish message. */
export function errorCode(body: unknown): string | null {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : null;
}

/**
 * Multipart upload with progress. `fetch` in React Native reports no upload
 * progress, `XMLHttpRequest` does; and a `{ uri, name, type }` part streams the
 * file from disk, so nothing is read into JS memory.
 */
export function uploadFile(
  path: string,
  file: { uri: string; name: string; type: string },
  fields: Record<string, string>,
  opts: { token: string | null; idempotencyKey: string; onProgress?: (f: number) => void; signal?: AbortSignal },
): Promise<HttpResult> {
  return new Promise((resolve) => {
    // Removed before it started: nothing to send.
    if (opts.signal?.aborted) return resolve({ status: 0, body: "afbrudt" });
    const started = Date.now();
    const form = new FormData();
    // React Native's FormData takes a file part as { uri, name, type }.
    form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API_BASE + path);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("User-Agent", USER_AGENT);
    xhr.setRequestHeader("X-Theta-Client", THETA_CLIENT);
    xhr.setRequestHeader("Idempotency-Key", opts.idempotencyKey);
    if (opts.token) xhr.setRequestHeader("Authorization", `Bearer ${opts.token}`);
    const seen = currentPosition();
    if (seen) xhr.setRequestHeader(POSITION_HEADER, seen);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      notePosition(xhr.getResponseHeader(POSITION_HEADER));
      let body: unknown = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        body = xhr.responseText;
      }
      if (xhr.status >= 400 && xhr.status !== 429) {
        uploadProblem("failed", file, fields, started, { "upload.status": String(xhr.status), "upload.code": errorCode(body) ?? "unknown" });
      } else if (xhr.status < 300 && Date.now() - started > SLOW_UPLOAD_MS) {
        uploadProblem("slow", file, fields, started, {});
      }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => {
      uploadProblem("failed", file, fields, started, { "upload.status": "0", "upload.code": "network" });
      resolve({ status: 0, body: "network error" });
    };
    xhr.onabort = () => resolve({ status: 0, body: "afbrudt" });
    opts.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

/** An upload that took longer than this is reported even when it worked. */
const SLOW_UPLOAD_MS = 30_000;

/**
 * WHY AN UPLOAD FAILED, IN SENTRY (OSO-1759). On launch day members could not
 * set a picture and nothing said why: the server does not report a refused
 * file (4xx), and each screen only showed a message. Every failure, and every
 * upload slower than `SLOW_UPLOAD_MS`, is now one Sentry event grouped by
 * status and code, with the file's type but not its name. A cancelled upload
 * is not a failure and is not reported.
 */
function uploadProblem(
  kind: "failed" | "slow",
  file: { name: string; type: string },
  fields: Record<string, string>,
  started: number,
  tags: Record<string, string>,
) {
  let scope = "unknown";
  try {
    scope = String((JSON.parse(fields.scope ?? "{}") as { type?: unknown }).type ?? "unknown");
  } catch {
    // A scope that is not JSON is still an upload worth reporting.
  }
  Sentry.withScope((s) => {
    // A refusal the member can act on (too big, wrong type) is a warning; the server or the network failing is an error.
    const status = Number(tags["upload.status"] ?? 0);
    s.setLevel(kind === "failed" && !(status >= 400 && status < 500) ? "error" : "warning");
    s.setTags({ "upload.scope": scope, ...tags });
    s.setFingerprint([`[upload] ${kind}`, Platform.OS, ...Object.values(tags)]);
    s.setExtras({
      type: file.type,
      extension: /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "",
      ms: Date.now() - started,
      platform: Platform.OS,
    });
    Sentry.captureMessage(`[upload] ${kind}`);
  });
}
