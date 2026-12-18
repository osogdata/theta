/**
 * The native event form's rules (src/events/formRules.ts, OSO-1268) against
 * the web's EventComposer: what it opens as, what "Offentlig begivenhed"
 * shows and stores, what a create sends and what an edit PATCHes, and the
 * date picker's month; where "Vis rute" goes (OSO-1545); and Begivenheder's
 * time windows (OSO-2357). No test runner in mobile/, so plain asserts; run from
 * mobile/:
 *
 *   node scripts/check-event-form.cjs
 */
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
require.extensions[".ts"] = (mod, file) => {
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  mod._compile(code, file);
};
// The picker and `localToIso` read the phone's zone; Copenhagen here, as the server's checks run.
process.env.TZ = "Europe/Copenhagen";
const f = require(path.resolve("src/events/formRules.ts"));
const eq = (a, b) => assert.deepStrictEqual(a, b);

const group = (id, over = {}) => ({ id, name: `G${id}`, privacyLevel: "private_group", allowPublicPosts: false, requiresApproval: true, viewerMembership: { status: "active", role: "member" }, ...over });
const PUBLIC = group(1, { privacyLevel: "public_group", allowPublicPosts: true, requiresApproval: false });
const ALLOWS = group(2, { allowPublicPosts: true });
const CLOSED = group(3);
const mine = [PUBLIC, ALLOWS, CLOSED];
const event = (over = {}) => ({
  id: 9, title: "Høstfest", description: "Kom **glad**", descriptionHtml: "<p>Kom <strong>glad</strong></p>", faq: [], location: "Haven", locationUrl: null,
  startsAt: "2026-11-08T09:00:00.000Z", endsAt: "2026-11-08T12:00:00.000Z", capacity: null, groups: [{ id: 3, name: "G3", slug: "g3" }],
  isPrivate: true, isPublic: false, openSignup: false, signupGroup: null, hostGroup: null, inviteOnly: false, pendingRequestCount: null,
  createdBy: { id: 5 }, editors: [], ...over,
});

// --- params ---
eq(f.groupIdParam("4"), 4);
eq([f.groupIdParam("0"), f.groupIdParam("-2"), f.groupIdParam("4.5"), f.groupIdParam("x"), f.groupIdParam(null)], [undefined, undefined, undefined, undefined, undefined]);
eq(f.draftOf((k) => ({ titel: " Loppemarked ", start: "2026-11-08T10:00" })[k]), { title: "Loppemarked", description: undefined, location: undefined, startsAt: "2026-11-08T10:00", endsAt: undefined });
eq(f.draftOf(() => " "), undefined);
eq([f.isSection("info"), f.isSection("details"), f.isSection("groups"), f.isSection("cover"), f.isSection(undefined)], [true, true, true, false, false]);

// --- what it opens as ---
const blank = f.initialForm({ defaultGroupId: 4 });
// OSO-1714: from a group a group event, from anywhere else "Personlig".
eq([blank.groupless, f.initialForm({}).groupless, f.initialForm({ draft: { title: "Delt" } }).groupless], [false, true, true]);
eq(blank.groupIds, [4]);
eq([blank.title, blank.startsAt, blank.endOtherDay, blank.endTime, blank.isPublic], ["", "", false, "", null]);
const edit = f.initialForm({ editEvent: event() });
// Copenhagen: 10.00 to 13.00 the same day, so the end is a time.
eq([edit.startsAt, edit.endOtherDay, edit.endTime, edit.endsAt], ["2026-11-08T10:00", false, "13:00", ""]);
eq(f.richRaw(edit.description), "Kom **glad**");
// The event wins over a draft.
eq(f.initialForm({ editEvent: event(), draft: { title: "Andet" } }).title, "Høstfest");
// A mention comes back named, and goes back as its token.
const mentioned = f.initialForm({ editEvent: event({ description: "Hej @[42]", descriptionHtml: '<p>Hej <a class="mention" data-user-id="42">@Anna Holm</a></p>' }) });
eq(f.richRaw(mentioned.description), "Hej @[42]");
// The rich-text box's value (OSO-1297) is the stored markdown itself: two people called alike stay two.
const raw = (md, html) => ({ text: md ?? "", mentions: [], labels: [] });
const twins = f.initialForm({ editEvent: event({ description: "Hej @[42] og @[43]" }), rich: raw });
eq(f.richRaw(twins.description), "Hej @[42] og @[43]");
eq(f.richRaw(f.initialForm({ draft: { description: "Kom" }, rich: raw }).description), "Kom");

