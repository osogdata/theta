/**
 * The group tree in the app (src/group/subgroups.ts, OSO-1452 / OSO-1375 /
 * OSO-1361) against the plan's rules (theta-internal/plans/superpowers/plans/2026-11-06-subgroups-plan.md
 * 3.1, 4.4), and the copy those screens say (src/i18n/messages/subgroups.ts).
 * Plain asserts; run from mobile/:
 *
 *   node scripts/check-subgroups.cjs
 */
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
require.extensions[".ts"] = (mod, file) => {
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  mod._compile(code, file);
};
const T = require(path.resolve("src/group/subgroups.ts"));
const M = require(path.resolve("src/i18n/messages/subgroups.ts")).default;
// The answer <-> pair map web and app share (D17).
const W17 = require(path.resolve("../next-app/lib/subGroupWho.ts"));
const eq = (a, b, msg) => assert.deepStrictEqual(a, b, msg);

const A = { id: 1, slug: "horne-land", name: "Horne Land", depth: 1 };
const C = { id: 2, slug: "udvalg", name: "Udvalg", depth: 2 };
const top = { depth: 1, ancestors: [] };
const child = { depth: 2, ancestors: [A] };
const grandchild = { depth: 3, ancestors: [A, C] };
// G under a Skjult C the viewer may not list: the server leaves C out.
const unlistedMiddle = { depth: 3, ancestors: [A] };
// An open sub-group under a Skjult top-level parent the viewer is not in: no ancestors at all.
const unlistedParent = { depth: 2, ancestors: [] };

// --- "is a sub-group" reads depth, never parentGroup ------------------------------
eq([top, child, grandchild, unlistedParent].map(T.isSubGroup), [false, true, true, true]);

// --- the direct parent (P13): by depth, absent when it is not listed -------------
eq(T.directParent(child), A);
eq(T.directParent(grandchild), C);
eq(T.directParent(unlistedMiddle), null, "A is the grandparent, not the parent");
eq(T.directParent(top), null);

// --- the back row and the path chip (D12) -----------------------------------------
eq(T.nearestAncestor(grandchild), C);
eq(T.nearestAncestor(unlistedMiddle), A, "back goes to the nearest one the viewer may see");
eq(T.nearestAncestor(unlistedParent), null);
eq(T.groupPath(grandchild), "Horne Land › Udvalg");
eq(T.groupPath(child), "Horne Land");
eq(T.groupPath(top), "");
// Read out with commas, not the "›" glyph (the web's spokenPath).
eq(T.spokenPath(grandchild), "Horne Land, Udvalg");
eq(T.spokenPath(top), "");

// --- a group document kept on disk from before the tree (src/cache.ts): no depth, no ancestors.
// It reads as a top-level group until the refetch, and never throws on render.
const beforeTree = { subGroupCount: 1, can: { administer: true, createSubGroup: false } };
eq([T.isSubGroup(beforeTree), T.directParent(beforeTree), T.nearestAncestor(beforeTree), T.groupPath(beforeTree), T.spokenPath(beforeTree)], [false, null, null, "", ""]);
eq([T.ancestorsOf(beforeTree), T.mayHaveSubGroups(beforeTree), T.mayBroadcast(beforeTree)], [[], true, true]);

// --- the leave dialog's list (D8) --------------------------------------------------
eq(T.listNames([], "og"), "");
eq(T.listNames(["Udvalg"], "og"), "Udvalg");
eq(T.listNames(["Udvalg", "Bestyrelse"], "og"), "Udvalg og Bestyrelse");
eq(T.listNames(["Udvalg", "Bestyrelse", "Kassen"], "og"), "Udvalg, Bestyrelse og Kassen");
eq(M.da.alsoLeaves(T.listNames(["Udvalg", "Kassen"], M.da.and)), "Du forlader også Udvalg og Kassen.");
eq(M.en.alsoLeaves(T.listNames(["Udvalg", "Kassen"], M.en.and)), "You also leave Udvalg and Kassen.");
eq(M.da.alsoLeavesUnknown, "Vi kunne ikke se, om du også forlader undergrupper.");
eq(M.da.removalAlso("Mette", ["Udvalg", "Kassen"]), "Mette fjernes også fra Udvalg og Kassen.");

