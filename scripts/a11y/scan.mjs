// The web's source, read for two house rules: raw Tailwind palette colours
// instead of Theta's tokens, and things Windows high contrast (forced colours)
// would draw invisibly. Both are counted per file against
// scripts/a11y/ratchets.json, so today's code passes and new code does not.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { lineOf } from "./tokens.mjs";

export const SCAN_DIRS = ["next-app/app", "next-app/components", "next-app/experiments"];

export function sourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(relative(root, p).split(sep).join("/"));
    }
  };
  for (const d of SCAN_DIRS) walk(join(root, d));
  return out.sort();
}

/** The source with its comments blanked (same length, so lines stay right): a rule reads code, not prose. */
export function code(text) {
  const blank = (c) => c.replace(/[^\n]/g, " ");
  return text.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[\s;{}])\/\/[^\n]*/g, (c, lead) => lead + blank(c.slice(lead.length)));
}

// ---------------------------------------------------------------------------
// Raw palette colours: `bg-violet-600`, `hover:text-red-500`, `border-gray-300/50`.
// ---------------------------------------------------------------------------

const PALETTES = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|havgroen";
const UTILITIES = "bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|shadow|accent|caret|placeholder";
export const RAW_PALETTE_RE = new RegExp(`(?<![\\w-])(?:[\\w\\-\\[\\]=&:*.>_]+:)*(?:${UTILITIES})-(?:${PALETTES})-(?:50|[1-9]00|950)(?:\\/\\d+)?(?![\\w-])`, "g");

export function rawPaletteHits(text) {
  return [...text.matchAll(RAW_PALETTE_RE)].map((m) => ({ index: m.index, match: m[0] }));
}

// ---------------------------------------------------------------------------
// Forced colours. Windows high contrast throws away every background and box
// shadow, keeping text, borders and outlines. So:
//   fillOnlyIconButton  an icon-only control (it has an aria-label) whose only
//                       shape is a bg- fill: in the mode it is a bare icon with
//                       nothing to say it can be pressed.
//   chosenByFillOnly    a chosen/selected/current state (aria-pressed,
//                       aria-selected, aria-current, aria-checked, data-state)
//                       shown by a bg- fill alone: in the mode every option
//                       looks the same.
// The house fixes: BUTTON_EDGE / FIELD_EDGE / CHOSEN_FILL / UNCHOSEN_TAB from
// next-app/components/ui/forcedColors.ts, any `forced-colors:` class, or a
// border (the mode draws every border, even a transparent one).
// ---------------------------------------------------------------------------

