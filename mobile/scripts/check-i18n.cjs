/**
 * The messages modules (src/i18n/messages): `tsc` already fails a key missing
 * from any language; this fails an English or Greenlandic side that still has
 * æ, ø or å in it (Greenlandic spelling has none of the three; a loanword is
 * respelled) — the web's lib/i18n/__tests__/messages.test.ts, without a
 * runner. Run from mobile/:
 *
 *   node scripts/check-i18n.cjs
 */
const fs = require("fs");
const path = require("path");

const dir = "src/i18n/messages";
const bad = [];
for (const f of fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f))) {
  const src = fs.readFileSync(path.join(dir, f), "utf8");
  const lines = src.split("\n");
  for (const lang of ["en", "kl"]) {
    const start = lines.findIndex((l) => l === `  ${lang}: {`);
    if (start < 0) {
      bad.push(`${f}: no ${lang} block`);
      continue;
    }
    // The block ends at the first line that closes it at the same indentation.
    let end = lines.findIndex((l, i) => i > start && /^  },?$/.test(l));
    if (end < 0) end = lines.length;
    for (let i = start + 1; i < end; i++) {
      if (/[æøåÆØÅ]/.test(lines[i])) bad.push(`${f}:${i + 1} (${lang}): ${lines[i].trim()}`);
    }
  }
}
// The group page's tab labels: every tab has one in every language — the
// Chat tab (group chat opt-in) too, which tabsFor never returns.
{
  const ts = require(path.resolve("node_modules/typescript"));
  require.extensions[".ts"] = (mod, file) =>
    mod._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, file);
  const group = require(path.resolve(dir, "group.ts")).default;
  const want = { da: "Chat", en: "Chat" };
  for (const lang of ["da", "en", "kl"]) {
    const label = group[lang].tab("chat");
    if (typeof label !== "string" || !label) bad.push(`group.ts (${lang}): no label for tab("chat")`);
    else if (want[lang] && label !== want[lang]) bad.push(`group.ts (${lang}): tab("chat") is "${label}", not "${want[lang]}"`);
  }
  // The join bar's and the leave row's words (rulings: "Deltag i chatten", "Forlad chatten").
  const dm = require(path.resolve(dir, "dm.ts")).default;
  const words = { joinGroupChat: { da: "Deltag i chatten", en: "Join the chat" }, leaveGroupChat: { da: "Forlad chatten", en: "Leave the chat" } };
  for (const [key, by] of Object.entries(words)) for (const [lang, text] of Object.entries(by)) if (dm[lang][key] !== text) bad.push(`dm.ts (${lang}): ${key} is "${dm[lang][key]}", not "${text}"`);
}
if (bad.length) {
  console.error(bad.join("\n"));
  process.exit(1);
}
console.log("i18n: English and Greenlandic have no Danish letters");
