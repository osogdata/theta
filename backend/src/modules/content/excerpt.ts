/**
 * `body_html` -> the short plain-text `excerpt` the contract carries.
 *
 * The old serializer built this out of Discourse's `Post#excerpt`, then ran
 * four successive regexes over the result to undo what that helper had done —
 * strip the tags it had left in, strip the `[photo.jpeg]` remnants its upload
 * stripper produced, and rewrite mentions. Two of those steps are gone by
 * construction here: uploads are not in the body at all (they are
 * `post_attachments` rows), so nothing leaves a filename remnant behind.
 *
 * `next-app/components/PostCard.tsx:384` renders the excerpt ONLY when
 * `body_html` is empty, and `ImageLightbox.tsx:233` uses it as the caption of
 * an image-only post — which is exactly the case this has to get right.
 */

import { MENTION_IN_TEXT } from "./mention-text.ts";

const EXCERPT_LIMIT = 300;

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

/**
 * `body_html` as one line of plain text — every tag gone, the common entities
 * decoded, whitespace collapsed. The excerpt below and a search hit's snippet
 * (OSO-499) both start here, so a post reads the same in both.
 */
export function plainTextFromHtml(html: string): string {
  return html
    // A block boundary is a word boundary: without this, "<p>a</p><p>b</p>"
    // excerpts as "ab".
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * `body_html` as plain text that keeps its paragraphs (OSO-1192): what the App
 * API's reads send as `text`, which an app shows as the body. A block ends in
 * a blank line, a list item and a `<br>` in a line break; the source's own
 * whitespace collapses as a browser collapses it; an emoji `<img>` is its alt
 * text (`:shortcode:`); named and numeric entities are decoded. Not the
 * excerpt's one line: that stays `plainTextFromHtml`.
 */
export function plainTextWithBreaks(html: string): string {
  return html
    .replace(/\s+/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/(p|div|ul|ol|h[1-6]|blockquote|pre|tr|table)>/gi, "\n\n")
    .replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/gi, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, decodeEntity)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntity(match: string, name: string): string {
  if (name[0] === "#") {
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }
  return ENTITIES[match] ?? match;
}

export function excerptFromHtml(html: string): string | null {
  if (!html) return null;

  const text = plainTextFromHtml(html);

  if (text === "") return null;
  if (text.length <= EXCERPT_LIMIT) return text;
  return `${text.slice(0, wholeEnd(text, EXCERPT_LIMIT)).trimEnd()}…`;
}

/**
 * Plain-text excerpt from the RAW markdown — what a notification, a push and a
 * digest row show.
 *
 * From the raw, deliberately: the plugin excerpted the COOKED HTML and then
 * had to strip tags, drop `<img>` elements and rewrite mention anchors back
 * into display names, because the handle in a cooked mention is the opaque
 * numeric username (`@10177`) and it was reaching push titles and emails. The
 * raw body never had that problem.
 *
 * It lives beside `excerptFromHtml` rather than in `notifications/jobs.ts`,
 * where it used to be, because the notification PRODUCERS need it too — and a
 * producers-imports-jobs edge is what kept `jobs.ts` from importing anything
 * that reaches the producers, which the broadcast fan-out has to.
 */
export function excerpt(raw: string, length: number): string {
  const flat = flatten(raw);
  if (flat.length <= length) return flat;
  return `${flat.slice(0, wholeEnd(flat, mentionSafeEnd(flat, length - 1))).trimEnd()}…`;
}

/**
 * A cut never falls between the two halves of an emoji (a surrogate pair):
 * the half left over is not text, and Postgres refuses it in a json column —
 * the post's whole publish failed with it (THETA-APP-23).
 */
export function wholeEnd(text: string, end: number): number {
  const before = text.charCodeAt(end - 1);
  return before >= 0xd800 && before <= 0xdbff ? end - 1 : end;
}

/**
 * `excerpt` as it cut before OSO-1140: anywhere, including inside a mention.
 * Only for matching rows written back then against a recomputed excerpt
 * (`src/db/dm-jobs.ts`); nothing new is written with it.
 */
export function excerptCutAnywhere(raw: string, length: number): string {
  const flat = flatten(raw);
  return flat.length <= length ? flat : `${flat.slice(0, length - 1).trimEnd()}…`;
}

/**
 * What `/!\[[^\]]*\]\([^)]*\)/g -> ""` (images) and
 * `/\[([^\]]*)\]\([^)]*\)/g -> "$1"` (links, to their text) did, to the
 * character, in one pass. The patterns scanned from every `[` to the end of
 * the text when no `]` or `)` followed, which made a body of brackets cost
 * seconds; `excerptCutAnywhere` still has to reproduce their output exactly.
 *
 * Each `[` takes the first `]` after it, which must be followed by `(`, and
 * then the first `)` after that. Those "first after" positions only move
 * forward, so each is looked up once and reused until passed.
 */
function markdownLinks(text: string, kind: "image" | "link"): string {
  const open = kind === "image" ? "![" : "[";
  let bracket = -2; // first `]` at or after the last position asked; -1: none left
  let paren = -2;
  const firstAfter = (cached: number, ch: string, at: number) =>
    cached === -1 || cached >= at ? cached : text.indexOf(ch, at);
  let out = "";
  let copied = 0;
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    if (start === -1) break;
    bracket = firstAfter(bracket, "]", start + open.length);
    if (bracket === -1) break;
    if (text[bracket + 1] !== "(") {
      at = start + 1;
      continue;
    }
    paren = firstAfter(paren, ")", bracket + 2);
    if (paren === -1) break;
    out += text.slice(copied, start) + (kind === "link" ? text.slice(start + 1, bracket) : "");
    copied = at = paren + 1;
  }
  return out + text.slice(copied);
}

function flatten(raw: string): string {
  return markdownLinks(markdownLinks(raw, "image"), "link")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * NEVER CUT INSIDE A MENTION (OSO-1140). The bell, the push and the mail turn
 * `@[42]` into "@Anna Nielsen" AFTER the cut (`mention-text.ts`), and half a
 * token matches nothing, so a cut at 100 characters showed "@[42…". A mention
 * the cut lands inside is dropped whole, the cut moving back to before its
 * `@`; one that starts the text is kept whole instead, a few characters over,
 * rather than leaving an excerpt of nothing but the ellipsis.
 */
function mentionSafeEnd(flat: string, end: number): number {
  for (const m of flat.matchAll(MENTION_IN_TEXT)) {
    const start = m.index;
    if (start >= end) break;
    const stop = start + m[0].length;
    if (stop > end) return start > 0 ? start : stop;
  }
  return end;
}

/**
 * The excerpt length the plugin used everywhere (`Delivery#excerpt`). Here
 * rather than in the producers because `softDeleteMessage` needs it as well:
 * to find the notifications that quote a deleted message it recomputes the
 * excerpt they were written with (OSO-696).
 */
export const NOTIFICATION_EXCERPT_LENGTH = 100;
