import MarkdownIt from "markdown-it";
import type { PluginSimple } from "markdown-it";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";
import type Token from "markdown-it/lib/token.mjs";
import sanitizeHtml from "sanitize-html";

import { altText, blocksToMarkup, toBlocks, type Block } from "./body-blocks.ts";
import { config } from "../config.ts";
import { displayName } from "../modules/users/display-name.ts";

/**
 * The render pipeline — body_raw -> body_html.
 *
 * Rendering happens ONCE, at write time, and `posts.body_html` is stored. The
 * old system re-derived things from the rendered HTML on every read — mentions
 * by regex, attachments by seven successive regexes in the feed serializer —
 * which is why mention notifications and mention rendering could disagree.
 * Nothing here runs on a read path.
 *
 * TWO STAGES, IN THIS ORDER, AND THE ORDER IS THE SECURITY PROPERTY:
 *
 *   1. markdown-it with `html: false`. Raw HTML in the source is escaped, not
 *      parsed. So the sanitizer is a second line of defence, not the only one.
 *   2. sanitize-html over the result, against a closed allowlist.
 *
 * WHAT THETA ACTUALLY USES (the composer is a rich-text box that emits
 * markdown; this is the construct list it can produce): paragraphs, hard line
 * breaks, bold/italic/strike, links, bullet and ordered lists, blockquotes,
 * inline code and fenced code blocks, headings, horizontal rules, images,
 * @mentions and `:custom_emoji:` shortcodes.
 *
 * Nothing here is a regex over the output. `@name` and `:shortcode:` are
 * matched by markdown-it INLINE RULES, so they
 * are invisible inside code spans, fenced blocks, link labels and URLs — the
 * four places a text regex gets wrong. Each rule only fires for entries in the
 * resolved set the caller passes in; anything else stays literal text.
 *
 * The write path is therefore:
 *
 *     const users = await resolveMentions(raw, {          // parse, then one query
 *       byIds: (ids) => contentRepo.lookupUserIds(ctx, ids),
 *     });
 *     const emoji = await customEmojiFor(ctx, groupId);
 *     const body  = renderBody(raw, { mentions: users, customEmoji: emoji });
 *     // insert post {bodyRaw: raw, bodyHtml, bodyBlocks} — both from one parse
 *     // insert post_mentions rows for `users`
 *
 * so the rows and the rendering are produced from ONE resolution, and cannot
 * drift.
 *
 * Measured against the live corpus — see tools/render-audit and the M2 report.
 * Every configuration decision below was made against all 55,049 live posts,
 * not against taste. Where we deliberately do NOT reproduce something the
 * Discourse cooker does, the reason is stated at that decision. The rule is no
 * bespoke per-diff hacks: a difference that could only be closed by a special
 * case nobody can justify stays open.
 */

/**
 * An account the caller has already resolved to a real, visible user.
 *
 * AN ID AND A LABEL, AND NOTHING ELSE — ruling O-22. `@[42]` renders as
 * "@Anna Nielsen": the id is what was written and `name` is what the reader is
 * shown. `name` is nullable because `users.name` is, and a row without one
 * renders `@Bruger 42` — the same label the rest of the product gives that
 * account (src/modules/users/display-name.ts), never a handle, because there
 * is no longer a column holding one.
 */
export interface ResolvedMention {
  id: number;
  name?: string | null;
}

/** A group custom emoji: shortcode (without colons) -> served image URL. */
export type CustomEmojiMap = ReadonlyMap<string, string>;

export interface RenderOptions {
  /** Resolved mentions. Only these are linkified. */
  mentions?: readonly ResolvedMention[];
  /**
   * The group's custom emoji. Only these shortcodes become images; every other
   * `:word:` stays literal text, which matters because the corpus is full of
   * opening hours (`10:00-21:00`) that a looser rule would eat.
   */
  customEmoji?: CustomEmojiMap;
  /**
   * Wrap this many characters at the start of the text in
   * `<span class="theta-bot-address">` — a DM that opens "Kære <navn>" to a
   * seated bot (`modules/llm-bot/address.ts`), styled for readers the way the
   * composer styled it for the writer. The caller has already matched; the
   * renderer only knows how far the greeting reaches.
   */
  botAddressLength?: number;
  /**
   * Resolve `@[alle]` — the group-wide mention (OSO-681) — into its chip.
   *
   * Like `mentions`, this is a WRITE-TIME authorization the caller has
   * already made: `composePost` sets it only when the author may moderate the
   * group (admin/moderator, `canModerate`). Unset, the token stays the
   * literal `@[alle]`, exactly as an unresolved `@[42]` stays literal — a
   * regular member gets no chip and, downstream, no fan-out.
   */
  mentionsEveryone?: boolean;
}