// --- dates ---
eq(f.localToIso("2026-11-08T10:00"), "2026-11-08T09:00:00.000Z");
eq([f.localToIso(""), f.localToIso("2026-02-30T10:00"), f.localToIso("20261-01-01T10:00")], [null, null, null]);
eq(f.problems({ ...blank, title: "x", startsAt: "2026-11-08T18:00", endTime: "17:00" }).endBeforeStart, true);
// Only where the dates are on screen: an old event's end before its start does not stop the description.
eq(f.problems({ ...blank, startsAt: "2026-11-08T18:00", endTime: "17:00" }, "details").endBeforeStart, false);
eq(f.problems({ ...blank, groupIds: [] }), { title: true, start: true, group: true, endBeforeStart: false, locationUrl: false, repeatUntil: null });
// OSO-1283 "Indtil": after the start's day and within a year, and at least two dates (as the server).
const until = (repeat, repeatUntil) => f.problems({ ...blank, startsAt: "2026-11-10T18:00", repeat, repeatUntil }).repeatUntil;
eq([until("weekly", "2026-11-10"), until("weekly", "2027-11-11"), until("weekly", "")], ["range", "range", "range"]);
eq([until("weekly", "2026-11-16"), until("biweekly", "2026-11-23"), until("monthly", "2026-12-07")], ["oneDate", "oneDate", "oneDate"]);
eq([until("weekly", "2026-11-17"), until("monthly", "2026-12-08"), until("weekly", "2027-11-10")], [null, null, null]);
// The place's link: an http(s) address or nothing, as the web's `type="url"` field takes it.
eq(["", "https://maps.app.goo.gl/abc", "http://haven.dk/kort?x=1", " https://haven.dk "].map(f.isLocationUrl), [true, true, true, true]);
eq(["haven.dk", "www.haven.dk", "https://", "ftp://haven.dk", "https://haven .dk"].map(f.isLocationUrl), [false, false, false, false, false]);
eq(f.problems({ ...blank, locationUrl: "haven.dk" }).locationUrl, true);
eq(f.problems({ ...blank, locationUrl: "haven.dk" }, "details").locationUrl, false);

// --- Offentlig begivenhed ---
const pubOf = (groupIds, over = {}, state = "ready", ev) => f.publicity({ ...blank, groupIds, ...over }, mine, state, ev);
eq([pubOf([1]).publicOn, pubOf([1]).helper], [true, "visibleToEveryone"]); // a public group's event shows on
eq([pubOf([2]).publicOn, pubOf([2]).helper, pubOf([2]).signupOffered], [false, "visibleByLink", false]);
eq(pubOf([2], { isPublic: true }).signupOffered, true);
eq(pubOf([3]).helper, "groupDisallowsPublic");
eq(pubOf([3, 3]).helper, "groupsDisallowPublic");
eq(pubOf([99]).helper, "visibleByLinkIfAllowed"); // a group the reader is not in
eq([pubOf([1], {}, "loading").publicOn, pubOf([1], {}, "loading").helper, pubOf([1], {}, "unreadable").helper], [false, "groupsLoading", "groupsUnreadable"]);
// A public group with public posts off: visible, but no open sign-up.
const PUBLIC_OFF = group(5, { privacyLevel: "public_group" });
eq(f.publicity({ ...blank, groupIds: [5] }, [PUBLIC_OFF], "ready").signupOffered, false);

