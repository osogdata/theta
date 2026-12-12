/**
 * The group page's tab row (src/group/tabs.ts) against the web's rules in
 * next-app/components/GroupHeader.tsx; the event card's words
 * (src/events/format.ts); and the tabs' fixture server
 * (src/group/fixtures-tabs.ts), which the Maestro flows 13-19 lean on.
 * Plain asserts; run from mobile/:
 *
 *   node scripts/check-group-tabs.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
// Everything loads through a require hook: they import next-app's libs and each other.
require.extensions[".ts"] = (mod, file) => {
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  mod._compile(code, file);
};
const { tabsFor } = require(path.resolve("src/group/tabs.ts"));
const keys = (g) => tabsFor(g).map((t) => t.key);

const can = { readContent: true, createPost: false, moderate: false };
const base = {
  can,
  viewerMembership: null,
  documentCount: 0,
  subGroupCount: 0,
  parentGroup: null,
  customEmojisEnabled: false,
  customEmojisWhoCanAdd: "admins_only",
  customEmojiCount: 0,
  hiddenTabs: null,
};

// A reader of a public group they are not in: the five static tabs.
assert.deepStrictEqual(keys(base), ["opslag", "om", "begivenheder", "medlemmer", "medier"]);
// No content for this reader: Om alone.
assert.deepStrictEqual(keys({ ...base, can: { ...can, readContent: false } }), ["om"]);
// A member who may post: Dokumenter (OSO-602); emojis they may add.
const member = { ...base, can: { ...can, createPost: true }, viewerMembership: { status: "active" }, customEmojisEnabled: true, customEmojisWhoCanAdd: "members" };
assert.deepStrictEqual(keys(member), ["opslag", "om", "begivenheder", "medlemmer", "medier", "dokumenter", "emojis"]);
// Undergrupper wherever there are sub-groups (D2, OSO-1375): a depth-2 group with
// children has the tab too, as on the web; none without children, at any depth.
assert.ok(keys({ ...base, subGroupCount: 2 }).includes("undergrupper"));
assert.ok(keys({ ...base, subGroupCount: 2, depth: 2, ancestors: [{ id: 1, slug: "p", name: "P", depth: 1 }] }).includes("undergrupper"));
assert.ok(!keys({ ...base, depth: 3 }).includes("undergrupper"));
assert.ok(!keys({ ...base, depth: 2 }).includes("undergrupper"));
// A moderator always gets Dokumenter, and Emojis while the group's emoji are on.
assert.deepStrictEqual(keys({ ...base, can: { ...can, moderate: true }, customEmojisEnabled: true }).slice(-2), ["dokumenter", "emojis"]);
// hiddenTabs hide for everyone, but never the posts.
assert.deepStrictEqual(keys({ ...base, hiddenTabs: ["medier", "begivenheder", ""] }), ["opslag", "om", "medlemmer"]);
// The group chat (group chat opt-in): a tab of the row, right after Opslag,
// once the group has one — never one of tabsFor's (the page decides, from the chat).
const { rowTabs } = require(path.resolve("src/group/tabs.ts"));
const everything = { ...base, can: { readContent: true, createPost: true, moderate: true }, viewerMembership: { status: "active" }, documentCount: 3, customEmojisEnabled: true, customEmojiCount: 2 };
assert(!keys(everything).includes("chat"), "tabsFor never offers the chat");
assert.deepStrictEqual(rowTabs(tabsFor(base), true).map((t) => t.key), ["opslag", "chat", "om", "begivenheder", "medlemmer", "medier"]);
assert.deepStrictEqual(rowTabs(tabsFor(base), false).map((t) => t.key), ["opslag", "om", "begivenheder", "medlemmer", "medier"]);
// No Opslag (the content is closed): no chat either.
assert.deepStrictEqual(rowTabs([{ key: "om" }], true).map((t) => t.key), ["om"]);

// In Danish: the locale goes last (src/events/format.ts is lane N1's).
const fmt = require(path.resolve("src/events/format.ts"));
// 17:00 Copenhagen summer time, the same day to 19:30; and across midnight.
const start = "2026-10-02T15:00:00Z";
assert.match(fmt.eventWhen(start, "2026-10-02T17:30:00Z", "da"), /^fredag d\. 2\. oktober 2026 kl\. 17.00 – 19.30$/);
assert.match(fmt.eventWhen(start, "2026-10-03T08:00:00Z", "da"), /^fredag d\. 2\. oktober 2026 kl\. 17.00 – lørdag d\. 3\. oktober 2026 kl\. 10.00$/);
assert.match(fmt.eventWhen(start, null, "da"), /kl\. 17.00$/);
// The leaf is the date IN COPENHAGEN: 23:30 UTC on the 31st is already 1 November there.
assert.deepStrictEqual(fmt.monthBadge("2026-10-31T23:30:00Z", "da"), { month: "NOV", day: 1 });
assert.ok(fmt.isPast("2026-01-01T00:00:00Z", Date.parse("2026-06-01T00:00:00Z")));
const summary = (goingCount, interestedCount, postCount = 0) => ({ rsvpSummary: { goingCount, interestedCount, notGoingCount: 0 }, postCount });
assert.strictEqual(fmt.countsLine(summary(0, 0), "da"), "Ingen tilmeldte endnu");
assert.strictEqual(fmt.countsLine(summary(0, 0, 1), "da"), "Ingen tilmeldte endnu · 1 opslag");
assert.ok(/·.*·.* 3 opslag$/.test(fmt.countsLine(summary(2, 1, 3), "da")));

const { handleTabRequest: fx } = require(path.resolve("src/group/fixtures-tabs.ts"));
const data = (r) => fx(r).body.data;
// Kommende / Tidligere split on the start, per group.
const upcoming = data({ method: "GET", path: "/events", query: { group: "faelleshaven" } });
const past = data({ method: "GET", path: "/events", query: { group: "faelleshaven", past: "true" } });
assert.deepStrictEqual(upcoming.map((e) => e.id), [501, 502]);
assert.deepStrictEqual(past.map((e) => e.id), [504]);
// A full event refuses "going" (409) and offers it to nobody; "interested" moves the counts.
assert.strictEqual(data({ method: "GET", path: "/events/502" }).can.rsvpGoing, false);
assert.strictEqual(fx({ method: "PUT", path: "/events/502/rsvp", body: { status: "going" } }).status, 409);
const state = data({ method: "PUT", path: "/events/502/rsvp", body: { status: "interested" } });
assert.deepStrictEqual([state.myRsvp, state.rsvpSummary.interestedCount], ["interested", 2]);
assert.strictEqual(data({ method: "DELETE", path: "/events/502/rsvp" }).myRsvp, null);
// Documents: the loose files, one folder, and a search across folders.
const titles = (query) => data({ method: "GET", path: "/groups/faelleshaven/documents", query }).map((d) => d.title);
assert.deepStrictEqual(titles({ folderId: "" }), ["Budget 2027", "Vandingsplan efterår"]);
assert.strictEqual(titles({ folderId: "61" }).length, 2);
assert.strictEqual(titles({ q: "referat" }).length, 2);
// Emoji shortcodes: taken in the group, a standard one, free.
const conflict = (code) => data({ method: "GET", path: `/groups/faelleshaven/emojis/${code}` }).conflict;
assert.deepStrictEqual([conflict("tomat"), conflict("heart"), conflict("radise")], ["group", "standard", null]);
// Medlemmer: a sub-group lists its parent's admin as an inherited row.
const inherited = data({ method: "GET", path: "/groups/faelleshaven/members", query: { includeInherited: "true" } }).filter((m) => m.isInherited);
assert.deepStrictEqual(inherited.map((m) => m.user.name), ["Lars Brandt"]);
console.log("group tabs: ok");
