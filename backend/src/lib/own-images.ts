import { allowedUrl, type Block, type Inline } from "./body-blocks.ts";
import { config } from "../config.ts";
import { appUrl } from "../modules/mail/templates.ts";

/**
 * PICTURES IN A BODY ONLY FROM THETA'S OWN MEDIA (OSO-2213).
 *
 * A body is read by everyone who opens it, and every `<img>` in it is fetched
 * by the reader's browser or app the moment it is drawn. So a picture in a
 * body is shown only when its address is one of Theta's own media sources;
 * any other becomes a plain link to that address (`imageAsLink`), so nothing
 * the author wrote is lost and nothing is fetched until the reader asks.
 *
 * Twice, one rule:
 *  - WRITE TIME, the markdown-it rule in ./markdown.ts, so `body_html` and
 *    `body_blocks` are stored that way;
 *  - READ TIME, `ownImagesHtml` / `ownImagesBlocks` below, in every serializer
 *    that serves a stored body, for a body written before the rule existed.
 *    On the server, so every client — every installed app version included —
 *    gets it without a change of its own.
 *
 * Uploads are not in this question: an attachment is a row, drawn from the
 * attachments list, never from the body.
 */

/**
 * Paths on our own origin that answer with media and nothing else. NOT every
 * path on the origin: a same-origin address can still do things when fetched
 * as a picture (`/api/v1/me/verifications/…/start` redirects,
 * `/api/v1/link-previews/image` fetches a URL it is given).
 *
 *   /api/v1/media/   the media route — uploads and custom emoji as served
 *   /theta/media/    the stored encoding of a custom emoji (modules/media/url.ts)
 *   /uploads/        the compatibility path migrated bodies name (routes/compat-uploads.ts)
 */
const MEDIA_PATHS = ["/api/v1/media/", "/theta/media/", "/uploads/"];

/**
 * Ours: a media path on `FRONTEND_URL`'s origin (or one of
 * `OWN_IMAGE_LEGACY_ORIGINS`), or anything under `UPLOADS_PUBLIC_BASE_URL`,
 * the upload CDN. Only two spellings are judged at all: a site-relative path
 * (`/…`; `kort.png` would resolve against whichever page draws it) and
 * `http(s)://host/…` — a URL parser also reads `https:/host/…`, one slash.
 */
