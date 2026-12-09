// The checks' own tests: node --test scripts/a11y/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { contrast, parseColour, over, fmt } from "./colour.mjs";
import { forcedColourHits, rawPaletteHits } from "./scan.mjs";
import { resolveWeb } from "./tokens.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { WCAG_MAP } from "./wcag-map.mjs";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { AA_RULES } from "./aa-scan.mjs";

test("contrast: black on white is 21:1", () => {
  assert.equal(contrast("#000", "#fff"), 21);
  assert.equal(contrast("#ffffff", "#000000"), 21);
});

test("contrast: #767676 on white is just over 4.5:1", () => {
  const r = contrast("#767676", "#ffffff");
  assert.ok(Math.abs(r - 4.54) < 0.01, `got ${r}`);
  assert.equal(fmt(4.499), "4.49");
});

test("contrast: the same colour is 1:1", () => {
  assert.equal(contrast("#5d17e0", "#5d17e0"), 1);
});

test("colours: hex, rgb(), rgba() and Tailwind's oklch()", () => {
  assert.deepEqual(parseColour("#abc"), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepEqual(parseColour("rgb(17, 24, 39)"), { r: 17, g: 24, b: 39, a: 1 });
  assert.equal(parseColour("rgba(0,0,0,0.5)").a, 0.5);
  // Tailwind 4's red-500, oklch(63.7% 0.237 25.331), is #fb2c36.
  const red = parseColour("oklch(63.7% 0.237 25.331)");
  assert.ok(Math.abs(red.r - 0xfb) <= 1 && Math.abs(red.g - 0x2c) <= 1 && Math.abs(red.b - 0x36) <= 1, JSON.stringify(red));
  assert.equal(parseColour("calc(1px)"), null);
});

test("a see-through colour is laid over its ground", () => {
  assert.deepEqual(over(parseColour("rgba(0,0,0,0.5)"), parseColour("#ffffff")), { r: 127.5, g: 127.5, b: 127.5, a: 1 });
  // Half-black text on white measures as the grey it shows as.
  assert.equal(contrast("rgba(0,0,0,0.5)", "#ffffff"), contrast({ r: 127.5, g: 127.5, b: 127.5, a: 1 }, "#ffffff"));
});

test("web tokens: var() is followed through the theme", () => {
  const tokens = { foreground: { value: "#000000", line: 3 }, "new-dot": { value: "var(--foreground)", line: 9 }, x: { value: "var(--nope)", line: 1 } };
  assert.deepEqual(resolveWeb(tokens, "new-dot").colour, { r: 0, g: 0, b: 0, a: 1 });
  assert.match(resolveWeb(tokens, "x").error, /not declared/);
});

test("raw palette classes are found, tokens are not", () => {
  const hits = rawPaletteHits(`className="bg-violet-600 hover:text-red-500 border-gray-300/50 bg-primary text-muted-foreground dark:bg-havgroen-950"`).map((h) => h.match);
  assert.deepEqual(hits, ["bg-violet-600", "hover:text-red-500", "border-gray-300/50", "dark:bg-havgroen-950"]);
});

test("forced colours: an icon button drawn by its fill alone is found; an edged one is not", () => {
  assert.equal(forcedColourHits(`<button aria-label="Luk" className="rounded-full bg-muted p-2"><X /></button>`)[0]?.rule, "fillOnlyIconButton");
  assert.deepEqual(forcedColourHits(`<button aria-label="Luk" className={cn("rounded-full bg-muted p-2", BUTTON_EDGE)}><X /></button>`), []);
  assert.deepEqual(forcedColourHits(`<button aria-label="Luk" className="rounded-full border border-transparent bg-muted"><X /></button>`), []);
  assert.deepEqual(forcedColourHits(`<button aria-label="Luk" className="rounded-full hover:bg-muted"><X /></button>`), []);
  assert.deepEqual(forcedColourHits(`<button className="bg-muted">Gem</button>`), []);
});

test("forced colours: a chosen state shown by fill alone is found; CHOSEN_FILL is not", () => {
  assert.equal(forcedColourHits(`<button aria-pressed={on} onClick={() => set(!on)} className={on ? "bg-primary text-primary-foreground" : "text-foreground"}>A</button>`)[0]?.rule, "chosenByFillOnly");
  assert.deepEqual(forcedColourHits(`<button aria-pressed={on} className={on ? \`bg-primary \${CHOSEN_FILL}\` : ""}>A</button>`), []);
});

// --- The AA gate: the WCAG map ------------------------------------------------------

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("the map has every level A and AA criterion the accessibility page lists, once", () => {
  const status = readFileSync(join(ROOT, "next-app/app/tilgaengelighed/wcagStatus.ts"), "utf8");
  const section = (name) => status.slice(status.indexOf(`export const ${name}`)).split("];")[0];
  const crits = (name) => [...section(name).matchAll(/crit: "([\d.]+)"/g)].map((m) => m[1]);
  assert.deepEqual(WCAG_MAP.filter((r) => r.level === "A").map((r) => r.crit), crits("LEVEL_A"));
  assert.deepEqual(WCAG_MAP.filter((r) => r.level === "AA").map((r) => r.crit), crits("LEVEL_AA"));
  for (const r of WCAG_MAP) assert.ok(r.na || r.open || r.guards?.length, `${r.crit} has no guard, no reason and is not marked open`);
});

// --- The AA scanners ------------------------------------------------------------------------

/** A throwaway repo with the given files, for one scanner. */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "a11y-"));
  for (const d of ["next-app/app", "next-app/components", "next-app/experiments", "mobile/src", "mobile/app"]) mkdirSync(join(root, d), { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const rule = (id) => AA_RULES.find((r) => r.id === id);

test("2.4.7: an outline removed with no focus-visible replacement is found", () => {
  const root = fixture({
    "next-app/components/A.tsx": `<button className="outline-none bg-muted">A</button>\n<button className="outline-none focus-visible:ring-2">B</button>\n<main tabIndex={-1} className="outline-none" />`,
  });
  assert.deepEqual(rule("focusOutlineRemoved").scan(root).map((h) => h.line), [1]);
});

test("2.1.4: a one-letter key on the whole page is found; with a modifier it is not", () => {
  const root = fixture({
    "next-app/components/K.tsx": `window.addEventListener("keydown", (e) => {\n  if (e.key === "j") next();\n});`,
    "next-app/components/M.tsx": `document.addEventListener("keydown", (e) => {\n  if (e.metaKey && e.key === "k") open();\n});`,
  });
  assert.deepEqual(rule("singleKeyShortcut").scan(root).map((h) => h.file), ["next-app/components/K.tsx"]);
});

test("2.5.2: an action on pointer-down is found; keeping focus is not", () => {
  const root = fixture({
    "next-app/components/P.tsx": `<button onPointerDown={(e) => e.preventDefault()} onClick={send}>A</button>\n<button onPointerDown={() => send()}>B</button>`,
    "mobile/src/Q.tsx": `<Pressable onPressIn={go} />`,
  });
  assert.deepEqual(rule("actionOnPress").scan(root).map((h) => `${h.file}:${h.line}`), ["next-app/components/P.tsx:2", "mobile/src/Q.tsx:1"]);
});

test("4.1.2 (Native): a Pressable with no role is found", () => {
  const root = fixture({ "mobile/src/R.tsx": `<Pressable onPress={a}>x</Pressable>\n<Pressable accessibilityRole="button" onPress={a}>y</Pressable>` });
  assert.deepEqual(rule("nativePressableWithoutRole").scan(root).map((h) => h.line), [1]);
});

test("2.4.2: a page with no title of its own is found", () => {
  const root = fixture({
    "next-app/app/a/page.tsx": `export default function P() { return null; }`,
    "next-app/app/b/page.tsx": `import V from "./View";\nexport default function P() { return <V />; }`,
    "next-app/app/b/View.tsx": `export default function V() { useTitle("B"); return null; }`,
    "next-app/app/c/page.tsx": `export const metadata = { title: "C" };`,
  });
  assert.deepEqual(rule("pageWithoutTitle").scan(root).map((h) => h.file), ["next-app/app/a/page.tsx"]);
});

test("2.5.2: what a down handler may do is not flagged (drag, note, feedback, pass on)", () => {
  const root = fixture({
    "next-app/components/D.tsx": [
      `<div onPointerDown={start} onPointerMove={move} onPointerUp={end} />`,
      `<button onPointerDown={() => { at.current = open; }} onClick={toggle}>A</button>`,
      `<div onPointerDown={stop} />`,
      `const stop = (e) => e.stopPropagation();`,
      `<g onPointerDown={(e) => onTurn(e, piece)} />`,
    ].join("\n"),
    "mobile/src/E.tsx": [
      `const tapIn = () => {\n  if (input.current?.isFocused()) return;\n  Haptics.selectionAsync().catch(() => {});\n};`,
      `<TextInput onPressIn={tapIn} />`,
      `<Pressable onPressIn={onPressIn} onPress={onPress} />`,
      `<Pressable onPressIn={IOS ? () => choose(i) : undefined} />`,
    ].join("\n"),
  });
  assert.deepEqual(rule("actionOnPress").scan(root).map((h) => `${h.file}:${h.line}`), ["mobile/src/E.tsx:7"]);
});

test("4.1.2 (Native): a backdrop hidden from screen readers needs no role", () => {
  const root = fixture({ "mobile/src/H.tsx": `<Pressable onPress={close} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />` });
  assert.deepEqual(rule("nativePressableWithoutRole").scan(root), []);
});

test("1.4.4 (Native): a capped label hidden from screen readers is a picture, not text", () => {
  const root = fixture({
    "mobile/src/F.tsx": `<View accessibilityElementsHidden importantForAccessibility="no">\n  <Text maxFontSizeMultiplier={1}>AB</Text>\n</View>\n<Text maxFontSizeMultiplier={1.2}>+3</Text>`,
  });
  assert.deepEqual(rule("nativeFontScalingOff").scan(root).map((h) => h.line), [4]);
});

test("1.3.4: app.json's portrait is fine when the app unlocks at start", () => {
  const app = { "mobile/app.json": `{ "expo": { "orientation": "portrait" } }` };
  assert.equal(rule("orientationLocked").scan(fixture(app)).length, 1);
  assert.equal(rule("orientationLocked").scan(fixture({ ...app, "mobile/src/o.ts": `so.unlockAsync().catch(() => {});` })).length, 0);
});

test("2.4.2: a page whose layout draws a titled client is titled", () => {
  const root = fixture({
    "next-app/app/feed/nyheder/page.tsx": `export default function P() { return null; }`,
    "next-app/app/feed/layout.tsx": `import FeedClient from "./FeedClient";\nexport default function L({ children }) { return <FeedClient />; }`,
    "next-app/app/feed/FeedClient.tsx": `export default function FeedClient() { useTitle("Feed"); return null; }`,
  });
  assert.deepEqual(rule("pageWithoutTitle").scan(root), []);
});