// --- what a create sends ---
const times = { startsAt: "2026-11-08T17:00:00.000Z", endsAt: null };
const filled = { ...blank, title: "Fest", groupIds: [1], capacity: "12", hostGroupId: 2 };
const sent = f.fieldsOf(filled, pubOf([1]), times);
// Public only through its public group: not flagged (OSO-785), so it follows the group if that closes.
eq([sent.isPublic, sent.isPrivate, sent.capacity, sent.description, sent.hostGroupId, sent.coverUploadId], [false, false, 12, null, null, undefined]);
eq(f.fieldsOf(filled, pubOf([1]), times, 77).coverUploadId, 77);
// Open sign-up needs the flag, and its group only while it is one of the event's.
const signup = f.fieldsOf({ ...filled, openSignup: true, signupGroupId: 1 }, pubOf([1]), times);
eq([signup.isPublic, signup.openSignup, signup.signupGroupId], [true, true, 1]);
eq(f.fieldsOf({ ...filled, groupIds: [2], isPublic: true, openSignup: true, signupGroupId: 1 }, pubOf([2], { isPublic: true }), times).signupGroupId, null);
// Off again with the public answer: open sign-up goes with it.
eq(f.fieldsOf({ ...filled, groupIds: [2], openSignup: true }, pubOf([2]), times).openSignup, false);
eq(f.fieldsOf({ ...filled, faq: [{ key: "a", question: " ", answer: { text: " ", mentions: [] } }, { key: "b", question: "Hvor?", answer: { text: "Her ", mentions: [] } }] }, pubOf([1]), times).faq, [{ question: "Hvor?", answer: "Her" }]);

// --- what an edit PATCHes ---
const ev = event();
const opened = f.initialForm({ editEvent: ev });
const patch = (form, section = "info", e = ev) => {
  const p = f.publicity(form, mine, "ready", e);
  const iso = { startsAt: f.localToIso(form.startsAt), endsAt: f.localToIso(`${form.startsAt.slice(0, 10)}T${form.endTime}`) };
  return f.patchOf(f.fieldsOf(form, p, iso), form, p, e, mine, section);
};
// Untouched: nothing, never a derived isPrivate (§1.7).
eq(patch(opened), {});
eq(patch({ ...opened, title: "Vinterfest" }), { title: "Vinterfest" });
eq(patch({ ...opened, endTime: "14:00" }), { endsAt: "2026-11-08T13:00:00.000Z" });
// A section names only its own fields: the title edited elsewhere is not sent from details.
eq(patch({ ...opened, title: "Vinterfest", description: { text: "Ny", mentions: [] } }, "details"), { description: "Ny" });
// Groups by set; moving the event to a public group states nothing it did not change.
eq(patch({ ...opened, groupIds: [3] }, "groups"), {});
// A members-only event stays so in a public group too; one that was not private follows it (not flagged, OSO-785).
eq(patch({ ...opened, groupIds: [3, 1] }, "groups"), { groupIds: [3, 1] });
const open = event({ isPrivate: false });
eq(patch({ ...f.initialForm({ editEvent: open }), groupIds: [3, 1] }, "groups", open), { groupIds: [3, 1], isPublic: false, isPrivate: false });
// The switch answered on a private event in a group allowing public events.
const allows = event({ groups: [{ id: 2, name: "G2", slug: "g2" }] });
eq(patch({ ...f.initialForm({ editEvent: allows }), isPublic: true }, "info", allows), { isPublic: true, isPrivate: false });
// Open sign-up switched on states the publicity too.
eq(patch({ ...f.initialForm({ editEvent: allows }), isPublic: true, openSignup: true }, "info", allows), { isPublic: true, isPrivate: false, openSignup: true });
eq(patch({ ...opened, inviteOnly: true }), { inviteOnly: true });
// The organisers' question (OSO-1340): sent trimmed, blank clears it, only from "info", untouched is nothing.
eq(opened.requestQuestion, "");
eq(patch({ ...opened, inviteOnly: true, requestQuestion: " Hvem kender du? " }), { inviteOnly: true, requestQuestion: "Hvem kender du?" });
const asked = event({ inviteOnly: true, requestQuestion: "Hvorfor?" });
const askedForm = f.initialForm({ editEvent: asked });
eq(askedForm.requestQuestion, "Hvorfor?");
eq(patch(askedForm, "info", asked), {});
eq(patch({ ...askedForm, requestQuestion: "  " }, "info", asked), { requestQuestion: null });
eq(patch({ ...askedForm, requestQuestion: "Ny" }, "details", asked), {});
// A create sends it only when asked: invite-only and not blank; otherwise no key at all.
eq(f.fieldsOf({ ...filled, inviteOnly: true, requestQuestion: " Hvorfor? " }, pubOf([1]), times).requestQuestion, "Hvorfor?");
eq(["requestQuestion" in f.fieldsOf({ ...filled, requestQuestion: "Hvorfor?" }, pubOf([1]), times), "requestQuestion" in f.fieldsOf({ ...filled, inviteOnly: true, requestQuestion: " " }, pubOf([1]), times)], [false, false]);
// Unknown groups lock the switch: nothing about publicity is sent.
const locked = f.publicity({ ...opened, isPublic: true }, mine, "unreadable", ev);
eq(f.patchOf(f.fieldsOf({ ...opened, isPublic: true }, locked, { startsAt: ev.startsAt, endsAt: ev.endsAt }), { ...opened, isPublic: true }, locked, ev, mine, "info"), {});