// --- the depth matrix (D2, D14): tab, Faner switch, admin page, massepost ---------
const g = (depth, subGroupCount, can) => ({ depth, subGroupCount, can: { administer: true, createSubGroup: depth < 3, ...can } });
eq([1, 2, 3].map((d) => T.mayHaveSubGroups({ depth: d })), [true, true, false]);
eq([0, 2].map((n) => T.showsSubGroupsTab({ subGroupCount: n, can: { createSubGroup: false } })), [false, true]);
// OSO-1512: whoever may create the first one sees the tab before it exists (the tab has Opret undergruppe).
eq([g(1, 0), g(2, 0), g(3, 0)].map(T.showsSubGroupsTab), [true, true, false]);
// The admin's Undergrupper: depth 1 and 2 (may create), not depth 3 without children.
eq([g(1, 0), g(2, 0), g(3, 0)].map(T.mayOpenSubGroupsAdmin), [true, true, false]);
// A child that is already there keeps the page open even where none may be made.
eq(T.mayOpenSubGroupsAdmin(g(2, 1, { createSubGroup: false })), true);
// Never for a non-admin.
eq(T.mayOpenSubGroupsAdmin(g(1, 3, { administer: false, createSubGroup: false })), false);
// Massepost: top-level with children only (D14).
eq([g(1, 0), g(1, 2), g(2, 2), g(1, 2, { administer: false })].map(T.mayBroadcast), [false, true, false, false]);

// --- the D5 flip dialog -------------------------------------------------------------
const person = (name, status) => ({ status, user: { name } });
const empty = { removed: [], removedCount: 0, descendantRemovedCount: 0, withdrawnInviteCount: 0, actorRemoved: false };
eq(T.flipSummary(empty).empty, true, "nothing removed: the switch saves without asking");
eq(T.flipSummary({ ...empty, descendantRemovedCount: 1 }).empty, false, "a row below counts");
eq(T.flipSummary({ ...empty, withdrawnInviteCount: 1 }).empty, false, "an email invitation counts");
eq(T.flipSummary({ ...empty, actorRemoved: true }).empty, false, "P16 is said, not saved");
const s = T.flipSummary({
  removed: [person("Mette", "active"), person("Ole", "pending"), person("Bo", "active"), person("Kim", "invited")],
  removedCount: 104,
  descendantRemovedCount: 3,
  withdrawnInviteCount: 1,
  actorRemoved: false,
});
eq(s.active, ["Mette", "Bo"], "the active people by name");
eq([s.applications, s.invitations, s.unnamed, s.descendants], [1, 2, 100, 3]);
eq(M.da.withdrawn(s.applications, s.invitations), "1 ansøgning og 2 invitationer trækkes også tilbage.");
eq(M.da.withdrawn(2, 0), "2 ansøgninger trækkes også tilbage.");
eq(M.en.withdrawn(0, 1), "1 invitation will also be withdrawn.");
eq(M.da.descendants(3), "3 medlemskaber i undergrupper fjernes også.");
eq(M.da.descendants(1), "1 medlemskab i en undergruppe fjernes også.");
eq(M.da.flipConfirm(2), "Skift og fjern 2");
eq(M.da.flipConfirm(0), "Skift");
eq([M.da.unnamed(1), M.da.unnamed(3)], ["og 1 mere", "og 3 mere"], "never 'og 1 flere'");
eq(M.en.withdrawn(2, 1), "2 requests and 1 invitation will also be withdrawn.");