/**
 * `@` + handle. Deliberately matches MORE than Theta ever issued: signup used
 * to generate opaque 16-digit numeric handles, but accounts created before
 * that can contain dots and hyphens, which is why the plugin's own route
 * constraint was `/[%\w.\-]+/`. A trailing dot is excluded so "hej @niels."
 * does not capture the sentence's full stop.
 *
 * OFF THE RUNTIME PATH — see `extractMentionRefs`. Nothing on a runtime path
 * may call the handle half of this parser: `users.username` no longer exists,
 * so there is nothing left to resolve a handle against. Its one remaining
 * caller is `tools/render-audit/audit.ts`; the ETL, which is what it was
 * written for, is deleted.
 */
const MENTION_CHARS = /[\w.-]/;

function readMentionName(src: string, start: number): string | null {
  let pos = start;
  while (pos < src.length && MENTION_CHARS.test(src[pos] as string)) pos++;
  let name = src.slice(start, pos);
  while (name.endsWith(".") || name.endsWith("-")) name = name.slice(0, -1);
  return name.length > 0 ? name : null;
}

/**
 * `@[42]` — a mention by id, the only form the composer can write.
 *
 * Rulings O-21/O-22 deleted `username` from the wire and from the system.
 * People are ID-ADDRESSED: the mention dropdown hands the editor a user id and
 * a display name, it never sees a handle, and `serializeEditorToRaw` writes
 * `@[42]` (spec §1.2). Before this existed the parser only knew `@` +
 * `/[\w.-]/`, so `extractMentions("Hej @[42]")` was `[]` — the mention was
 * not linkified, no `post_mentions` row was written and the mentioned person
 * was never notified, in every migrated composer.
 *
 * This spelling and not another: `@[42]` is what §1.2 specifies and what
 * the editor already emits, and three properties make it worth keeping rather
 * than re-cutting:
 *
 *  - it starts with `@`, so it hooks the same inline rule at the same position
 *    and inherits the "must start a word" guard that keeps `mail@[42]` out;
 *  - `[42]` is INERT markdown. An unresolved id has no reference definition,
 *    so it degrades to the visible literal `@[42]` — never a broken link, and
 *    never a link to somebody else;
 *  - it needs no new sanitizer surface: the same `<a class="mention"
 *    data-user-id>` the handle form already produces.
 *
 * It is now the only form this renderer linkifies. `users.username` is
 * dropped (drizzle/0023), so there is nothing a `@niels` could be resolved
 * against: it stays literal text, links nowhere and notifies nobody. That is
 * the honest answer — the same one O-22 gave for search — and it is why the
 * ETL rewrites `@handle` to `@[id]` in `body_raw` as it migrates. A body the
 * ETL did not rewrite keeps its handle as prose.
 */
const MENTION_ID_DIGITS = /^[0-9]+$/;

/**
 * `@[alle]` — the group-wide mention (OSO-681), the ONE canonical form.
 *
 * Same bracket family as `@[42]` on purpose: it is a machine token the
 * composer writes from a chip, `[alle]` is inert markdown for any client that
 * predates it, and it hooks the same inline rule. `alle` cannot collide with
 * an id (`readMentionId` is digits-only), so the two forms stay in their own
 * lanes for free.
 */
const EVERYONE_TOKEN = "[alle]";

/** The end position after `@[alle]`, or null if this is not the everyone form. */
function readMentionEveryone(src: string, start: number): number | null {
  return src.startsWith(EVERYONE_TOKEN, start) ? start + EVERYONE_TOKEN.length : null;
}

/**
 * The rendered chip's marker attribute — the WRITE-TIME RECORD that the
 * author was allowed to say `@[alle]` (see `RenderOptions.mentionsEveryone`).
 *
 * `htmlMentionsEveryone` is how the notification producer reads that record
 * back: `publishPost` can run minutes after the compose (a post waiting on a
 * transcode, OSO-490), so the fan-out cannot take the authorization decision
 * again — it reads the one the renderer stored. Injection-safe as a substring
 * test: raw HTML is escaped upstream (`html: false`) and the sanitizer's
 * attribute allowlist means the only way `data-mention-all="true"` appears
 * UNQUOTED in `body_html` is this renderer emitting it — the same literal
 * typed into a body arrives with its quotes escaped to `&quot;`.
 */
export const MENTION_EVERYONE_MARKER = 'data-mention-all="true"';

export function htmlMentionsEveryone(html: string | null | undefined): boolean {
  return !!html && html.includes(MENTION_EVERYONE_MARKER);
}

