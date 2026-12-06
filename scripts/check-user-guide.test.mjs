import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OPT_OUT, guideLabels, renamedLabels, touchedScreens, updatesGuide } from "./check-user-guide.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCES = JSON.parse(readFileSync(`${ROOT}next-app/app/om/brugervejledning/sources.json`, "utf8"));
const LABELS = guideLabels(readFileSync(`${ROOT}next-app/lib/i18n/messages/userGuide.ts`, "utf8"));

test("the guide's bold labels are read from its Danish and English steps, with their guides", () => {
  assert.deepEqual([...LABELS.get("Opret link")], ["inviter"]);
  assert.deepEqual([...LABELS.get("Create link")], ["inviter"]);
  assert.ok(LABELS.get("Udforsk grupper").has("find-grupper"));
  assert.ok(LABELS.get("Udforsk grupper").has("opret-gruppe"));
  // An icon said in words beside it is no label.
  assert.equal(LABELS.has("+"), false);
});

test("every bold label in the steps is read, so none goes unchecked", () => {
  const source = readFileSync(`${ROOT}next-app/lib/i18n/messages/userGuide.ts`, "utf8");
  const steps = source.slice(source.indexOf("const da = {"), source.indexOf("const kl: typeof da = {"));
  // Every bold label the steps hold, but the "+" icon and the general keys (title, intro…) that name none.
  const inSource = new Set([...steps.matchAll(/\*\*(.+?)\*\*/g)].map(([, l]) => l).filter((l) => l.length > 1));
  assert.deepEqual([...inSource].filter((l) => !LABELS.has(l)), []);
});

test("a removed line holding a label the guide names is a rename", () => {
  const diff = [
    "--- a/next-app/lib/i18n/messages/groupsAdmin2.tsx",
    '-    createLink: "Opret link",',
    '+    createLink: "Lav et link",',
    '-    other: "Noget helt andet",',
  ].join("\n");
  assert.deepEqual(renamedLabels(diff, LABELS), [{ label: "Opret link", guides: ["inviter"] }]);
  // Still in the file after the PR (a moved line, the Danish kept while the
  // Greenlandic placeholder is translated): no rename.
  assert.deepEqual(renamedLabels(diff, LABELS, () => 'createLink: "Opret link",'), []);
  // A comment that quotes a label is no label.
  assert.deepEqual(renamedLabels('-  // From a group\'s "Opret link" button', LABELS), []);
  // An added line alone is no rename; a button drawn with "+ " in front is read without it.
  assert.deepEqual(renamedLabels('+    createLink: "Opret link",', LABELS), []);
  assert.equal(renamedLabels('-    create: "+ Opret gruppe",', LABELS)[0].label, "Opret gruppe");
});

test("a changed screen names the guides that show it", () => {
  const touched = touchedScreens(["next-app/components/GroupHeader.tsx", "backend/src/index.ts"], SOURCES);
  assert.deepEqual(touched.map((g) => g.id), ["find-grupper", "inviter", "begivenhed", "gruppechat"]);
  assert.deepEqual(touchedScreens(["next-app/app/grupper/opret/Wizard.tsx"], SOURCES).map((g) => g.id), ["opret-gruppe"]);
});

test("changing the guide counts as having looked; changing only the list of screens does not", () => {
  assert.ok(updatesGuide(["next-app/lib/i18n/messages/userGuide.ts"]));
  assert.ok(updatesGuide(["next-app/public/brugervejledning/app/inviter-2.webp"]));
  assert.ok(!updatesGuide(["next-app/app/om/brugervejledning/sources.json"]));
  assert.ok(!updatesGuide(["next-app/components/GroupInvite.tsx"]));
});

test("the opt-out phrase is found in a PR description", () => {
  assert.ok(OPT_OUT.test("Only a colour.\n\nuser-guide: unaffected"));
  assert.ok(!OPT_OUT.test("Changes the invite dialog."));
});

test("every listed file exists, so a rename does not silently drop a screen", () => {
  for (const [id, paths] of Object.entries(SOURCES)) {
    if (id === "//") continue;
    for (const path of paths) assert.ok(existsSync(`${ROOT}${path}`), `${id}: ${path} is gone; update sources.json`);
  }
});