// --- dirty ---
eq(f.formDiffers(opened, opened), false);
// The end by the value it saves: switching to "Slutter en anden dag" with the same end is not an edit.
eq(f.formDiffers({ ...opened, endOtherDay: true, endsAt: "2026-11-08T13:00" }, opened), false);
eq(f.formDiffers({ ...opened, groupIds: [3] }, { ...opened, groupIds: [3] }), false);
eq(f.formDiffers({ ...blank, groupIds: [2, 1] }, { ...blank, groupIds: [1, 2] }), false);
eq(f.formDiffers({ ...opened, title: "x" }, opened), true);
eq(f.formDiffers({ ...opened, faq: [{ key: "x", question: "Q", answer: { text: "", mentions: [] } }] }, opened), true);
// The draft keeps no invited addresses.
eq(JSON.parse(f.draftJson({ ...blank, inviteEmails: "a@b.dk" })).inviteEmails, "");

// --- sign-up groups and Arrangør ---
eq(f.signupCandidates({ ...blank, groupIds: [1, 3] }, mine).map((g) => [g.id, g.joinsAsRequest]), [[1, false], [3, true]]);
const admin = group(2, { viewerMembership: { status: "active", role: "admin" } });
const admin4 = group(4, { viewerMembership: { status: "active", role: "admin" } });
const invitedAdmin = group(6, { viewerMembership: { status: "invited", role: "admin" } });
eq([f.administers([admin, CLOSED], 2), f.administers([admin, CLOSED], 3), f.administers([invitedAdmin], 6), f.administers([admin], null)], [true, false, false, false]);
// A new Arrangør replaces the old one, the co-organizers stay; "Vises som" the group follows only to a group the reader administers.
eq(f.withArranger({ ...blank, groupIds: [2, 5], hostGroupId: 2 }, 4, [admin, admin4]), { groupIds: [4, 5], hostGroupId: 4, groupless: false });
eq(f.withArranger({ ...blank, groupIds: [2, 4] }, 4, [admin, admin4]).groupIds, [4]); // a co-organizer made Arrangør is not listed twice
eq(f.withArranger({ ...blank, groupIds: [2, 4], hostGroupId: 2 }, 3, [admin, admin4, CLOSED]), { groupIds: [3, 4], hostGroupId: null, groupless: false });
eq(f.withArranger({ ...blank, groupIds: [2], hostGroupId: null }, 4, [admin, admin4]), { groupIds: [4], hostGroupId: null, groupless: false });
// A group picked after "Ingen gruppe" makes it a group event again (OSO-1643).
eq(f.withArranger({ ...blank, ...f.NO_GROUP }, 2, [admin]), { groupIds: [2], hostGroupId: null, groupless: false });

// --- Medarrangør-grupper (OSO-1494): only groups the reader actively administers, minus the Arrangør ---
eq(f.coGroupOptions({ ...blank, groupIds: [2] }, [admin, admin4, CLOSED, invitedAdmin, PUBLIC]).map((g) => g.id), [4]);
eq(f.coGroupOptions({ ...blank, groupIds: [] }, [admin, admin4, CLOSED]).map((g) => g.id), [2, 4]);
// On an edit, a group of the event the reader is not in keeps a chip without ✕; one of their own can be removed.
eq([f.coGroupFixed([admin, CLOSED], 99), f.coGroupFixed([admin, CLOSED], 3), f.coGroupFixed([admin, CLOSED], 2)], [true, false, false]);
// An edit opens with the organizing group first: it is the Arrangør.
eq(f.initialForm({ editEvent: event({ groups: [{ id: 3, name: "G3" }, { id: 2, name: "G2" }], hostGroup: { id: 2, name: "G2" } }) }).groupIds, [2, 3]);
eq(f.initialForm({ editEvent: event({ groups: [{ id: 3, name: "G3" }, { id: 2, name: "G2" }] }) }).groupIds, [3, 2]);
// "Vises som" is saved with the groups (the event page's groups card), not with the info card.
eq(patch({ ...opened, hostGroupId: 3 }, "groups"), { hostGroupId: 3 });
eq(patch({ ...opened, hostGroupId: 3 }, "info"), {});