/**
 * `@[42|Lisa]` — a mention the author trimmed to its first word(s)
 * (OSO-1127). The label is free text in the source, so it is only ever SHOWN
 * through `mentionShown`; the id is what links and notifies.
 */
const MENTION_LABEL = /^[^|\n]{1,80}$/;

/**
 * What a mention reads as: the author's trimmed label when its words are the
 * first words of the person's name, otherwise the name. A label that is not a
 * word-prefix (hand-typed, or the person was renamed) cannot put words in
 * anybody's mouth: it falls back to the name.
 */
export function mentionShown(name: string, label: string | undefined): string {
  if (!label) return name;
  const words = label.trim().split(/\s+/);
  const nameWords = name.trim().split(/\s+/);
  return words.every((w, i) => w === nameWords[i]) ? words.join(" ") : name;
}

/** The digits between `@[` and `]` (and the `|label`), or null if this is not the id form. */
function readMentionId(
  src: string,
  start: number,
): { id: number; end: number; label?: string } | null {
  if (src.charCodeAt(start) !== 0x5b /* [ */) return null;
  const close = src.indexOf("]", start + 1);
  if (close === -1) return null;
  const inner = src.slice(start + 1, close);
  const bar = inner.indexOf("|");
  const digits = bar === -1 ? inner : inner.slice(0, bar);
  const label = bar === -1 ? undefined : inner.slice(bar + 1);
  if (label !== undefined && !MENTION_LABEL.test(label)) return null;
  // No sign, no whitespace, no leading `+`: an id is digits and nothing else.
  // Bounded so a run of digits longer than any real id cannot become one.
  if (digits.length === 0 || digits.length > 16 || !MENTION_ID_DIGITS.test(digits)) return null;
  const id = Number(digits);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return { id, end: close + 1, ...(label !== undefined ? { label } : {}) };
}

/**
 * What a reader is shown for a mention: the person.
 *
 * `displayName` and not a local `name ?? id` so a nameless account reads the
 * same here as it does everywhere else in the product — one decision, one
 * place (ruling O-21).
 */
function mentionLabel(resolved: ResolvedMention): string {
  return displayName({ id: resolved.id, name: resolved.name ?? null });
}

/** The markdown-it inline rule. Runs inside the parser, never over HTML. */
const mentionPlugin: PluginSimple = (md) => {
  md.inline.ruler.before("emphasis", "theta_mention", (state, silent) => {
    const { src, pos } = state;
    if (src.charCodeAt(pos) !== 0x40 /* @ */) return false;

    // Must start a word: "email@example.com" is not a mention.
    if (pos > 0 && /[\w@]/.test(src[pos - 1] as string)) return false;

    // The ONLY form that linkifies. A `@handle` is not read here at all: it is
    // not a candidate the renderer can resolve, so it falls through to the
    // ordinary text rules and stays prose.
    const byId = readMentionId(src, pos + 1);
    if (!byId) {
      // `@[alle]` — the group-wide mention (OSO-681). A SPAN, not an anchor:
      // there is no profile to link, and PostHtml's hover-card trigger is
      // `a.mention`, so the chip styles like a mention (`.mention` class
      // utilities) without pretending to be a person. Resolves only when the
      // caller authorized it (`RenderOptions.mentionsEveryone`); otherwise it
      // falls through and stays the literal text, like an unresolved id.
      const everyoneEnd = readMentionEveryone(src, pos + 1);
      if (everyoneEnd == null || !envOf(state).thetaMentionsEveryone) return false;
      if (!silent) {
        const open = state.push("span_open", "span", 1);
        open.attrSet("class", "mention mention-all");
        open.attrSet("data-mention-all", "true");
        const text = state.push("text", "", 0);
        text.content = "@alle";
        state.push("span_close", "span", -1);
      }
      state.pos = everyoneEnd;
      return true;
    }

    const resolved = envOf(state).thetaMentionsById?.get(byId.id);
    if (!resolved) return false;

    if (!silent) {
      const open = state.push("link_open", "a", 1);
      // `/profil/{id}` is the only profile address there is (O-21a).
      open.attrSet("href", `/profil/${resolved.id}`);
      open.attrSet("class", "mention");
      open.attrSet("data-user-id", String(resolved.id));
      const text = state.push("text", "", 0);
      text.content = `@${mentionShown(mentionLabel(resolved), byId.label)}`;
      state.push("link_close", "a", -1);
    }

    state.pos = byId.end;
    return true;
  });
};