// --- D17: one question, each answer an audience + level pair, both ways ------------
const pairs = {
  members: ["members_only", "public_group"],
  membersApproval: ["members_only", "private_group"],
  everyone: ["open", "public_group"],
  everyoneApproval: ["open", "private_group"],
  invited: ["members_only", "secret_group"],
};
eq([...W17.WHO_CHOICES], Object.keys(pairs), "the question's order; the first is the create default");
for (const [who, [audience, privacyLevel]] of Object.entries(pairs)) {
  eq(W17.WHO_PAIRS[who], { audience, privacyLevel }, `${who} writes its pair`);
  eq(W17.whoOf(audience, privacyLevel), who, `${audience} + ${privacyLevel} reads as ${who}`);
}
// An older open + Skjult sub-group shows as "Kun inviterede", and is not rewritten by it.
eq(W17.whoOf("open", "secret_group"), "invited");
eq(W17.whoPatch({ audience: "open", privacyLevel: "secret_group" }, "invited"), {});
eq(W17.whoPatch({ audience: "open", privacyLevel: "secret_group" }, "everyone"), { privacyLevel: "public_group" });
// Only what changes is sent.
eq(W17.whoPatch({ audience: "members_only", privacyLevel: "public_group" }, "everyone"), { audience: "open" });
eq(W17.whoPatch({ audience: "members_only", privacyLevel: "public_group" }, "membersApproval"), { privacyLevel: "private_group" });
eq(W17.whoPatch({ audience: "open", privacyLevel: "private_group" }, "members"), { audience: "members_only", privacyLevel: "public_group" });
eq(W17.whoPatch({ audience: "members_only", privacyLevel: "public_group" }, "members"), {});
// Back to a public answer: approval, forced on by Privat, goes off with it; left alone otherwise.
eq(W17.whoPatch({ audience: "members_only", privacyLevel: "private_group", requiresApproval: true }, "members"), { privacyLevel: "public_group", requiresApproval: false });
eq(W17.whoPatch({ audience: "members_only", privacyLevel: "public_group", requiresApproval: true }, "everyone"), { audience: "open" });
eq(W17.whoPatch({ audience: "open", privacyLevel: "secret_group", requiresApproval: true }, "everyoneApproval"), { privacyLevel: "private_group" });
// The app's flip review gets only ?niveau=: its confirm still turns approval off for a public level.
eq(W17.flipPatch({ audience: "open", privacyLevel: "private_group", requiresApproval: true }, "public_group"), { audience: "members_only", privacyLevel: "public_group", requiresApproval: false });
eq(W17.flipPatch({ audience: "open", privacyLevel: "public_group", requiresApproval: true }, null), { audience: "members_only" });
eq(W17.flipPatch({ audience: "open", privacyLevel: "secret_group", requiresApproval: true }, "public_group"), { audience: "members_only", privacyLevel: "public_group", requiresApproval: false });

// --- the D17 and D9-adjacent copy, exactly as the spec words it ---------------------
eq(M.da.whoLegend, "Hvem kan finde og blive medlem?");
eq(M.da.whoMembers("Horne Land"), "Medlemmer af Horne Land");
eq(M.da.whoMembers(null), "Medlemmer af overgruppen", "plan 3.1: the parent is not listed to the reader");
eq(M.da.whoMembersHelp, "De kan finde gruppen, læse med og blive medlem.");
eq(M.da.whoMembersApproval("Horne Land"), "Medlemmer af Horne Land, efter godkendelse");
eq(M.da.whoMembersApprovalHelp, "De kan finde gruppen og anmode om at blive medlem. Kun medlemmer kan læse med.");
eq(M.da.whoEveryone, "Alle på Theta");
eq(M.da.whoEveryoneHelp, "Alle kan finde gruppen i Udforsk, læse med og blive medlem.");
eq(M.da.whoEveryoneApproval, "Alle på Theta, efter godkendelse");
eq(M.da.whoEveryoneApprovalHelp, "Alle kan finde gruppen og anmode om at blive medlem. Kun medlemmer kan læse med.");
eq(M.da.whoInvited, "Kun inviterede");
eq(M.da.whoInvitedHelp, "Gruppen er skjult. Man kommer kun ind med en invitation.");
eq(M.da.flipTitle("Horne Land"), "Skift til kun medlemmer af Horne Land?");
eq(M.da.notParentMember("Horne Land"), "Du er ikke medlem af Horne Land, så du kan ikke gøre gruppen kun for dens medlemmer.");
eq(M.da.visibleToAll, "Gruppen bliver synlig for alle");
eq(M.da.staysOpen, "Gruppen forbliver åben for alle.", "0138: the group can also stay open for its public content, so no reason is given");
eq(M.da.becomesOpen, "Gruppen bliver åben for alle.", "a members-only group the new parent does not hold opens: not 'forbliver'");
eq(M.en.becomesOpen, "The group becomes open to everyone.");
// membersOnlyMarker's Greenlandic ("Horne Land: ilaasortanut kisimi", the glossary's
// "Kun for medlemmer af X") is in klPending (OSO-1646), so `M.kl` is the Danish until reviewed.
eq(M.kl.membersOnlyMarker("Horne Land"), M.da.membersOnlyMarker("Horne Land"));

// No em-dash in any of it (CONVENTIONS.md: user-facing copy), in any language.
for (const [lang, msgs] of Object.entries(M)) {
  for (const [key, v] of Object.entries(msgs)) {
    const text = typeof v === "function" ? String(key === "removalAlso" || key === "inviteeAlsoJoins" ? v("X", ["Y", "Z"]) : v.length >= 2 ? v(2, 1) : v("X")) : v;
    assert.ok(!text.includes("—"), `${lang}.${key} has an em-dash`);
  }
}

