// The colour tokens of every theme, web and Native, and the ink-on-ground
// pairs they are measured on.
//
// Web: next-app/app/globals.css. Lys is `:root`, Mørk `.dark` over it, and Høj
// kontrast a block over each (the root gets `.high-contrast` from the switch
// or from the browser's `prefers-contrast: more`).
// Native: mobile/src/ui/theme.ts, the four palettes `light`, `dark`,
// `lightContrast`, `darkContrast` (the last two spread the first two).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseColour, over, contrast } from "./colour.mjs";

export const WEB_CSS = "next-app/app/globals.css";
export const NATIVE_TS = "mobile/src/ui/theme.ts";

/** The web's four looks, each the blocks it is made of, later blocks winning. */
export const WEB_THEMES = [
  { name: "Lys", blocks: [":root"] },
  { name: "Mørk", blocks: [":root", ".dark"] },
  { name: "Høj kontrast (lys)", blocks: [":root", ".high-contrast:not(.dark)"], contrast: true },
  { name: "Høj kontrast (mørk)", blocks: [":root", ".dark", ".dark.high-contrast"], contrast: true },
];

/** Native's four palettes, as theme.ts names them. */
export const NATIVE_THEMES = [
  { name: "Lys", palette: "light" },
  { name: "Mørk", palette: "dark" },
  { name: "Høj kontrast (lys)", palette: "lightContrast", contrast: true },
  { name: "Høj kontrast (mørk)", palette: "darkContrast", contrast: true },
];

// ---------------------------------------------------------------------------
// THE PAIRS. `kind` sets the bar:
//   text    AA 4.5:1 (WCAG 1.4.3), house 7:1 (1.4.6)
//   large   text that is only ever large (18pt, or 14pt bold): AA 3:1, house 4.5:1
//   edge    a control's only boundary, a state mark or a focus ring: 3:1 (1.4.11)
// `hcOnly` pairs are house rules for Høj kontrast alone. Each pair says why.
// ---------------------------------------------------------------------------

const cross = (fgs, bgs, kind, why) => fgs.flatMap((fg) => bgs.map((bg) => ({ fg, bg, kind, why })));

/** Every page ground text can sit on: the page, the grey page under cards, a card, a raised panel, a grey fill. */
const WEB_GROUNDS = ["background", "ground", "surface", "surface-2", "muted"];