/**
 * `<ins>…</ins>` — UNDERLINE, the one HTML-shaped construct this renderer
 * parses (OSO-649).
 *
 * The composer has serialized underline as a literal `<ins>` pair since
 * OSO-313 — chosen against the old Discourse cooker, whose sanitizer kept
 * `<ins>` and stripped `<u>`. This pipeline runs `html: false`, so the pair
 * arrived as escaped text and underline never rendered at all: a comment
 * showed `<ins>SYGT</ins>` verbatim.
 *
 * A parser rule, like mentions — never raw HTML. It fires only on a `<ins>`
 * with a matching `</ins>` ahead of it in the same inline run; an unpaired
 * tag falls through and stays escaped text. The content between is tokenized
 * normally, so `***<ins>x</ins>***` nests with emphasis the way the composer
 * stacks its three toggles. A hand-TYPED pair therefore underlines too —
 * which is the behaviour the whole migrated corpus was authored under, not a
 * new liberty.
 */
const insPlugin: PluginSimple = (md) => {
  md.inline.ruler.before("emphasis", "theta_ins", (state, silent) => {
    const { src, pos } = state;
    if (src.charCodeAt(pos) !== 0x3c /* < */) return false;
    if (!src.startsWith("<ins>", pos)) return false;
    const close = src.indexOf("</ins>", pos + 5);
    if (close === -1 || close + 6 > state.posMax) return false;

    if (!silent) {
      state.push("ins_open", "ins", 1);
      const oldMax = state.posMax;
      state.pos = pos + 5;
      state.posMax = close;
      state.md.inline.tokenize(state);
      state.posMax = oldMax;
      state.push("ins_close", "ins", -1);
    }

    state.pos = close + 6;
    return true;
  });
};

/**
 * `:shortcode:` for a GROUP CUSTOM EMOJI.
 *
 * The old system did this at READ time, with a regex over the already-cooked
 * HTML, in the feed serializer
 * (`Theta::FeedItemSerializer.replace_custom_emojis`). Two consequences we do
 * not carry over: it fired inside `<pre>` and `<code>` (a fenced block showing
 * `:brosten:` got an image spliced into it), and it re-rendered every post on
 * every read against the group's CURRENT emoji map.
 *
 * Here it is a parser rule at write time, like mentions, so code blocks are
 * safe and the rendering is fixed at the moment the author wrote it. That
 * second half is a real behaviour change and is logged as such: a post written
 * before an emoji existed no longer picks it up retroactively. The composer
 * only inserts a shortcode it just showed the author in the picker, so the
 * retroactive case has no call site.
 *
 * Shortcode charset matches the plugin's own (`[a-z0-9_-]`), so migrated posts
 * resolve identically.
 */
const SHORTCODE_CHARS = /[a-z0-9_-]/;

const customEmojiPlugin: PluginSimple = (md) => {
  md.inline.ruler.before("emphasis", "theta_custom_emoji", (state, silent) => {
    const { src, pos } = state;
    if (src.charCodeAt(pos) !== 0x3a /* : */) return false;

    const map = envOf(state).thetaCustomEmoji;
    if (!map || map.size === 0) return false;

    let end = pos + 1;
    while (end < src.length && SHORTCODE_CHARS.test(src[end] as string)) end++;
    if (end === pos + 1 || src.charCodeAt(end) !== 0x3a) return false;

    const shortcode = src.slice(pos + 1, end);
    const url = map.get(shortcode);
    if (!url) return false;

    if (!silent) {
      const token = state.push("image", "img", 0);
      token.attrSet("src", url);
      token.attrSet("class", "theta-emoji");
      token.attrSet("alt", `:${shortcode}:`);
      token.attrSet("title", `:${shortcode}:`);
      // markdown-it's image renderer overwrites `alt` with the rendered
      // `children`, so the caption has to be a real token, not a string.
      const caption = new state.Token("text", "", 0);
      caption.content = `:${shortcode}:`;
      token.children = [caption];
      token.content = `:${shortcode}:`;
    }

    state.pos = end + 1;
    return true;
  });
};

interface RenderEnv {
  thetaMentionsById?: ReadonlyMap<number, ResolvedMention>;
  thetaCustomEmoji?: CustomEmojiMap;
  /** Set once from `RenderOptions.botAddressLength`; deleted once consumed. */
  thetaBotAddressLength?: number;
  /** `RenderOptions.mentionsEveryone` — the caller authorized `@[alle]`. */
  thetaMentionsEveryone?: boolean;
}