// --- Avanceret (OSO-1494): closed by default, open where it would hide what is set ---
eq(f.advancedStartsOpen(blank), false);
eq(f.advancedStartsOpen(opened, ev), false);
eq(
  [event({ isPublic: true }), event({ openSignup: true }), event({ capacity: 20 }), event({ inviteOnly: true })].map((e) => f.advancedStartsOpen(f.initialForm({ editEvent: e }), e)),
  [true, true, true, true],
);
// A restored draft that set something inside it, or more than one group.
eq([{ capacity: "5" }, { isPublic: false }, { groupIds: [1, 2] }, { inviteOnly: true }].map((d) => f.advancedStartsOpen(blank, undefined, d)), [true, true, true, true]);
eq([{ title: "Fest" }, { groupIds: [1] }, { isPublic: null }, null].map((d) => f.advancedStartsOpen(blank, undefined, d)), [false, false, false, false]);

// --- "Ingen gruppe" (OSO-1643) ---
// "Ingen gruppe" answers the Arrangør; a group event without a group still does not.
const none = { ...blank, ...f.NO_GROUP, title: "Loppemarked", startsAt: "2026-11-08T10:00" };
eq([f.problems(none).group, f.problems({ ...none, groupless: false }).group], [false, true]);
// It lets go of what only a group event has, Gentag too.
eq(f.problems({ ...blank, repeat: "weekly", repeatUntil: "", ...f.NO_GROUP }).repeatUntil, null);
eq([none.groupIds, none.hostGroupId, none.signupGroupId, none.isPublic, none.openSignup, none.repeat, none.listed], [[], null, null, null, false, "", false]);
// Always public with open sign-up, with no switch to show.
const pubNone = f.publicity(none, mine, "ready");
eq([pubNone.publicOn, pubNone.locked, pubNone.signupOffered], [true, false, false]);
eq(f.publicity(none, mine, "loading").publicOn, true); // nothing waits on the reader's groups
// A create sends `groupless` and `listed`, and none of what the server refuses on it (a 422 even for a harmless value).
const REFUSED = ["groupIds", "hostGroupId", "signupGroupId", "isPrivate", "isPublic", "openSignup", "repeat"];
const made = f.fieldsOf({ ...none, capacity: "40", inviteOnly: true, requestQuestion: "Hvem er du?" }, pubNone, times, 77);
eq(REFUSED.filter((k) => k in made), []);
eq([made.groupless, made.listed, made.capacity, made.inviteOnly, made.requestQuestion, made.coverUploadId], [true, false, 40, true, "Hvem er du?", 77]);
eq(f.fieldsOf({ ...none, listed: true }, pubNone, times).listed, true);
// Stale group answers left in a draft are not sent either.
eq(REFUSED.filter((k) => k in f.fieldsOf({ ...none, openSignup: true, isPublic: false, repeat: "weekly", repeatUntil: "2026-12-08" }, pubNone, times)), []);
// An edit opens as it is, and PATCHes `listed` alone of the group-only fields, from the event's own lines.
const gl = event({ groups: [], groupless: true, listed: false, isPrivate: false, isPublic: true, openSignup: true, signupGroup: null, hostGroup: null });
const glForm = f.initialForm({ editEvent: gl });
eq([glForm.groupless, glForm.listed, glForm.groupIds, glForm.hostGroupId], [true, false, [], null]);
eq(patch(glForm, "info", gl), {});
eq(patch({ ...glForm, listed: true }, "info", gl), { listed: true });
eq(patch({ ...glForm, listed: true }, "details", gl), {});
eq(patch({ ...glForm, title: "Fest", capacity: "10", inviteOnly: true }, "info", gl), { title: "Fest", capacity: 10, inviteOnly: true });
eq(REFUSED.filter((k) => k in patch({ ...glForm, isPublic: false, openSignup: false, title: "x" }, "info", gl)), []);
eq(f.formDiffers({ ...glForm, listed: true }, glForm), true);
// Public with open sign-up is the groupless default, not something set: Avanceret stays closed.
eq([f.advancedStartsOpen(glForm, gl), f.advancedStartsOpen(glForm, { ...gl, capacity: 5 })], [false, true]);

