/**
 * The Notifikationer list's pure logic (src/notifications/rows.ts) and its
 * fixtures: the mark-read arithmetic the web's hook does, the day sections,
 * the fixture server's paging/ifChanged, and that the fixtures carry a row for
 * EVERY type the API's NotificationType names. No test runner in mobile/, so
 * plain asserts; run from mobile/:
 *
 *   node scripts/check-notifications.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
// The repo's layout, so routes.ts finds next-app/lib (the web's share rules) where it does in the app.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-notifications-"));
const out = path.join(root, "mobile", "src");
const transpile = (from, dest) => {
  const js = ts.transpileModule(fs.readFileSync(from, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, js);
};
for (const f of ["src/tabs.ts", "src/shell/routes.ts", "src/notifications/rows.ts", "src/notifications/fixtures.ts", "src/notifications/muteOptions.ts"]) {
  transpile(f, path.join(out, f.replace(/^src\//, "").replace(/\.ts$/, ".js")));
}
transpile("../next-app/lib/shareMessage.ts", path.join(root, "next-app", "lib", "shareMessage.js"));
// src/config.ts needs Expo; the fixtures only read STORE_SHOTS from it.
fs.writeFileSync(path.join(out, "config.js"), 'exports.STORE_SHOTS = false; exports.THETA_URL = "https://theta.test";');
const rows = require(path.join(out, "notifications/rows.js"));
const fx = require(path.join(out, "notifications/fixtures.js"));
const routes = require(path.join(out, "shell/routes.js"));
const eq = (a, b) => assert.deepStrictEqual(a, b);

// --- setUnreadCount: clamped to the row, isRead in step (web's OSO-524/536) ---
const T0 = new Date().toISOString(); // one clock read, so two builds of a row compare equal
const n = (id, unreadCount, notificationCount, extra = {}) => ({ id, unreadCount, notificationCount, isRead: unreadCount === 0, groupedIds: [id], text: "x", createdAt: T0, can: { markRead: true, delete: true }, ...extra });
const data = { pages: [{ items: [n(1, 3, 3), n(2, 0, 1)], nextCursor: null }], pageParams: [null] };
const one = (d, id) => d.pages[0].items.find((x) => x.id === id);
eq(one(rows.setUnreadCount(data, 1, 0), 1), n(1, 0, 3));
eq(one(rows.setUnreadCount(data, 1, -4), 1).unreadCount, 0);
eq(one(rows.setUnreadCount(data, 2, 5), 2), n(2, 1, 1)); // clamped to what the row holds
eq(one(rows.setUnreadCount(data, 1, 1), 1).isRead, false); // a partly-cleared row stays unread
assert.strictEqual(one(rows.setUnreadCount(data, 1, 0), 2), one(data, 2)); // others untouched
eq(rows.setUnreadCount(undefined, 1, 0), undefined);
eq(rows.allRead(data).pages[0].items.map((x) => [x.isRead, x.unreadCount]), [[true, 0], [true, 0]]);
eq(rows.idsOf({ id: 7, groupedIds: [7] }), [7]);
eq(rows.idsOf({ id: 7, groupedIds: [7, 8, 9] }), [7, 8, 9]);

// --- mergeHead: the poll's fresh first page in front of the loaded pages ---
const pg = (ids, nextCursor = "c") => ({ items: ids.map((id) => n(id, 0, 1)), nextCursor });
const ids = (d) => d.pages.map((p) => p.items.map((x) => x.id));
const two = { pages: [pg([9, 8]), pg([7, 6])], pageParams: [null, "c1"] };
eq(ids(rows.mergeHead(two, pg([10, 9]))), [[10, 9], [7, 6]]); // reaches page one: older kept
eq(ids(rows.mergeHead(two, pg([10, 8]))), [[10, 8], [7, 6]]);
eq(ids(rows.mergeHead(two, pg([11, 10, 7]))), [[11, 10, 7], [6]]); // pushed across the boundary: no duplicate
eq(rows.mergeHead(two, pg([12, 11])).pageParams, [null]); // a gap: the head alone
eq(ids(rows.mergeHead(two, pg([10, 9], null))), [[10, 9]]); // nothing after it
eq(rows.mergeHead(two, pg([10, 9])).pageParams, [null, "c1"]);
eq(ids(rows.mergeHead(undefined, pg([1]))), [[1]]);
eq(ids(rows.mergeHead({ pages: [pg([2])], pageParams: [null] }, pg([3, 2]))), [[3, 2]]);

// --- sections: by the reader's calendar day, server order kept ---
const noon = new Date(2026, 8, 24, 12, 0);
const at = (h, d = 24) => new Date(2026, 8, d, h, 0).toISOString();
const s = rows.sectioned([n(1, 1, 1, { createdAt: at(11) }), n(2, 0, 1, { createdAt: at(0) }), n(3, 1, 1, { createdAt: at(23, 23) })], noon);
eq(s.map((r) => (r.kind === "header" ? r.title : r.n.id)), ["I dag", 1, 2, "Tidligere", 3]);
eq(rows.sectioned([n(3, 1, 1, { createdAt: at(9, 20) })], noon).map((r) => r.kind), ["item"]); // nothing today: no "Tidligere" (OSO-967)
eq(rows.sectioned([n(1, 1, 1, { createdAt: at(11) })], noon).map((r) => r.kind), ["header", "item"]);
eq(rows.sectioned([], noon), []);

// --- actorRuns: the actor's name bold, the rest plain (OSO-968) ---
const tpl = (text, params) => ({ text, template: { key: "reply", params } });
eq(rows.actorRuns(tpl("Ada, Bo og 3 andre svarede på dit opslag", { actorName: "Ada, Bo og 3 andre" })), [
  { text: "Ada, Bo og 3 andre", bold: true },
  { text: " svarede på dit opslag", bold: false },
]);
eq(rows.actorRuns(tpl("Ada-ip taavaatit", { actorName: "Ada" })), [{ text: "Ada-ip", bold: true }, { text: " taavaatit", bold: false }]); // kl: the case ending too
eq(rows.actorRuns(tpl("Ny tilmelding fra Ada i Haven", { actorName: "Ada" })).map((r) => r.bold), [false]); // not first: plain
eq(rows.actorRuns(tpl("Påmindelse: Høstfest", {})), [{ text: "Påmindelse: Høstfest", bold: false }]);
eq(rows.actorRuns(tpl("Bruger 42 nævnte dig", { actorName: "User 42" })), [{ text: "Bruger 42 nævnte dig", bold: false }]); // not in the text: plain

// --- the fixtures cover every type the API names ---
const schema = fs.readFileSync(path.resolve("../packages/api-client/src/schema.d.ts"), "utf8");
const types = [...schema.match(/NotificationType: ([^;]+);/)[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
assert(types.length > 20, "NotificationType not found in schema.d.ts");
const page1 = fx.handleNotificationRequest({ method: "GET", path: "/notifications", query: {} }).body;
const page2 = fx.handleNotificationRequest({ method: "GET", path: "/notifications", query: { cursor: page1.page.nextCursor } }).body;
const every = [...page1.data, ...page2.data];
for (const t of types) assert(every.some((x) => x.notificationType === t), `no fixture for notificationType "${t}"`);
assert(every.some((x) => !types.includes(x.notificationType)), "no fixture for a type this build does not know");
for (const x of every) assert(x.text.trim() && x.href.startsWith("/"), `fixture ${x.id} lacks text or href`);
eq(page2.page.hasMore, false);
// The Maestro flow's row opens a native post screen.
eq(routes.nativeRouteFor(every[0].href), "/grupper/faelleshaven/opslag/3000");
// OSO-1643: a groupless event's new post opens the post itself, natively, and never a group.
eq(routes.nativeRouteFor(every.find((x) => x.notificationType === "event_post").href), "/opslag/3035");
eq(routes.nativeRouteFor("/begivenheder/510/opslag/3035#kommentar-5001"), "/opslag/3035?kommentar=5001");
// OSO-2341: a contact request opens the asker's profile (which answers it too; 19394619a), an acceptance the accepter's profile, both native.
const requests = every.filter((x) => x.notificationType === "contact_request");
const single = requests.find((x) => x.uniqueActorCount === 1);
eq(routes.nativeRouteFor(single.href), "/profil/6");
assert(typeof single.template.params.contactRequestId === "number", "a single request's row carries its id (Accepter / Afvis)");
// R17: several rolled into one row open Kontakter, the sheet (app/kontakter.tsx, spec R10), with no id to answer.
const rolledUp = requests.find((x) => x.uniqueActorCount > 1);
eq(routes.nativeRouteFor(rolledUp.href), "/kontakter");
eq(routes.hrefFor(rolledUp.href), "/kontakter");
eq(rolledUp.template.params.contactRequestId, undefined);
eq(routes.nativeRouteFor(every.find((x) => x.notificationType === "contact_accepted").href), "/profil/3");

// --- the fixture server: ifChanged, and per-id results on a mark ---
eq(fx.handleNotificationRequest({ method: "GET", path: "/notifications", query: { ifChanged: page1.meta.state } }).body.meta.unchanged, true);
const grouped = every.find((x) => x.notificationCount > 1 && !x.isRead);
const marked = fx.handleNotificationRequest({ method: "POST", path: "/notifications/read", body: { ids: [...grouped.groupedIds, 1] } }).body.data;
eq(marked.results.filter((r) => r.status === "marked").length, grouped.notificationCount);
eq(marked.results.at(-1).status, "not_found");
assert(!fx.handleNotificationRequest({ method: "GET", path: "/notifications", query: { ifChanged: page1.meta.state } }).body.meta.unchanged, "a mark must change the state");

// --- OSO-1717: the ifChanged token travels with the page it describes ---
// A refetch that a mark cancels is rolled back by react-query: the cache keeps
// the OLD page. Its token must go with it, or every poll after is "unchanged"
// and the list never shows the rows that answer carried.
const getList = (q = {}) => fx.handleNotificationRequest({ method: "GET", path: "/notifications", query: q }).body;
const before = rows.pageOf(getList());
const cache = { pages: [before], pageParams: [null] };
eq(rows.stateOf(cache, null), before.state);
fx.handleNotificationRequest({ method: "POST", path: "/notifications/read", body: { ids: [every.find((x) => !x.isRead).id] } });
const discarded = rows.pageOf(getList({ ifChanged: rows.stateOf(cache, null) })); // the answer the cancel throws away
assert(discarded.state && discarded.state !== before.state, "the server's document moved");
// The poll asks with the cache's token, and is answered with the document, not "unchanged".
const poll = getList({ ifChanged: rows.stateOf(cache, null) });
assert(!poll.meta.unchanged, "a poll after a discarded refetch must fetch the document again");
const merged = rows.mergeHead(cache, rows.pageOf(poll));
eq(rows.stateOf(merged, null), poll.meta.state);
eq(rows.stateOf(merged, "no-such-cursor"), undefined);
// Optimistic writes keep the page's token.
eq(rows.stateOf(rows.setUnreadCount(merged, merged.pages[0].items[0].id, 0), null), poll.meta.state);
eq(rows.stateOf(rows.withoutRow(merged, merged.pages[0].items[0].id), null), poll.meta.state);
eq(rows.stateOf(rows.allRead(merged), null), poll.meta.state);

// --- "Vis mig mindre som dette" (OSO-1640): offered only with something to offer; Gem sends only what moved ---
const mo = require(path.join(out, "notifications/muteOptions.js"));
const none = { category: null, post: null, event: null, group: null };
const opts = { ...none, category: { key: "reactions", push: true, inApp: true, email: false }, post: { id: 7, excerpt: "x", muted: true }, group: { id: 9, name: "g", muted: false } };
eq([mo.offersAny(undefined), mo.offersAny(none), mo.offersAny(opts), mo.offersAny({ ...none, category: { key: "newKind", push: true, inApp: true, email: true } })], [false, false, true, false]);
eq(mo.channelsOf(opts), ["push", "inApp", "email"]);
eq(mo.channelsOf({ ...none, category: { key: "messages", push: true, inApp: null, email: true } }), ["push", "email"]);
const d0 = mo.draftOf(opts);
eq(d0, { push: false, inApp: false, email: true, post: true, event: false, group: false });
eq(mo.mutePatch(opts, d0), null);
eq(mo.categoryOff(opts, d0), false);
// The type's tick: every channel off, but only the ones that were on are written. Unticking the post unmutes it.
const d1 = { ...d0, push: true, inApp: true, post: false, group: true };
eq(mo.categoryOff(opts, d1), true);
eq(mo.mutePatch(opts, d1), { category: { push: false, inApp: false }, post: false, group: true });
// A channel ticked back on is `true`; an option not offered is never sent.
eq(mo.mutePatch(opts, { ...d0, email: false, event: true }), { category: { email: true } });

// The type ticked and unticked again changes nothing: the e-mail that was off stays off (review round 1).
eq(mo.mutePatch(opts, mo.tickCategory(opts, mo.tickCategory(opts, d0))), null);
eq(mo.tickCategory(opts, d0), { ...d0, push: true, inApp: true, email: true });
eq(mo.categoryPartly(opts, d0), true);
// All off when it opened: unticking turns every channel on.
const allOff = { ...none, category: { key: "reactions", push: false, inApp: false, email: false } };
eq(mo.mutePatch(allOff, mo.tickCategory(allOff, mo.draftOf(allOff))), { category: { push: true, inApp: true, email: true } });

console.log(`check-notifications: ok (${types.length} types)`);