/**
 * "KÆRE <NAVN>" AS A STYLED SPAN. An inline rule like the mention rule, so it
 * runs inside the parser over source text, never over HTML — the greeting's
 * characters become ONE text token inside the span, which is what keeps a
 * bot name containing `*` or `_` literal rather than half-emphasised.
 *
 * Fires at position 0 of the first inline run only: the block parser has
 * already stripped the leading whitespace `matchAddressedBot` skipped, so the
 * greeting is exactly the first `length` characters of that run. The env
 * length is deleted on first use so a second paragraph cannot fire it again.
 */
const botAddressPlugin: PluginSimple = (md) => {
  // BEFORE `text`, not `emphasis` like the mention rule: `text` swallows a run
  // of ordinary characters in one go and "K" is one, where "@" is a
  // terminator the run stops at. Registered later, this rule never saw pos 0.
  md.inline.ruler.before("text", "theta_bot_address", (state, silent) => {
    if (silent || state.pos !== 0) return false;
    const env = envOf(state);
    const length = env.thetaBotAddressLength;
    if (!length || state.src.length < length) return false;
    delete env.thetaBotAddressLength;

    const open = state.push("span_open", "span", 1);
    open.attrSet("class", "theta-bot-address");
    const text = state.push("text", "", 0);
    text.content = state.src.slice(0, length);
    state.push("span_close", "span", -1);
    state.pos = length;
    return true;
  });
};

function envOf(state: StateInline): RenderEnv {
  return (state.env as RenderEnv | undefined) ?? {};
}

/**
 * ATTACHMENTS ARE ROWS, NOT MARKDOWN.
 *
 * Discourse encoded an upload as `![name|WxH](upload://base62.ext)`, and the
 * feed serializer then deleted those elements from the cooked HTML again on
 * every read. In this model an attachment is a `post_attachments` row, so the
 * body never carries one — and a body that still does (16 posts in the live
 * corpus, all Discourse-era) must not render as a broken link: the sanitizer
 * would drop the unknown `upload:` scheme and leave a bare `<a>` wrapping the
 * filename.
 *
 * Dropping the token is the whole fix. The upload itself is not lost; the ETL
 * turns the same reference into a `post_attachments` row.
 */
const UPLOAD_SCHEME = /^upload:\/\//i;

const dropUploadRefsPlugin: PluginSimple = (md) => {
  md.core.ruler.push("theta_drop_upload_refs", (state) => {
    for (const block of state.tokens) {
      if (block.type !== "inline" || !block.children) continue;
      block.children = stripUploadTokens(block.children);
    }
    return true;
  });
};

function stripUploadTokens(children: Token[]): Token[] {
  const out: Token[] = [];
  let dropUntilLinkClose = 0;
  for (const token of children) {
    if (dropUntilLinkClose > 0) {
      if (token.type === "link_open") dropUntilLinkClose++;
      if (token.type === "link_close") dropUntilLinkClose--;
      continue;
    }
    if (token.type === "image" && UPLOAD_SCHEME.test(token.attrGet("src") ?? "")) continue;
    if (token.type === "link_open" && UPLOAD_SCHEME.test(token.attrGet("href") ?? "")) {
      dropUntilLinkClose = 1;
      continue;
    }
    out.push(token);
  }
  return out;
}

/**
 * IMAGES ONLY FROM THETA'S OWN HOST (OSO-2213).
 *
 * A body is read by everyone who opens it, and every `<img>` in it is fetched
 * by the reader's browser or app the moment it is drawn. So a picture in a
 * body is shown only when it lives on Theta itself: a site-relative path, or
 * an absolute URL on `FRONTEND_URL`'s origin. Uploads are not in this
 * question at all — an attachment is a ROW (see above), drawn from the
 * attachments array, never from the body — and the one image this renderer
 * writes itself, a custom emoji, is `/theta/media/<id>` from `customEmojiMap`.
 * Any other image becomes a plain link to the same address, its alt text as
 * the words (the address when there is none), so nothing the author wrote is
 * lost; one inside a link is just its words, as an anchor cannot hold one.
 *
 * A TOKEN REWRITE, so `body_html` and `body_blocks` get it from the same
 * parse. The web (`next-app/lib/ownImage.ts`) and the app apply the same rule
 * when drawing a body stored before this existed.
 */
export function isOwnImageSrc(src: string, frontendUrl: string): boolean {
  // As the app's `ownPath`: a URL parser drops tabs and newlines and reads
  // `\` as `/`, so the verdict is never left to which parser runs it.
  if (/[\u0000-\u001f\u007f\\]/.test(src)) return false;
  try {
    return new URL(src, frontendUrl).origin === new URL(frontendUrl).origin;
  } catch {
    return false;
  }
}

