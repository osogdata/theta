import { unescapeAll } from "markdown-it/lib/common/utils.mjs";
import type Token from "markdown-it/lib/token.mjs";

/**
 * A BODY AS STRUCTURED BLOCKS — OSO-777.
 *
 * `bodyHtml` makes every client parse and sanitise our markup; `bodyMarkdown`
 * is not plain markdown (mentions and custom emoji are resolved at write time
 * against sets no client has). Blocks are the third form: the same parse, as
 * data. They are emitted from the markdown-it TOKEN STREAM in the one pass that
 * also produces `body_html` (`renderBody` in ./markdown.ts), never
 * reverse-engineered from the HTML, and stored beside it.
 *
 * The wire contract is `schemas/body-blocks.ts`; the rule for a client is
 * "render what you know, skip an unknown `type` but keep its children's text,
 * never throw" — which is what lets a type be added without a `bodyFormat`
 * bump. `theta-internal/plans/superpowers/specs/2026-09-23-body-blocks.md` has the decisions.
 *
 * NEVER RAW HTML. The parser runs with `html: false`, so `html_block` and
 * `html_inline` tokens do not exist here: markup a legacy Discourse body
 * carries (onebox `<aside>`, lazyYT `<div>`, `<br>`) is TEXT in the token
 * stream, escaped in `body_html` and literal in the blocks — the same words
 * the web shows. A bare URL on its own line is a paragraph holding one link;
 * link previews and YouTube are the client's, from the first link, as today.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong" | "em" | "strike" | "underline"; content: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; content: Inline[] }
  /** `userId: null` is the group-wide `@alle` (OSO-681); `name` is shown after the `@`. */
  | { type: "mention"; userId: number | null; name: string }
  /** A group CUSTOM emoji. Unicode emoji are plain `text`. */
  | { type: "emoji"; shortcode: string; url: string }
  | { type: "break" };

/** `href` when the image is the content of a link — a clickable picture. */
export type ImageBlock = { type: "image"; src: string; alt: string; href?: string | undefined };

export type Block =
  | { type: "paragraph"; content: Inline[] }
  | { type: "heading"; level: number; content: Inline[] }
  | { type: "list"; ordered: boolean; start?: number | undefined; items: Block[][] }
  | { type: "blockquote"; blocks: Block[] }
  | { type: "code"; lang: string | null; text: string }
  | { type: "rule" }
  | ImageBlock;

/**
 * THE CONTRACT'S URL RULE (schemas/body-blocks.ts): http/https/mailto for a
 * link, http/https for an image, or a SITE-RELATIVE path — one leading `/`,
 * never `//`. Stricter than the sanitizer, which also passes `www.x.dk`,
 * `#frag` and `?q=1` through as relative hrefs: a native client has no page
 * to resolve those against, so here they are text. markdown-it's validator
 * has already refused `javascript:`/`vbscript:`/`file:`/`data:`; this is the
 * allowlist half, and it matters more here than in HTML — a client renders a
 * block's `href` without a sanitizer in between.
 */
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

export function allowedUrl(url: string, schemes: readonly string[]): boolean {
  const scheme = SCHEME.exec(url);
  if (scheme) return schemes.includes((scheme[1] as string).toLowerCase());
  return url.startsWith("/") && !url.startsWith("//");
}

/** markdown-it's `renderInlineAsText`: what an image's `alt` renders as. */
export function altText(children: readonly Token[] | null): string {
  return (children ?? [])
    .map((c) =>
      c.type === "text"
        ? c.content
        : c.type === "image"
          ? altText(c.children)
          : c.type === "softbreak" || c.type === "hardbreak"
            ? "\n"
            : "",
    )
    .join("");
}

