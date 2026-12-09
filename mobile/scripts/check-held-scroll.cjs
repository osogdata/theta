/**
 * A scroll held while the Android keyboard slides is replayed after it is up
 * (`ChatScroll`, src/dm/keyboard.tsx). React Native clears the event it
 * dispatched once its handlers have run (`nativeEvent` becomes null), so the
 * replay must carry a copy of what the event said, not the event: replaying
 * the event itself crashed the app on every thread whose list scrolled under
 * the rising keyboard ("Cannot read property 'layoutMeasurement' of null",
 * THETA-MOBILE-13/14/1C/1D, 2026-12-06). No test runner in mobile/, so plain
 * asserts; run from mobile/:
 *
 *   node scripts/check-held-scroll.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-held-scroll-"));
const js = ts.transpileModule(fs.readFileSync("src/dm/heldScroll.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
fs.writeFileSync(path.join(out, "heldScroll.js"), js);
const { holdScroll } = require(path.join(out, "heldScroll.js"));

// The event as a FlatList's scroll component receives it.
const event = {
  nativeEvent: {
    contentOffset: { x: 0, y: 312 },
    contentSize: { width: 400, height: 2400 },
    layoutMeasurement: { width: 400, height: 700 },
    contentInset: { top: 0, left: 0, bottom: 0, right: 0 },
    zoomScale: 1,
  },
  timeStamp: 1234,
  persist() {},
};
const held = holdScroll(event);

// What React Native does to the event once its handlers have returned.
event.nativeEvent = null;

assert.ok(held.nativeEvent, "the held scroll keeps its nativeEvent after the event is released");
assert.strictEqual(held.nativeEvent.contentOffset.y, 312, "where the list stood (the thread's arrow, the list's own bookkeeping)");
assert.strictEqual(held.nativeEvent.layoutMeasurement.height, 700, "the list's window (VirtualizedList reads it on every scroll)");
assert.strictEqual(held.nativeEvent.contentSize.height, 2400);
assert.strictEqual(held.timeStamp, 1234, "VirtualizedList times its scroll velocity by it");

// And ChatScroll holds the copy, never the event.
const keyboard = fs.readFileSync("src/dm/keyboard.tsx", "utf8");
assert.ok(!/held\.current\s*=\s*e\s*;/.test(keyboard), "ChatScroll must not hold the scroll event itself: hold holdScroll(e)");
assert.ok(/held\.current\s*=\s*holdScroll\(e\)/.test(keyboard), "ChatScroll holds holdScroll(e)");

console.log("check-held-scroll: ok");
