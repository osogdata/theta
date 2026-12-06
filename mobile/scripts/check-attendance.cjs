/**
 * Invite-only events, the attendee's side (src/events/attendance.ts; spec
 * theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md): which answer the
 * event page draws, "Du er inviteret", who may see the attendee list, and how
 * a request's answer is spliced into the cached event. No test runner in
 * mobile/, so plain asserts; run from mobile/:
 *
 *   node scripts/check-attendance.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-attendance-"));
const js = ts.transpileModule(fs.readFileSync("src/events/attendance.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
fs.writeFileSync(path.join(out, "attendance.js"), js);
const a = require(path.join(out, "attendance.js"));
const eq = (x, y) => assert.deepStrictEqual(x, y);

const can = (over = {}) => ({ rsvp: false, rsvpGoing: false, requestAttendance: false, manageAttendance: false, ...over });
const ev = (over = {}) => ({ inviteOnly: false, myAttendanceRequest: null, myRsvp: null, groups: [{ id: 1 }], can: can(), ...over });
const pending = { status: "pending", note: "Jeg er nabo", responseMessage: null, createdAt: "2026-10-30T10:00:00Z", decidedAt: null };
const declined = { status: "declined", note: null, responseMessage: "Desværre fuldt", createdAt: "2026-10-30T10:00:00Z", decidedAt: "2026-10-30T12:00:00Z" };

// --- rsvpArea: what goes where the answer goes ---
eq(a.rsvpArea(ev({ can: can({ rsvp: true, rsvpGoing: true }) })), "rsvp"); // an ordinary event
eq(a.rsvpArea(ev()), "join"); // not a member: "Bliv medlem for at tilmelde dig"
eq(a.rsvpArea(ev({ groups: [] })), "none");
eq(a.rsvpArea(ev({ inviteOnly: true, can: can({ requestAttendance: true }) })), "request"); // not on the list
eq(a.rsvpArea(ev({ inviteOnly: true, can: can({ rsvp: true, rsvpGoing: true }) })), "rsvp"); // on the list
eq(a.rsvpArea(ev({ inviteOnly: true, myAttendanceRequest: pending })), "pending");
eq(a.rsvpArea(ev({ inviteOnly: true, myAttendanceRequest: declined })), "declined");
// A request outranks a stale `can` (the splice keeps `can.rsvp` as it was until the re-read).
eq(a.rsvpArea(ev({ inviteOnly: true, myAttendanceRequest: pending, can: can({ rsvp: true }) })), "pending");
// Invite-only, nothing to offer: never "join", which would not let them in.
eq(a.rsvpArea(ev({ inviteOnly: true })), "none");
// A groupless event (OSO-1643): anybody signed in answers, or asks to, unless the organizers removed them.
eq(a.rsvpArea(ev({ groups: [], groupless: true, can: can({ rsvp: true, rsvpGoing: true }) })), "rsvp");
eq(a.rsvpArea(ev({ groups: [], groupless: true, inviteOnly: true, can: can({ requestAttendance: true }) })), "request");
eq(a.rsvpArea(ev({ groups: [], groupless: true, viewerRemoved: true })), "removed");
eq(a.rsvpArea(ev({ groups: [], groupless: true, viewerRemoved: true, myAttendanceRequest: declined })), "removed"); // removal outranks an old request
eq(a.rsvpArea(ev({ groups: [], groupless: true })), "none"); // nothing offered, not removed (e.g. past or full)
eq(a.rsvpArea(ev({ groups: [], groupless: true, inviteOnly: true, myAttendanceRequest: declined })), "declined");
// An event cached before the fields existed (an old server, or the disk cache).
eq(a.rsvpArea({ myRsvp: null, groups: [{ id: 1 }], can: { rsvp: true, rsvpGoing: true } }), "rsvp");
eq(a.rsvpArea({ myRsvp: null, groups: [{ id: 1 }], can: { rsvp: false, rsvpGoing: false } }), "join");

// --- "Du er inviteret": listed, and not going or interested yet ---
const listed = (myRsvp) => ev({ inviteOnly: true, myRsvp, can: can({ rsvp: true, rsvpGoing: true }) });
eq(a.showInvitedHint(listed(null)), true);
eq(a.showInvitedHint(listed("not_going")), true);
eq(a.showInvitedHint(listed("going")), false);
eq(a.showInvitedHint(listed("interested")), false);
eq(a.showInvitedHint(ev({ can: can({ rsvp: true }) })), false); // not invite-only
eq(a.showInvitedHint(ev({ inviteOnly: true, can: can({ requestAttendance: true }) })), false);

// --- the attendee list: editors and attendees only on an invite-only event ---
eq(a.attendeesHidden(ev()), false);
eq(a.attendeesHidden(ev({ inviteOnly: true })), true);
eq(a.attendeesHidden(ev({ inviteOnly: true, myAttendanceRequest: pending })), true);
eq(a.attendeesHidden(ev({ inviteOnly: true, myRsvp: "going" })), false);
eq(a.attendeesHidden(ev({ inviteOnly: true, myRsvp: "interested" })), false);
eq(a.attendeesHidden(ev({ inviteOnly: true, myRsvp: "not_going" })), true);
eq(a.attendeesHidden(ev({ inviteOnly: true, can: can({ manageAttendance: true }) })), false);
eq(a.attendeesRefused(403), true);
eq(a.attendeesRefused(404), true);
eq(a.attendeesRefused(500), false);
eq(a.attendeesRefused(undefined), false);

// --- the answer of a send / a withdrawal, spliced into the event ---
const summary = { goingCount: 3, interestedCount: 1 };
const before = ev({ inviteOnly: true, title: "Høstfest", can: can({ requestAttendance: true }) });
const sent = a.applyAttendanceState(before, { myAttendanceRequest: pending, rsvpSummary: summary, myRsvp: null });
eq(sent.myAttendanceRequest, pending);
eq(sent.rsvpSummary, summary);
eq(sent.can.requestAttendance, false); // not twice
eq(sent.title, "Høstfest"); // the rest kept
eq(a.rsvpArea(sent), "pending");
const back = a.applyAttendanceState(sent, { myAttendanceRequest: null, rsvpSummary: summary, myRsvp: null });
eq(back.can.requestAttendance, true); // withdrawn: may ask again
eq(a.rsvpArea(back), "request");
// Approved meanwhile and the server says so: a real answer, no request offer.
const going = a.applyAttendanceState(sent, { myAttendanceRequest: null, rsvpSummary: summary, myRsvp: "going" });
eq(going.can.requestAttendance, false);
eq(going.myRsvp, "going");
eq(a.applyAttendanceState(undefined, { myAttendanceRequest: null, rsvpSummary: summary, myRsvp: null }), undefined);

// --- the note and the refusals ---
eq(a.noteToSend("  "), null);
eq(a.noteToSend("  Hej  "), "Hej");
eq(a.noteToSend("x".repeat(600)).length, a.NOTE_MAX);
eq(a.NOTE_MAX, 500);
eq(a.requestErrorKind(409), "conflict"); // declined meanwhile, or on the list after all
eq(a.requestErrorKind(403), "conflict");
eq(a.requestErrorKind(500), "failed");
eq(a.requestErrorKind(undefined), "failed"); // offline

// --- the editors' side (OSO-1269): batches, the splice, what is still ticked ---
eq(a.DECISION_MAX, 200);
eq(a.decisionBatches([]), []);
eq(a.decisionBatches([1, 2, 3]), [[1, 2, 3]]);
const many = Array.from({ length: 450 }, (_, i) => i);
eq(a.decisionBatches(many).map((b) => b.length), [200, 200, 50]);
eq(a.decisionBatches(many).flat(), many);
const decided = a.applyDecision(ev({ title: "Høstfest", pendingRequestCount: 3 }), { rsvpSummary: summary, pendingRequestCount: 1 });
eq(decided.pendingRequestCount, 1);
eq(decided.rsvpSummary, summary);
eq(decided.title, "Høstfest");
eq(a.applyDecision(undefined, { rsvpSummary: summary, pendingRequestCount: 0 }), undefined);
const shown = [{ user: { id: 2 } }, { user: { id: 3 } }];
eq(a.tickedOnScreen(shown, new Set([3, 9])), [3]); // 9 was decided and has left the list
eq(a.tickedOnScreen([], new Set([3])), []);

console.log("check-attendance: ok");