// --- the picker ---
const nov = f.monthGrid(2026, 11); // 1 November 2026 is a Sunday: the week starts six blanks in.
eq(nov[0], [null, null, null, null, null, null, "2026-11-01"]);
eq(nov.at(-1), ["2026-11-30", null, null, null, null, null, null]);
eq(f.monthGrid(2027, 2).length, 4); // February 2027 starts on a Monday: four whole weeks
eq([f.shiftMonth(2026, 12, 1), f.shiftMonth(2026, 1, -1)], [{ year: 2027, month: 1 }, { year: 2025, month: 12 }]);
eq(f.minuteChoices(null).length, 12);
eq(f.minuteChoices(7).slice(0, 3), [0, 5, 7]);

// The pin (OSO-1346): sent on create only when set; on edit only when moved; compared by value.
const pinFields = (form) => f.fieldsOf(form, pubOf([1]), times);
eq(pinFields({ ...filled, point: { lat: 55.1, lng: 12.2 }, address: "Vej 1" }).point, { lat: 55.1, lng: 12.2 });
eq("point" in pinFields(filled), false);
eq(patch({ ...opened, point: { lat: 55.1, lng: 12.2 }, address: "Vej 1" }), { point: { lat: 55.1, lng: 12.2 }, address: "Vej 1" });
eq(f.formDiffers({ ...opened, point: { lat: 1, lng: 2 } }, { ...opened, point: { lat: 1, lng: 2 } }), false);

// "Vis rute" (OSO-1545): the phone's own map app, OpenStreetMap on the web, never Google.
const { routeHref } = require(path.resolve("src/geo/routeHref.ts"));
const pin = { lat: 56.1527, lng: 10.2039 };
eq(
  [routeHref(pin, "ios"), routeHref(pin, "android"), routeHref(pin, "web")],
  ["https://maps.apple.com/?daddr=56.1527,10.2039", "geo:56.1527,10.2039?q=56.1527,10.2039", "https://www.openstreetmap.org/directions?to=56.1527,10.2039"],
);