// --- web and app are one product: the same line in every language -----------------
// (CONVENTIONS.md "Web and native"). The web's copy is next-app/lib/i18n/messages/cSubGroupTree.ts.
const W = require(path.resolve("../next-app/lib/i18n/messages/cSubGroupTree.ts")).default;
const P = "Horne Land";
for (const lang of ["da", "en", "kl"]) {
  const a = M[lang];
  const w = W[lang];
  const same = (mine, web, what) => eq(mine, web, `${lang}: ${what} differs from the web`);
  for (const key of ["whoLegend", "whoMembersHelp", "whoMembersApprovalHelp", "whoEveryone", "whoEveryoneHelp", "whoEveryoneApproval", "whoEveryoneApprovalHelp", "whoInvited", "whoInvitedHelp"]) {
    same(a[key], w[key], key);
  }
  for (const parent of [P, null]) {
    same(a.whoMembers(parent), w.whoMembers(parent), `whoMembers(${parent})`);
    same(a.whoMembersApproval(parent), w.whoMembersApproval(parent), `whoMembersApproval(${parent})`);
  }
  same(a.whoSaved("X"), w.whoSaved("X"), "whoSaved");
  same(a.membersOnlyMarker(P), w.membersOnlyMarker(P), "membersOnlyMarker");
  same(a.flipTitle(P), w.flipTitle(P), "flipTitle");
  same(a.flipBody(P), w.flipBody(P), "flipBody");
  for (const n of [1, 3]) same(a.unnamed(n), w.flipMore(n), `flipMore(${n})`);
  for (const [r, i] of [[1, 0], [0, 2], [2, 1]]) same(a.withdrawn(r, i), w.flipWithdrawn(r, i), `flipWithdrawn(${r}, ${i})`);
  for (const n of [1, 3]) same(a.descendants(n), w.flipDescendants(n), `flipDescendants(${n})`);
  for (const n of [0, 2]) same(a.flipConfirm(n), w.flipConfirm(n), `flipConfirm(${n})`);
  same(a.notParentMember(P), w.flipActorRemoved(P), "flipActorRemoved");
  same(a.previewFailed, w.audienceChangeFailed, "audienceChangeFailed");
  same(a.alsoLeaves(T.listNames(["Udvalg", "Kassen"], a.and)), w.alsoLeaves(["Udvalg", "Kassen"]), "alsoLeaves");
  same(a.alsoLeavesUnknown, w.alsoLeavesUnknown, "alsoLeavesUnknown");
  same(a.removalAlso("Mette", ["Udvalg", "Kassen"]), w.removalAlso("Mette", ["Udvalg", "Kassen"]), "removalAlso");
  same(a.removalUnknown("Mette"), w.removalUnknown("Mette"), "removalUnknown");
  // OSO-1495 (D9): what the inviter is told.
  same(a.inviteeAlsoJoins("Anna", ["Horne Land", "Nordbyen"]), w.inviteeAlsoJoins("Anna", ["Horne Land", "Nordbyen"]), "inviteeAlsoJoins");
  same(a.linkAlsoJoins([P]), w.linkAlsoJoins([P]), "linkAlsoJoins");
  same(a.moveTitle, w.moveTitle, "moveTitle");
  same(a.detach, w.detach, "detach");
  same(a.attach, w.attach, "attach");
  same(a.visibleToAll, w.visibleToAll, "visibleToAll");
  same(a.searchGroups, w.attachSearch, "attachSearch");
  same(a.attachAdminOnly, w.attachAdminOnly, "attachAdminOnly");
  same(a.noTargets, w.attachNone, "attachNone");
  same(a.unavailableTooDeep, w.unavailableTooDeep, "unavailableTooDeep");
  same(a.unavailable, w.unavailable, "unavailable");
  same(a.willBeMembersOnly(P), w.previewMembersOnly(P), "previewMembersOnly");
  same(a.staysOpen, w.previewOpen, "previewOpen");
  same(a.becomesOpen, w.previewBecomesOpen, "previewBecomesOpen");
  for (const n of [1, 3]) same(a.moveRemoves(n), w.previewRemoved(n), `previewRemoved(${n})`);
  same(a.moveRemovesYou, w.previewActorRemoved, "previewActorRemoved");
  same(a.moveConfirm(P), w.attachPick(P), "attachPick");
  same(a.moveFailed, w.moveFailed, "moveFailed");
  same(a.moved, w.moved, "moved");
}

console.log("check-subgroups: ok");
