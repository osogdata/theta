/**
 * `timeAgo` (src/dm/format.ts): relative under two weeks, the date past it —
 * the web's TimeAgo rule (OSO-857). No test runner in mobile/, so plain
 * asserts; run from mobile/:
 *
 *   node scripts/check-time.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-time-"));
// Paths from the repo root, so format.ts's relative imports (one reaches into next-app/) resolve.
for (const f of [
  "mobile/src/dm/format.ts",
  "mobile/src/i18n/core.ts",
  "mobile/src/i18n/capture.ts",
  "mobile/src/i18n/messages/common.ts",
  "mobile/src/i18n/messages/dm.ts",
  "mobile/src/i18n/messages/time.ts",
  "mobile/src/i18n/messages/calls.ts",
  "mobile/src/experiments/calls/callItemText.ts",
  "next-app/lib/emoji/categories.ts",
  "next-app/lib/joinList.ts",
]) {
  const js = ts.transpileModule(fs.readFileSync(path.join("..", f), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const dest = path.join(out, f.replace(/\.ts$/, ".js"));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, js);
}
const { timeAgo, buildRows, myReactions, isOwn, isMuted, unmuteLabel, messageText } = require(path.join(out, "mobile/src/dm/format.js"));

const DAY = 86_400_000;
// Noon local, so the day of the month is the same in any zone this runs in.
const now = new Date(2026, 5, 11, 12).getTime();
const ago = (days) => new Date(now - days * DAY).toISOString();

assert.strictEqual(timeAgo(ago(3), "da", now), "3d");
assert.strictEqual(timeAgo(ago(13), "da", now), "1u");
assert.strictEqual(timeAgo(ago(15), "da", now), "27. maj");
assert.strictEqual(timeAgo(ago(15), "en", now), "27 May");
// The year only when it is not this one.
const jan = new Date(2026, 0, 20, 12).getTime();
assert.strictEqual(timeAgo(new Date(2026, 0, 2, 12).toISOString(), "da", jan), "2. jan.");
assert.strictEqual(timeAgo(new Date(2025, 11, 28, 12).toISOString(), "da", jan), "28. dec. 2025");
assert.strictEqual(timeAgo("not a date", "da", now), "");

// A POST'S CARD IN A GROUP'S CHAT (OSO-1610) is a row of its own: not a bubble (no name, no cluster), not a grey
// system line. The messages around it do not cluster across it, and one without its post draws nothing.
const at = (min) => new Date(now + min * 60_000).toISOString();
const base = (id, min, extra) => ({ id, kind: "regular", post: null, createdAt: at(min), author: { id: 2, name: "Anna Holm" }, isMine: false, reactions: [], actionCode: null, actionText: null, ...extra });
const cardOf = (id, min, post) => base(id, min, { kind: "post_card", post, author: null });
const post = (authorId) => ({ id: 3000, author: authorId ? { id: authorId, name: "x" } : null, reactions: { counts: [{ emoji: "❤️", count: 2, mine: true }, { emoji: "👍", count: 1, mine: false }], mine: "❤️" } });
const shape = (rows) => rows.map((r) => (r.kind === "message" ? `${r.kind}:${r.pos}${r.showName ? ":name" : ""}` : r.kind));
const thread = [base(1, 0), cardOf(2, 1, post(5)), base(3, 2), cardOf(4, 3, null), { ...base(5, 4), kind: "system", actionCode: "user_left" }];
assert.deepStrictEqual(shape(buildRows(thread, { isGroup: true, lastReadId: null, locale: "da", selfId: 1 })), ["time", "message:single:name", "card", "message:single:name", "system"]);
// "Nye beskeder" goes over somebody else's card, an anonymous one too, and never over the reader's own post's.
const unreadAt = (card, selfId) => shape(buildRows([base(1, 0), card, base(3, 2)], { isGroup: true, lastReadId: 1, locale: "da", selfId }));
assert.deepStrictEqual(unreadAt(cardOf(2, 1, post(5)), 1), ["time", "message:single:name", "unread", "card", "message:single:name"]);
assert.deepStrictEqual(unreadAt(cardOf(2, 1, post(null)), 1), ["time", "message:single:name", "unread", "card", "message:single:name"]);
assert.deepStrictEqual(unreadAt(cardOf(2, 1, post(1)), 1), ["time", "message:single:name", "card", "unread", "message:single:name"]);
// The same test for what is announced, counted under the ↓ and counted as unread: mine, or my post's card.
assert.deepStrictEqual([isOwn(base(1, 0), 1), isOwn(base(1, 0, { isMine: true }), 1), isOwn(cardOf(2, 1, post(1)), 1), isOwn(cardOf(2, 1, post(5)), 1), isOwn(cardOf(2, 1, post(null)), null)], [false, true, true, false, false]);
// The bar's marks over a card are the reader's emojis on the POST; a message's are its own.
assert.deepStrictEqual(myReactions(cardOf(2, 1, post(5))), ["❤️"]);
assert.deepStrictEqual(myReactions(base(1, 0, { reactions: [{ emoji: "😂", count: 1, mine: true }] })), ["😂"]);

// A timed mute (OSO-1640): in force until its end, over once it has passed though nothing re-sent the row.
const HOUR = 3_600_000;
assert.strictEqual(isMuted({ muted: true, mutedUntil: null }, now), true);
assert.strictEqual(isMuted({ muted: true, mutedUntil: new Date(now + HOUR).toISOString() }, now), true);
assert.strictEqual(isMuted({ muted: true, mutedUntil: new Date(now - 1).toISOString() }, now), false);
assert.strictEqual(isMuted({ muted: false }, now), false);
// Its way back: the end's clock today, the day too on another, nothing when it does not end by itself.
assert.strictEqual(unmuteLabel({ mutedUntil: new Date(2026, 5, 11, 14, 30).toISOString() }, "da", new Date(now)), "Slå lyd til (slået fra til 14.30)");
assert.strictEqual(unmuteLabel({ mutedUntil: new Date(2026, 5, 12, 9, 5).toISOString() }, "da", new Date(now)), "Slå lyd til (slået fra til fredag 09.05)");
assert.strictEqual(unmuteLabel({ mutedUntil: null }, "da", new Date(now)), "Slå lyd til");

// A MESSAGE STARTING WITH A NUMBER (OSO-1678): "3. december kl 10" is markdown's list starting at 3. The text keeps its
// markers. The HTML is the server's renderMarkdown output, source newlines and all.
const text = (bodyHtml) => messageText({ bodyHtml, bodyMarkdown: null });
assert.strictEqual(text('<ol start="3">\n<li>december kl 10</li>\n</ol>'), "3. december kl 10");
// Tight ("1. a\n2. b"), loose ("1. a\n\n2. b") and nested ("1. a\n   - b\n2. c"); a marker never sits alone on its line.
assert.strictEqual(text("<ol>\n<li>Hej</li>\n<li>Farvel</li>\n</ol>"), "1. Hej\n2. Farvel");
assert.strictEqual(text("<ol>\n<li>\n<p>a</p>\n</li>\n<li>\n<p>b</p>\n</li>\n</ol>"), "1. a\n\n2. b");
assert.strictEqual(text("<ul>\n<li>\n<p>x</p>\n</li>\n<li>\n<p>y</p>\n</li>\n</ul>"), "• x\n\n• y");
assert.strictEqual(text("<ul>\n<li>3 stk</li>\n</ul>"), "• 3 stk");
assert.strictEqual(text("<ol>\n<li>a\n<ul>\n<li>b</li>\n</ul>\n</li>\n<li>c</li>\n</ol>"), "1. a\n\n• b\n\n2. c");
assert.strictEqual(text("<p>3 personer kommer</p>"), "3 personer kommer");
// One line break is one line ("Hej\nVerden"), two paragraphs a blank line between.
assert.strictEqual(text("<p>Hej<br />\nVerden</p>"), "Hej\nVerden");
assert.strictEqual(text("<p>Hej</p>\n<p>Verden</p>"), "Hej\n\nVerden");

console.log("check-time: ok");