// --- Begivenheder's time windows and filters (OSO-2357, src/events/filters.ts) ---
const ef = require(path.resolve("src/events/filters.ts"));
const WED = Date.parse("2026-12-16T10:00:00Z");
eq(ef.timeWindow("upcoming", null, WED), {});
eq(ef.timeWindow("past", null, WED), { past: true });
eq(ef.timeWindow("today", null, WED), { from: "2026-12-16T10:00:00.000Z", to: "2026-12-16T23:00:00.000Z" });
// 00:30 in Copenhagen is already the next day.
eq(ef.timeWindow("today", null, Date.parse("2026-12-16T23:30:00Z")).to, "2026-12-17T23:00:00.000Z");
// Monday to Friday: the coming Saturday and Sunday; inside the weekend: from now to Monday.
eq(ef.timeWindow("weekend", null, WED), { from: "2026-12-18T23:00:00.000Z", to: "2026-12-20T23:00:00.000Z" });
eq(ef.timeWindow("weekend", null, Date.parse("2026-12-19T12:00:00Z")), { from: "2026-12-19T12:00:00.000Z", to: "2026-12-20T23:00:00.000Z" });
eq(ef.timeWindow("weekend", null, Date.parse("2026-12-20T22:00:00Z")).to, "2026-12-20T23:00:00.000Z");
eq(ef.timeWindow("week", null, WED), { from: "2026-12-16T10:00:00.000Z", to: "2026-12-23T10:00:00.000Z" });
eq(ef.timeWindow("month", null, WED).to, "2027-01-15T10:00:00.000Z");
// Vælg datoer: whole days, the last one included, either order.
eq(ef.timeWindow("dates", { from: "2026-12-24", to: "2026-12-20" }, WED), { from: "2026-12-19T23:00:00.000Z", to: "2026-12-24T23:00:00.000Z" });
eq(ef.timeWindow("dates", { from: "2026-06-01", to: "2026-06-01" }, WED), { from: "2026-05-31T22:00:00.000Z", to: "2026-06-01T22:00:00.000Z" });
// Vælg datoer with no last day (Til dismissed): from the first day on.
eq(ef.timeWindow("dates", { from: "2026-12-24", to: null }, WED), { from: "2026-12-23T23:00:00.000Z" });
// The days the clocks change: midnight is before the change.
eq([ef.zoneMidnight("2027-03-28"), ef.zoneMidnight("2027-03-29"), ef.zoneMidnight("2026-10-25"), ef.zoneMidnight("2026-10-26")].map((ms) => new Date(ms).toISOString()), [
  "2027-03-27T23:00:00.000Z", "2027-03-28T22:00:00.000Z", "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z",
]);
const point = { kind: "point", lat: 56.15, lng: 10.2, label: "Aarhus C" };
// Around a place the list starts on Nærmest (Niels, 2026-12-18); a pick by hand wins; Tidligere starts in time order.
// The first opening is Overalt in time order (OSO-2360); around the profile area it is Nærmest.
eq(ef.eventsParams({ ...ef.FIRST_FILTERS }, WED), {});
eq(ef.eventsParams({ ...ef.FIRST_FILTERS, place: { kind: "profile" } }, WED), { near: "profile", within: 10, sort: "nearest" });
eq(ef.eventsParams({ ...ef.FIRST_FILTERS, place: point, sortPick: "soonest" }, WED), { lat: 56.15, lng: 10.2, within: 10 });
eq(ef.eventsParams({ ...ef.FIRST_FILTERS, place: point, time: "past" }, WED), { past: true, lat: 56.15, lng: 10.2, within: 10 });
eq(ef.eventsParams({ ...ef.FIRST_FILTERS, whose: "mine", place: point, within: 25, sortPick: "nearest", time: "past" }, WED), { whose: "mine", past: true, lat: 56.15, lng: 10.2, within: 25, sort: "nearest" });
// No place, or the events with none: no distance and no Nærmest, picked or not.
eq(ef.eventsParams({ ...ef.FIRST_FILTERS, place: null, sortPick: "nearest" }, WED), {});
eq(ef.eventsParams({ ...ef.FIRST_FILTERS, place: { kind: "unplaced" }, sortPick: "nearest" }, WED), { placed: false });
// The store: what does not read falls back, field by field.
eq(ef.readFilters(null), null);
eq(ef.readFilters("{"), null);
eq(ef.readFilters(JSON.stringify({ whose: "mine", place: null, within: 7, time: "dates", dates: null, sortPick: "x" })), { whose: "mine", place: null, within: 10, time: "upcoming", dates: null, sortPick: null });
// A pick is kept; a `sort` stored before the default by place is no pick.
eq([ef.readFilters(JSON.stringify({ ...ef.FIRST_FILTERS, sortPick: "soonest" })).sortPick, ef.readFilters(JSON.stringify({ ...ef.FIRST_FILTERS, sort: "soonest" })).sortPick], ["soonest", null]);
eq(ef.readFilters(JSON.stringify({ ...ef.FIRST_FILTERS, place: point, time: "dates", dates: { from: "2026-12-20", to: "2026-12-24" } })).dates, { from: "2026-12-20", to: "2026-12-24" });
eq(ef.readFilters(JSON.stringify({ ...ef.FIRST_FILTERS, time: "dates", dates: { from: "2026-12-20", to: null } })).dates, { from: "2026-12-20", to: null });
// A place this app does not know (damaged, or from a later version) reads back as Overalt (OSO-2360).
eq(ef.readFilters('{"place":{"kind":"nearMe"}}').place, null);
// A day that is no day (a damaged store) is no range: it would be an invalid instant.
eq(ef.readFilters(JSON.stringify({ ...ef.FIRST_FILTERS, time: "dates", dates: { from: "2026-13-45", to: "2026-12-24" } })).time, "upcoming");
eq(ef.readFilters(JSON.stringify({ ...ef.FIRST_FILTERS, time: "dates", dates: { from: "2026-02-30", to: null } })).dates, null);
// A profile area to search around: a postnummer or a kommune, not a region or the country.
eq(["postnummer:8000", "kommune:0751", "region:1082", "land:dk", null, ""].map(ef.usableArea), [true, true, false, false, false, false]);

console.log("event form: all assertions passed");
