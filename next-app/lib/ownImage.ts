/**
 * PICTURES IN A BODY ONLY FROM THETA'S OWN HOST (OSO-2213), shared by the web
 * and the app (`mobile/src/post/blocks.tsx`).
 *
 * A picture in a body is fetched by every reader's browser or app the moment
 * it is drawn, so one on another host would tell that host who looked, and
 * when. The server turns such a picture into a link when a body is written
 * (`isOwnImageSrc` in backend/src/lib/markdown.ts, the same rule); this is for
 * a body stored before it did.
 *
 * Ours: a path on this site, or an absolute URL on its origin. Attachments
 * are not in this question: they come from the attachments list, not the body.
 */
export function isOwnImageSrc(src: string, base: string): boolean {
  // As the app's `ownPath`: a URL parser drops tabs and newlines and reads
  // `\` as `/`, so the verdict never depends on which parser runs it.
  if (/[\u0000-\u001f\u007f\\]/.test(src)) return false;
  try {
    return new URL(src, base).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

/** The web's own address, as the rest of the web spells it. */
function site(): string {
  return process.env.NEXT_PUBLIC_BASE_URL ?? "https://app.theta.dk";
}

/** A link to `href` reading `text`, both already escaped for an attribute. */
export function htmlLink(href: string, text: string): string {
  return `<a href="${href}" rel="nofollow ugc noopener" target="_blank">${text.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</a>`;
}

/**
 * Whether a `src` attribute's value, as the markup spells it, is ours. A
 * character reference other than `&amp;` is refused rather than decoded:
 * `&sol;&sol;elsewhere` is read by the browser as `//elsewhere`.
 */
export function isOwnImageAttr(src: string): boolean {
  if (/&(?!amp;)(?:#|[a-z][a-z0-9]*;)/i.test(src)) return false;
  return isOwnImageSrc(src.replace(/&amp;/g, "&"), site());
}

/**
 * Every `<img>` in a body's html that is not ours, as words: any picture a
 * link to it, reading its alt text or its address; an emoji, or a picture
 * already inside a link, just its alt text.
 */
export function foreignImagesAsLinks(html: string): string {
  if (!html.includes("<img")) return html;
  let inLink = 0;
  return html.replace(/<a\b[^>]*>|<\/a>|<img\b[^>]*>/gi, (tag) => {
    if (!/^<img/i.test(tag)) {
      inLink = Math.max(0, inLink + (tag[1] === "/" ? -1 : 1));
      return tag;
    }
    const src = /\ssrc="([^"]*)"/i.exec(tag)?.[1];
    if (src != null && isOwnImageAttr(src)) return tag;
    const alt = /\salt="([^"]*)"/i.exec(tag)?.[1] ?? "";
    const emoji = /\bclass="[^"]*\bemoji\b/i.test(tag);
    const web = src != null && /^https?:\/\//i.test(src);
    const words = alt || (web && !emoji ? src : "");
    if (!web || inLink > 0 || emoji) return words.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return htmlLink(src, words);
  });
}