const FORCED_OK_RE = /forced-colors:|\b(?:BUTTON_EDGE|FIELD_EDGE|CHOSEN_FILL|CHOSEN_INVERSE|SELECTION_FILL|UNCHOSEN_TAB|DOT_FILL)\b|\bchosen-fill\b/;
/** A border (the mode draws every border, even a transparent one; `border-border` is read as a sign the width sits in a shared constant), or an outline. `border-0` / `border-none` draw nothing. */
const EDGE_RE = /(?<![\w:-])(?:border(?!-0\b|-none\b)(?:-[\w\[\]#/.-]+)?|outline(?:-[0-9]|-solid|-dashed)?)(?![\w-])/;
/** A fill with no variant in front (not `hover:` / `dark:`): what the control looks like at rest. */
const BG_FILL_RE = /(?<![\w:\[-])bg-(?!transparent\b|none\b|inherit\b|clip|cover\b|contain\b|center\b|no-repeat\b|repeat|fixed\b|local\b|scroll\b|gradient|linear|radial|conic|\[url|origin|blend|top\b|bottom\b|left\b|right\b|auto\b)[\w\[\]#/.%()-]+/;
/** A fill anywhere, state variants included (`aria-pressed:bg-…`, a conditional `bg-…`). */
const ANY_BG_RE = /(?<![\w-])(?:[\w\-\[\]=&:*]+:)?bg-(?!transparent\b|none\b|clip|cover\b|contain\b|center\b|no-repeat\b|gradient|\[url)[\w\[\]#/.%()-]+/;
const STATE_ATTR_RE = /\s(?:aria-pressed|aria-selected|aria-current|aria-checked|data-state)=/;
const STATE_VARIANT_RE = /(?:aria-pressed|aria-selected|aria-checked|aria-current(?:=\w+)?|aria-\[(?:pressed|selected|checked|current)[^\]]*\]|data-\[state=[^\]]+\]|data-state-\w+):bg-/;

/**
 * Every opening JSX tag in a file: its name, its index and its text up to the
 * closing `>` (braces and strings skipped, so `=>` inside an attribute does not end it).
 */
export function openingTags(text) {
  const tags = [];
  const re = /<([a-zA-Z][\w.]*)(?=[\s/>])/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index;
    let i = re.lastIndex;
    let depth = 0;
    let quote = null;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
      else if (c === "<" && depth === 0) break; // not a tag after all (a generic, a comparison)
    }
    if (text[i] !== ">") continue;
    tags.push({ name: m[1], index: start, text: text.slice(start, i + 1) });
  }
  return tags;
}

/** The text of a tag's className (or class) attribute: a string, or a `{…}` expression with its strings. */
export function classText(tag) {
  const m = tag.match(/\sclass(?:Name)?=/);
  if (!m) return "";
  let i = m.index + m[0].length;
  const open = tag[i];
  if (open === '"' || open === "'") return tag.slice(i + 1, tag.indexOf(open, i + 1));
  if (open !== "{") return "";
  let depth = 0;
  let quote = null;
  for (let j = i; j < tag.length; j++) {
    const c = tag[j];
    if (quote) {
      if (c === "\\") j++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return tag.slice(i + 1, j);
  }
  return "";
}

const isInteractive = (tag) =>
  /^(?:button|a|Link)$/.test(tag.name) || /\srole=["{]?["']?button/.test(tag.text) || (/^(?:div|span|li|img|svg)$/.test(tag.name) && /\sonClick=/.test(tag.text) && !/\srole=/.test(tag.text));

export function forcedColourHits(text) {
  const out = [];
  for (const tag of openingTags(text)) {
    const cls = classText(tag.text);
    if (!cls) continue;
    // A class string with a class that ITSELF names a theme's fix is fine, and so is the whole element.
    if (FORCED_OK_RE.test(cls)) continue;
    const hasEdge = EDGE_RE.test(cls);
    const stateful = STATE_ATTR_RE.test(tag.text) || STATE_VARIANT_RE.test(cls);
    if (stateful && ANY_BG_RE.test(cls) && !hasEdge && !/\bunderline\b/.test(cls)) {
      out.push({ rule: "chosenByFillOnly", index: tag.index, tag: tag.name });
      continue;
    }
    if (isInteractive(tag) && /\saria-label=/.test(tag.text) && BG_FILL_RE.test(cls) && !hasEdge) {
      out.push({ rule: "fillOnlyIconButton", index: tag.index, tag: tag.name });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Counting against the ratchet.
// ---------------------------------------------------------------------------

export const RATCHET_FILE = "scripts/a11y/ratchets.json";

/** Every hit in the web's source, grouped by rule, then by file. */
export function scanAll(root) {
  const hits = { rawPalette: {}, fillOnlyIconButton: {}, chosenByFillOnly: {} };
  for (const file of sourceFiles(root)) {
    const text = code(readFileSync(join(root, file), "utf8"));
    const add = (rule, index, detail) => ((hits[rule][file] ??= []).push({ line: lineOf(text, index), detail }));
    for (const h of rawPaletteHits(text)) add("rawPalette", h.index, h.match);
    for (const h of forcedColourHits(text)) add(h.rule, h.index, `<${h.tag}>`);
  }
  return hits;
}

export function countsOf(hits) {
  const out = {};
  for (const [rule, files] of Object.entries(hits)) {
    out[rule] = Object.fromEntries(Object.entries(files).map(([f, list]) => [f, list.length]).sort(([a], [b]) => a.localeCompare(b)));
  }
  return out;
}