export const WEB_PAIRS = [
  // Every text token, and the link colour (--primary), on every ground a page has.
  ...cross(
    ["foreground", "muted-foreground", "subtle-foreground", "placeholder-foreground", "primary", "destructive", "accent"],
    WEB_GROUNDS,
    "text",
    "text and links can land on any page ground",
  ),
  // A new comment is drawn on its sky tint, words, grey byline and links alike (CommentItem).
  ...cross(["foreground", "muted-foreground", "primary"], ["highlight-muted"], "text", "a new comment's words sit on its tint"),
  { fg: "muted-foreground", bg: "quote", kind: "text", why: "the quoted message above a reply in Beskeder" },
  // Filled things: the words on a fill.
  { fg: "primary-foreground", bg: "primary", kind: "text", why: "a count or the chosen pill on the violet fill" },
  { fg: "primary-solid-foreground", bg: "primary-solid", kind: "text", why: "a filled button's label" },
  { fg: "primary-solid-foreground", bg: "primary-solid-hover", kind: "text", why: "a filled button's label while hovered" },
  { fg: "primary-strong-foreground", bg: "primary-strong", kind: "text", why: "your own message bubble and the audio player" },
  { fg: "destructive-foreground", bg: "destructive-solid", kind: "text", why: "a red button's label" },
  { fg: "destructive-foreground", bg: "destructive-solid-hover", kind: "text", why: "a red button's label while hovered" },
  { fg: "success-foreground", bg: "success", kind: "text", why: "a green badge's label" },
  { fg: "success-foreground", bg: "success-hover", kind: "text", why: "a green fill's label while hovered" },
  // Each state's ink on its own pale ground: a chip, an error box, a notice.
  { fg: "primary", bg: "primary-muted", kind: "text", why: "violet text on its pale chip" },
  { fg: "destructive", bg: "destructive-muted", kind: "text", why: "an error's text in its red box" },
  ...["primary", "destructive", "success", "warning"].map((s) => ({
    fg: `${s}-muted-foreground`,
    bg: `${s}-muted`,
    kind: "text",
    why: `a ${s} chip or notice's text on its pale ground`,
  })),
  // A document's file-type letters on their square (components/DocumentBadge.tsx).
  ...["pdf", "text", "sheet", "slides"].map((k) => ({
    fg: `file-${k}-foreground`,
    bg: `file-${k}`,
    kind: "text",
    why: `the ${k} file badge's letters`,
  })),
  // Non-text (1.4.11).
  ...cross(["new-dot"], ["surface", "muted", "highlight-muted", "highlight"], "edge", "a new comment's dot is the state's mark, not the tint alone"),
  ...cross(["control-muted"], ["background", "surface", "muted"], "edge", "an off switch's track is the switch's only shape"),
  { fg: "control-muted", bg: "control-muted-knob", kind: "edge", why: "the tick in an on switch's knob shows its state" },
  ...cross(["ring"], ["background", "surface"], "edge", "the focus ring shows a keyboard user where they are"),
  // Høj kontrast: the edges of cards and fields are lines you can see.
  ...cross(["border", "border-strong", "feed-edge"], ["background", "surface"], "edge", "Høj kontrast promises edges you can see on cards, fields and buttons").map((p) => ({ ...p, hcOnly: true })),
];

const NATIVE_GROUNDS = ["bg", "ground", "card", "surface", "field"];

export const NATIVE_PAIRS = [
  ...cross(["text", "muted", "subtle", "link", "primary", "danger", "accent"], NATIVE_GROUNDS, "text", "text and links can land on any ground a screen has"),
  ...cross(["placeholder"], [...NATIVE_GROUNDS, "fill"], "text", "a field's hint, on every field and ground"),
  { fg: "theirText", bg: "theirBubble", kind: "text", why: "the other person's message bubble" },
  { fg: "mineText", bg: "mineBubble", kind: "text", why: "your own message bubble" },
  { fg: "quoteText", bg: "quote", kind: "text", why: "the quoted message above a reply" },
  { fg: "primaryText", bg: "primary", kind: "text", why: "a count or the chosen pill on the violet fill" },
  { fg: "onPrimarySolid", bg: "primarySolid", kind: "text", why: "a filled button's label" },
  { fg: "onDanger", bg: "dangerSolid", kind: "text", why: "a red button's label" },
  { fg: "botAddress", bg: "theirBubble", kind: "text", why: "the bot greeting in their bubble" },
  { fg: "botAddress", bg: "field", kind: "text", why: "the bot greeting in the message field" },
  { fg: "mineBotAddress", bg: "mineBubble", kind: "text", why: "the bot greeting in your own bubble" },
  { fg: "text", bg: "unreadRow", kind: "text", why: "an unread row's text" },
  { fg: "text", bg: "highlight", kind: "text", why: "a new comment's text on its tint" },
  // Chips and notices: ink on its own ground. A see-through ground is measured over the card.
  ...[
    ["green", "greenBg"],
    ["warn", "warnBg"],
    ["anon", "anonBg"],
    ["danger", "dangerBg"],
    ["blue", "blueBg"],
    ["primary", "primaryMuted"],
  ].map(([fg, bg]) => ({ fg, bg, kind: "text", why: "a chip or notice's text on its own ground" })),
  ...["Pdf", "Text", "Sheet", "Slides"].map((k) => ({ fg: `file${k}Ink`, bg: `file${k}`, kind: "text", why: `the ${k.toLowerCase()} file badge's letters` })),
  // Non-text (1.4.11).
  ...cross(["newDot"], ["bg", "ground", "card", "fill", "highlight"], "edge", "a new comment's dot is the state's mark, not the tint alone"),
  ...cross(["switchOff"], ["card", "ground", "fill"], "edge", "an off switch's grey track is its only shape"),
  // An on switch also shows its state by the white knob's place (white on the
  // violet 5.9:1), so its track standing off the card is Theta's rule, not AA's.
  ...cross(["switchOn"], ["card", "ground"], "edge", "an on switch's violet track should stand off the screen").map((p) => ({ ...p, houseOnly: true })),
  ...cross(["border", "cardBorder", "fieldBorder", "inputBorder"], ["card", "ground"], "edge", "Høj kontrast promises edges you can see on cards, fields and buttons").map((p) => ({ ...p, hcOnly: true })),
];

