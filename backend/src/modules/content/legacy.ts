/**
 * THE COMPOSER COMPATIBILITY LAYER — and nothing else.
 *
 * The new data model says attachments are ROWS, `is_anonymous` is a COLUMN,
 * polls are ROWS, and a post has no generated title. The FRONTEND has not been
 * ported yet, and today it sends none of that: it sends one markdown blob with
 * upload tokens inlined, an HTML comment marking anonymity, a `[poll]` block,
 * and a UUID where a title would go.
 *
 * Everything in this file exists to translate that blob ONCE, AT WRITE TIME,
 * into the structured rows the rest of the system reads. Nothing here runs on
 * a read path, and nothing here re-derives structure from rendered HTML.
 *
 * WHY IT IS ALLOWED TO EXIST AT ALL (the standing rule): each translation
 * below has a named, live call site in `next-app`, so it is reproduced
 * deliberately and recorded as debt — not invented to make an unexplained
 * behaviour match. When the composer is updated to send `attachments`,
 * `is_anonymous` and `poll` as structured fields (all three are already
 * accepted by the routes), THIS WHOLE FILE IS DELETED.
 *
 *   attachment tokens  next-app/lib/postRaw.ts (buildPostBody/parsePostBody),
 *                      components/PostComposer.tsx:111,
 *                      components/PostEditor.tsx:52
 *   anonymous marker   components/PostComposer.tsx:127
 *   UUID title         components/PostComposer.tsx:118-122
 *   poll markdown      components/PollBuilder.tsx:185 (pollToMarkdown)
 */

/**
 * One union, defined in the module that decides which kind a file IS — a token
 * parsed here and an upload row classified there have to agree about the
 * vocabulary. See `attachmentKindFor` in `src/lib/mime.ts`.
 */
import type { AttachmentKind } from "../../lib/mime.ts";
export type { AttachmentKind };

export interface ParsedAttachment {
  kind: AttachmentKind;
  /** `upload://BASE62.ext` or a plain `/uploads/...` URL. */
  url: string;
  /** The filename segment of the alt text, when the composer supplied one. */
  name: string;
}

/**
 * Markdown links and embeds: `[alt](url)` and `![alt](url)`, the alt running
 * to the first `]` and the url being anything but whitespace and parentheses.
 * The same tokens the regex `/(!)?\[([^\]]*)\]\(([^()\s]+)\)/g` finds (the
 * one the web composer used to share with this file), in the same places.
 *
 * A SCANNER, NOT THAT REGEX. The regex restarts at every `[`, and from each
 * one it reads ahead to the next `]`, so a body with many `[` and no `]` took
 * time quadratic in its length. Every `[` before a given `]` shares that `]`
 * and therefore the same outcome, so the scanner decides once per `]` and
 * reads the body once. `test/content-legacy.test.ts` pins the timing.
 */
function replaceLinkTokens(
  raw: string,
  replace: (match: string, embed: boolean, alt: string, url: string) => string,
): string {
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const open = raw.indexOf("[", from);
    if (open < 0) break;
    const close = raw.indexOf("]", open + 1);
    if (close < 0) break;
    let end = close + 2;
    if (raw[close + 1] === "(") {
      while (end < raw.length && !URL_STOP.test(raw[end]!)) end++;
    }
    if (end === close + 2 || raw[end] !== ")") {
      from = close + 1;
      continue;
    }
    const embed = open - 1 >= copied && raw[open - 1] === "!";
    const start = embed ? open - 1 : open;
    out +=
      raw.slice(copied, start) +
      replace(raw.slice(start, end + 1), embed, raw.slice(open + 1, close), raw.slice(close + 2, end));
    copied = from = end + 1;
  }
  return out + raw.slice(copied);
}
const URL_STOP = /[()\s]/;
const VIDEO_ALT = /\|\s*video\b/i;
const ATTACHMENT_ALT = /\|\s*attachment\b/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;

function kindOf(embed: boolean, alt: string, url: string): AttachmentKind | null {
  if (embed) return VIDEO_ALT.test(alt) ? "video" : "image";
  // A plain link is an attachment only when it points at an upload; otherwise
  // it is a link the author wrote and must stay in the text.
  if (ATTACHMENT_ALT.test(alt) || url.startsWith("upload://")) {
    return AUDIO_EXT.test(alt.split("|")[0] ?? "") ? "audio" : "file";
  }
  return null;
}

