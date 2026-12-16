/**
 * How a link in a body reads, shared by the web (`RichContent`) and the app
 * (`mobile/src/post/blocks.tsx`) — OSO-1675.
 *
 * All of it happens when the body is DRAWN. The stored body keeps what the
 * author pasted, so editing a post shows them their own link back.
 */

import { sameLinkTarget } from "./linkDetect";

/**
 * Query parameters that only tell a site where a click came from. A fixed
 * list on purpose: every parameter not on it stays, because many do real work
 * (`?v=` on YouTube, `?t=`, a search's `?q=`, GitHub's `?ref=`).
 */
const TRACKERS =
  /^(?:utm_.+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|mc_cid|mc_eid|igshid|_hsenc|_hsmi|ttclid|twclid|yclid)$/i;

/** `si` is a share tracker on these hosts only; elsewhere it may mean something. */
const SI_HOSTS = /(?:^|\.)(?:youtube\.com|youtu\.be|spotify\.com)$/i;

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname : null;
  } catch {
    return null;
  }
}

function keyOf(part: string): string {
  const raw = part.split("=")[0]!;
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

/**
 * The link without its tracking parameters. Works on the string rather than
 * through `URLSearchParams`, which would re-encode the parameters that stay;
 * a link with nothing to strip comes back exactly as it went in.
 */
export function stripTrackers(url: string): string {
  const host = hostOf(url);
  if (!host) return url;
  const hashAt = url.indexOf("#");
  const head = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const q = head.indexOf("?");
  if (q < 0) return url;
  const parts = head.slice(q + 1).split("&");
  const kept = parts.filter((part) => {
    const key = keyOf(part);
    return !TRACKERS.test(key) && !(key === "si" && SI_HOSTS.test(host));
  });
  if (kept.length === parts.length) return url;
  const query = kept.filter(Boolean).join("&");
  return head.slice(0, q) + (query ? `?${query}` : "") + hash;
}

function decoded(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

/** Past this many characters the short text is cut with "…". */
const SHORT_MAX = 40;

/** Direction overrides and control characters: never drawn, so a link cannot read backwards. */
const INVISIBLE = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A bare link as a reader wants to see it: `paulfwalsh.substack.com/p/muse`.
 * No scheme, no `www.`, no query or fragment, no trailing slash, and cut short.
 * The link itself still goes to the whole address.
 *
 * THE DOMAIN IS NEVER CUT FROM ITS END. Only the path is shortened; a host
 * too long on its own keeps its END, which is the part that says whose site
 * it is: `paypal.com.secure-login….evil.example` must not read as paypal.com.
 * For the same reason a `user@` in front of the host is not shown.
 */
export function shortLinkText(url: string): string {
  // From the string, not through `URL`, whose hostname is punycode: æbler.dk
  // would read xn--bler-uoa.dk.
  const m = url.match(/^https?:\/\/([^/?#\s]+)([^?#\s]*)/i);
  if (!m) return url;
  const clean = (s: string) => decoded(s).replace(INVISIBLE, "");
  const host = clean(m[1]!.replace(/^[^@]*@/, "").replace(/^www\./i, ""));
  const path = clean(m[2]!.replace(/\/+$/, ""));
  const shownHost = host.length > SHORT_MAX ? `…${host.slice(-(SHORT_MAX - 1))}` : host;
  const room = SHORT_MAX - shownHost.length;
  if (path.length <= room) return shownHost + path;
  return `${shownHost}${path.slice(0, Math.max(0, room - 1))}…`;
}

function bare(s: string): string {
  return decoded(s.trim())
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "")
    .toLowerCase();
}

/**
 * Is this link's text just its own address (the author pasted a URL), rather
 * than words the author chose? Only a bare link is shortened or hidden; "læs
 * her" stays as written.
 */
export function isBareLink(text: string, href: string): boolean {
  return bare(text) !== "" && bare(text) === bare(href);
}

// ---------------------------------------------------------------------------
// The web's body is rendered HTML, so the same rules run over its anchors.

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
/** An attribute value as the text it stands for: `&amp;` in the markup is one `&` in the url. */
export const unescapeHtml = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] ?? e);
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** An absolute link the author shared: not the renderer's own mention or hashtag anchors. */
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const HREF = /(?<![\w-])href=(["'])(https?:\/\/[^"']+)\1/i;
const OWN_ANCHOR = /\bclass=["'][^"']*\b(?:mention|hashtag)\b/i;
/**
 * What may follow the last link for it to count as the last thing in the
 * body: the end of a plain paragraph. Not a list item's or a quote's, which
 * would leave an empty bullet or quote bar (and the app's
 * `withoutTrailingLink` only looks at a top-level paragraph too).
 */
const NOTHING_AFTER = /^(?:\s|&nbsp;|<br\s*\/?>)*<\/p>\s*$/i;
/** The paragraph the link sat in, left empty. */
const EMPTY_LAST_P = /<p\b[^>]*>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>\s*$/i;

/** The anchor's href and text, when it is a bare shared link; else null. */
function bareAnchor(attrs: string, inner: string): string | null {
  if (OWN_ANCHOR.test(attrs) || /</.test(inner)) return null;
  const href = attrs.match(HREF)?.[2];
  if (!href) return null;
  const url = unescapeHtml(href);
  return isBareLink(unescapeHtml(inner), url) ? url : null;
}

/**
 * The body's links as they should read: trackers off every shared link's
 * `href`, and a bare link's text shortened. `hide` (a link whose card is
 * drawn under the body) removes that link when it is bare and the last thing
 * in the body: the card is then the link, and the address above it was the
 * same thing twice.
 */
export function tidyBodyLinks(html: string, hide: string | null): string {
  let out = html;
  if (hide) {
    let last: RegExpExecArray | null = null;
    for (const m of out.matchAll(ANCHOR)) last = m as RegExpExecArray;
    if (last) {
      const end = last.index + last[0].length;
      const url = bareAnchor(last[1]!, last[2]!);
      if (url && sameLinkTarget(stripTrackers(url), stripTrackers(hide)) && NOTHING_AFTER.test(out.slice(end))) {
        const before = out.slice(0, last.index).replace(/(?:\s|&nbsp;|<br\s*\/?>)+$/i, "");
        out = `${before}</p>`.replace(EMPTY_LAST_P, "");
      }
    }
  }
  return out.replace(ANCHOR, (whole, attrs: string, inner: string) => {
    if (OWN_ANCHOR.test(attrs)) return whole;
    const m = attrs.match(HREF);
    if (!m) return whole;
    const href = unescapeHtml(m[2]!);
    const clean = stripTrackers(href);
    // A function replacer, so a `$'` or `$&` in the url is not a replacement pattern.
    const cleanAttrs = clean === href ? attrs : attrs.replace(m[0], () => `href=${m[1]}${escapeHtml(clean)}${m[1]}`);
    const text = bareAnchor(attrs, inner) ? escapeHtml(shortLinkText(href)) : inner;
    return `<a${cleanAttrs}>${text}</a>`;
  });
}