const ownImagesOnlyPlugin: PluginSimple = (md) => {
  md.core.ruler.push("theta_own_images_only", (state) => {
    const frontendUrl = config().frontendUrl;
    for (const block of state.tokens) {
      if (block.type !== "inline" || !block.children) continue;
      const out: Token[] = [];
      let linkDepth = 0;
      for (const token of block.children) {
        if (token.type === "link_open") linkDepth++;
        if (token.type === "link_close") linkDepth--;
        const src = token.attrGet("src") ?? "";
        // An emoji's `src` is `customEmojiMap`'s, never the author's.
        if (token.type !== "image" || token.attrGet("class") === "theta-emoji" || isOwnImageSrc(src, frontendUrl)) {
          out.push(token);
          continue;
        }
        const web = /^https?:\/\//i.test(src);
        const text = new state.Token("text", "", 0);
        text.content = altText(token.children) || (web ? src : "");
        if (!web || linkDepth > 0) {
          if (text.content) out.push(text);
          continue;
        }
        const open = new state.Token("link_open", "a", 1);
        open.attrSet("href", src);
        out.push(open, text, new state.Token("link_close", "a", -1));
      }
      block.children = out;
    }
    return true;
  });
};

/**
 * The top-level domains a BARE domain or email is auto-linked for.
 *
 * linkify-it needs an allowlist here or it turns "etc." and "report.pdf" into
 * links. Discourse has the same list, as the `markdown_linkify_tlds` site
 * setting, and stage still holds its shipped default:
 *
 *     com|net|org|io|onion|co|tv|ru|cn|us|uk|me|de|fr|fi|gov
 *
 * `dk` is not in it. On a Danish-only platform that is not a decision anyone
 * made, it is a default nobody edited, and it shows in the corpus: post 922
 * writes two support addresses one line apart and Discourse linked
 * `…@gmail.com` while leaving `…@hgcgolf.dk` as text; post 971 lists five
 * Danish nature databases and linked none of them. We add `dk`. That is a
 * deliberate divergence from the old output — logged, not hidden — and it is
 * the reason the audit reports a small number of links we create and Discourse
 * did not.
 */
export const LINKIFY_TLDS = [
  "com", "net", "org", "io", "onion", "co", "tv", "ru", "cn",
  "us", "uk", "me", "de", "fr", "fi", "gov",
  // Denmark. See above. `THETA_AUDIT_NO_DK` exists so the render audit can
  // price this single decision by running the identical pipeline without it
  // (tools/render-audit/README.md); it is never set outside that harness.
  ...(process.env["THETA_AUDIT_NO_DK"] ? [] : ["dk"]),
];

const md = new MarkdownIt("default", {
  // Raw HTML in the source is ESCAPED. The sanitizer below is the backstop,
  // not the only guard.
  html: false,
  // Bare URLs become links. The composer's users paste them constantly.
  linkify: true,
  // A single newline is a <br>. Discourse behaved this way and the composer's
  // users type as if it does; without it every soft-wrapped post reflows.
  breaks: true,
  // Enables markdown-it's two typography rules; `replacements` is switched off
  // again below. See the note on `disable`.
  typographer: true,
})
  .use(mentionPlugin)
  .use(insPlugin)
  .use(customEmojiPlugin)
  .use(botAddressPlugin)
  .use(dropUploadRefsPlugin)
  .use(ownImagesOnlyPlugin);

md.linkify.tlds(LINKIFY_TLDS, false);

/**
 * `smartquotes` stays ON: Discourse cooked the entire existing corpus with it
 * (`enable_markdown_typographer = true`), so every migrated post that is
 * re-rendered from `body_raw` keeps the punctuation its author has been
 * looking at for years. It is also the larger half — 7,389 of the 11,695
 * typography hunks in the corpus are quotes and apostrophes.
 *
 * `replacements` stays OFF. It is the rule that rewrites `+-` to `±`, `--` to
 * `–`, `...` to `…` and truncates `!!!!` to `!!!`, and it does that inside
 * ordinary prose with no way to opt out. In the corpus it silently corrupts
 * content: post 863 pastes an `nvidia-smi` table and every `+---+` border
 * turns into `±---+`; post 967 signs off `-- Carsten Bonde` and gets an
 * en-dash. Cosmetic punctuation is not worth mangling what people typed, so
 * this is a divergence we take on purpose.
 */
md.disable("replacements");

/**
 * NO PIPE TABLES (OSO-777). The composer cannot write one, the stage corpus
 * renders none (0 of 7,497 `body_html` carry a `<table>`), and the block
 * contract has no table type — so the one construct that would need a new
 * block for nobody is switched off, and a pipe table stays the lines of text
 * its author typed, in `body_html` and in the blocks alike.
 */
md.disable("table");

