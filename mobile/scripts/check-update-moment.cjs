/**
 * When the app looks for an EAS Update and when it switches to one while it
 * stays alive (src/shell/updateMoment.ts, OSO-1683). No test runner in
 * mobile/, so plain asserts; run from mobile/:
 *
 *   node scripts/check-update-moment.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-update-moment-"));
const js = ts.transpileModule(fs.readFileSync("src/shell/updateMoment.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
fs.writeFileSync(path.join(out, "updateMoment.js"), js);
const { atRest, checkDue, mayReload, CHECK_EVERY, AWAY_LONG } = require(path.join(out, "updateMoment.js"));

const MIN = 60_000;
assert.ok(CHECK_EVERY >= 30 * MIN && CHECK_EVERY <= 60 * MIN);
assert.strictEqual(checkDue(10 * MIN, 0), false, "a check 10 minutes after the last one");
assert.strictEqual(checkDue(CHECK_EVERY, 0), true);

// The container's state as expo-router builds it: `__root`, the app's root stack, the tabs, a stack per tab.
const stack = (...names) => ({ index: names.length - 1, routes: names.map((name) => ({ name })) });
const tabs = (front, stacks = {}) => {
  const names = ["(feed)", "(grupper)", "(begivenheder)", "beskeder", "(notifikationer)", "(profil)"];
  return { index: names.indexOf(front), routes: names.map((name) => ({ name, state: stacks[name] })) };
};
const root = (t, ...over) => ({ routes: [{ name: "__root", state: { index: over.length, routes: [{ name: "(tabs)", state: t }, ...over.map((name) => ({ name }))] } }] });

assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed") }))), true, "the feed's root, as a cold start opens");
assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed"), beskeder: stack("index"), "(grupper)": stack("grupper") }))), true, "other tabs visited, at their roots");
assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed") })).routes[0].state), true, "the app's root stack without the `__root` wrapper");
const withIndex = root(tabs("(feed)", { "(feed)": stack("feed") }));
withIndex.routes[0].state.routes.unshift({ name: "index" });
assert.strictEqual(atRest(withIndex), true, "the root's Redirect left under the tabs draws nothing");

assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed", "opslag/[id]") }))), false, "a post open on the feed");
assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed"), beskeder: stack("index", "[id]") }))), false, "a conversation left open in Beskeder");
assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed"), "(grupper)": stack("grupper", "grupper/[slug]") }))), false, "a pushed screen on a tab behind");
assert.strictEqual(atRest(root(tabs("(feed)", { "(feed)": stack("feed") }), "skriv")), false, "the post composer over the tabs");
assert.strictEqual(atRest(root(tabs("(grupper)", { "(grupper)": stack("grupper") }))), false, "another tab in front: a cold start opens on the feed");
assert.strictEqual(atRest(root(undefined)), false, "no tabs yet");
assert.strictEqual(atRest(undefined), false, "no navigation state");

const ok = { pending: true, away: AWAY_LONG, outside: false, atRest: true, busy: false };
assert.strictEqual(mayReload(ok), true);
assert.strictEqual(mayReload({ ...ok, pending: false }), false, "nothing downloaded");
assert.strictEqual(mayReload({ ...ok, away: AWAY_LONG - 1 }), false, "back too soon");
assert.strictEqual(mayReload({ ...ok, outside: true }), false, "brought back by a notification or a link");
assert.strictEqual(mayReload({ ...ok, atRest: false }), false, "a screen a reload would lose");
assert.strictEqual(mayReload({ ...ok, busy: true }), false, "a call, a write, a sheet, the keyboard …");

console.log("check-update-moment: ok");
