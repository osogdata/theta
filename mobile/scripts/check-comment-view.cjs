/**
 * The comment view's rows (src/comments/visibility.ts over the web's
 * next-app/lib/commentVisibility.ts, OSO-646/OSO-894): what a card and the
 * post screen show, and where the "+" buttons go; and a comment's long-press
 * menu (src/comments/menu.ts). Run from mobile/:
 *
 *   node scripts/check-comment-view.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-comment-view-"));
// The files keep their places, so `../../../next-app/lib/…` resolves; react from mobile's node_modules.
for (const f of ["mobile/src/comments/visibility.ts", "mobile/src/comments/menu.ts", "next-app/lib/commentVisibility.ts", "next-app/lib/ownComments.ts"]) {
  const js = ts.transpileModule(fs.readFileSync(path.join("..", f), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
  fs.writeFileSync(path.join(out, f).replace(/\.ts$/, ".js"), js);
}
fs.symlinkSync(path.resolve("node_modules"), path.join(out, "node_modules"));
const { threadRows } = require(path.join(out, "mobile/src/comments/visibility.js"));
const eq = (a, b) => assert.deepStrictEqual(a, b);

const NONE = new Set();
const c = (id, replyCount = 0) => ({ id, parentId: null, replyCount });
const r = (id, parentId) => ({ id, parentId, depth: 1, replyCount: 0 });
/** The rows as short strings: `c1`, `  r11` (a reply), `+2` (a gap), `?` (unknown count). */
const show = (rows) => rows.map((x) => (x.kind === "gap" ? `${x.level === "reply" ? "  " : ""}+${x.count ?? "?"}` : `${x.reply ? "  r" : "c"}${x.comment.id}`));
const card = (comments, view = {}, own = NONE) => show(threadRows(comments, { revealed: NONE, ...view }, own));

const cs = (n, from = 1) => Array.from({ length: n }, (_, i) => c(i + from));

// A card: the first 3, oldest first; the rest behind one button, counted.
const six = cs(6);
eq(card(six), ["c1", "c2", "c3", "+3"]);
// No button hides only 1 or 2: 5 comments are simply shown.
eq(card(cs(5)), ["c1", "c2", "c3", "c4", "c5"]);
// A tap reveals 3 — or all, when 1–2 would be left behind.
eq(card(cs(9), { revealed: new Set([4, 5, 6]) }), ["c1", "c2", "c3", "c4", "c5", "c6", "+3"]);
eq(card(six, { revealed: new Set([4, 5, 6]) }), ["c1", "c2", "c3", "c4", "c5", "c6"]);

// Replies are folded behind "Vis svar (N)" — from 3 up; 1–2 are shown.
const withReplies = [c(1, 3), r(11, 1), r(12, 1), r(13, 1), c(2, 2), r(21, 2), r(22, 2)];
eq(card(withReplies), ["c1", "  +3", "c2", "  r21", "  r22"]);
eq(card(withReplies, { revealed: new Set([11, 12, 13]) }), ["c1", "  r11", "  r12", "  r13", "c2", "  r21", "  r22"]);

// Home feed with something new: only the new, the oldest behind a leading button.
eq(card(six, { unread: new Set([6]) }), ["+5", "c6"]);
// A new reply carries its comment, and brings the 3 replies before it.
const thread = [c(1, 7), r(11, 1), r(12, 1), r(13, 1), r(14, 1), r(15, 1), r(16, 1), r(17, 1), ...cs(4, 2)];
eq(card(thread, { unread: new Set([17]) }), ["c1", "  +3", "  r14", "  r15", "  r16", "  r17", "+4"]);
// OSO-1048: a feed preview (no depth) carries a reply's deleted parent as a tombstone; the reply nests under it.
eq(card([{ ...c(1, 1), state: "removed" }, { id: 11, parentId: 1, replyCount: 0 }], { unread: new Set([11]), totalTopLevel: 1 }), ["c1", "  r11"]);

// Your own comment never folds.
eq(card(cs(8), {}, new Set([8])), ["c1", "c2", "c3", "+4", "c8"]);

