/**
 * The group admin settings' pure logic (src/admin/settings/logic.ts) against
 * the web's rules: the sub-group privacy floor (components/SubGroups.tsx), the
 * Faner switches' `hiddenTabs` (admin/faner/page.tsx), the list move — and
 * that its fixture handler, first in the chain, hides no other area's. Plain
 * asserts; run from mobile/:
 *
 *   node scripts/check-admin-settings.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-admin-settings-"));
const js = ts.transpileModule(fs.readFileSync("src/admin/settings/logic.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
fs.writeFileSync(path.join(out, "logic.js"), js);
const { withTabVisible, moved, PRIVACY_LEVELS, PRIVACY_WARNINGS, TOGGLEABLE_TABS } = require(path.join(out, "logic.js"));
const values = (list) => list.map((o) => o.value);

// D7 (OSO-1452): no floor under a sub-group; all three levels, in this order.
assert.deepStrictEqual(values(PRIVACY_LEVELS), ["public_group", "private_group", "secret_group"]);
// One name for the third level, the settings page's.
assert.deepStrictEqual(PRIVACY_LEVELS.map((l) => l.label), ["Offentlig", "Privat", "Skjult"]);
for (const l of PRIVACY_LEVELS) assert.ok(PRIVACY_WARNINGS[l.value], `a warning for ${l.value}`);

// Faner: ON = visible; the whole array goes, without duplicates.
assert.deepStrictEqual(withTabVisible(null, "medier", false), ["medier"]);
assert.deepStrictEqual(withTabVisible(["medier"], "medier", false), ["medier"]);
assert.deepStrictEqual(withTabVisible(["medier", "dokumenter"], "medier", true), ["dokumenter"]);
assert.deepStrictEqual(withTabVisible([], "undergrupper", true), []);
assert.deepStrictEqual(TOGGLEABLE_TABS.map((t) => t.key), ["begivenheder", "medlemmer", "medier", "dokumenter", "undergrupper"]);

// A move swaps neighbours and stops at the ends.
assert.deepStrictEqual(moved(["a", "b", "c"], 1, -1), ["b", "a", "c"]);
assert.deepStrictEqual(moved(["a", "b", "c"], 1, 1), ["a", "c", "b"]);
assert.deepStrictEqual(moved(["a", "b", "c"], 0, -1), ["a", "b", "c"]);
assert.deepStrictEqual(moved(["a", "b", "c"], 2, 1), ["a", "b", "c"]);


// THE FIXTURE CHAIN (src/dm/fixtures.ts AREAS): this file's handler is asked
// first and must answer only what it owns — the admin queues' counts on
// Fælleshaven and the tabs' sub-groups of Grønne Gårdlaug come
// through it, and a write it does not store reaches the area that does.
// The whole chain, transpiled with its relative imports — as ES modules: a
// fixture file may name a variable `exports`, which CommonJS output cannot hold.
const root = path.resolve("..");
const seen = new Set();
function emit(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const dest = path.join(out, "chain", path.relative(root, file)) + ".mjs";
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (file.endsWith(".json")) return fs.writeFileSync(dest, `export default ${fs.readFileSync(file, "utf8")};`);
  const src = fs.existsSync(`${file}.ts`) ? `${file}.ts` : `${file}.tsx`;
  const code = ts.transpileModule(fs.readFileSync(src, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, verbatimModuleSyntax: false } }).outputText;
  fs.writeFileSync(dest, code.replace(/from "(\.[^"]+)"/g, (_, dep) => {
    emit(path.resolve(path.dirname(file), dep));
    return `from "${dep}.mjs"`;
  }));
}
emit(path.resolve("src/dm/fixtures"));
(async () => {
  const { fixtureTransport } = await import(path.join(out, "chain", "mobile/src/dm/fixtures.mjs"));
  const get = async (p, query) => (await fixtureTransport.request({ method: "GET", path: p, query })).body.data;
  const have = await get("/groups/faelleshaven");
  // The admin area's counts are its queues' lengths (the post fixtures' own are a fixed 2/1/0).
  const pending = await get("/groups/faelleshaven/members", { status: "pending" });
  const flags = await get("/groups/faelleshaven/flags", { status: "pending" });
  assert.deepStrictEqual([have.pendingCounts.requests, have.pendingCounts.flags], [pending.length, flags.length], "Fælleshaven carries the admin queues' counts");
  const kids = await get("/groups", { parent: "groenne-gaardlaug", sort: "newest" });
  assert.ok(kids.length > 0, "Grønne Gårdlaug lists its sub-groups");
  assert.strictEqual((await get("/groups", { parent: "klimagruppen" })).length, 2);
  // A setting saved here shows over the admin area's document; its counts stay.
  await fixtureTransport.request({ method: "PATCH", path: "/groups/faelleshaven", body: { name: "Haven" } });
  const renamed = await get("/groups/faelleshaven");
  assert.strictEqual(renamed.name, "Haven");
  assert.deepStrictEqual(renamed.pendingCounts, have.pendingCounts);
  // Another area's write (the emoji policy) is not taken here.
  const emoji = await fixtureTransport.request({ method: "PATCH", path: "/groups/faelleshaven", body: { customEmojisWhoCanAdd: "admins_only" } });
  assert.strictEqual(emoji.body.data.customEmojisWhoCanAdd, "admins_only");
  console.log("check-admin-settings: ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