/** Drop style/link wrappers left empty by an image lifted out of them. */
function prune(nodes: Inline[]): Inline[] {
  return nodes.flatMap((n): Inline[] => {
    if (!("content" in n)) return [n];
    let content = prune(n.content);
    // A half of a wrapper split around a lifted image: the line breaks and
    // the space AT THE CUT were glue around the picture — link("y ") /
    // link(" z") — and a half left holding only glue would be an empty (for
    // a link, clickable) paragraph of its own. The wrapper's outer edges are
    // the author's, and stay.
    const glue = (c: Inline | undefined): boolean =>
      c?.type === "break" || (c?.type === "text" && !c.text.trim());
    if (CUT_START.has(n.content)) {
      while (glue(content[0])) content = content.slice(1);
      const first = content[0];
      if (first?.type === "text") content = [{ ...first, text: first.text.trimStart() }, ...content.slice(1)];
    }
    if (CUT_END.has(n.content)) {
      while (glue(content[content.length - 1])) content = content.slice(0, -1);
      const last = content[content.length - 1];
      if (last?.type === "text") content = [...content.slice(0, -1), { ...last, text: last.text.trimEnd() }];
    }
    return content.length > 0 ? [{ ...n, content }] : [];
  });
}

/** Wrapper halves `lift` produced: the one before an image, the one after. */
const CUT_END = new WeakSet<Inline[]>();
const CUT_START = new WeakSet<Inline[]>();

const STYLE: Record<string, "strong" | "em" | "strike" | "underline"> = {
  strong_open: "strong",
  em_open: "em",
  s_open: "strike",
  ins_open: "underline",
};

/**
 * An inline run -> `Inline[]`, with every markdown IMAGE kept as an
 * `ImageBlock` at the TOP level for `hoist` to split the enclosing block on.
 * One nested inside a link or emphasis splits its wrappers around it (`lift`;
 * `prune` drops a half left empty) and keeps the link as `href` — the
 * clickable picture `[![alt](src)](url)`. An image whose `src` the rule
 * refuses is its alt text.
 */
function inlines(children: readonly Token[]): (Inline | ImageBlock)[] {
  const root: (Inline | ImageBlock)[] = [];
  // A frame is the array the next node goes into. A TRANSPARENT wrapper (a
  // styling span, a link whose scheme is refused) pushes its parent's array
  // again, so its content lands one level up and its close still pops.
  const stack: (Inline | ImageBlock)[][] = [root];
  // What each frame above the root wraps (null for a transparent one), so an
  // image lifted out of the middle can close and reopen them in order.
  type Wrapper = Extract<Inline, { content: Inline[] }>;
  const wrappers: (Omit<Wrapper, "content"> | null)[] = [null];
  // The innermost open link's href ("" for one refused), for a lifted image.
  const links: string[] = [];
  const push = (node: Inline | ImageBlock): void => {
    const top = stack[stack.length - 1] as (Inline | ImageBlock)[];
    const last = top[top.length - 1];
    if (node.type === "text" && last?.type === "text") last.text += node.text;
    else top.push(node);
  };
  const open = (node: Wrapper): void => {
    push(node);
    stack.push(node.content);
    const { content: _content, ...wrapper } = node;
    wrappers.push(wrapper);
  };
  const transparent = (): void => {
    stack.push(stack[stack.length - 1] as Inline[]);
    wrappers.push(null);
  };
  const close = (): void => {
    stack.pop();
    wrappers.pop();
  };
  /**
   * An image in the MIDDLE of a link or emphasis: the wrappers close before
   * it, it goes to the top level, and they reopen after it — so the words on
   * either side keep their order and their styling, and never merge.
   */
  const lift = (image: ImageBlock): void => {
    root.push(image);
    let parent: (Inline | ImageBlock)[] = root;
    for (let d = 1; d < stack.length; d++) {
      const wrapper = wrappers[d];
      if (wrapper) {
        CUT_END.add(stack[d] as Inline[]);
        const reopened = { ...wrapper, content: [] } as Wrapper;
        CUT_START.add(reopened.content);
        parent.push(reopened);
        parent = reopened.content;
      }
      stack[d] = parent;
    }
  };

  for (let i = 0; i < children.length; i++) {
    const t = children[i] as Token;
    switch (t.type) {
      case "text":
        if (t.content) push({ type: "text", text: t.content });
        break;
      case "softbreak":
      case "hardbreak":
        push({ type: "break" });
        break;
      case "code_inline":
        push({ type: "code", text: t.content });
        break;
      case "strong_open":
      case "em_open":
      case "s_open":
      case "ins_open":
        open({ type: STYLE[t.type] as "strong", content: [] });
        break;
      case "link_open": {
        const userId = t.attrGet("data-user-id");
        if (userId != null) {
          // The mention rule's own triple: link_open, "@Label", link_close.
          const label = children[i + 1]?.content ?? "";
          push({ type: "mention", userId: Number(userId), name: label.replace(/^@/, "") });
          i += 2;
          break;
        }
        const href = t.attrGet("href") ?? "";
        const allowed = allowedUrl(href, ["http", "https", "mailto"]);
        links.push(allowed ? href : "");
        if (allowed) open({ type: "link", href, content: [] });
        else transparent();
        break;
      }
      case "span_open":
        if (t.attrGet("data-mention-all") != null) {
          push({ type: "mention", userId: null, name: "alle" });
          i += 2;
          break;
        }
        // `theta-bot-address` — styling of a DM greeting, not structure.
        transparent();
        break;
      case "link_close":
        links.pop();
        close();
        break;
      case "strong_close":
      case "em_close":
      case "s_close":
      case "ins_close":
      case "span_close":
        close();
        break;
      case "image": {
        const src = t.attrGet("src") ?? "";
        if (t.attrGet("class") === "theta-emoji") {
          push({ type: "emoji", shortcode: t.content.replace(/^:|:$/g, ""), url: src });
          break;
        }
        const alt = altText(t.children);
        if (!allowedUrl(src, ["http", "https"])) {
          if (alt) push({ type: "text", text: alt });
          break;
        }
        const href = links[links.length - 1];
        lift({ type: "image", src, alt, ...(href ? { href } : {}) });
        break;
      }
      default:
        // Nothing else reaches here from this parser's rule set; if a future
        // rule does, its words survive as text rather than vanish.
        if (t.content) push({ type: "text", text: t.content });
    }
  }
  return root;
}

