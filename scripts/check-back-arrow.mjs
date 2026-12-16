#!/usr/bin/env node
/**
 * ONE BACK ARROW (CONVENTIONS.md "One back arrow"): every way back, on the web and
 * in the app, is the "‹" chevron — the web's BackChevron, the app's
 * HeaderBack / Ionicons "chevron-back". This fails on any other back arrow
 * (an "←", Material's arrow-back, Lucide's arrow-left), so a change that
 * brings one in is stopped before main with the reason, not found later on a
 * phone. Run from anywhere: node scripts/check-back-arrow.mjs
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// The repo root, wherever it is run from.
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const ROOTS = ["next-app/app", "next-app/components", "mobile/src", "mobile/app"];
const SKIP = /(__tests__|node_modules|\.test\.|\.spec\.)/;
const ARROWS = [
  [/["'`]arrow-back(-outline|-sharp|-circle[^"'`]*)?["'`]/, 'an arrow-back icon (Ionicons/Material) — use "chevron-back"'],
  [/["'`]arrow-left["'`]/, 'an arrow-left icon (Feather/Lucide) — use the "‹" chevron'],
  [/["'`]keyboard-backspace["'`]/, "Material's backspace arrow — use the \"‹\" chevron"],
  [/M19 12H5|m12 19-7-7 7-7|12 19 5 12 12 5|M10\.5 19\.5 3 12/, "an SVG left arrow — use BackChevron"],
  [/←|&larr;|\\u2190/, 'an "←" — use the "‹" chevron'],
];

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (SKIP.test(p)) continue;
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|jsx?)$/.test(name)) files.push(p);
  }
};
ROOTS.forEach((r) => walk(join(ROOT, r)));

const found = [];
for (const file of files) {
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      // Comments may name what is forbidden; code may not draw it.
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      for (const [re, what] of ARROWS) if (re.test(line)) found.push(`${relative(ROOT, file)}:${i + 1}: ${what}`);
    });
}

if (found.length) {
  console.error(
    'A back arrow other than "‹" — every way back on Theta is the "‹" chevron (CONVENTIONS.md "One back arrow"). Change it to "‹" for consistency:\n' +
      found.map((f) => `  ${f}`).join("\n"),
  );
  process.exit(1);
}
console.log(`back arrows: only "‹" (${files.length} files)`);
