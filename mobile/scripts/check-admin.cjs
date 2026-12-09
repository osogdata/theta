/**
 * The group admin area's decisions (src/admin/logic.ts) against the web's:
 * which admin pages show whom, in which section (components/GroupAdminSidebar.tsx), the
 * member list's sections and chips (admin/medlemmer/page.tsx), what a flag
 * card shows (components/ModerationQueue.tsx). Plain asserts; run from mobile/:
 *
 *   node scripts/check-admin.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
// Through a require hook: logic.ts imports the group tree's rules (src/group/subgroups.ts).
require.extensions[".ts"] = (mod, file) => {
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  mod._compile(code, file);
};
const L = require(path.resolve("src/admin/logic.ts"));
const eq = (a, b) => assert.deepStrictEqual(a, b);

// --- the index -----------------------------------------------------------------------
const group = (can, extra = {}) => ({
  slug: "haven",
  can: { moderate: false, administer: false, createSubGroup: !!can.administer, ...can },
  pendingCounts: { requests: 2, flags: 1, spamReports: 3 },
  depth: 1,
  subGroupCount: 0,
  ...extra,
});
// The overview's sections, as [section, ...pages] in the web's order (GroupAdminSidebar).
const sections = (g, bot = false) => L.adminSections(g, bot).map((s) => [s.key, ...s.items.map((x) => x.key)]);

// A moderator: two sections only, the queues and Medlemmer & roller.
eq(sections(group({ moderate: true })), [
  ["medlemmer", "anmodninger", "medlemmer"],
  ["indhold", "moderering", "spam"],
]);
// D2 (OSO-1375): an admin of a depth-2 sub-group may make sub-groups, so
// Undergrupper is back; Massepost stays top-level only (D14), even with children.
eq(sections(group({ moderate: true, administer: true }, { depth: 2, subGroupCount: 1 })), [
  ["medlemmer", "anmodninger", "medlemmer", "invitationer"],
  ["indhold", "moderering", "spam"],
  ["gruppen", "indstillinger", "faner", "gruppechat", "undergrupper"],
  ["vaerktoejer", "statistik"],
]);
// Depth 3, the cap: no Undergrupper (`can.createSubGroup` false, and none there), no Massepost.
eq(sections(group({ moderate: true, administer: true, createSubGroup: false }, { depth: 3 })), [
  ["medlemmer", "anmodninger", "medlemmer", "invitationer"],
  ["indhold", "moderering", "spam"],
  ["gruppen", "indstillinger", "faner", "gruppechat"],
  ["vaerktoejer", "statistik"],
]);
// A moderator of a group with sub-groups: no Undergrupper, no Massepost (they are admin pages).
eq(sections(group({ moderate: true }, { subGroupCount: 2 })).flat().filter((k) => k === "undergrupper" || k === "massepost"), []);
// A parent group's admin, in the bot experiment: everything.
eq(sections(group({ moderate: true, administer: true }, { subGroupCount: 2 }), true), [
  ["medlemmer", "anmodninger", "medlemmer", "invitationer"],
  ["indhold", "moderering", "spam", "massepost"],
  ["gruppen", "indstillinger", "faner", "gruppechat", "undergrupper"],
  ["vaerktoejer", "statistik", "bot"],
]);
// Massepost only with sub-groups; Bot only when its read succeeded.
eq(sections(group({ moderate: true, administer: true }))[1], ["indhold", "moderering", "spam"]);
eq(sections(group({ moderate: true, administer: true }), false)[3], ["vaerktoejer", "statistik"]);
// Nobody who cannot moderate sees anything — not even an empty section.
eq(sections(group({})), []);

const pages = Object.fromEntries(L.adminSections(group({ moderate: true, administer: true }), false).flatMap((s) => s.items).map((x) => [x.key, x]));
eq([pages.anmodninger.badge, pages.moderering.badge, pages.spam.badge], [2, 1, 3]);
eq([pages.medlemmer.badge, pages.invitationer.badge, pages.statistik.badge], [undefined, undefined, undefined]);
eq(L.adminSections(group({ moderate: true }, { pendingCounts: null }), false).flatMap((s) => s.items).map((x) => x.badge ?? "-"), [0, "-", 0, 0]);
eq([...L.WEB_ONLY_PAGES].sort(), ["bot", "massepost", "statistik"]);

eq(L.pendingTotal({ pendingCounts: { requests: 2, flags: 1, spamReports: 3 } }), 6);
eq(L.pendingTotal({ pendingCounts: null }), 0);

const T = Date.parse("2026-09-25T12:00:00Z");
const at = (sec) => new Date(T - sec * 1000).toISOString();
eq([30, 60, 300, 3600, 7200, 86400, 3 * 86400, 604800, 14 * 86400].map((s) => L.spokenAgo(at(s), T)), [
  "lige nu", "for 1 minut siden", "for 5 minutter siden", "for 1 time siden", "for 2 timer siden",
  "for 1 dag siden", "for 3 dage siden", "for 1 uge siden", "for 2 uger siden",
]);

// --- members ----------------------------------------------------------------------------
const person = { isBot: false };
eq(["active", "pending", "invited", "banned", "expelled"].map((status) => L.memberSection({ status })), ["active", "waiting", "waiting", "removed", "removed"]);
eq(L.memberLabel({ status: "active", role: "moderator", bannedUntil: null, user: person }), "Moderator");
eq(L.memberLabel({ status: "active", role: "member", bannedUntil: null, user: { isBot: true } }), "Bot");
eq(L.memberLabel({ status: "banned", role: "member", bannedUntil: "2026-10-01T00:00:00Z", user: person }), "Suspenderet");
eq(L.memberLabel({ status: "banned", role: "member", bannedUntil: null, user: person }), "Udelukket");
eq(L.memberLabel({ status: "expelled", role: "member", bannedUntil: null, user: person }), "Bortvist");
eq(L.memberLabel({ status: "pending", role: "member", bannedUntil: null, user: person }), "Afventer godkendelse");
eq(L.memberLabel({ status: "invited", role: "member", bannedUntil: null, user: person }), "Inviteret");
// OSO-1105: a suspended member is active, and the chip says suspended rather than their role.
eq(L.memberLabel({ status: "active", role: "member", bannedUntil: null, suspendedUntil: "2026-10-24T00:00:00Z", user: person }), "Suspenderet");
eq(L.memberHint({ bannedUntil: null, banReason: null, suspendedUntil: "x", suspensionReason: "Personangreb" }, () => "Til i morgen"), "Til i morgen · Personangreb");
eq(L.memberHint({ bannedUntil: null, banReason: null }, () => "aldrig"), undefined);
eq(L.sanctionCopy("suspender", "Anna").text.startsWith("Anna kan ikke skrive"), true);

eq(["14", " 7 ", "1", "365", "0", "366", "1.5", "", "abc", "-3"].map(L.banDays), [14, 7, 1, 365, null, null, null, null, null, null]);
eq(L.sanctionCopy("bortvis", "Anna").text, "Anna fjernes fra gruppen, men kan anmode om at blive optaget igen.");
eq(L.sanctionCopy("udeluk", "Anna").confirm, "Udeluk");

// --- flags --------------------------------------------------------------------------------
eq(L.reporterLabel({ isAutomatic: true, reportedBy: null }), "Automatisk");
eq(L.reporterLabel({ isAutomatic: false, reportedBy: null }), "Anmeldt af en slettet bruger");
eq(L.reporterLabel({ isAutomatic: false, reportedBy: { name: " Anna Holm " } }), "Anmeldt af Anna Holm");

const blocks = [{ type: "paragraph", content: [{ type: "text", text: "Hej" }] }];
const post = { id: 9, group: { slug: "høst" }, author: { name: "Peter" }, title: null, bodyBlocks: blocks, bodyHtml: "<p>Hej</p>", isHidden: true };
const inGroup = L.flagBody({ content: { state: "post", container: { type: "group" }, post }, reportedCopy: null });
eq([inGroup.context, inGroup.blocks, inGroup.label, inGroup.isHidden, inGroup.copyNote], ["/grupper/h%C3%B8st/opslag/9", blocks, "Opslag", true, null]);
eq(L.flagBody({ content: { state: "post", container: { type: "event", eventId: 4 }, post }, reportedCopy: null }).context, "/begivenheder/4/diskussion");
const comment = { id: 12, rootPostId: 9, group: { slug: "haven" }, author: null, bodyBlocks: null, bodyHtml: "<p>x</p>", isHidden: false };
eq(L.flagBody({ content: { state: "comment", container: { type: "group" }, comment }, reportedCopy: null }).context, "/grupper/haven/opslag/9#kommentar-12");
const removed = { isComment: true, author: null, title: null, bodyHtml: "<p>væk</p>" };
const gone = L.flagBody({ content: { state: "removed", removed }, reportedCopy: null });
eq([gone.context, gone.label, gone.removed, gone.blocks], [null, "Slettet kommentar", true, null]);
// A copy replaces the body it is a copy of — blocks and all.
const copied = L.flagBody({ content: { state: "comment", container: { type: "group" }, comment }, reportedCopy: { because: "edited", title: null, bodyHtml: "<p>før</p>" } });
eq([copied.html, copied.blocks], ["<p>før</p>", null]);
assert.match(copied.copyNote, /^Forfatteren har redigeret kommentaren efter anmeldelsen\./);
assert.match(copied.copyNote, /billeder og filer er ikke med\.$/);
const onlyCopy = L.flagBody({ content: null, reportedCopy: { because: "unavailable", title: "T", bodyHtml: "<p>c</p>" } });
eq([onlyCopy.showAuthor, onlyCopy.label, onlyCopy.title, onlyCopy.context], [false, "Anmeldt indhold", "T", null]);
eq(L.flagBody({ content: null, reportedCopy: null }), null);
// Several reports of one post or comment are one card; a case per status, an unreadable row alone.
{
  const f = (id, postId, status = "pending", reviewedAt = status === "pending" ? null : "t1") => ({ id, status, reviewedAt, content: postId == null ? null : { state: "post", post: { id: postId } } });
  const c = (id, commentId) => ({ id, status: "pending", reviewedAt: null, content: { state: "comment", comment: { id: commentId } } });
  const r = (id, postId) => ({ id, status: "pending", reviewedAt: null, content: { state: "removed", removed: { id: postId } } });
  eq(
    L.groupFlags([f(9, 1), c(8, 2), f(7, 1), f(6, 1, "dismissed"), r(5, 2), f(4, null), f(3, null), f(2, 1, "dismissed"), f(1, 1, "dismissed", "t0")]).map((g) => g.map((x) => x.id)),
    [[9, 7], [8, 5], [6, 2], [4], [3], [1]],
  );
}
// OSO-1204: a photo-only post has no body box, and its pictures come along; a removed row's and a copy's do not.
const photo = { id: 1, kind: "image", status: "ready", url: "/f.png" };
const photoOnly = L.flagBody({ content: { state: "post", container: { type: "group" }, post: { ...post, bodyBlocks: [], bodyHtml: "", attachments: [photo] } }, reportedCopy: null });
eq([photoOnly.hasBody, photoOnly.attachments], [false, [photo]]);
eq([inGroup.hasBody, inGroup.attachments], [true, []]);
eq([L.flagBody({ content: { state: "removed", removed: { ...removed, bodyHtml: "" } }, reportedCopy: null }).hasBody, gone.attachments], [false, []]);
eq(L.flagBody({ content: { state: "comment", container: { type: "group" }, comment: { ...comment, attachments: [photo] } }, reportedCopy: { because: "edited", title: null, bodyHtml: "<p>før</p>" } }).attachments, []);
// The copy is the text: an inline picture is stripped as on the web, so a copy of only a picture has no body box; an embed is a body.
const picCopy = L.flagBody({ content: null, reportedCopy: { because: "deleted", title: null, bodyHtml: '<p><img src="/theta/media/x.png"></p>' } });
eq([picCopy.hasBody, picCopy.html], [false, "<p></p>"]);
eq(L.flagBody({ content: { state: "post", container: { type: "group" }, post: { ...post, bodyBlocks: [], bodyHtml: '<p><iframe src="https://x"></iframe></p>' } }, reportedCopy: null }).hasBody, true);

// --- the Skjult tab (hidden-posts) ----------------------------------------------------------
// Still a tab of its own, under its old key (the label "Skjult").
assert.ok(L.FLAG_TABS.includes("post_hidden"));
// Who hid it and when, in the web's words; a hide from before that was recorded says only when.
eq(L.hiddenLine({ hiddenBy: { id: 4, name: "Mette" } }), "Skjult af Mette");
eq(L.hiddenLine({ hiddenBy: null }), "Skjult");
eq(L.hiddenLine({ hiddenBy: { id: 4, name: null } }), "Skjult");
eq(L.HIDDEN_DA.showAgainOn(true, "Ida"), "Vis igen: kommentaren fra Ida");
// Its content is read as a flag card's, with no copy: a hidden post and a hidden comment.
const hiddenPostBody = L.hiddenBody({ content: { state: "post", container: { type: "group" }, post: { ...post, isHidden: true } } });
eq([hiddenPostBody.label, hiddenPostBody.isHidden, hiddenPostBody.copyNote, hiddenPostBody.context], ["Opslag", true, null, inGroup.context]);
eq(L.hiddenBody({ content: { state: "comment", container: { type: "group" }, comment } }).context, "/grupper/haven/opslag/9#kommentar-12");
eq(L.hiddenBody({ content: null }), null);
eq([L.HIDDEN_DA.noHidden, L.HIDDEN_DA.showAgain], ["Ingen skjulte opslag eller kommentarer", "Vis igen"]);
// The call: GET /groups/{ref}/hidden-posts, paged as the flags are.
const A = require(path.resolve("src/admin/api.ts"));
const calls = [];
A.adminCalls((req) => (calls.push(req), Promise.resolve({ data: [] }))).hiddenPosts("fælles haven", { cursor: "c2" });
eq(calls[0], { method: "GET", path: "/groups/f%C3%A6lles%20haven/hidden-posts", query: { limit: 20, cursor: "c2" } });
// The screen: Skjult reads hidden-posts (not post_hidden flags) under the admin key, and
// "Vis igen" is the ⋮ menu's unhide, then the queue's re-read (useAfterAction), so the row leaves.
const screen = fs.readFileSync("src/admin/ModerationScreen.tsx", "utf8");
assert.match(screen, /usePaged\(\[\.\.\.adminKey\(slug\), "hidden-posts"\], \(cursor\) => api\.hiddenPosts\(slug, \{ cursor \}\), !!group && hiddenTab\)/);
assert.match(screen, /usePaged\(\[\.\.\.adminKey\(slug\), "flags", status\][^\n]*!!group && !hiddenTab\)/);
const card = screen.slice(screen.indexOf("function HiddenCard"));
assert.match(card, /await api\.unhidePost\(row\.id\);[\s\S]*patchPostEverywhere\(qc, row\.id,[\s\S]*await after\(\);/);
assert.match(card, /\{row\.can\.unhide && \(/);
assert.match(card, /hiddenLine\(row, tm\)/);
assert.match(card, /timeAgo\(row\.hiddenAt, locale\)/);
assert.match(card, /\{row\.reason \?/);

// --- invitations ----------------------------------------------------------------------------
eq(["Anna@Example.dk ", "anna@example", "anna", "a b@c.dk", "x@y.z"].map(L.typedEmail), ["anna@example.dk", null, null, null, "x@y.z"]);
eq([0, 1, 4].map(L.joinCountLabel), ["Ingen er kommet ind via linket endnu.", "1 person er kommet ind via linket.", "4 personer er kommet ind via linket."]);

console.log("check-admin: ok");