/**
 * A paragraph (or heading) with images in it -> the paragraph split around
 * each image. `image` is a BLOCK in the contract because that is how a client
 * lays one out; markdown puts it inline. The line breaks at a split, and a
 * segment that is only whitespace, were the glue around the image, and go.
 */
function hoist(nodes: (Inline | ImageBlock)[], wrap: (content: Inline[]) => Block): Block[] {
  const out: Block[] = [];
  let run: Inline[] = [];
  const flush = (split: boolean): void => {
    run = prune(run);
    if (split) {
      while (run[0]?.type === "break") run.shift();
      while (run[run.length - 1]?.type === "break") run.pop();
    }
    // Never an empty paragraph: nothing, or only whitespace, is no block.
    if (run.some((n) => n.type !== "text" || n.text.trim())) out.push(wrap(run));
    run = [];
  };
  const split = nodes.some((n) => n.type === "image");
  for (const node of nodes) {
    if (node.type === "image") {
      flush(true);
      out.push(node);
    } else run.push(node);
  }
  flush(split);
  return out;
}

/** The markdown-it token stream of one body -> its blocks. */
export function toBlocks(tokens: readonly Token[]): Block[] {
  let i = 0;
  const content = (): (Inline | ImageBlock)[] => {
    // `*_open`, then the `inline` token, then `*_close`.
    const inline = tokens[i] as Token;
    i += 2;
    return inlines(inline.children ?? []);
  };
  const until = (close: string | null): Block[] => {
    const out: Block[] = [];
    while (i < tokens.length) {
      const t = tokens[i++] as Token;
      if (t.type === close) return out;
      switch (t.type) {
        case "paragraph_open":
          out.push(...hoist(content(), (c) => ({ type: "paragraph", content: c })));
          break;
        case "heading_open": {
          const level = Number(t.tag.slice(1));
          out.push(...hoist(content(), (c) => ({ type: "heading", level, content: c })));
          break;
        }
        case "bullet_list_open":
        case "ordered_list_open": {
          const ordered = t.type === "ordered_list_open";
          const items: Block[][] = [];
          while (tokens[i]?.type === "list_item_open") {
            i++;
            items.push(until("list_item_close"));
          }
          i++; // the list's own close
          const start = Number(t.attrGet("start") ?? 1);
          out.push({ type: "list", ordered, ...(ordered && start !== 1 ? { start } : {}), items });
          break;
        }
        case "blockquote_open":
          out.push({ type: "blockquote", blocks: until("blockquote_close") });
          break;
        case "fence":
        case "code_block": {
          // markdown-it's own reading of the info string (renderer `fence`),
          // so `lang` is exactly the `language-*` class `body_html` carries.
          const lang = t.type === "fence" ? unescapeAll(t.info).trim().split(/\s+/)[0] : "";
          out.push({ type: "code", lang: lang || null, text: t.content.replace(/\n$/, "") });
          break;
        }
        case "hr":
          out.push({ type: "rule" });
          break;
      }
    }
    return out;
  };
  return until(null);
}

