/**
 * Personal data in a query string is never logged (OSO-1342). A user's position
 * travels in `?lat=&lng=` (any path), and an address typed into the pin picker
 * in `?q=` on `/places/search` only (it can be a private home; `q` on other
 * routes is logged as before). Every place a request URL is logged goes
 * through this: the sensitive parameters are dropped, the path and every other
 * parameter are kept.
 */
const POSITION_KEYS = ["lat", "lng"];
const SENSITIVE_BY_PATH: Record<string, string[]> = { "/places/search": ["q"], "/conversations/search": ["q"] };

/** The path of a relative or absolute url, without query or fragment. */
function pathOf(url: string): string {
  const end = url.search(/[?#]/);
  const bare = end === -1 ? url : url.slice(0, end);
  return bare.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
}

/** Compared decoded: Fastify reads `%6Cat=` as `lat`. Malformed escapes are compared as written. */
export function isSensitiveKey(key: string, url: string): boolean {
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
  const kept = url
    .slice(q + 1)
    .split("&")
    .filter((p) => !isSensitiveKey(p.split("=", 1)[0]!, url));
  return kept.length ? `${url.slice(0, q)}?${kept.join("&")}` : url.slice(0, q);
}
