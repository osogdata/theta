/**
 * THE APP'S SHARED PIECES, KEPT SHARED (CONVENTIONS.md "Shared primitives", the
 * app's table) — the native twin of next-app's check-ratchets.mjs. Each count
 * may only fall. Outside src/ui/:
 *
 *   - a raw <TextInput>: a form's box is TextField, a list row's FieldRow,
 *     a search SearchField;
 *   - `backgroundColor: t.primary`: a filled button is Button (a badge, a
 *     bar or a dot is fine: raise the count in ratchets.json and say why in
 *     the commit);
 *   - react-native's own Text: ui/Text carries the font, the size setting and
 *     Ekstra tydelig tekst.
 *
 * Run from mobile/: node scripts/check-primitives.cjs
 */
const fs = require("fs");
const path = require("path");

const baseline = JSON.parse(fs.readFileSync("ratchets.json", "utf8"));
const files = [];
const walk = (dir) => {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) files.push(p);
  }
};
walk("src");
walk("app");
const outside = files.filter((f) => !f.startsWith(`src${path.sep}ui${path.sep}`));

const count = (re) =>
  outside.reduce((n, f) => {
    const hits = fs.readFileSync(f, "utf8").match(re);
    return n + (hits ? hits.length : 0);
  }, 0);

const found = {
  rawTextInputMax: count(/(?<!\w)<TextInput\b/g),
  // Written straight or as either side of a ternary (`on ? t.primary : t.card`).
  primaryFillMax: count(/backgroundColor: (?:[^,}\n]*[?:] *)?t\.primary\b/g),
  rnTextMax: count(/import \{[^}]*\bText\b[^}]*\} from "react-native"/g),
};
const say = {
  rawTextInputMax: "raw <TextInput> outside src/ui/. A form's text box is ui/TextField, a list row's FieldRow, a search SearchField",
  primaryFillMax: "`backgroundColor: t.primary` outside src/ui/. A filled button is ui/Button",
  rnTextMax: "react-native's own Text outside src/ui/. Use ui/Text",
};

const grew = Object.keys(found).filter((k) => found[k] > baseline[k]);
for (const k of grew) console.error(`${say[k]}: ${found[k]}, up from ${baseline[k]}. If it is deliberate, raise ${k} in mobile/ratchets.json.`);
if (grew.length) process.exit(1);
const fell = Object.keys(found).filter((k) => found[k] < baseline[k]);
console.log(`primitives: ${Object.keys(found).map((k) => `${k} ${found[k]}/${baseline[k]}`).join(", ")}${fell.length ? ` (lower ${fell.join(", ")} in mobile/ratchets.json)` : ""}`);
