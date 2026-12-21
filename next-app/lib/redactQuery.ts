/**
 * A copy of the backend's rule (`backend/src/http/redact-position.ts`, which the
 * app cannot import): a position in `?lat=&lng=` (any path) and an address in
 * `?q=` on `/places/search` never leave the browser in a URL that is logged
 * (OSO-1344). Sensitive parameters are dropped; the path and the rest are kept.
 * `/begivenheder`'s `?sted=` too: it can be an address's label (OSO-2357).
 */
const POSITION_KEYS = ["lat", "lng"];
const SENSITIVE_BY_PATH: Record<string, string[]> = { "/places/search": ["q"], "/begivenheder": ["sted"] };

function pathOf(url: string): string {
  const end = url.search(/[?#]/);
  const bare = end === -1 ? url : url.slice(0, end);
  return bare.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
}

/** Compared decoded; malformed escapes are compared as written. */
function isSensitiveKey(key: string, url: string): boolean {
  let k = key;
  try {
    k = decodeURIComponent(key.replace(/\+/g, " "));
  } catch {
    // keep the raw key
  }
  if (POSITION_KEYS.includes(k)) return true;
  const path = pathOf(url).replace(/\/+$/, "");
  return Object.entries(SENSITIVE_BY_PATH).some(([p, keys]) => path.endsWith(p) && keys.includes(k));
}

export function redactQuery(url: string): string {
  const q = url.indexOf("?");
  if (q === -1) return url;
  const hash = url.indexOf("#", q);
  const query = url.slice(q + 1, hash === -1 ? undefined : hash);
  const tail = hash === -1 ? "" : url.slice(hash);
  const kept = query.split("&").filter((p) => !isSensitiveKey(p.split("=", 1)[0]!, url));
  return `${url.slice(0, q)}${kept.length ? `?${kept.join("&")}` : ""}${tail}`;
}
