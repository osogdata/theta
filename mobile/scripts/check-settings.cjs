/**
 * Personal settings' pure half (src/settings/logic.ts): the row summaries, the
 * group switches' arithmetic (a copy of next-app/components/GroupNotificationSettings.tsx)
 * and the data export's state. Plain asserts; run from mobile/:
 *
 *   node scripts/check-settings.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-settings-"));
const js = ts.transpileModule(fs.readFileSync("src/settings/logic.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
fs.writeFileSync(path.join(out, "logic.js"), js);
const L = require(path.join(out, "logic.js"));
const eq = assert.deepStrictEqual;

// Category summaries: which channels are on.
const prefs = {
  pushActivity: true, emailActivity: true, pushReactions: true, emailReactions: false, pushMentions: true, emailMentions: false,
  pushMessages: false, emailMessages: true, pushPosts: false, emailPosts: false, pushInvites: true, emailInvites: false,
  pushGroups: true, emailGroups: true, pushEvents: true, emailEvents: true, pushModeration: true, emailModeration: true,
  inAppActivity: true, inAppReactions: false, inAppMentions: false, inAppPosts: false, inAppInvites: true,
  inAppGroups: true, inAppEvents: true, inAppModeration: false,
  dailyDigest: true, digestHour: 7, quietHoursStart: null, quietHoursEnd: null, groupOverrides: [],
};
const cat = (id) => L.CATEGORIES.find((c) => c.id === id);
eq(L.categorySummary(prefs, cat("aktivitet")), "Push, e-mail og i appen");
// OSO-1298: "Fra" only when all three are off; the bell alone still counts.
eq(L.categorySummary({ ...prefs, pushPosts: false, emailPosts: false, inAppPosts: true }, cat("opslag")), "I appen");
eq(L.categorySummary(prefs, cat("moderering")), "Push og e-mail");
eq(L.inAppFieldOf(cat("beskeder")), null);
eq(L.categorySummary(prefs, cat("reaktioner")), "Push");
eq(L.categorySummary(prefs, cat("omtaler")), "Push");
eq(L.categorySummary(prefs, cat("beskeder")), "E-mail");
eq(L.categorySummary(prefs, cat("invitationer")), "Push og i appen");
eq(L.categorySummary(prefs, cat("opslag")), "Fra");
eq(L.CATEGORIES.length, 9);
// Every category names two real fields.
for (const c of L.CATEGORIES) for (const ch of ["push", "email"]) assert.ok(L.fieldOf(c, ch) in prefs, L.fieldOf(c, ch));

// Hours.
eq(L.hourLabel(7), "kl. 07:00");
eq(L.HOURS.length, 24);
eq(L.quietSummary(prefs), "Fra");
eq(L.quietSummary({ quietHoursStart: 22, quietHoursEnd: 7 }), "22–07");
eq(L.digestSummary(prefs), "kl. 07:00");
eq(L.digestSummary({ dailyDigest: false, digestHour: 7 }), "Fra");

// The switches against the account's defaults (posts off here: pushPosts || emailPosts).
const def = L.accountDefaults(prefs);
eq(def, { posts: false, comments: false, events: false, digest: true });
eq(L.summaryOf(L.INHERIT, def), "mig"); // only "Når det angår mig" on
eq(L.summaryOf({ ...L.INHERIT, aboutMeOverride: false }, def), "lydloes"); // all four off
eq(L.summaryOf({ ...L.INHERIT, commentsOverride: true }, def), "tilpasset");
const loud = L.accountDefaults({ ...prefs, pushPosts: true });
eq(L.summaryOf(L.INHERIT, loud), "tilpasset");
// An old muted row reads as everything off and out of the e-mail, and the first switch rewrites it.
eq(L.resolve({ ...L.INHERIT, muted: true }, def), { posts: false, comments: false, events: false, digest: false, aboutMe: false });
eq(L.withSwitch({ ...L.INHERIT, muted: true }, "eventsOverride", true), { ...L.INHERIT, postsOverride: false, commentsOverride: false, eventsOverride: true, digestOverride: false, aboutMeOverride: false });
// "Når det angår mig" only ever says no.
eq(L.withSwitch(L.INHERIT, "aboutMeOverride", false).aboutMeOverride, false);
eq(L.withSwitch({ ...L.INHERIT, aboutMeOverride: false }, "aboutMeOverride", true).aboutMeOverride, null);

// A row that says nothing is cleared, not stored; a channel choice alone is something.
assert.ok(L.saysNothing(L.INHERIT));
assert.ok(!L.saysNothing({ ...L.INHERIT, pushOverride: false }));
assert.ok(!L.saysNothing({ ...L.INHERIT, aboutMeOverride: false }));
eq(L.presetLabel({ ...L.INHERIT, muted: true }, prefs), "Lydløs");
eq(L.presetLabel({ ...L.INHERIT, commentsOverride: true }, prefs), "Tilpasset");

// Password: ten characters, matching, a current one.
assert.ok(L.passwordReady("gammel", "1234567890", "1234567890"));
assert.ok(!L.passwordReady("", "1234567890", "1234567890"));
assert.ok(!L.passwordReady("gammel", "123456789", "123456789"));
assert.ok(!L.passwordReady("gammel", "1234567890", "1234567891"));

// Data export: the newest says what is happening; the newest unexpired ready one downloads.
const now = new Date("2026-09-25T12:00:00Z");
const ready = { id: 2, status: "ready", expiresAt: "2026-10-01T00:00:00Z" };
const expired = { id: 1, status: "ready", expiresAt: "2026-09-20T00:00:00Z" };
eq(L.exportState([{ id: 3, status: "pending" }, ready], now).pending, true);
eq(L.exportState([{ id: 3, status: "pending" }, ready], now).ready, ready); // a running one does not hide the file
eq(L.exportState([{ id: 3, status: "failed" }, expired], now).ready, null);
eq(L.exportState([{ id: 3, status: "failed" }, expired], now).failed, true);
eq(L.exportState(undefined, now).pending, false);
eq(L.exportSize(null), "");
eq(L.exportSize(500_000), " (under 1 MB)");
eq(L.exportSize(48_300_000), " (46 MB)");
eq(L.exportSize(5_000_000), " (4,8 MB)");

// MitID's return (OSO-846): the auth session's URL, and what each refusal says.
eq(L.mitidReturn("theta://verificer?code=abc&state=app.k1.x-Y_z"), { code: "abc", state: "app.k1.x-Y_z" });
eq(L.mitidReturn("theta://verificer?state=app.1.2&code=a%2Bb#_"), { code: "a+b", state: "app.1.2" });
eq(L.mitidReturn("theta://verificer?error=access_denied&error_description=user_aborted&state=app.1.2"), { reason: "user_aborted", detail: "user_aborted", state: "app.1.2" });
eq(L.mitidReturn("theta://verificer?error=user_aborted").reason, "user_aborted");
eq(L.mitidReturn("theta://verificer?error=server_error&error_description=Noget+gik+galt"), { reason: "server_error", detail: "Noget gik galt", state: undefined });
eq(L.mitidReturn("theta://verificer?code=abc"), { reason: "noCode", detail: undefined, state: undefined });
eq(L.mitidReturn("theta://verificer?state=s"), { reason: "noCode", detail: undefined, state: "s" });
eq(L.mitidReturn("theta://verificer?code=%E0%A4&state=s"), { reason: "noCode", detail: undefined, state: "s" });
eq(L.mitidFailure("user_aborted"), null);
eq(L.mitidFailure("cprAlreadyBound").report, false);
for (const quiet of ["offline", "browser_locked", "rateLimited", "unauthenticated"]) eq(L.mitidFailure(quiet).report, false, quiet);
for (const loud of ["noCode", "internalError", "complete_http500", "browser_threw"]) eq(L.mitidFailure(loud).report, true, loud);
eq(L.mitidFailure("complete_offline"), { message: "offline", report: true });
eq(L.mitidFailure("validationFailed"), { message: "notConfirmed", report: true });
eq(L.mitidFailure("toString").message, "unexpected");
eq(L.mitidFailure("integrationNotConfigured"), { message: "unexpected", report: true });
eq(L.mitidFailure("browser_locked"), { message: "windowFailed", report: false });
// Only this member's flow, under 15 minutes old, takes a return link.
const at = 1_790_000_000_000;
const rec = { state: "app.x.y", userId: 1, startedAt: at - 60_000 };
eq(L.mitidRefusal(rec, "app.x.y", 1, at), null);
eq(L.mitidRefusal(null, "app.x.y", 1, at), "flowExpired");
eq(L.mitidRefusal(rec, "app.x.z", 1, at), "stateMismatch");
eq(L.mitidRefusal(rec, undefined, 1, at), "stateMismatch");
eq(L.mitidRefusal(rec, "app.x.y", 2, at), "flowExpired");
// What a refused link was (THETA-MOBILE-12): an older attempt's, by the server's clock on both sides.
const t36 = (ms) => Math.floor(ms / 1000).toString(36);
const live = { state: `app.${t36(at - 60_000)}.r`, userId: 1, startedAt: at - 60_000, earlier: [{ state: `app.${t36(at - 300_000)}.e`, startedAt: at - 300_000 }] };
eq(L.mitidLinkDetail(live, `theta://verificer?code=c&state=app.${t36(at - 3_600_000)}.old`, 1, at), {
  link: "code", linkPath: "theta://verificer", linkHasState: true, linkHasCode: true, linkAgeS: 3600, linkVsFlowS: -3540,
  flow: "live", flowAgeS: 60, earlier: 1, linkIsEarlier: false,
});
eq(L.mitidLinkDetail(live, `theta://verificer?code=c&state=app.${t36(at - 300_000)}.e`, 1, at).linkIsEarlier, true);
eq(L.mitidLinkDetail(null, "theta://verificer?error=server_error", undefined, at), {
  link: "error:server_error", linkPath: "theta://verificer", linkHasState: false, linkHasCode: false, linkAgeS: null, linkVsFlowS: null,
  flow: "none", flowAgeS: null, earlier: 0, linkIsEarlier: false,
});
eq(L.mitidLinkDetail(live, "theta://verificer?code=c&state=s", 2, at).flow, "otherUser");
// Android: an older attempt's tab answers a later session (THETA-MOBILE-12).
const older = (url, rec = live) => L.mitidOlderLink(rec, L.mitidReturn(url));
const old = `app.${t36(at - 60_000 - 10 * 60_000)}.o`; // 10 minutes before the flow, begun a minute ago
eq(older(`theta://verificer?code=c&state=${old}`), "again", "an unknown older code may belong to a different purpose");
eq(older(`theta://verificer?code=c&state=app.${t36(at - 60_000 - 15 * 60_000)}.o`), "again", "past 15 minutes");
eq(older(`theta://verificer?code=c&state=${old}`, { ...live, startedAt: at - 5 * 60_000 }), "again", "past 15 minutes by now: 10 older, the flow begun 5 ago");
// A code goes to the server once (THETA-MOBILE-1K): its link again is spent, whichever state it carries.
eq(L.mitidSpent(L.mitidReturn(`theta://verificer?code=c&state=${old}`), [old]), true, "an older attempt's spent code");
eq(L.mitidSpent(L.mitidReturn("theta://verificer?code=c&state=app.x.y"), ["app.x.y"]), true, "the flow's own, handed to a new process");
eq(L.mitidSpent(L.mitidReturn("theta://verificer?code=c&state=app.x.y"), ["app.x.z"]), false, "another state's code");
eq(L.mitidSpent(L.mitidReturn("theta://verificer?code=c&state=app.x.y"), []), false, "nothing sent yet");
eq(L.mitidSpent(L.mitidReturn("theta://verificer?error=user_aborted&state=app.x.y"), ["app.x.y"]), false, "no code to send: Idura's error is the flow's own");
eq(older(`theta://verificer?error=access_denied&error_description=user_aborted&state=${old}`), "asIs", "a cancel in the old tab");
eq(older(`theta://verificer?code=c&state=app.${t36(at)}.n`), null, "a newer state");
eq(older("theta://verificer?code=c&state=s"), null, "not a server state");
for (const odd of ["s", "app..x", "web.123.x"]) eq(L.mitidLinkDetail(live, `theta://verificer?code=c&state=${odd}`, 1, at).linkVsFlowS, null, odd);
eq(L.mitidLinkDetail(live, "theta://verificer?code=c", 1, at), { ...L.mitidLinkDetail(live, "theta://verificer", 1, at), linkHasCode: true }, "a code that lost its state");
eq(L.mitidLinkDetail(live, "theta://verificer?code=c&state=s", 1, at + 3_600_000).flow, "expired");
// Android: Theta back in front with no link yet (the member came back by the
// icon or the app list, the MitID tab still open behind): the prompt shows only
// while THIS flow is live and unanswered.
eq(L.mitidStillOpen(rec, "app.x.y", at), true);
eq(L.mitidStillOpen({ ...rec, outcome: Promise.resolve("verified") }, "app.x.y", at), false, "a link already came");
eq(L.mitidStillOpen(rec, "app.x.z", at), false, "another flow started meanwhile");
eq(L.mitidStillOpen(null, "app.x.y", at), false, "the flow was forgotten");
eq(L.mitidStillOpen(rec, "app.x.y", rec.startedAt + 15 * 60_000), false, "past its 15 minutes: starting over is all that is left");
eq(L.mitidRefusal(rec, "app.x.y", undefined, at), "flowExpired");
eq(L.mitidRefusal({ ...rec, startedAt: at - 15 * 60_000 }, "app.x.y", 1, at), "flowExpired");
eq(L.mitidRefusal({ ...rec, startedAt: at + 60_000 }, "app.x.y", 1, at), "flowExpired");
// THETA-MOBILE-12: an earlier attempt of the same member, still live, answers too.
const withEarlier = { ...rec, state: "app.x.b", earlier: [{ state: "app.x.a", startedAt: at - 120_000 }] };
eq(L.mitidRefusal(withEarlier, "app.x.a", 1, at), null);
eq(L.mitidRefusal(withEarlier, "app.x.b", 1, at), null);
eq(L.mitidRefusal(withEarlier, "app.x.c", 1, at), "stateMismatch");
eq(L.mitidRefusal({ ...withEarlier, earlier: [{ state: "app.x.a", startedAt: at - 15 * 60_000 }] }, "app.x.a", 1, at), "stateMismatch");
eq(L.mitidRefusal(withEarlier, "app.x.a", 2, at), "flowExpired");
// mitidEarlier: what a new flow keeps answering.
eq(L.mitidEarlier(null, 1, at), []);
eq(L.mitidEarlier(rec, 1, at), [{ state: "app.x.y", startedAt: at - 60_000 }]);
eq(L.mitidEarlier(rec, 2, at), []); // another member's
eq(L.mitidEarlier({ ...rec, outcome: Promise.resolve("verified") }, 1, at), []); // already made its outcome
eq(L.mitidEarlier({ ...rec, startedAt: at - 15 * 60_000 }, 1, at), []); // past 15 minutes
eq(L.mitidEarlier(withEarlier, 1, at), [{ state: "app.x.b", startedAt: at - 60_000 }, { state: "app.x.a", startedAt: at - 120_000 }]);
eq(L.mitidEarlier({ ...rec, earlier: Array.from({ length: 9 }, (_, i) => ({ state: `e${i}`, startedAt: at - 1000 })) }, 1, at).length, 5);
// The Android sequence seen on prod: start A, come back by hand (dismiss, nothing shown), tap again (B),
// and A's link arrives while B's window is open. It used to be refused; now it verifies.
{
  const t0 = at;
  const a = { state: "app.t.a", userId: 7, startedAt: t0 };
  const b = { state: "app.t.b", userId: 7, startedAt: t0 + 5_000, earlier: L.mitidEarlier(a, 7, t0 + 5_000) };
  eq(L.mitidRefusal(b, "app.t.a", 7, t0 + 40_000), null);
  // ...and a third tap still answers both.
  const c = { state: "app.t.c", userId: 7, startedAt: t0 + 60_000, earlier: L.mitidEarlier(b, 7, t0 + 60_000) };
  eq(L.mitidRefusal(c, "app.t.a", 7, t0 + 90_000), null);
  eq(L.mitidRefusal(c, "app.t.b", 7, t0 + 90_000), null);
}
eq(L.mitidFailure("flowExpired"), { message: "flowExpired", report: false });
eq(L.mitidFailure("stateMismatch"), { message: "flowExpired", report: true });
// MitID's own client did not load: "try again", still reported (OSO-1265).
eq(L.mitidFailure("server_error"), { message: "mitidUnavailable", report: true });
eq(L.mitidFailure("temporarily_unavailable"), { message: "mitidUnavailable", report: true });

console.log("check-settings: ok");