/**
 * The sanitizer allowlist. Anything not named here is dropped, including every
 * event handler attribute and every `style`.
 */
const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: [
    "p", "br", "hr",
    // "ins" is the composer's underline, emitted by `insPlugin` — never raw
    // HTML, which stays escaped upstream of this list.
    "strong", "em", "s", "del", "b", "i", "ins",
    "a", "img",
    "ul", "ol", "li",
    "blockquote",
    "code", "pre",
    "h1", "h2", "h3", "h4", "h5", "h6",
    // Only ever emitted by `botAddressPlugin` and `mentionPlugin`'s `@[alle]`
    // chip (raw HTML is escaped, so no author can write one), and only with
    // the classes named below.
    "span",
  ],
  allowedClasses: { span: ["theta-bot-address", "mention", "mention-all"] },
  allowedAttributes: {
    a: ["href", "title", "class", "data-user-id", "rel", "target"],
    // The `@[alle]` chip's write-time authorization record — see
    // `MENTION_EVERYONE_MARKER`.
    span: ["data-mention-all"],
    img: ["src", "alt", "title", "class", "width", "height", "loading"],
    // `start` and `value` are CONTENT: a list that begins "15." renders as
    // `<ol start="15">`, and dropping the attribute renumbers the author's
    // list from 1. Four posts in the corpus were being silently renumbered
    // before this line existed.
    ol: ["start", "type"],
    li: ["value"],
    code: ["class"],
    pre: ["class"],
  },
  // No `data:` and no `javascript:`. `mailto:` stays — group organisers use it.
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["http", "https"] },
  // A relative href (`/profil/x`, `/grupper/y`) must survive: mentions and
  // internal links are the most common links in the product.
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => {
      // `rel`/`target` are for one thing: an external navigation that opens a
      // new tab. A `mailto:` has no tab to hand a window opener to and no
      // PageRank to withhold, and a relative link is our own site, so neither
      // gets decorated.
      //
      // Discourse's corpus cannot be matched here and it is not worth trying:
      // of its 10,461 external anchors, 7,185 carry no `rel` at all, 3,275
      // carry `noopener`, and exactly 1 carries what the live cooker emits
      // today. The attribute records which year a post was last baked, not
      // anything about the link. We emit one correct value always.
      const href = attribs["href"] ?? "";
      const external = /^https?:\/\//i.test(href);
      return {
        tagName,
        attribs: external
          ? { ...attribs, rel: "nofollow ugc noopener", target: "_blank" }
          : attribs,
      };
    },
  },
};

/** A body, rendered: what `posts`/`messages` store beside `body_raw`. */
export interface RenderedBody {
  bodyHtml: string;
  /** OSO-777 — the same parse as data; see src/lib/body-blocks.ts. */
  bodyBlocks: Block[];
}

/**
 * `body_raw` -> `body_html` AND `body_blocks`, from ONE parse. The only place
 * either transition happens: the HTML and the blocks are two renderings of the
 * same token stream, so they cannot disagree about what a mention resolved to.
 */
export function renderBody(raw: string, options: RenderOptions = {}): RenderedBody {
  const mentionsById = new Map<number, ResolvedMention>();
  // The rendered links are drawn from exactly the set the caller resolved and
  // wrote `post_mentions` rows for — the property that stops the rows and the
  // rendering from drifting apart.
  for (const m of options.mentions ?? []) mentionsById.set(m.id, m);

  const env: RenderEnv = { thetaMentionsById: mentionsById };
  if (options.customEmoji) env.thetaCustomEmoji = options.customEmoji;
  if (options.botAddressLength) env.thetaBotAddressLength = options.botAddressLength;
  if (options.mentionsEveryone) env.thetaMentionsEveryone = true;
  const tokens = md.parse(raw ?? "", env);
  return {
    bodyHtml: sanitizeHtml(md.renderer.render(tokens, md.options, env), SANITIZE).trim(),
    bodyBlocks: toBlocks(tokens),
  };
}

/** `renderBody` for a text that is not a stored body (poll options). */
export function renderMarkdown(raw: string, options: RenderOptions = {}): string {
  return renderBody(raw, options).bodyHtml;
}

/**
 * Blocks -> HTML through the SAME sanitizer as `body_html`, so the two can be
 * compared byte for byte (tools/body-blocks audit) — and so a client that
 * wants HTML from blocks gets markup this service would itself have served.
 */
export function blocksToHtml(blocks: readonly Block[]): string {
  return sanitizeHtml(blocksToMarkup(blocks), SANITIZE).trim();
}