// A card's preview can know counts without rows: the post's top-level total
// and a comment's replyCount still say how many.
eq(card([c(1, 4), c(2), c(3)], { totalTopLevel: 7 }), ["c1", "  +4", "c2", "c3", "+4"]);
// Unknown rows with two gaps to put them in: no number until the thread is read.
eq(card([c(1), c(2), c(3), c(9)], { unread: new Set([2]), totalTopLevel: 12 }), ["+?", "c2", "+?"]);

// The post screen: the first 10, a notification's comments counted in.
eq(card(cs(13), { screen: true }), [...cs(10).map((x) => `c${x.id}`), "+3"]);
eq(card(cs(13), { screen: true, targets: new Set([13]) }), [...cs(9).map((x) => `c${x.id}`), "+3", "c13"]);
// A linked reply opens its comment's replies around it.
eq(card([c(1, 5), r(11, 1), r(12, 1), r(13, 1), r(14, 1), r(15, 1)], { screen: true, targets: new Set([12]) }), ["c1", "  r11", "  r12", "  +3"]);

// A reply to a reply names whom it answers; a reply to the comment does not.
const nested = threadRows([c(1, 2), r(11, 1), { ...r(12, 11), depth: 2 }], { revealed: NONE }, NONE);
eq(nested.map((x) => x.replyTo?.id ?? null), [null, null, 11]);
// …unless its body already opens with that author's @-mention, as "Svar" writes it (OSO-914).
const tagged = (userId) => ({ ...r(12, 11), depth: 2, bodyBlocks: [{ type: "paragraph", content: [{ type: "mention", userId, name: "A" }, { type: "text", text: " ja" }] }] });
const chipFor = (reply) => threadRows([c(1, 2), { ...r(11, 1), author: { id: 7 } }, reply], { revealed: NONE }, NONE)[2].replyTo?.id ?? null;
eq(chipFor(tagged(7)), null);
eq(chipFor(tagged(8)), 11);

// --- the ⋮ menu: Gem kommentar, Redigér/Anmeld/Kopiér as `can` allows, Slet last ---
const { commentMenu, rowCan } = require(path.join(out, "mobile/src/comments/menu.js"));
const keys = (can, filable = false) => commentMenu({ can }, filable).map((a) => a.key);
const own = { edit: true, delete: true, flag: false };
eq(keys(own), ["edit", "copy", "delete"]);
eq(keys({ edit: false, delete: false, flag: true }, true), ["addToDocuments", "copy", "flag"]);
eq(keys({ edit: false, delete: true, flag: true }), ["copy", "flag", "delete"]);
// Full rights, Reagér and Svar included: still only the menu's own items.
eq(keys({ edit: true, delete: true, flag: true, react: true, reply: true }, true), ["edit", "addToDocuments", "copy", "flag", "delete"]);
// Gem kommentar (OSO-2354) first, where the server takes a save; Fjern fra gemte on a saved one whatever `can` says now.
const saving = (can, isBookmarked) => commentMenu({ can, isBookmarked }, false).map((a) => a.key);
eq(saving({ ...own, bookmark: true }, false), ["bookmark", "edit", "copy", "delete"]);
eq(saving({ ...own, bookmark: false }, false), ["edit", "copy", "delete"]); // an event's discussion, a held comment
eq(saving({ ...own, bookmark: false }, true), ["unbookmark", "edit", "copy", "delete"]);
eq(saving({ ...own, bookmark: true }, undefined), ["edit", "copy", "delete"]); // a server from before it

// …and the row shows them by the comment's rights, as CommentRow draws them.
const may = { react: true, reply: true };
const cm = (over = {}) => ({ can: may, state: "visible", publishedAt: "2026-11-16T10:00:00Z", ...over });
eq(rowCan(cm(), true), { react: true, reply: true });
eq(rowCan(cm({ publishedAt: null }), true), { react: false, reply: false }); // still being sent
eq(rowCan(cm({ state: "removed" }), true), { react: false, reply: true }); // deleted: no reacting
eq(rowCan(cm({ can: { ...may, react: false } }), true), { react: false, reply: true });
eq(rowCan(cm({ can: { ...may, reply: false } }), true), { react: true, reply: false });
eq(rowCan(cm(), false), { react: true, reply: false }); // no reply to start here

console.log("comment view: all assertions passed");
