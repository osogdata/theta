/**
 * THE RICH-TEXT BOX'S HTML AND THE POST'S MARKDOWN (OSO-1297). The editor
 * (react-native-enriched-html) holds HTML; what is kept, drafted and sent is
 * the markdown the server stores, a mention its token `@[42]` (or
 * `@[42|Lisa]`, a trimmed name, OSO-1127). A chip goes to its token and back
 * by its id, never by its name, so two people called alike stay two, and
 * `@Anna Holms` (a chip with an "s" typed after it) stays a mention, as the
 * web's `@[42]s`. Pure, so `scripts/check-rich-markdown.cjs` pins it under
 * plain node.
 *
 * ONE MARKDOWN LINE IS ONE EDITOR PARAGRAPH. The renderer reads a single
 * newline as a line break (markdown-it `breaks: true`), and the editor's
 * paragraphs are lines, so the text maps line for line: `## ` is a heading,
 * `- ` and `1. ` items, an empty line `<br>`, any other line a `<p>`. Inside a
 * line: `**fed**`, `*kursiv*`, `<ins>understreget</ins>` (the web's
 * underline), `[tekst](https://…)` and the mentions.
 *
 * NOTHING IS LOST: whatever the editor cannot hold (a nested list, a `* `
 * bullet, a code span, a list numbered 3, 5, 9, a token of nobody known)
 * stays the characters it was, as text. Every line is converted only when
 * converting it back gives the same characters; otherwise it goes in as text
 * and chips, or failing that as text. So markdown -> HTML -> markdown is the
 * identity, which the check script asserts.
 */
import type { Mention } from "../comments/mentions";
import type { Block, Inline as BlockInline } from "../post/types";

/**
 * What a body field holds (src/compose/RichField.tsx). The markdown field's
 * model: the text with `@Name` and the people picked (`toMarkdown` makes the
 * tokens). The rich-text box's: the stored markdown itself, `mentions` empty
 * (so `toMarkdown` leaves it as it is), and `labels`, the names behind its
 * tokens, for opening it again (a draft). `labels` is what tells them apart.
 */
export type Rich = { text: string; mentions: Mention[]; labels?: Mention[] };

// ---------------------------------------------------------------- markdown -> HTML

/** A mention in the editor: whose (`alle`: everyone), the name it shows, and the token's own label when it had one. */
type Chip = { id: string; name: string; label?: string };
type Unit = string | Chip;
type Inline = { t: "text"; s: string } | { t: "mention"; m: Chip } | { t: "b" | "i" | "u" | "span"; c: Inline[] } | { t: "a"; href: string; label: string };
type Line = { kind: "p" | "ul" | "empty"; c: Inline[] } | { kind: "ol"; n: number; c: Inline[] } | { kind: "h"; level: number; c: Inline[] };

/** The addresses a link may carry: the web's SAFE_HREF_RE (next-app/lib/richText/editorDom.ts). */
const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;
const HEADING = /^(#{1,6}) (.*)$/;
const BULLET = /^- (.*)$/;
const ORDERED = /^([1-9]\d{0,8})\. (.*)$/;
/** A mention token, as the server reads one (next-app/lib/richText/editorDom.ts `MENTION_TOKEN_RE`). */
const TOKEN = /@\[(\d{1,16}|alle)(?:\|([^|\]\n]{1,80}))?\]/g;

/**
 * Would a token right after `acc` lose itself on the page? The web's
 * `needsMentionBoundary` (next-app/lib/richText/editorDom.ts): after a
 * letter, a digit, `_` or `@`, or at the tail of an address. Such a token in
 * stored text stays text here; a chip written there gets a space before it.
 */
function needsBoundary(acc: string): boolean {
  if (acc === "" || /\s$/.test(acc)) return false;
  if (/[\p{L}\p{N}_@]$/u.test(acc)) return true;
  const tail = acc.split(/\s+/).pop() ?? "";
  return /(?:https?:\/\/|www\.|[\p{L}\p{N}-]+\.[a-zA-Z]{2,})[^\s]*$/u.test(tail);
}