/* blocks -> HTML */

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inlineMarkup(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case "text":
          return esc(n.text);
        case "strong":
          return `<strong>${inlineMarkup(n.content)}</strong>`;
        case "em":
          return `<em>${inlineMarkup(n.content)}</em>`;
        case "strike":
          return `<s>${inlineMarkup(n.content)}</s>`;
        case "underline":
          return `<ins>${inlineMarkup(n.content)}</ins>`;
        case "code":
          return `<code>${esc(n.text)}</code>`;
        case "link":
          return `<a href="${esc(n.href)}">${inlineMarkup(n.content)}</a>`;
        case "mention":
          return n.userId == null
            ? `<span class="mention mention-all" data-mention-all="true">@${esc(n.name)}</span>`
            : `<a href="/profil/${n.userId}" class="mention" data-user-id="${n.userId}">@${esc(n.name)}</a>`;
        case "emoji":
          return `<img src="${esc(n.url)}" class="theta-emoji" alt=":${esc(n.shortcode)}:" title=":${esc(n.shortcode)}:">`;
        case "break":
          return "<br>\n";
      }
    })
    .join("");
}

/**
 * Blocks -> the markup markdown-it would have produced for them, UNSANITIZED.
 * `blocksToHtml` in ./markdown.ts runs it through the same sanitizer as
 * `body_html`, which is what makes the two comparable (tools/body-blocks).
 *
 * A list item's paragraphs render TIGHT (no `<p>`) always: whether markdown-it
 * wrapped them depends on blank lines in the source, which is spacing, not
 * structure, and is not carried. The audit normalises it on both sides.
 */
export function blocksToMarkup(blocks: readonly Block[], tight = false): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case "paragraph":
          return tight ? `${inlineMarkup(b.content)}\n` : `<p>${inlineMarkup(b.content)}</p>\n`;
        case "heading":
          return `<h${b.level}>${inlineMarkup(b.content)}</h${b.level}>\n`;
        case "list": {
          const tag = b.ordered ? "ol" : "ul";
          const start = b.start != null ? ` start="${b.start}"` : "";
          const items = b.items.map((item) => `<li>${blocksToMarkup(item, true)}</li>\n`).join("");
          return `<${tag}${start}>\n${items}</${tag}>\n`;
        }
        case "blockquote":
          return `<blockquote>\n${blocksToMarkup(b.blocks)}</blockquote>\n`;
        case "code": {
          const cls = b.lang ? ` class="language-${esc(b.lang)}"` : "";
          return `<pre><code${cls}>${esc(b.text)}${b.text ? "\n" : ""}</code></pre>\n`;
        }
        case "rule":
          return "<hr>\n";
        case "image": {
          const img = `<img src="${esc(b.src)}" alt="${esc(b.alt)}">`;
          return `<p>${b.href ? `<a href="${esc(b.href)}">${img}</a>` : img}</p>\n`;
        }
      }
    })
    .join("");
}
