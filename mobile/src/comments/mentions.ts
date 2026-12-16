/**
 * @-MENTIONS IN A PLAIN TEXT FIELD. Pure (no React Native), so
 * scripts/check-mentions.cjs runs it under plain node.
 *
 * The box shows `@Anna Holm`; the body the server gets says `@[42]` — the
 * web's chip serialisation (next-app/lib/richText/editorDom.ts
 * `serializeEditorToRaw`), the only mention form that cannot resolve to the
 * wrong person. A picked person is remembered as a `Mention`; every
 * `@<their name>` still in the text on send becomes their token. Edit a
 * chip's letters and it no longer matches: it goes as the text it now is,
 * which is what the web's contenteditable does to a chip you break.
 */

/** `short`: the author trimmed it to the first word(s) of `full`, sent as `@[42|Lisa]` (OSO-1127). */
export type Mention = { id: number | "alle"; name: string; short?: boolean; full?: string };

/** A character that continues a name: `@Anna Holmsen` is not `@Anna Holm`. */
const NAME_CHAR = /[\p{L}\p{N}_]/u;
/**
 * A token glued to a word (`Hej@[42]`) is left literal by the renderer, so the
 * serializer puts a space in front (the web's `needsMentionBoundary`, which
 * fires on `\p{L}`, not only ASCII `\w`).
 */
const GLUED = /[\p{L}\p{N}_@]/u;

/** The text in runs: plain, or a remembered person's `@name` (not followed by more of a name). */
export function mentionRuns(text: string, mentions: Mention[]): { text: string; mention?: Mention }[] {
  const byLength = [...mentions].sort((a, b) => b.name.length - a.name.length);
  const runs: { text: string; mention?: Mention }[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const m = text[i] === "@" ? byLength.find((x) => text.startsWith(`@${x.name}`, i) && !NAME_CHAR.test(text[i + 1 + x.name.length] ?? "")) : undefined;
    if (m) {
      if (plain) runs.push({ text: plain });
      plain = "";
      runs.push({ text: `@${m.name}`, mention: m });
      i += 1 + m.name.length;
    } else plain += text[i++];
  }
  if (plain) runs.push({ text: plain });
  return runs;
}

export function toMarkdown(text: string, mentions: Mention[]): string {
  let out = "";
  for (const r of mentionRuns(text, mentions)) {
    if (r.mention && out && GLUED.test(out[out.length - 1])) out += " ";
    out += r.mention ? `@[${r.mention.id}${r.mention.short ? `|${r.mention.name}` : ""}]` : r.text;
  }
  return out;
}

/**
 * A stored body back into the box (editing a comment): `@[42]` becomes
 * `@Anna Holm` where the name is known; any other token stays as written.
 * A token the renderer left literal (glued to a word) stays literal too.
 */
export function fromMarkdown(md: string, labels: Map<string, string>): { text: string; mentions: Mention[] } {
  const TOKEN = /@\[(\d{1,16}|alle)(?:\|([^|\]\n]{1,80}))?\]/g;
  // A trimmed token shows its label where the page does (the renderer's `mentionShown`); any other label goes.
  const shortOf = (full: string, label: string | undefined) => {
    const words = full.split(/\s+/);
    return label?.trim() && label.trim().split(/\s+/).every((w, i) => w === words[i]) ? label.trim() : undefined;
  };
  // The box tells mentions apart by name (`mentionRuns`), so a trim that reads
  // like another person's mention opens as the full name instead.
  const idsByName = new Map<string, Set<string>>();
  for (const [, id, label] of md.matchAll(TOKEN)) {
    const full = labels.get(id);
    const shown = full && (shortOf(full, label) ?? full);
    if (shown) idsByName.set(shown, (idsByName.get(shown) ?? new Set()).add(id));
  }
  const mentions: Mention[] = [];
  const text = md.replace(TOKEN, (token, id: string, label: string | undefined, at: number) => {
    const full = labels.get(id);
    if (!full || (id === "alle" && label) || (at > 0 && /[\w@]/.test(md[at - 1]))) return token;
    const trimmed = shortOf(full, label);
    const short = trimmed && [...idsByName.get(trimmed)!].every((x) => x === id) ? trimmed : undefined;
    const name = short ?? full;
    if (!mentions.some((m) => String(m.id) === id && m.name === name)) mentions.push({ id: id === "alle" ? "alle" : Number(id), name, ...(short ? { short: true, full } : {}) });
    return `@${name}`;
  });
  return { text, mentions };
}

/**
 * BACKSPACE INTO A MENTION DROPS ITS LAST WORD (OSO-1127, a familiar gesture,
 * the web's `trimMentionBeforeCaret`): `next` is `prev` with one character
 * deleted inside a person's `@Lisa Hansen`, so it becomes `@Lisa`, still the
 * mention. Null for anything else — a one-word mention breaks as it always did.
 * No `name` back: the trim would read like another person's mention, so the
 * whole mention goes instead, as a chip does on the web.
 */