/** The stored markdown as the editor's HTML; `labels` names the tokens' people (id -> name). Empty text is "", so the placeholder shows. */
export function markdownToHtml(md: string, labels: ReadonlyMap<string, string>): string {
  if (md === "") return "";
  const lines = readLines(md, labels);
  let html = "";
  let open: "ul" | "ol" | null = null;
  for (const l of lines) {
    const list = l.kind === "ul" || l.kind === "ol" ? l.kind : null;
    if (open && open !== list) html += `</${open}>`;
    if (list && open !== list) html += `<${list}>`;
    open = list;
    if (l.kind === "empty") html += "<br>";
    else if (l.kind === "h") html += `<h${l.level}>${inlineHtml(l.c)}</h${l.level}>`;
    else if (list) html += `<li>${inlineHtml(l.c)}</li>`;
    else html += `<p>${inlineHtml(l.c)}</p>`;
  }
  if (open) html += `</${open}>`;
  return `<html>${html}</html>`;
}

/** The markdown's lines as the editor reads them. */
function readLines(md: string, labels: ReadonlyMap<string, string>): Line[] {
  const source = md.split("\n");
  const lines: Line[] = [];
  for (const line of source) {
    const prev = lines[lines.length - 1];
    lines.push(readLine(line, labels, prev?.kind === "ol" ? prev.n + 1 : 1));
  }
  // A line straight after an item continues that item on the page (markdown's
  // lazy continuation), which an editor paragraph cannot show: the run of
  // items before it stays text. Bottom up, so the whole run goes.
  for (let i = lines.length - 2; i >= 0; i--) {
    const kind = lines[i].kind;
    if ((kind === "ul" || kind === "ol") && lines[i + 1].kind === "p") lines[i] = asText(source[i], labels);
  }
  return lines;
}

// ---------------------------------------------------------------- markdown -> blocks

/**
 * THE STORED MARKDOWN AS THE SERVER'S BLOCKS (`bodyBlocks`), for a comment
 * being sent: drawn formatted at once, not as the characters typed until the
 * server's row lands (2026-12-08). The server's renderer has `breaks: true`, so
 * lines in a row are one paragraph with breaks and an empty line ends it.
 * What the editor cannot hold stays text, as `markdownToHtml` keeps it.
 */
export function markdownToBlocks(md: string, labels: ReadonlyMap<string, string>): Block[] {
  if (md === "") return [];
  const blocks: Block[] = [];
  let paragraph: BlockInline[] | null = null;
  let list: Extract<Block, { type: "list" }> | null = null;
  for (const l of readLines(md, labels)) {
    if (l.kind === "p") {
      list = null;
      if (paragraph) paragraph.push({ type: "break" }, ...inlineBlocks(l.c));
      else {
        paragraph = inlineBlocks(l.c);
        blocks.push({ type: "paragraph", content: paragraph });
      }
      continue;
    }
    paragraph = null;
    if (l.kind === "empty") {
      list = null;
    } else if (l.kind === "h") {
      list = null;
      blocks.push({ type: "heading", level: l.level, content: inlineBlocks(l.c) });
    } else {
      const ordered = l.kind === "ol";
      if (!list || list.ordered !== ordered) {
        list = ordered ? { type: "list", ordered, start: l.kind === "ol" ? l.n : 1, items: [] } : { type: "list", ordered, items: [] };
        blocks.push(list);
      }
      list.items.push([{ type: "paragraph", content: inlineBlocks(l.c) }]);
    }
  }
  return blocks;
}

function inlineBlocks(c: Inline[]): BlockInline[] {
  return c.flatMap((n): BlockInline[] => {
    if (n.t === "text") return [{ type: "text", text: n.s }];
    if (n.t === "mention") return [{ type: "mention", userId: n.m.id === "alle" ? null : (Number(n.m.id) as Extract<BlockInline, { type: "mention" }>["userId"]), name: n.m.name }];
    if (n.t === "a") return [{ type: "link", href: n.href, content: [{ type: "text", text: n.label }] }];
    if (n.t === "span") return inlineBlocks(n.c);
    return [{ type: n.t === "b" ? "strong" : n.t === "i" ? "em" : "underline", content: inlineBlocks(n.c) }];
  });
}

