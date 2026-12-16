/**
 * The feed's update card (src/appUpdate.ts, OSO-1682): which versions are
 * behind, how long its × holds, and which store each phone is sent to. No test
 * runner in mobile/, so plain asserts; run from mobile/:
 *
 *   node scripts/check-app-update.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-app-update-"));
const js = ts.transpileModule(fs.readFileSync("src/appUpdate.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
fs.writeFileSync(path.join(out, "appUpdate.js"), js);
const { isOlder, updateDue, updateStores } = require(path.join(out, "appUpdate.js"));

// Part by part, as numbers: 1.0.9 is older than 1.0.13, which a string compare gets wrong.
assert.strictEqual(isOlder("1.0.9", "1.0.13"), true);
assert.strictEqual(isOlder("1.0.12", "1.0.13"), true);
assert.strictEqual(isOlder("1.0.13", "1.0.13"), false);
assert.strictEqual(isOlder("1.0.14", "1.0.13"), false);
assert.strictEqual(isOlder("1.1", "1.0.13"), false);
assert.strictEqual(isOlder("1.0", "1.0.1"), true);
// Not a version: never a card.
assert.strictEqual(isOlder("?", "1.0.13"), false);
assert.strictEqual(isOlder("1.0.12", "1.0.x"), false);

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 2);
assert.strictEqual(updateDue("1.0.12", "1.0.13", null, now), true);
// No server answer, an older server, or an unknown own version: nothing.
assert.strictEqual(updateDue("1.0.12", null, null, now), false);
assert.strictEqual(updateDue("1.0.12", undefined, null, now), false);
assert.strictEqual(updateDue(null, "1.0.13", null, now), false);
assert.strictEqual(updateDue("1.0.13", "1.0.13", null, now), false);
// Closed: gone for 14 days while this version is the newest...
assert.strictEqual(updateDue("1.0.12", "1.0.13", { version: "1.0.13", at: now - 13 * DAY }, now), false);
// ...back after them, if the phone is still behind...
assert.strictEqual(updateDue("1.0.12", "1.0.13", { version: "1.0.13", at: now - 14 * DAY }, now), true);
// ...and at once when a newer version ships.
assert.strictEqual(updateDue("1.0.12", "1.0.14", { version: "1.0.13", at: now - DAY }, now), true);

// iPhone: the App Store. Android: where the app came from; both while the build cannot tell.
assert.deepStrictEqual(updateStores("ios", undefined), ["appStore"]);
assert.deepStrictEqual(updateStores("android", undefined), ["googlePlay", "apk"]);
assert.deepStrictEqual(updateStores("android", "com.android.vending"), ["googlePlay"]);
assert.deepStrictEqual(updateStores("android", "com.google.android.packageinstaller"), ["apk"]);
assert.deepStrictEqual(updateStores("android", null), ["apk"]);

console.log("check-app-update: ok");
