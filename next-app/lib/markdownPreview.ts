import MarkdownIt from "markdown-it";
import type { MentionLabels } from "@/lib/richText/editorDom";

/**
 * A COMMENT'S TEXT FORMATTED WHILE IT IS BEING SENT.
 *
 * The server formats a body (`backend/src/lib/markdown.ts`), and its HTML
 * replaces this a round trip later. Until then the placeholder is formatted
 * the same way, so bold, lists, underline, links and line breaks do not show
 * as typed and then change. What is copied from the server: its markdown-it
 * settings, its linkify list, its `<ins>` rule and what it does to links.
 * Keep them in step. Mentions are drawn as the server draws them, from the
 * names the editor's chips showed (`mentionLabelsFromEditor`): otherwise the
 * placeholder read `@[239028854621247]` until the server's row landed. Custom
 * emoji and hashtags are the server's own rules and are left as typed here.
 *
 * `html: false` escapes anything typed as HTML, and only http(s) and mailto
 * links keep their href, so the output is safe to draw as it is. Loaded with
 * `import()` by the one caller, so it is not part of every page.
 */
const md = new MarkdownIt("default", {
  html: false,
  linkify: true,
  breaks: true,
  typographer: true,
});
md.disable("replacements");
md.disable("table");

/** The server's `LINKIFY_TLDS`: a bare domain is linked only on these. */
md.linkify.tlds(
  ["com", "net", "org", "io", "onion", "co", "tv", "ru", "cn", "us", "uk", "me", "de", "fr", "fi", "gov", "dk"],
  false,
);

/** The composer writes underline as a literal `<ins>…</ins>` pair: the server's `insPlugin`. */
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

/**
 * Links as the server's sanitizer leaves them: http(s) and mailto only, and a
 * web link opens a new tab (so tapping one in the placeholder does not leave
 * the page while the comment is being sent).
 */
md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx];
  const href = token.attrGet("href") ?? "";
  if (/^https?:\/\//i.test(href)) {
    token.attrSet("rel", "nofollow ugc noopener");
    token.attrSet("target", "_blank");
  } else if (!/^mailto:/i.test(href) && token.attrGet("class") !== "mention") {
    token.attrs = (token.attrs ?? []).filter(([name]) => name !== "href");
  }
  return self.renderToken(tokens, idx, options);
};

/**
 * `@[id]`, `@[id|label]` and `@[alle]` as the server's `mentionPlugin` renders
 * them, for the tokens the editor had a chip for. Any other token stays as
 * typed, which is also what the server does with one it cannot resolve.
 */
md.inline.ruler.before("emphasis", "theta_mention", (state, silent) => {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x40 /* @ */) return false;
  if (pos > 0 && /[\w@]/.test(src[pos - 1] as string)) return false;
  const token = /^@\[(?:([0-9]{1,16})(?:\|([^|\]\n]{1,80}))?|alle)\]/.exec(src.slice(pos, state.posMax));
  const key = token ? (token[1] ?? "alle") : "";
  const name = (state.env as { labels?: MentionLabels }).labels?.get(key);
  if (!token || !name) return false;
  if (!silent) {
    const all = key === "alle";
    const open = state.push(all ? "span_open" : "link_open", all ? "span" : "a", 1);
    if (all) {
      open.attrSet("class", "mention mention-all");
      open.attrSet("data-mention-all", "true");
    } else {
      open.attrSet("href", `/profil/${key}`);
      open.attrSet("class", "mention");
      open.attrSet("data-user-id", key);
    }
    state.push("text", "", 0).content = `@${token[2] ?? name}`;
    state.push(all ? "span_close" : "link_close", all ? "span" : "a", -1);
  }
  state.pos += token[0].length;
  return true;
});

export function renderMarkdownPreview(raw: string, labels?: MentionLabels): string {
  return md.render(raw, { labels });
}