/** One line: a heading, an item (an ordered one only numbered `expect`, as the editor will number it), or a paragraph. */
function readLine(line: string, labels: ReadonlyMap<string, string>, expect: number): Line {
  if (line === "") return { kind: "empty", c: [] };
  const h = HEADING.exec(line);
  const b = BULLET.exec(line);
  const o = ORDERED.exec(line);
  // An empty heading or item is text: the editor drops an empty one.
  let out: Line = { kind: "p", c: inline(line, labels) };
  if (h && h[2].trim()) out = { kind: "h", level: h[1].length, c: inline(h[2], labels) };
  else if (b && b[1].trim()) out = { kind: "ul", c: inline(b[1], labels) };
  else if (o && o[2].trim() && Number(o[1]) === expect) out = { kind: "ol", n: expect, c: inline(o[2], labels) };
  // Converted only if it comes back as the same characters.
  return lineMarkdown(out) === line ? out : asText(line, labels);
}

/** A line as text and chips, or as text alone when even the chips would not come back as written. */
function asText(line: string, labels: ReadonlyMap<string, string>): Line {
  const c: Inline[] = [];
  for (const u of units(line, labels)) {
    const last = c[c.length - 1];
    if (typeof u !== "string") c.push({ t: "mention", m: u });
    else if (last?.t === "text") last.s += u;
    else c.push({ t: "text", s: u });
  }
  const chips: Line = { kind: "p", c };
  return lineMarkdown(chips) === line ? chips : { kind: "p", c: [{ t: "text", s: line }] };
}

function lineMarkdown(l: Line): string {
  const mark = l.kind === "h" ? `${"#".repeat(l.level)} ` : l.kind === "ul" ? "- " : l.kind === "ol" ? `${l.n}. ` : "";
  return mark + inlineMarkdown(l.c, new Map(), mark);
}

/** A line's characters, each known person's token one unit, then read for bold, italic, underline and links. */
function inline(line: string, labels: ReadonlyMap<string, string>): Inline[] {
  const u = units(line, labels);
  return parse(u, 0, u.length);
}

function units(line: string, labels: ReadonlyMap<string, string>): Unit[] {
  const out: Unit[] = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    const chip = chipOf(m[1], m[2], labels, line.slice(0, m.index));
    if (!chip) continue;
    for (const ch of line.slice(last, m.index)) out.push(ch);
    out.push(chip);
    last = m.index! + m[0].length;
  }
  for (const ch of line.slice(last)) out.push(ch);
  return out;
}

/**
 * A token as a chip: a person the page knows (or `@[alle]`), not glued to
 * what is before it (the page shows that one as written). A label shows when
 * it is the first word(s) of the name, as the page shows it (`mentionShown`);
 * it rides along as written either way.
 */
function chipOf(id: string, label: string | undefined, labels: ReadonlyMap<string, string>, before: string): Chip | null {
  if (needsBoundary(before)) return null;
  if (id === "alle") return label === undefined ? { id, name: "alle" } : null;
  const full = labels.get(id);
  if (!full) return null;
  const words = full.split(/\s+/);
  const shown = label?.trim() && label.trim().split(/\s+/).every((w, i) => w === words[i]) ? label.trim() : full;
  return { id, name: shown, ...(label !== undefined ? { label } : {}) };
}

const isSpace = (u: Unit | undefined) => typeof u === "string" && /\s/.test(u);
const at = (u: Unit[], i: number, s: string) => {
  for (let k = 0; k < s.length; k++) if (u[i + k] !== s[k]) return false;
  return true;
};

function parse(u: Unit[], from: number, to: number): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", s: buf });
    buf = "";
  };
  let i = from;
  while (i < to) {
    const x = u[i];
    if (typeof x !== "string") {
      flush();
      out.push({ t: "mention", m: x });
      i++;
      continue;
    }
    if (x === "[") {
      const link = readLink(u, i, to);
      if (link) {
        flush();
        out.push(link.node);
        i = link.end;
        continue;
      }
    }
    if (at(u, i, "<ins>")) {
      const close = find(u, i + 5, to, (j) => at(u, j, "</ins>"));
      if (close > i + 5) {
        flush();
        out.push({ t: "u", c: parse(u, i + 5, close) });
        i = close + 6;
        continue;
      }
    }
    if (x === "*" && !isSpace(u[i + 1])) {
      const w = u[i + 1] === "*" ? 2 : 1;
      const close = w === 2 ? closeBold(u, i + 2, to) : closeItalic(u, i + 1, to);
      if (close > i + w) {
        flush();
        out.push({ t: w === 2 ? "b" : "i", c: parse(u, i + w, close) });
        i = close + w;
        continue;
      }
    }
    buf += x;
    i++;
  }
  flush();
  return out;
}

function find(u: Unit[], from: number, to: number, ok: (j: number) => boolean): number {
  for (let j = from; j < to; j++) if (ok(j)) return j;
  return -1;
}

