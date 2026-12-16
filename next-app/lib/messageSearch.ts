/**
 * SEARCH IN MESSAGE TEXT (OSO-815), the pieces the web and Native share.
 *
 * The server finds the messages (`GET /conversations/search`); the clients
 * mark the searched words where they show them: in a result's excerpt, and in
 * the found message once its conversation is open. Case-insensitive by Danish
 * rules, as the server compares; æ, ø and å stay their own letters.
 */

/**
 * THE WORDS A RESULT WAS FOUND WITH, kept in memory only (OSO-815). A result
 * opens its conversation at `?besked=<id>`; the words that mark it travel
 * here, never in the address, so they stay out of the browser's history and
 * out of any server's access log. A reload forgets them: the conversation
 * still opens at the message, unmarked.
 */
const foundWords = new Map<number, string>();

export function rememberFoundWords(messageId: number, words: string): void {
  foundWords.set(messageId, words);
}

export function foundWordsFor(messageId: number): string {
  return foundWords.get(messageId) ?? "";
}

/** A search needs this many characters, as the server does. */
export const MESSAGE_SEARCH_MIN = 2;

/** The words as the server compares them: trimmed, inner runs of space as one. */
export function searchWords(q: string): string {
  return q.trim().replace(/\s+/g, " ");
}

export interface MarkedPart {
  text: string;
  marked: boolean;
}

/**
 * `text` in runs, every place `words` occurs marked. One run, unmarked, when
 * it does not occur (or the words are too short to search for). Lowercasing
 * that changes a string's length (outside Danish) leaves it unmarked rather
 * than marking the wrong letters.
 */
export function markWords(text: string, words: string): MarkedPart[] {
  const needle = searchWords(words).toLocaleLowerCase("da");
  const folded = text.toLocaleLowerCase("da");
  if (needle.length < MESSAGE_SEARCH_MIN || folded.length !== text.length) return [{ text, marked: false }];
  const parts: MarkedPart[] = [];
  let from = 0;
  for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), marked: false });
    parts.push({ text: text.slice(at, at + needle.length), marked: true });
    from = at + needle.length;
  }
  if (from < text.length || parts.length === 0) parts.push({ text: text.slice(from), marked: false });
  return parts;
}

/** A result's excerpt in runs, from the offsets the server sent with it. */
export function markExcerpt(hit: { excerpt: string; matchStart: number; matchLength: number }): MarkedPart[] {
  const { excerpt, matchStart: at, matchLength: n } = hit;
  if (n <= 0 || at < 0 || at + n > excerpt.length) return [{ text: excerpt, marked: false }];
  return [
    { text: excerpt.slice(0, at), marked: false },
    { text: excerpt.slice(at, at + n), marked: true },
    { text: excerpt.slice(at + n), marked: false },
  ].filter((p) => p.text !== "");
}

/** A tag, quoted attribute values included (one may hold a `>`). */
const TAG = /(<(?:[^>"']|"[^"]*"|'[^']*')*>)/;
/** One character of escaped text: an entity, or a character as it is. */
const UNIT = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);|[\s\S]/gi;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

function decodeUnit(u: string): string {
  if (u.length === 1 || !u.startsWith("&")) return u;
  const name = u.slice(1, -1).toLowerCase();
  if (name.startsWith("#x")) return String.fromCodePoint(parseInt(name.slice(2), 16));
  if (name.startsWith("#")) return String.fromCodePoint(parseInt(name.slice(1), 10));
  return NAMED[name] ?? u;
}

/**
 * A message's rendered html with every place `words` occurs wrapped in
 * `<mark class="search-mark">`, in the text between tags only. The text is
 * matched as it reads, entities decoded ("Tom &amp;amp; Jerry" holds
 * "& J", never "amp"), and a mark only ever wraps whole entities. Words cut
 * by a tag (formatting inside a word) stay unmarked here; the result's
 * excerpt marks them.
 */
export function markHtml(html: string, words: string): string {
  if (searchWords(words).length < MESSAGE_SEARCH_MIN) return html;
  // A pasted address is left as it is: the web shortens it, or hides it under
  // its link card (`tidyBodyLinks`), only while the link holds plain text.
  let inLink = false;
  return html
    .split(TAG)
    .map((part) => {
      if (part.startsWith("<")) {
        if (/^<a[\s>]/i.test(part)) inLink = true;
        else if (/^<\/a>/i.test(part)) inLink = false;
        return part;
      }
      return inLink && BARE_ADDRESS.test(part.trim()) ? part : markEscaped(part, words);
    })
    .join("");
}

const BARE_ADDRESS = /^(https?:\/\/|www\.)/i;

function markEscaped(escaped: string, words: string): string {
  const units = escaped.match(UNIT) ?? [];
  const decoded = units.map(decodeUnit);
  const marked = new Array<boolean>(decoded.join("").length).fill(false);
  let at = 0;
  for (const run of markWords(decoded.join(""), words)) {
    if (run.marked) marked.fill(true, at, at + run.text.length);
    at += run.text.length;
  }
  let out = "";
  let open = false;
  at = 0;
  units.forEach((u, i) => {
    const on = marked[at] ?? false;
    if (on !== open) {
      out += on ? '<mark class="search-mark">' : "</mark>";
      open = on;
    }
    out += u;
    at += decoded[i].length;
  });
  return open ? `${out}</mark>` : out;
}