/**
 * Both halves of "who does this text mention", from ONE parse.
 *
 * `userIds` are `@[42]` candidates — the only form anything in the running
 * system can resolve. `usernames` are `@handle` candidates, lowercased, AND
 * NOTHING IN THE RUNNING SYSTEM MAY USE THEM (see `extractMentions` below —
 * the ETL they were written for is gone; `tools/render-audit` is the last
 * caller).
 *
 * The two lists are kept apart and must never be merged: ten accounts in the
 * migrated corpus carried a numeric handle equal to a DIFFERENT user's id, so
 * treating an id as a name would mention the wrong person, silently, with a
 * real row and a real notification.
 *
 * Uses the SAME parser as rendering, with every candidate treated as
 * resolvable, so a name inside a code fence or a URL is not a candidate here
 * either. That shared path is what stops `post_mentions` and the rendered
 * links from disagreeing — the failure mode the old regex-over-HTML approach
 * had.
 *
 * THE WRITE PATH IS THEREFORE:
 *
 *     const users = await resolveMentions(raw, {
 *       byIds: (ids) => contentRepo.lookupUserIds(ctx, ids),
 *     });
 *     const html  = renderMarkdown(raw, { mentions: users, customEmoji });
 *     // post_mentions rows for `users`
 */
export interface MentionRefs {
  usernames: string[];
  userIds: number[];
  /** Does the source really say `@[alle]` (outside code, like the others)? */
  mentionsEveryone: boolean;
}

export function extractMentionRefs(raw: string): MentionRefs {
  const usernames = new Set<string>();
  const userIds = new Set<number>();
  let mentionsEveryone = false;
  const collect = new MarkdownIt("default", { html: false, linkify: true })
    .use((mdInstance) => {
      mdInstance.inline.ruler.before("emphasis", "theta_mention_scan", (state, silent) => {
        const { src, pos } = state;
        if (src.charCodeAt(pos) !== 0x40) return false;
        if (pos > 0 && /[\w@]/.test(src[pos - 1] as string)) return false;

        const byId = readMentionId(src, pos + 1);
        if (byId) {
          if (!silent) userIds.add(byId.id);
          state.pos = byId.end;
          return true;
        }

        // `@[alle]` is consumed by the SAME rule — behind the same word-start
        // guard above, and invisible inside code, so the scan can never find
        // an everyone-mention the renderer refuses.
        const everyoneEnd = readMentionEveryone(src, pos + 1);
        if (everyoneEnd != null) {
          if (!silent) mentionsEveryone = true;
          state.pos = everyoneEnd;
          return true;
        }


        const name = readMentionName(src, pos + 1);
        if (!name) return false;
        if (!silent) usernames.add(name.toLowerCase());
        state.pos = pos + 1 + name.length;
        return true;
      });
    });
  // As `md` does (see there): a pipe table would split `@[42|Lisa]` at its `|`.
  collect.disable("table");
  collect.linkify.tlds(LINKIFY_TLDS, false);

  collect.render(raw ?? "", {});
  return { usernames: [...usernames], userIds: [...userIds], mentionsEveryone };
}

/**
 * No runtime path may call this — ruling O-22.
 *
 * Every `@name` the source really mentions, lowercased and de-duplicated.
 * Handles ONLY — an `@[42]` is never a handle candidate.
 *
 * `users.username` and `users.username_lower` DO NOT EXIST any more
 * (drizzle/0023), so nothing can turn one of these strings into an account:
 * `contentRepo.lookupUsernames` and `dmsRepo.findUsersByUsernames` were
 * deleted with the column, `resolveMentions` is id-only, and `renderMarkdown`
 * does not read handles at all.
 *
 * It survived because migrated Discourse bodies are full of `@handle` and the
 * ETL rewrote them to `@[id]` while it still had the old handle->id map from
 * the source dump. Finding the handles was this parser's job, and doing it with
 * the same inline rule the renderer uses is what kept a handle inside a code
 * fence from being rewritten.
 *
 * It survives now because, although the ETL is deleted (the cutover ran — see
 * CONVENTIONS.md), `tools/render-audit/audit.ts` reconciles the mentions in a
 * rendered body against the ones the parser finds, and a body the migration
 * never reached still keeps its handle as prose. If render-audit goes, this
 * goes with it.
 *
 * A runtime caller gets a list of strings it has no way to resolve, silently
 * mentions nobody, and looks correct while doing it. Use `resolveMentions`
 * (src/modules/content/mentions.ts).
 */
export function extractMentions(raw: string): string[] {
  return extractMentionRefs(raw).usernames;
}

/** Every `@[id]` the source really mentions, de-duplicated, in source order. */
export function extractMentionUserIds(raw: string): number[] {
  return extractMentionRefs(raw).userIds;
}