/** The `**` that closes a bold opened before `from`: after a non-space, the last two of a run of stars (`***x***`). */
function closeBold(u: Unit[], from: number, to: number): number {
  if (isSpace(u[from]) || u[from] === undefined) return -1;
  for (let j = from + 1; j < to - 1; j++) {
    if (u[j] !== "*" || u[j + 1] !== "*" || isSpace(u[j - 1])) continue;
    let end = j + 2;
    while (end < to && u[end] === "*") end++;
    return end - 2;
  }
  return -1;
}

/** The `*` that closes an italic: after a non-space, skipping a bold's `**` pairs inside it. */
function closeItalic(u: Unit[], from: number, to: number): number {
  if (isSpace(u[from]) || u[from] === "*" || u[from] === undefined) return -1;
  for (let j = from + 1; j < to; j++) {
    if (u[j] !== "*") continue;
    if (j + 1 < to && u[j + 1] === "*") {
      // A bold inside: its two stars and its closing pair.
      const inner = closeBold(u, j + 2, to);
      if (inner < 0) return -1;
      j = inner + 1;
      continue;
    }
    if (!isSpace(u[j - 1])) return j;
  }
  return -1;
}

/** `[tekst](https://…)` at `i`: text only in the label (no mention: the editor cannot hold one inside a link). */
function readLink(u: Unit[], i: number, to: number): { node: Inline; end: number } | null {
  let label = "";
  let j = i + 1;
  for (; j < to && u[j] !== "]"; j++) {
    const x = u[j];
    if (typeof x !== "string" || x === "[") return null;
    if (x === "\\" && (u[j + 1] === "[" || u[j + 1] === "]" || u[j + 1] === "\\")) label += u[++j];
    else label += x;
  }
  if (j >= to || !label.trim() || u[j + 1] !== "(") return null;
  let href = "";
  let k = j + 2;
  for (; k < to && u[k] !== ")"; k++) {
    const x = u[k];
    if (typeof x !== "string" || /[\s(]/.test(x)) return null;
    href += x;
  }
  if (k >= to || !SAFE_HREF.test(href)) return null;
  const node: Inline = { t: "a", href, label };
  const source = (u.slice(i, k + 1) as string[]).join("");
  // As written, or it stays text (`[C:\x](…)` would come back escaped).
  return inlineMarkdown([node], new Map(), "") === source ? { node, end: k + 1 } : null;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Spaces the editor would fold (a line's leading ones, a run of them) go in as no-break spaces, which come back as spaces. */
const keepSpaces = (s: string) => s.replace(/^ +| {2,}/g, (run) => "\u00a0".repeat(run.length));

function inlineHtml(c: Inline[]): string {
  return c
    .map((n, idx) => {
      if (n.t === "text") return escapeHtml(idx === 0 ? keepSpaces(n.s) : n.s.replace(/ {2,}/g, (run) => "\u00a0".repeat(run.length)));
      if (n.t === "mention") return mentionTag(n.m);
      if (n.t === "a") return `<a href="${escapeHtml(n.href)}">${escapeHtml(n.label)}</a>`;
      return `<${n.t}>${inlineHtml(n.c)}</${n.t}>`;
    })
    .join("");
}

/**
 * A mention's own attributes: `id`, and `title` for a token's label. Not
 * `data-id`: the iPhone editor reads attribute names as `\w+`
 * (ios/htmlParser/HtmlParser.mm), so it kept `id` of `data-id`; and not a
 * made-up name, which the web build's sanitizer drops. `data-` ones are
 * still read.
 */
export function mentionAttributes(m: { id: string | number; label?: string }): Record<string, string> {
  return { id: String(m.id), ...(m.label !== undefined ? { title: m.label } : {}) };
}

function mentionTag(m: Chip): string {
  const attrs = Object.entries(mentionAttributes(m))
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join("");
  return `<mention text="${escapeHtml(`@${m.name}`)}" indicator="@"${attrs}>${escapeHtml(`@${m.name}`)}</mention>`;
}

// ---------------------------------------------------------------- HTML -> markdown

type Node = { tag: string; attrs: Record<string, string>; kids: Node[] } | string;

const VOID = new Set(["br", "img", "hr", "input", "meta", "link"]);
/** A mention's opening tag first, on its own terms (`mentionAttrs`); then any tag, or a comment. */
const TAG = /<mention\b([^>]*)>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|<!--[\s\S]*?-->/g;
const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** A forgiving reader for the editor's HTML (and whatever a paste left in it): a tree of tags and text. */
function readHtml(html: string): Node[] {
  const root: Node = { tag: "#root", attrs: {}, kids: [] };
  const stack = [root];
  let last = 0;
  const top = () => stack[stack.length - 1] as Exclude<Node, string>;
  for (const m of html.matchAll(TAG)) {
    if (m.index! > last) top().kids.push(decode(html.slice(last, m.index)));
    last = m.index! + m[0].length;
    if (m[1] !== undefined) {
      const node: Node = { tag: "mention", attrs: mentionAttrs(m[1]), kids: [] };
      top().kids.push(node);
      stack.push(node);
      continue;
    }
    if (!m[3]) continue; // a comment
    const tag = m[3].toLowerCase();
    if (m[2]) {
      const k = stack.map((n) => (n as Exclude<Node, string>).tag).lastIndexOf(tag);
      if (k > 0) stack.length = k;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of m[4].matchAll(ATTR)) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? "");
    const node: Node = { tag, attrs, kids: [] };
    top().kids.push(node);
    if (!VOID.has(tag) && !m[5]) stack.push(node);
  }
  if (last < html.length) top().kids.push(decode(html.slice(last)));
  return (root as Exclude<Node, string>).kids;
}

/**
 * A mention's attributes, read without trusting its quotes: the phone
 * editors write them unescaped (ios/htmlParser/HtmlParser.mm,
 * android/…/EnrichedParser.java), so `text="@Anna "Nanna" Holm"` and a
 * label with a `"` in it arrive as they are. `text` is not read at all (the
 * name is the mention's own text); the id is digits or `alle`; a label runs
 * to the quote that the next attribute, or the tag's end, follows.
 */
function mentionAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = { indicator: /\bindicator="(.)"/.exec(raw)?.[1] ?? "@" };
  const id = /(?:^|\s)(?:data-)?id\s*=\s*["']?(\d{1,16}|alle)(?![\w-])/.exec(raw)?.[1];
  if (id) attrs.id = id;
  const label = /(?:^|\s)(?:title|data-label)="([\s\S]*?)"(?=\s+[\w-]+=["']|\s*\/?$)/.exec(raw)?.[1];
  if (label !== undefined) attrs.title = decode(label);
  return attrs;
}

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" } as Record<string, string>)[e.toLowerCase()] ?? all;
  });
}

const BLOCK = /^(p|h[1-6]|ul|ol|li|blockquote|codeblock|div|pre|html|body)$/;

/** The editor's HTML as the stored markdown, and the names of the people its chips are (for opening it again). */
export function htmlToMarkdown(html: string): { markdown: string; labels: Mention[] } {
  const names = new Map<string, string>();
  const lines: { kind: "p" | "item" | "h" | "empty"; text: string }[] = [];
  const push = (kind: "p" | "item" | "h" | "empty", text: string) => {
    // Text right under a list would read as that list's last item (lazy continuation): a blank line between.
    if (kind === "p" && lines[lines.length - 1]?.kind === "item") lines.push({ kind: "empty", text: "" });
    lines.push({ kind, text });
  };
  const blocks = (nodes: Node[]) => {
    let run: Node[] = [];
    const flushRun = () => {
      // Whitespace between blocks (the phone editors write a "\n" between tags, a paste indents) is no line.
      while (run.length && typeof run[run.length - 1] === "string" && !(run[run.length - 1] as string).trim()) run.pop();
      if (run.length) for (const l of inlineMarkdown(run.map(toInline), names, "").split("\n")) push(l ? "p" : "empty", l);
      run = [];
    };
    for (const n of nodes) {
      if (typeof n === "string" || !BLOCK.test(n.tag)) {
        // A paste's <meta>, <style> and the like hold no text.
        if (typeof n !== "string" && /^(meta|link|style|script|title|head)$/.test(n.tag)) continue;
        if (!run.length && typeof n === "string" && !n.trim()) continue;
        if (!run.length && typeof n !== "string" && n.tag === "br") push("empty", "");
        else run.push(n);
        continue;
      }
      flushRun();
      if (n.tag === "p") {
        const text = inlineMarkdown(n.kids.map(toInline), names, "");
        for (const l of text.split("\n")) push(l ? "p" : "empty", l);
      } else if (/^h[1-6]$/.test(n.tag)) {
        const mark = `${"#".repeat(Number(n.tag[1]))} `;
        // One line; a trailing space stays (the web's `blockBody`), so an unchanged heading comes back unchanged.
        const text = inlineMarkdown(n.kids.map(toInline), names, mark).replace(/\s*\n\s*/g, " ");
        // An empty heading writes nothing, but it stood where a line stood.
        if (text.trim()) push("h", mark + text);
        else push("empty", "");
      } else if (n.tag === "ul" || n.tag === "ol") {
        let k = 1;
        for (const own of listItems(n)) {
          const mark = n.tag === "ol" ? `${k}. ` : "- ";
          const item = inlineMarkdown(own.map(toInline), names, mark).replace(/\s*\n\s*/g, " ");
          // An empty item is dropped, as the web's serializer drops one.
          if (!item.trim()) continue;
          push("item", mark + item);
          k++;
        }
      } else blocks(n.kids);
    }
    flushRun();
  };
  /** A list's items, a nested list's flattened into it (the editor has one level). */
  const listItems = (list: Exclude<Node, string>): Node[][] => {
    const items: Node[][] = [];
    for (const li of list.kids) {
      if (typeof li === "string" || li.tag !== "li") continue;
      const own: Node[] = [];
      const nested: Node[][] = [];
      for (const k of li.kids) {
        if (typeof k !== "string" && (k.tag === "ul" || k.tag === "ol")) nested.push(...listItems(k));
        else if (typeof k !== "string" && k.tag === "p") own.push(...(own.length ? [{ tag: "br", attrs: {}, kids: [] }] : []), ...k.kids);
        else own.push(k);
      }
      items.push(own, ...nested);
    }
    return items;
  };
  blocks(readHtml(html));
  const markdown = lines.length === 1 && lines[0].kind === "empty" ? "" : lines.map((l) => l.text).join("\n");
  return { markdown, labels: [...names].map(([id, name]) => ({ id: id === "alle" ? "alle" : Number(id), name })) };
}

function toInline(n: Node): Inline {
  if (typeof n === "string") return { t: "text", s: n };
  const kids = () => n.kids.map(toInline);
  switch (n.tag) {
    case "br":
      return { t: "text", s: "\n" };
    case "b":
    case "strong":
      return { t: "b", c: kids() };
    case "i":
    case "em":
      return { t: "i", c: kids() };
    case "u":
    case "ins":
      return { t: "u", c: kids() };
    case "a":
      return { t: "a", href: n.attrs.href ?? "", label: textOf(n) };
    case "mention": {
      const name = textOf(n).replace(/^@/, "");
      const id = n.attrs.id ?? n.attrs["data-id"];
      const label = n.attrs.title ?? n.attrs["data-label"];
      // Without an id the server takes, it is the text it shows.
      if (!name || !id || !(id === "alle" || /^\d{1,16}$/.test(id))) return { t: "text", s: textOf(n) };
      return { t: "mention", m: { id, name, ...(label !== undefined ? { label } : {}) } };
    }
    case "img":
      return { t: "text", s: "" };
    default:
      return { t: "span", c: kids() };
  }
}

function textOf(n: Node): string {
  if (typeof n === "string") return n;
  if (n.tag === "br") return "\n";
  return n.kids.map(textOf).join("");
}

/**
 * Inline nodes as markdown; each chip its token, its name noted in `names`.
 * `acc` is the line written so far, for a chip's boundary space (the web's
 * serializer threads it the same way). Spaces at a mark's edge go outside it
 * (`**fed** `, not `**fed **`, which is not bold); two marks meeting star to
 * star get a zero-width space between, as the web's serializer does, or
 * `**a***b*` would read as one run.
 */
function inlineMarkdown(c: Inline[], names: Map<string, string>, acc: string): string {
  let out = "";
  const add = (chunk: string) => {
    if (out.endsWith("*") && chunk.startsWith("*")) out += "\u200b";
    out += chunk;
  };
  for (const n of c) {
    if (n.t === "text") add(n.s.replace(/\u00a0/g, " "));
    else if (n.t === "mention") {
      const { id, name, label } = n.m;
      // The longest name per id: a trimmed chip must not stand in for the full name.
      if (id !== "alle" && name.length > (names.get(id)?.length ?? 0)) names.set(id, name);
      if (id === "alle") names.set(id, "alle");
      add(`${needsBoundary(acc + out) ? " " : ""}@[${id}${label !== undefined ? `|${label}` : ""}]`);
    } else if (n.t === "a") {
      const label = n.label.replace(/\u00a0/g, " ");
      const bare = n.href.replace(/^https?:\/\//i, "").replace(/^mailto:/i, "");
      // Not a link the page would keep, or one typed as its address (the editor links those itself; the page will too).
      if (!label.trim() || !SAFE_HREF.test(n.href) || label === n.href || label === bare) add(label);
      else {
        const text = label.replace(/\\(?=[[\]\\]|$)|[[\]]/g, (ch) => `\\${ch}`);
        const url = n.href.replace(/[\s()]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
        add(`[${text}](${url})`);
      }
    } else if (n.t === "span") add(inlineMarkdown(n.c, names, acc + out));
    else {
      const inner = inlineMarkdown(n.c, names, acc + out);
      const [open, close] = n.t === "b" ? ["**", "**"] : n.t === "i" ? ["*", "*"] : ["<ins>", "</ins>"];
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
      add(m[2] ? `${m[1]}${open}${m[2]}${close}${m[3]}` : inner);
    }
  }
  return out;
}

/**
 * What was typed as a link's address, as one the page keeps, or null: the
 * web's link form (next-app/components/RichTextLinkForm.tsx `normalizeHref`),
 * which is not importable here. "ogtal.dk" gains its `https://`, an e-mail
 * address its `mailto:`, any other scheme (`javascript:`) is refused. A host
 * is required by pattern, not `new URL`, whose React Native polyfill lacks `hostname`.
 */
export function linkHref(input: string): string | null {
  const url = input.trim();
  if (!url || /\s/.test(url)) return null;
  const href = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : /^[^/@]+@[^/@]+\.[^/@]+$/.test(url) ? `mailto:${url}` : `https://${url}`;
  return /^https?:\/\/[^/?#\s]+/i.test(href) || /^mailto:.+/i.test(href) ? href : null;
}

// ---------------------------------------------------------------- typing into the HTML

/**
 * The editor's plain text as its selection counts it: each paragraph,
 * heading or item its text, one "\n" between them (the library's own model,
 * react-native-enriched-html web/nativeMappers/positionMapping.ts). `insertText` uses
 * it to find where a caret is; the caller compares it with the editor's own.
 */
export function plainText(html: string): string {
  return textBlocks(readHtml(html))
    .map((b) => (b ? b.kids.map(textOf).join("") : ""))
    .join("\n");
}

/**
 * `s` (an emoji) typed at `at` in the editor's text: the new HTML. The editor
 * has no "insert text" of its own, so the HTML is rewritten and set again.
 * Past the end it goes at the end.
 */
export function insertText(html: string, at: number, s: string): string {
  const tree = readHtml(html);
  const blocks = textBlocks(tree);
  let pos = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const len = b ? b.kids.map(textOf).join("").length : 0;
    if (at <= pos + len || i === blocks.length - 1) {
      if (b) spliceInto(b.kids, Math.min(at - pos, len), s);
      // An empty line (`<br>`) becomes a paragraph holding it.
      else replaceBr(tree, i, { tag: "p", attrs: {}, kids: [s] });
      return `<html>${writeHtml(tree.filter((n) => typeof n !== "string" || n.trim()).flatMap(unwrapRoot))}</html>`;
    }
    pos += len + 1;
  }
  return markdownToHtml(s, new Map());
}

/**
 * The HTML with each `@alle` written as text made the everyone chip again
 * (`unchip`'s undo, when a post stops being anonymous: the markdown field drew
 * every `@alle` as the mention once it was picked). Null when there is none.
 */
export function rechipAll(html: string): string | null {
  const tree = readHtml(html);
  let found = false;
  const walk = (list: Node[]) => {
    for (let k = 0; k < list.length; k++) {
      const n = list[k];
      if (typeof n !== "string") {
        if (n.tag !== "mention" && n.tag !== "a") walk(n.kids);
        continue;
      }
      // `@alle` not glued to a word before it nor followed by more of one.
      const nodes: Node[] = [];
      let from = 0;
      for (const m of n.matchAll(/@alle(?![\p{L}\p{N}_])/gu)) {
        if (/[\p{L}\p{N}_@]/u.test(n[m.index! - 1] ?? "")) continue;
        if (m.index! > from) nodes.push(n.slice(from, m.index));
        nodes.push({ tag: "mention", attrs: { indicator: "@", id: "alle" }, kids: ["@alle"] });
        from = m.index! + 5;
      }
      if (!nodes.length) continue;
      if (from < n.length) nodes.push(n.slice(from));
      found = true;
      list.splice(k, 1, ...nodes);
      k += nodes.length - 1;
    }
  };
  walk(tree);
  return found ? `<html>${writeHtml(tree.filter((n) => typeof n !== "string" || n.trim()).flatMap(unwrapRoot))}</html>` : null;
}

/** The HTML with `id`'s chips turned into the text they show (an anonymous post's @alle, which is not sent as one); null when it has none. */
export function unchip(html: string, id: string): string | null {
  const tree = readHtml(html);
  let found = false;
  const walk = (list: Node[]) => {
    for (let k = 0; k < list.length; k++) {
      const n = list[k];
      if (typeof n === "string") continue;
      if (n.tag === "mention" && (n.attrs.id ?? n.attrs["data-id"]) === id) {
        list[k] = textOf(n);
        found = true;
      } else walk(n.kids);
    }
  };
  walk(tree);
  return found ? `<html>${writeHtml(tree.filter((n) => typeof n !== "string" || n.trim()).flatMap(unwrapRoot))}</html>` : null;
}

type El = Exclude<Node, string>;

/** The text-bearing blocks in order; null for an empty line (a `<br>` between blocks). */
function textBlocks(nodes: Node[]): (El | null)[] {
  const out: (El | null)[] = [];
  for (const n of nodes) {
    if (typeof n === "string") continue;
    if (n.tag === "br") out.push(null);
    else if (n.tag === "p" || /^h[1-6]$/.test(n.tag)) out.push(n);
    else if (n.tag === "li") out.push(...(n.kids.some((k) => typeof k !== "string" && (k.tag === "p" || k.tag === "ul" || k.tag === "ol")) ? textBlocks(n.kids) : [n]));
    else if (BLOCK.test(n.tag)) out.push(...textBlocks(n.kids));
  }
  return out;
}

function replaceBr(nodes: Node[], index: number, p: El): boolean {
  let seen = 0;
  const walk = (list: Node[]): boolean => {
    for (let k = 0; k < list.length; k++) {
      const n = list[k];
      if (typeof n === "string") continue;
      if (n.tag === "br") {
        if (seen === index) return (list[k] = p), true;
        seen++;
      } else if (n.tag === "p" || /^h[1-6]$/.test(n.tag)) seen++;
      else if (n.tag === "li" && !n.kids.some((x) => typeof x !== "string" && (x.tag === "p" || x.tag === "ul" || x.tag === "ol"))) seen++;
      else if (BLOCK.test(n.tag) && walk(n.kids)) return true;
    }
    return false;
  };
  return walk(nodes);
}

/** Put `s` at `off` characters into inline nodes: into a text, never into a mention. */
function spliceInto(kids: Node[], off: number, s: string): boolean {
  for (let k = 0; k < kids.length; k++) {
    const n = kids[k];
    const len = textOf(n).length;
    if (off <= len) {
      if (typeof n === "string") return (kids[k] = n.slice(0, off) + s + n.slice(off)), true;
      if (n.tag === "mention" || n.tag === "br" || n.tag === "img") {
        if (off === 0) return kids.splice(k, 0, s), true;
      } else if (spliceInto(n.kids, off, s)) return true;
    }
    off -= len;
  }
  kids.push(s);
  return true;
}

const unwrapRoot = (n: Node): Node[] => (typeof n !== "string" && (n.tag === "html" || n.tag === "body") ? n.kids.flatMap(unwrapRoot) : [n]);

function writeHtml(nodes: Node[]): string {
  return nodes
    .map((n) => {
      if (typeof n === "string") return escapeHtml(n);
      // A mention's `text` is its own text (the editors want it; `mentionAttrs` does not keep it).
      const all = n.tag === "mention" ? { text: textOf(n), ...n.attrs } : n.attrs;
      const attrs = Object.entries(all)
        .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
        .join("");
      return VOID.has(n.tag) ? `<${n.tag}${attrs}>` : `<${n.tag}${attrs}>${writeHtml(n.kids)}</${n.tag}>`;
    })
    .join("");
}