// ---------------------------------------------------------------------------
// Reading the files.
// ---------------------------------------------------------------------------

/** Line number (1-based) of an index in a text. */
export const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/**
 * The web tokens: for each top-level block in globals.css whose selector is
 * one of the themes', its custom properties with their lines; and the
 * `@theme` palette (`--color-violet-600` …) for `var()` to resolve against.
 */
export function readWebTokens(root) {
  const css = readFileSync(join(root, WEB_CSS), "utf8");
  const blocks = {};
  const wanted = new Set(WEB_THEMES.flatMap((t) => t.blocks));
  // A block that starts at the beginning of a line (so not the `:root` inside a media query).
  const re = /^([^\s@{}][^{}\n]*?)\s*\{/gm;
  let m;
  while ((m = re.exec(css))) {
    const selector = m[1].trim();
    const open = m.index + m[0].length;
    const close = css.indexOf("\n}", open);
    const body = css.slice(open, close);
    if (wanted.has(selector) && !blocks[selector]) blocks[selector] = declarations(css, open, body);
  }
  // @theme blocks: the palette.
  const palette = {};
  for (const t of css.matchAll(/^@theme(?: inline)?\s*\{/gm)) {
    const open = t.index + t[0].length;
    const body = css.slice(open, css.indexOf("\n}", open));
    for (const [name, d] of Object.entries(declarations(css, open, body))) if (name.startsWith("color-")) palette[name] = d;
  }
  for (const sel of wanted) {
    if (!blocks[sel]) throw new Error(`${WEB_CSS} has no \`${sel} {\` block at the start of a line. The accessibility checks read the themes from it; if it was renamed, update WEB_THEMES in scripts/a11y/tokens.mjs.`);
  }
  return WEB_THEMES.map((theme) => {
    const tokens = { ...palette };
    for (const b of theme.blocks) Object.assign(tokens, blocks[b]);
    return { ...theme, tokens, file: WEB_CSS };
  });
}

function declarations(text, offset, body) {
  const out = {};
  // Comments out first (kept the same length, so the lines stay right).
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  for (const d of clean.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    out[d[1]] = { value: d[2].trim(), line: lineOf(text, offset + d.index) };
  }
  return out;
}

/** Resolve a web token to a parsed colour: follows `var(--x)` (and its fallback) through the theme and the palette. */
export function resolveWeb(tokens, name, seen = new Set()) {
  const d = tokens[name];
  if (!d) return { error: `--${name} is not declared` };
  if (seen.has(name)) return { error: `--${name} refers to itself through var()` };
  seen.add(name);
  const v = d.value;
  const m = v.match(/^var\(\s*--([\w-]+)\s*(?:,\s*(.+))?\)$/);
  if (m) {
    const inner = tokens[m[1]] ? resolveWeb(tokens, m[1], seen) : m[2] ? { colour: parseColour(m[2]) } : { error: `--${name} is var(--${m[1]}), which is not declared` };
    return inner.colour ? { ...inner, line: d.line } : inner.error ? inner : { error: `--${name} is ${v}, not a colour the check can read` };
  }
  const colour = parseColour(v);
  return colour ? { colour, line: d.line } : { error: `--${name} is \`${v}\`, not a colour the check can read (write a hex, rgb() or var(--another-token))` };
}

/** Native's palettes: each `const NAME(: Theme)? = { … };` block of theme.ts, its spreads and its string values with their lines. */
export function readNativeTokens(root) {
  const ts = readFileSync(join(root, NATIVE_TS), "utf8");
  const raw = {};
  for (const m of ts.matchAll(/^const (\w+)(?::[^=\n]+)?\s*=\s*\{\n([\s\S]*?)^\};/gm)) {
    const bodyStart = m.index + m[0].indexOf("\n") + 1;
    const entries = {};
    const spreads = [];
    let offset = bodyStart;
    for (const line of m[2].split("\n")) {
      const spread = line.match(/^\s*\.\.\.(\w+),/);
      if (spread) spreads.push(spread[1]);
      const kv = line.match(/^\s*(\w+):\s*"([^"]*)"/);
      if (kv) entries[kv[1]] = { value: kv[2], line: lineOf(ts, offset) };
      const nul = line.match(/^\s*(\w+):\s*null\b/);
      if (nul) entries[nul[1]] = { value: null, line: lineOf(ts, offset) };
      offset += line.length + 1;
    }
    raw[m[1]] = { entries, spreads };
  }
  const flatten = (name) => {
    const p = raw[name];
    if (!p) throw new Error(`${NATIVE_TS} has no \`const ${name} = {\` palette. The accessibility checks read the four palettes from it; if one was renamed, update NATIVE_THEMES in scripts/a11y/tokens.mjs.`);
    return Object.assign({}, ...p.spreads.map(flatten), p.entries);
  };
  return NATIVE_THEMES.map((theme) => ({ ...theme, tokens: flatten(theme.palette), file: NATIVE_TS }));
}

export function resolveNative(tokens, name) {
  const d = tokens[name];
  if (!d) return { error: `\`${name}\` is not in the palette` };
  const colour = parseColour(d.value ?? "");
  return colour ? { colour, line: d.line } : { error: `\`${name}\` is \`${d.value}\`, not a colour the check can read` };
}

// ---------------------------------------------------------------------------
// Measuring.
// ---------------------------------------------------------------------------

export const BARS = {
  aa: { text: 4.5, large: 3, edge: 3 },
  house: { text: 7, large: 4.5, edge: 3 },
};

/**
 * Every pair in every theme, measured. A see-through ground is laid over the
 * theme's card (`surface` on the web, `card` in Native) first.
 * @returns {{ platform: string, theme: object, pair: object, ratio?: number, error?: string, fgLine?: number, bgLine?: number }[]}
 */
export function measure(root) {
  const out = [];
  const sides = [
    { platform: "Web", themes: readWebTokens(root), pairs: WEB_PAIRS, resolve: resolveWeb, card: "surface", tok: (n) => `--${n}` },
    { platform: "Native", themes: readNativeTokens(root), pairs: NATIVE_PAIRS, resolve: resolveNative, card: "card", tok: (n) => n },
  ];
  for (const side of sides) {
    for (const theme of side.themes) {
      for (const pair of side.pairs) {
        if (pair.hcOnly && !theme.contrast) continue;
        const fg = side.resolve(theme.tokens, pair.fg);
        let bg = side.resolve(theme.tokens, pair.bg);
        const row = { platform: side.platform, theme, pair, tok: side.tok, fgLine: fg.line, bgLine: bg.line };
        if (fg.error || bg.error) {
          out.push({ ...row, error: fg.error || bg.error, errorLine: fg.error ? fg.line : bg.line });
          continue;
        }
        let ground = bg.colour;
        if (ground.a < 1) {
          const card = side.resolve(theme.tokens, side.card);
          if (card.error) {
            out.push({ ...row, error: card.error });
            continue;
          }
          ground = over(ground, card.colour);
          row.overCard = true;
        }
        out.push({ ...row, ratio: contrast(fg.colour, ground) });
      }
    }
  }
  return out;
}