export function trimMention(prev: string, next: string, mentions: Mention[]): { text: string; mentions: Mention[]; name?: string } | null {
  if (next.length !== prev.length - 1) return null;
  let d = 0;
  while (d < next.length && next[d] === prev[d]) d++;
  if (prev.slice(d + 1) !== next.slice(d)) return null;
  let at = 0;
  for (const r of mentionRuns(prev, mentions)) {
    const m = r.mention;
    if (m && m.id !== "alle" && d > at && d < at + r.text.length) {
      const words = m.name.split(/\s+/);
      if (words.length < 2) return null;
      const name = words.slice(0, -1).join(" ");
      // Not a label the server refuses (markdown.ts `MENTION_LABEL`).
      if (name.length > 80 || /[|\]\n]/.test(name)) return null;
      // Nor one that reads like another person's mention: the box tells them apart by name.
      if (mentions.some((x) => x.id !== m.id && x.name === name)) return { text: prev.slice(0, at) + prev.slice(at + r.text.length), mentions };
      const trimmed: Mention = { id: m.id, name, short: true, full: m.full ?? m.name };
      return { text: `${prev.slice(0, at)}@${name}${prev.slice(at + r.text.length)}`, mentions: [...mentions.filter((x) => !(x.id === m.id && x.name === name)), trimmed], name };
    }
    at += r.text.length;
  }
  return null;
}

/** The names behind a body's mention tokens, from its rendered html (`<a class="mention" data-user-id="42">@Anna</a>`). */
export function mentionLabels(html: string | null | undefined): Map<string, string> {
  const labels = new Map<string, string>();
  for (const [, tag, inner] of (html ?? "").matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)) {
    if (!/class="[^"]*\bmention\b/.test(tag)) continue;
    const id = tag.match(/data-user-id="(\d{1,16})"/)?.[1];
    const name = inner.replace(/^@/, "").trim();
    // The longest per id: a trimmed mention (OSO-1127) must not stand in for the full name.
    if (id && name.length > (labels.get(id)?.length ?? 0)) labels.set(id, decodeEntities(name));
  }
  // @alle is a `<span data-mention-all="true">`, not a link.
  if (html?.includes("data-mention-all")) labels.set("alle", "alle");
  return labels;
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/** The `@que` being typed at the caret — the autocomplete's query — or null. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = text.slice(0, caret).match(/(^|[\s(])@([\p{L}\p{N}_.-]{0,30})$/u);
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}

/** Put a picked person where the query was, with a space after; the new text and caret. */
export function insertMention(text: string, at: { start: number }, caret: number, name: string): { text: string; caret: number } {
  const chip = `@${name} `;
  return { text: text.slice(0, at.start) + chip + text.slice(caret), caret: at.start + chip.length };
}

/**
 * A picked person where the `@que` was: the new text, caret and mentions. A
 * trimmed mention of somebody else that reads exactly like the pick ("@Mette"
 * for Mette Hansen, then a Mette picked) gets its full name back first, since
 * the box tells mentions apart by name (OSO-1127).
 */
export function pickMention(text: string, at: { start: number }, caret: number, mentions: Mention[], picked: Mention): { text: string; caret: number; mentions: Mention[] } {
  const clash = (x: Mention) => x.short && x.full && x.id !== picked.id && x.name === picked.name;
  let out = "";
  let shift = 0;
  for (const r of mentionRuns(text, mentions)) {
    const before = out.length - shift + r.text.length <= at.start;
    const piece = before && r.mention && clash(r.mention) ? `@${r.mention.full}` : r.text;
    if (before) shift += piece.length - r.text.length;
    out += piece;
  }
  const kept = mentions.map((x): Mention => (clash(x) ? { id: x.id, name: x.full! } : x)).filter((x) => x.id !== picked.id || x.short);
  return { ...insertMention(out, { start: at.start + shift }, caret + shift, picked.name), mentions: [...kept, picked] };
}

/** The mentions whose `@name` is still in the text. */
export function keptMentions(text: string, mentions: Mention[]): Mention[] {
  return mentions.filter((m) => text.includes(`@${m.name}`));
}

/**
 * Where the group-wide `@alle` row goes in the suggestions, if anywhere — the
 * web's rule (next-app/components/RichTextInput.tsx `mentionAllRank`): first
 * only for the exact query "alle"; for a mere prefix LAST, behind the people,
 * so "@a" meant for Anna never lands on the whole group; and not at all for a
 * prefix with no people listed, where it would be the only row. `allowed` is
 * the caller's: a moderator's new, non-anonymous post.
 */
export function mentionAllRank(query: string, allowed: boolean, people: number): "first" | "last" | null {
  const q = query.toLowerCase();
  if (!allowed || !q || !"alle".startsWith(q)) return null;
  if (q === "alle") return "first";
  return people > 0 ? "last" : null;
}