export function isOwnImageSrc(src: string): boolean {
  // A URL parser drops tabs and newlines and reads `\` as `/`, so those are
  // refused before parsing (as the app's `ownPath`).
  if (/[\u0000-\u001f\u007f\\]/.test(src)) return false;
  if (!/^https?:\/\//i.test(src) && !/^\/(?!\/)/.test(src)) return false;
  const own = ownSources();
  const u = parse(src, own.site);
  if (!u || u.username || u.password) return false;
  // `pathname` is the parsed one, so `/uploads/../api/…` is judged as `/api/…`.
  if (own.origins.includes(u.origin)) return MEDIA_PATHS.some((p) => u.pathname.startsWith(p));
  return !!own.cdn && u.origin === own.cdn.origin && u.pathname.startsWith(own.cdn.path);
}

/** The configured sources, parsed once per `config()` (a new one after `resetConfig`). */
let memo: { cfg: ReturnType<typeof config>; site: string; origins: string[]; cdn: { origin: string; path: string } | null } | null = null;

function ownSources(): NonNullable<typeof memo> {
  const cfg = config();
  if (memo?.cfg === cfg) return memo;
  const cdn = cfg.uploadsPublicBase ? parse(cfg.uploadsPublicBase) : null;
  // The site's origin through the one accessor (`appUrl`, mail.test.ts).
  const site = appUrl();
  memo = {
    cfg,
    site,
    origins: [site, ...cfg.ownImageLegacyOrigins].flatMap((o) => parse(o)?.origin ?? []),
    cdn: cdn ? { origin: cdn.origin, path: `${cdn.pathname.replace(/\/+$/, "")}/` } : null,
  };
  return memo;
}

function parse(url: string, base?: string): URL | null {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

/**
 * What a picture that is not ours becomes, in blocks: a link to its address
 * reading its alt text (the address when there is none). Inside a link, or
 * when its address is no link either (`data:`), just its words.
 */
export function imageAsLink(src: string, alt: string, inLink: boolean): Inline | null {
  const linkable = allowedUrl(src, ["http", "https"]);
  const words = alt || (linkable ? src : "");
  if (!linkable || inLink) return words ? { type: "text", text: words } : null;
  return { type: "link", href: src, content: [{ type: "text", text: words }] };
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `&amp;` and the other references sanitize-html writes, back to text. */
const unesc = (s: string): string =>
  s.replace(/&(lt|gt|quot|#39|amp);/g, (_m, e: string) => ({ lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" })[e]!);

/**
 * A stored body's HTML with every picture that is not ours turned into the
 * link the write-time rule makes (or, `words`, into its words alone — a poll
 * option, drawn inside a button, cannot hold a link). A picture that stays
 * loses any `srcset`, which old bodies may carry and nothing checks.
 * Deterministic, and a body with no `<img` comes back as the same string.
 */
export function ownImagesHtml(html: string, options?: { words?: boolean }): string;
export function ownImagesHtml(html: null, options?: { words?: boolean }): null;
export function ownImagesHtml(html: string | null, options?: { words?: boolean }): string | null;
export function ownImagesHtml(html: string | null, options: { words?: boolean } = {}): string | null {
  if (html == null || !/<img\b/i.test(html)) return html;
  let inLink = 0;
  return html.replace(/<a\b[^>]*>|<\/a\s*>|<img\b[^>]*>/gi, (tag) => {
    if (!/^<img/i.test(tag)) {
      inLink = Math.max(0, inLink + (tag[1] === "/" ? -1 : 1));
      return tag;
    }
    const rawSrc = /\ssrc="([^"]*)"/i.exec(tag)?.[1];
    // A character reference other than the ones sanitize-html writes is
    // refused, not decoded: `&sol;&sol;elsewhere` reads as `//elsewhere`.
    const src = rawSrc == null || /&(?!(?:lt|gt|quot|#39|amp);)(?:#|[a-z][a-z0-9]*;)/i.test(rawSrc) ? null : unesc(rawSrc);
    if (src != null && isOwnImageSrc(src)) return tag.replace(/\ssrcset\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    const alt = unesc(/\salt="([^"]*)"/i.exec(tag)?.[1] ?? "");
    const node = imageAsLink(src ?? "", alt, inLink > 0 || !!options.words);
    if (!node) return "";
    if (node.type !== "link") return esc((node as { text: string }).text);
    // As the sanitizer decorates an external link (./markdown.ts `transformTags`).
    const external = /^https?:\/\//i.test(node.href) ? ' rel="nofollow ugc noopener" target="_blank"' : "";
    return `<a href="${esc(node.href)}"${external}>${esc(alt || node.href)}</a>`;
  });
}

/**
 * `ownImagesHtml` for a body's blocks: an `image` block that is not ours
 * becomes a paragraph holding its link — a linked picture's link reading the
 * picture's words, as the write-time rule renders `[![alt](src)](href)`.
 * An unchanged body comes back as the same object.
 */
export function ownImagesBlocks(blocks: Block[] | null): Block[] | null {
  if (blocks == null || !hasImage(blocks)) return blocks;
  let changed = false;
  const walk = (list: Block[]): Block[] =>
    list.flatMap((b): Block[] => {
      if (b.type === "image") {
        if (isOwnImageSrc(b.src)) return [b];
        changed = true;
        const inner = b.href
          ? imageAsLink(b.href, b.alt || b.src, false)
          : imageAsLink(b.src, b.alt, false);
        // Nothing to say and nowhere to go: no block, as the HTML pass leaves nothing.
        return inner ? [{ type: "paragraph", content: [inner] }] : [];
      }
      if (b.type === "blockquote") return [{ ...b, blocks: walk(b.blocks) }];
      if (b.type === "list") return [{ ...b, items: b.items.map(walk) }];
      return [b];
    });
  const out = walk(blocks);
  return changed ? out : blocks;
}

function hasImage(list: readonly Block[]): boolean {
  return list.some(
    (b) =>
      b.type === "image" ||
      (b.type === "blockquote" && hasImage(b.blocks)) ||
      (b.type === "list" && b.items.some(hasImage)),
  );
}