/** Split a composer body into the text the author wrote and its attachments. */
export function splitAttachments(raw: string): {
  text: string;
  attachments: ParsedAttachment[];
} {
  const attachments: ParsedAttachment[] = [];
  const text = replaceLinkTokens(raw, (match, embed, alt, url) => {
    const kind = kindOf(embed, alt, url);
    if (!kind) return match;
    attachments.push({ kind, url, name: (alt.split("|")[0] ?? "").trim() || url });
    return "";
  });
  return { text: tidy(text), attachments };
}

/** Collapse the whitespace the removed tokens left behind. */
function tidy(text: string): string {
  return trimLineEnds(text)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Spaces and tabs off the end of every line: what `/[ \t]+$/gm` does, by hand.
 * That regex restarts at every space of a run that does not end its line, so
 * a long run of spaces followed by a letter took quadratic time. Line breaks
 * are the four characters `$` stops before under the `m` flag.
 */
function trimLineEnds(text: string): string {
  let out = "";
  let copied = 0;
  let blank = -1; // where the current run of spaces and tabs began
  for (let i = 0; i <= text.length; i++) {
    const c = text.charCodeAt(i); // NaN past the end
    if (c === 0x20 || c === 0x09) {
      if (blank < 0) blank = i;
      continue;
    }
    if (blank >= 0 && (i === text.length || LINE_END.has(c))) {
      out += text.slice(copied, blank);
      copied = i;
    }
    blank = -1;
  }
  return out + text.slice(copied);
}
const LINE_END = new Set([0x0a, 0x0d, 0x2028, 0x2029]);

/**
 * The inverse: rebuild the markdown blob `PostEditor` round-trips through
 * `parsePostBody` -> edit -> `buildPostBody`. Without it, opening the editor on
 * a post shows no attachments and saving drops them.
 */
export function joinAttachments(
  text: string,
  attachments: { kind: AttachmentKind; url: string; name: string }[],
): string {
  const body = text.trim();
  const tokens = attachments.map((a) => attachmentToken(a)).join("\n");
  if (!tokens) return body;
  return body ? `${body}\n${tokens}` : tokens;
}

function attachmentToken(a: {
  kind: AttachmentKind;
  url: string;
  name: string;
}): string {
  if (a.kind === "image") return `![${a.name}](${a.url})`;
  if (a.kind === "video") return `![${a.name}|video](${a.url})`;
  return `[${a.name}|attachment](${a.url})`;
}

/** `upload://BASE62.ext` -> the path the uploads endpoint serves it at. */
export function shortUrlToPath(url: string): string {
  return url.startsWith("upload://")
    ? `/uploads/short-url/${url.slice("upload://".length)}`
    : url;
}

/**
 * `upload://BASE62.ext` -> the upload's sha1.
 *
 * Discourse's short url is `base62(sha1.to_i(16))`, and `uploads.sha1` is
 * carried over verbatim by the data migration, so decoding it is how an
 * attachment token written by today's composer finds tomorrow's row. It is
 * pure arithmetic — no table, no guess — and it is the only reason this
 * backend has to know the scheme existed at all.
 *
 * THIS FILE USED TO CARRY ITS OWN COPY, WITH THE ALPHABET IN THE WRONG ORDER
 * (`0-9A-Za-z` instead of Discourse's `0-9a-zA-Z`). It passed its own tests
 * because they encoded and decoded with the same wrong table; against a real
 * Discourse token it decoded to a plausible sha1 that matches no upload, so
 * every attachment on an edited legacy post would have vanished without an
 * error. `src/lib/short-url.ts` is now the only implementation. Quirk U1.
 */
export { shortUrlToSha1 } from "../../lib/short-url.ts";

/* ------------------------------------------------------------- anonymity */

const ANON_MARKER = /^<!--\s*theta:anonymous\s*-->$/;

/**
 * The composer appends `<!-- theta:anonymous -->` to the body because the old
 * backend had no other atomic way to say it — the `post_created` hook read it
 * back out. `is_anonymous` is a real column now, so the marker is consumed
 * here and never stored.
 */
export function extractAnonymousMarker(raw: string): {
  raw: string;
  anonymous: boolean;
} {
  /**
   * The marker is the LAST `<!--` of the body, followed only by whitespace.
   * Found by position rather than by an unanchored `\n*<!--…-->\s*$`, which
   * restarted at every newline of a long run of them (quadratic time).
   */
  const body = raw.trimEnd();
  const at = body.lastIndexOf("<!--");
  if (at < 0 || !ANON_MARKER.test(body.slice(at))) return { raw, anonymous: false };
  return { raw: body.slice(0, at).trimEnd(), anonymous: true };
}

/* ----------------------------------------------------------------- title */

const UUID_TITLE =
  /^(post-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{3,4}-[0-9a-f]{3,4}-[0-9a-f]{12}$/i;

/**
 * A title, or null.
 *
 * Discourse required every topic to have one, so the composer sends
 * `crypto.randomUUID()` when the author did not type a heading, and the plugin
 * kept the real heading in a separate `theta_display_title` custom field. The
 * UUID is not data; it is the shape of a constraint that no longer exists.
 * `next-app/components/PostCard.tsx:255` even guards against rendering one.
 */
export function realTitle(title: string | null | undefined): string | null {
  const trimmed = (title ?? "").trim();
  if (trimmed === "" || UUID_TITLE.test(trimmed)) return null;
  return trimmed;
}

/* ----------------------------------------------------------------- polls */

export interface ParsedPoll {
  name: string;
  type: string;
  votersVisible: boolean;
  options: string[];
}

/**
 * Every `[poll …]` block, `[/poll]` closing it: the blocks the regex
 * `/\[poll([^\]]*)\]\s*\n([\s\S]*?)\n?\[\/poll\]/gi` finds, with the same
 * `attrs` and `body`. A scanner for the reason `replaceLinkTokens` is one:
 * that regex restarted at every `[poll` and read ahead to the end of the body
 * looking for a `]` or a `[/poll]` that was not there, so many unclosed blocks
 * took quadratic time. Here every search starts where the last one stopped.
 */
function replacePollBlocks(raw: string, replace: (attrs: string, body: string) => string): string {
  const openTag = /\[poll/gi;
  const closeTag = /\[\/poll\]/gi;
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    openTag.lastIndex = from;
    const open = openTag.exec(raw);
    if (!open) break;
    const attrsEnd = raw.indexOf("]", open.index + 5);
    if (attrsEnd < 0) break;
    // `\s*\n`: the body starts after the LAST line break in the blank run.
    let bodyStart = -1;
    for (let i = attrsEnd + 1; i < raw.length && BLANK.test(raw[i]!); i++) {
      if (raw[i] === "\n") bodyStart = i + 1;
    }
    if (bodyStart < 0) {
      // Every `[poll` before this `]` would end its attributes here too.
      from = attrsEnd + 1;
      continue;
    }
    closeTag.lastIndex = bodyStart;
    const close = closeTag.exec(raw);
    if (!close) break;
    const bodyEnd =
      close.index > bodyStart && raw[close.index - 1] === "\n" ? close.index - 1 : close.index;
    out +=
      raw.slice(copied, open.index) +
      replace(raw.slice(open.index + 5, attrsEnd), raw.slice(bodyStart, bodyEnd));
    copied = from = close.index + close[0].length;
  }
  return out + raw.slice(copied);
}
const BLANK = /\s/;

/**
 * Pull `[poll name="…" type="multiple" public="true"] * a * b [/poll]` out of a
 * composer body. The block is REMOVED from the text: the poll becomes rows and
 * the client renders it from `FeedItem.polls`, so leaving the markdown in the
 * body would render it twice (which is why the old serializer had a regex to
 * strip poll HTML back out again on every read).
 */
export function extractPolls(raw: string): { raw: string; polls: ParsedPoll[] } {
  const found: ParsedPoll[] = [];
  const stripped = replacePollBlocks(raw, (attrs, body) => {
    const options = body
      .split("\n")
      .map((line) => line.replace(/^\s*[*-]\s+/, "").trim())
      .filter((line) => line !== "");
    if (options.length === 0) return "";
    found.push({
      name: attribute(attrs, "name") ?? "poll",
      type: attribute(attrs, "type") ?? "regular",
      votersVisible: attribute(attrs, "public") === "true",
      options,
    });
    return "";
  });
  return { raw: tidy(stripped), polls: found };
}

function attribute(attrs: string, key: string): string | null {
  const match = new RegExp(`${key}="([^"]*)"`).exec(attrs);
  return match?.[1] ?? null;
}
