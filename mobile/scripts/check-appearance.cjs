/**
 * Udseende's three settings in the app (OSO-1243/1244/1245): the Text mapping
 * (src/ui/Text.tsx `typeset`: size and weight) and the four theme palettes
 * (src/ui/theme.ts `palette`: light/dark × Høj kontrast), and what an open web
 * page is told when the look changes (src/bridge.ts `liveLookScript`), and
 * that Vibrationer off stops every haptic (src/ui/haptics.ts, OSO-1188). Plain
 * asserts, with react-native, expo-secure-store, expo-haptics and ./config
 * stubbed; run from
 * mobile/:
 *
 *   node scripts/check-appearance.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const Module = require("module");
const ts = require(path.resolve("node_modules/typescript"));

const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-appearance-"));
for (const file of ["src/ui/Text.tsx", "src/ui/Switch.tsx", "src/ui/theme.ts", "src/settings/appearance.ts", "src/bridge.ts", "src/ui/haptics.ts"]) {
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const dest = path.join(out, file.replace(/\.tsx?$/, ".js"));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, js);
}

// What the files above import from outside themselves.
const flatten = (s) => (Array.isArray(s) ? Object.assign({}, ...s.map(flatten)) : s || {});
const secure = {};
const buzzes = [];
const nightModes = [];
const stubs = {
  "react-native": {
    Platform: { OS: "ios" },
    StyleSheet: { flatten, create: (x) => x },
    Text: "Text",
    TextInput: "TextInput",
    useColorScheme: () => "light",
    Appearance: { setColorScheme() {} },
    AccessibilityInfo: {},
  },
  "expo-secure-store": { getItem: (k) => secure[k] ?? null, setItem: (k, v) => (secure[k] = v) },
  "expo-haptics": {
    selectionAsync: async () => buzzes.push("selection"),
    impactAsync: async (style) => buzzes.push(`impact ${style}`),
    notificationAsync: async (type) => buzzes.push(`notification ${type}`),
    ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
    NotificationFeedbackType: { Success: "success" },
  },
  "./config": { APP_VERSION: "test" },
  "expo-constants": { __esModule: true, default: { expoConfig: { extra: {} } } },
  "../../modules/theta-appearance": { __esModule: true, default: { setNightMode: (scheme) => nightModes.push(scheme) } },
  "react-native-reanimated": {},
};
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  if (stubs[request]) return stubs[request];
  if (request === "react" || request.startsWith("react/")) return load.call(this, require.resolve(request, { paths: [process.cwd()] }), parent, ...rest);
  return load.call(this, request, parent, ...rest);
};

const { typeset } = require(path.join(out, "src/ui/Text.js"));
const { palette } = require(path.join(out, "src/ui/theme.js"));
const eq = assert.deepStrictEqual;
const flat = (r) => flatten(r.style);

// --- Text: size ----------------------------------------------------------------------------
const normal = { scale: 1, bold: false };
const larger = { scale: 1.3, bold: false };
// Normal changes nothing but the face.
eq(flat(typeset({ fontSize: 15, lineHeight: 20 }, normal)).fontSize, 15);
// Larger: size and line height × 1.3.
eq(flat(typeset({ fontSize: 10, lineHeight: 20 }, larger)).fontSize, 13);
eq(flat(typeset({ fontSize: 10, lineHeight: 20 }, larger)).lineHeight, 26);
// No size named: RN's 14, scaled; nested, it inherits its (scaled) parent's.
eq(flat(typeset({}, larger)).fontSize, 14 * 1.3);
eq(flat(typeset({}, larger, { nested: true })).fontSize, undefined);
eq(flat(typeset({ fontSize: 10 }, larger, { nested: true })).fontSize, 13);
// A fixed size stays fixed.
eq(flat(typeset({ fontSize: 10 }, larger, { allowFontScaling: false })).fontSize, 10);
// A capped label stays within its cap in total (OS scale × ours).
const capped = typeset({ fontSize: 10 }, larger, { maxFontSizeMultiplier: 2 });
eq(flat(capped).fontSize, 13);
assert.ok(Math.abs(1.3 * capped.maxFontSizeMultiplier - 2) < 1e-9, "1.3 × the new cap is the old cap");
// A cap below our factor: the factor is cut to the cap, and the phone's scale gets no more.
const tight = typeset({ fontSize: 10 }, larger, { maxFontSizeMultiplier: 1.2 });
eq(flat(tight).fontSize, 12);
eq(tight.maxFontSizeMultiplier, 1);
// Smaller is smaller.
eq(flat(typeset({ fontSize: 20 }, { scale: 0.9, bold: false })).fontSize, 18);

// --- Text: weight --------------------------------------------------------------------------
const face = (style, look) => flat(typeset(style, look)).fontFamily;
const bold = { scale: 1, bold: true };
// Off: the body is Regular (Light until 2026-12-08), 700 is SemiBold (OSO-969).
eq(face({}, normal), "Inter-Regular");
eq(face({ fontWeight: "500" }, normal), "Inter-Medium");
eq(face({ fontWeight: "700" }, normal), "Inter-SemiBold");
// On: one step heavier, 600 and up Inter-Bold.
eq(face({}, bold), "Inter-Medium");
eq(face({ fontWeight: "200" }, bold), "Inter-Light");
eq(face({ fontWeight: "400" }, bold), "Inter-Medium");
eq(face({ fontWeight: "500" }, bold), "Inter-SemiBold");
eq(face({ fontWeight: "600" }, bold), "Inter-Bold");
eq(face({ fontWeight: "700" }, bold), "Inter-Bold");
// Høj kontrast (OSO-1300): the body is Medium, as the web's `.high-contrast body`;
// a named weight keeps its file, and with Ekstra tydelig tekst too the body stays Medium.
const contrastLook = { scale: 1, bold: false, contrast: true };
eq(face({}, contrastLook), "Inter-Medium");
eq(face({ fontStyle: "italic" }, contrastLook), "Inter-MediumItalic");
eq(face({ fontWeight: "600" }, contrastLook), "Inter-SemiBold");
eq(face({ fontWeight: "300" }, contrastLook), "Inter-Light");
eq(face({}, { scale: 1, bold: true, contrast: true }), "Inter-Medium");
// iOS reads a font's weight off the last word of its name (React Native's
// RCTGetFontWeight), so a second embedded Inter file ending in "light" ties
// with Inter-Light and may win: the iPhone's body text then draws thinner
// (Inter-ExtraLight did, until 2026-11-30). Only Inter-Light may end so.
const EMBEDDED = require(path.resolve("app.json")).expo.plugins.find((p) => Array.isArray(p) && p[0] === "expo-font")[1].fonts;
const LIGHTS = EMBEDDED.map((f) => path.basename(f).replace(/\.[ot]tf$/, "")).filter((n) => /light$/i.test(n));
assert.deepStrictEqual(LIGHTS, ["Inter-Light"], `only Inter-Light may end in "light" on iOS, not ${LIGHTS.join(", ")}`);
// Italics only from the files app.json embeds.
const EMBEDDED_ITALICS = JSON.stringify(require(path.resolve("app.json"))).match(/Inter-\w*Italic/g);
for (const look of [normal, bold]) {
  for (const w of ["100", "200", "300", "400", "normal", "500", "600", "700", "bold", "800", "900"]) {
    const f = face({ fontWeight: w, fontStyle: "italic" }, look);
    assert.ok(EMBEDDED_ITALICS.includes(f), `${w} italic${look.bold ? " (bold)" : ""} is ${f}`);
  }
}
eq(face({ fontWeight: "600", fontStyle: "italic" }, bold), "Inter-BoldItalic");
// Each body has its own italic (OSO-1235's files): Regular, and Medium when bolder.
eq(face({ fontStyle: "italic" }, normal), "Inter-Italic");
eq(face({ fontStyle: "italic" }, bold), "Inter-MediumItalic");
// An explicit face keeps its face, and its size follows.
eq(flat(typeset({ fontFamily: "Menlo", fontSize: 10 }, larger)), { fontFamily: "Menlo", fontSize: 13 });

// --- Theme: the four palettes ----------------------------------------------------------------
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** A see-through ground (`rgba(…)`) as it shows over what lies under it: a hex either way. */
const over = (colour, under) => {
  const m = colour.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/);
  if (!m) return colour;
  const a = Number(m[4]);
  const hex = [1, 2, 3].map((i, k) => Math.round(Number(m[i]) * a + parseInt(under.slice(1 + 2 * k, 3 + 2 * k), 16) * (1 - a)));
  return `#${hex.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
};
for (const dark of [false, true]) {
  const name = dark ? "dark" : "light";
  const base = palette(dark, false);
  const hc = palette(dark, true);
  eq(base.contrast, false);
  eq(hc.contrast, true);
  assert.notStrictEqual(base, hc);
  // All text one ink, no grey levels (OSO-1300): black on light, white on dark.
  for (const ink of ["text", "theirText", "muted", "subtle"]) eq(hc[ink], dark ? "#ffffff" : "#000000", `${name} HC: ${ink}`);
  // A placeholder stays apart from typed text, at 7:1 on every ground and
  // field, in every look (WCAG 1.4.6, OSO-1698).
  for (const p of [base, hc]) {
    assert.notStrictEqual(p.placeholder, p.text);
    for (const ground of ["bg", "ground", "card", "surface", "field", "fill"]) {
      const r = ratio(p.placeholder, p[ground]);
      assert.ok(r >= 7, `${name}${p.contrast ? " HC" : ""}: placeholder on ${ground} is ${r.toFixed(2)}:1`);
    }
    // The idle send button (dm/Composer): its white arrow at 3:1 on it, and
    // the button 3:1 on the field, or ringed by solidEdge.
    const arrow = ratio("#ffffff", p.sendIdle);
    assert.ok(arrow >= 3, `${name}${p.contrast ? " HC" : ""}: the arrow on sendIdle is ${arrow.toFixed(2)}:1`);
    const onField = Math.min(...["card", "field"].map((g) => ratio(p.sendIdle, p[g])));
    assert.ok(onField >= 3 || p.solidEdge, `${name}${p.contrast ? " HC" : ""}: sendIdle is ${onField.toFixed(2)}:1 on the field`);
  }
  // Grey text, links and the primary ink at 7:1 on every ground they land on.
  for (const ink of ["text", "muted", "subtle", "link", "primary"]) {
    for (const ground of ["bg", "ground", "card", "surface", "field"]) {
      const r = ratio(hc[ink], hc[ground]);
      assert.ok(r >= 7, `${name} HC: ${ink} on ${ground} is ${r.toFixed(2)}:1`);
    }
  }
  // Each state's ink on its own (stronger) ground at 7:1.
  for (const [ink, ground] of [["anon", "anonBg"], ["green", "greenBg"], ["warn", "warnBg"], ["primary", "primaryMuted"], ["text", "unreadRow"], ["text", "highlight"]]) {
    const r = ratio(hc[ink], hc[ground]);
    assert.ok(r >= 7, `${name} HC: ${ink} on ${ground} is ${r.toFixed(2)}:1`);
  }
  // Borders and edges you can see: 3:1 on the card and the page.
  for (const edge of ["border", "cardBorder", "fieldBorder", "inputBorder", "switchOff"]) {
    for (const ground of ["card", "ground"]) {
      const r = ratio(hc[edge], hc[ground]);
      assert.ok(r >= 3, `${name} HC: ${edge} on ${ground} is ${r.toFixed(2)}:1`);
    }
  }
  // Your own bubble, the bot greeting on both bubbles, a red button and a solid violet one at 7:1.
  for (const [ink, ground] of [["mineText", "mineBubble"], ["mineBotAddress", "mineBubble"], ["botAddress", "theirBubble"], ["botAddress", "field"], ["onDanger", "dangerSolid"], ["onPrimarySolid", "primarySolid"]]) {
    const r = ratio(hc[ink], hc[ground]);
    assert.ok(r >= 7, `${name} HC: ${ink} on ${ground} is ${r.toFixed(2)}:1`);
  }
  // Høj kontrast: a solid fill that does not stand off the page at 3:1 (a deep violet
  // button, your own bubble, a red button) gets solidEdge, itself 3:1 on that fill and the page.
  for (const fill of ["primarySolid", "mineBubble", "dangerSolid"]) {
    const onPage = Math.min(...["bg", "card"].map((g) => ratio(hc[fill], hc[g])));
    if (onPage >= 3) continue;
    assert.ok(hc.solidEdge, `${name} HC: ${fill} is ${onPage.toFixed(2)}:1 on the page and has no solidEdge`);
    for (const g of [fill, "bg", "card"]) assert.ok(ratio(hc.solidEdge, hc[g]) >= 3, `${name} HC: solidEdge on ${g} is ${ratio(hc.solidEdge, hc[g]).toFixed(2)}:1`);
  }
  // A document's file-type letters on their fill (documents/DocumentBadge): 7:1 in every look.
  for (const p of [base, hc]) {
    for (const kind of ["Pdf", "Text", "Sheet", "Slides"]) {
      const r = ratio(p[`file${kind}Ink`], p[`file${kind}`]);
      assert.ok(r >= 7, `${name}${p.contrast ? " HC" : ""}: file${kind}Ink on file${kind} is ${r.toFixed(2)}:1`);
    }
  }
  // A button's words on its fill (src/ui/Button.tsx), a count's on the
  // primary and your own bubble's: 7:1 in every look (WCAG 1.4.6, OSO-1698).
  for (const p of [base, hc]) {
    for (const [ink, fill] of [["primaryText", "primary"], ["onPrimarySolid", "primarySolid"], ["onDanger", "dangerSolid"], ["mineText", "mineBubble"]]) {
      const r = ratio(p[ink], p[fill]);
      assert.ok(r >= 7, `${name}${p.contrast ? " HC" : ""}: ${ink} on ${fill} is ${r.toFixed(2)}:1`);
    }
  }
  // Without Høj kontrast too, text reaches 7:1 on every ground (OSO-1698).
  for (const ink of ["text", "muted", "subtle", "link", "primary", "danger", "accent"]) {
    for (const ground of ["bg", "ground", "card", "surface", "field"]) {
      const r = ratio(base[ink], base[ground]);
      assert.ok(r >= 7, `${name}: ${ink} on ${ground} is ${r.toFixed(2)}:1`);
    }
  }
  // A see-through ground (dark's greenBg, warnBg …) is measured as it shows on the card.
  for (const [ink, ground] of [["green", "card"], ["green", "greenBg"], ["warn", "warnBg"], ["warn", "card"], ["anon", "anonBg"], ["danger", "dangerBg"], ["primary", "primaryMuted"]]) {
    const r = ratio(base[ink], over(base[ground], base.card));
    assert.ok(r >= 7, `${name}: ${ink} on ${ground} is ${r.toFixed(2)}:1`);
  }
  // A reply's quoted message: 7:1 in every look (WCAG 1.4.6, OSO-1698).
  for (const p of [base, hc]) {
    const r = ratio(p.quoteText, p.quote);
    assert.ok(r >= 7, `${name}${p.contrast ? " HC" : ""}: quoteText on quote is ${r.toFixed(2)}:1`);
  }
  // A new comment's dot by its time: a mark you can see (3:1) on every ground under a comment.
  for (const p of [base, hc]) {
    for (const ground of ["bg", "ground", "card", "fill", "highlight"]) {
      const r = ratio(p.newDot, p[ground]);
      assert.ok(r >= 3, `${name}${p.contrast ? " HC" : ""}: newDot on ${ground} is ${r.toFixed(2)}:1`);
    }
  }
  // Red text on its own box: AA, and 7:1 under Høj kontrast (as the web's).
  assert.ok(ratio(hc.danger, hc.dangerBg) >= 7, `${name} HC: danger on dangerBg is ${ratio(hc.danger, hc.dangerBg).toFixed(2)}:1`);
  // The pale grounds are stronger: further from the card than without.
  for (const pale of ["unreadRow", "highlight", "anonBg", "greenBg", "warnBg", "primaryMuted"]) {
    if (base[pale].startsWith("#")) assert.ok(ratio(hc[pale], hc.card) > ratio(base[pale], base.card), `${name} HC: ${pale} is not stronger`);
  }
}

// --- A switch the phone locks on is disabled but not faded (SwitchRow) -------------------------
const { rowSwitchState } = require(path.join(out, "src/ui/Switch.js"));
eq(rowSwitchState(undefined, true), { disabled: true, dimmed: false });
eq(rowSwitchState(true, undefined), { disabled: true, dimmed: true });
eq(rowSwitchState(undefined, undefined), { disabled: false, dimmed: false });

// --- An open web page follows a change (TabWebView) ------------------------------------------
const { liveLookScript } = require(path.join(out, "src/bridge.js"));
const page = () => {
  const store = {};
  const classes = new Set(["dark"]);
  const root = { style: { fontSize: "" }, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  const localStorage = { setItem: (k, v) => (store[k] = v) };
  return { store, classes, root, localStorage };
};
const run = (p, script) => new Function("document", "localStorage", script)({ documentElement: p.root }, p.localStorage);
const p1 = page();
run(p1, liveLookScript({ textSize: "larger", scale: 1.3, bold: true, contrast: true }));
eq(p1.root.style.fontSize, "130%");
eq([...p1.classes].sort(), ["bold-text", "dark", "high-contrast"]);
eq(p1.store, { "theta-text-size": "larger", "theta-bold-text": "1", "theta-high-contrast": "1" });
run(p1, liveLookScript({ textSize: "normal", scale: 1, bold: false, contrast: false }));
eq(p1.root.style.fontSize, "");
eq([...p1.classes], ["dark"]);
eq(p1.store["theta-high-contrast"], "0");

// --- Vibrationer (OSO-1188) -----------------------------------------------------------------
const loadHaptics = () => {
  delete require.cache[path.join(out, "src/ui/haptics.js")];
  return require(path.join(out, "src/ui/haptics.js"));
};
(async () => {
  let Haptics = loadHaptics();
  // On by default, and passed through as called.
  eq(Haptics.hapticsOn(), true);
  await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  await Haptics.selectionAsync();
  eq(buzzes.splice(0), ["impact medium", "notification success", "selection"]);
  // Off: not one, and still off on the next launch.
  Haptics.setHapticsOn(false);
  Haptics = loadHaptics();
  eq(Haptics.hapticsOn(), false);
  await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  await Haptics.selectionAsync();
  eq(buzzes, []);
  // On again.
  Haptics.setHapticsOn(true);
  await Haptics.selectionAsync();
  eq(buzzes.splice(0), ["selection"]);

  // --- The theme reaches Android's opening screen (modules/theta-appearance) ----------------
  const { applyStoredAppearance, setThemeChoice } = require(path.join(out, "src/settings/appearance.js"));
  secure["theta.theme"] = "dark";
  applyStoredAppearance();
  eq(nightModes.splice(0), ["dark"]);
  setThemeChoice("light");
  eq(nightModes.splice(0), ["light"]);
  setThemeChoice("system");
  eq(nightModes.splice(0), ["system"]);

  console.log("check-appearance: ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
