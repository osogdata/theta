#!/usr/bin/env node
/**
 * THE USER GUIDE FOLLOWS THE SCREENS IT SHOWS (CONVENTIONS.md "The user
 * guide", OSO-1719). `/om/brugervejledning` walks a newcomer through seven
 * things with screenshots and the names of the buttons to press. A PR that
 * renames one of those buttons leaves the guide naming a button that is gone,
 * and nothing else would notice.
 *
 * Two signals, from the files a PR changed:
 *
 *   - A RENAMED LABEL fails the check: a string the guide shows in bold (in
 *     Danish or English) that a PR removed from a messages module (web or
 *     app) and that is no longer anywhere in that file. A moved line, a
 *     comment, or a Greenlandic placeholder translated while the Danish and
 *     English stay, is no rename.
 *   - A TOUCHED SCREEN only leaves a notice on the file. The screens the
 *     guide shows (`next-app/app/om/brugervejledning/sources.json`) change
 *     often, mostly in ways a step does not notice; failing on every one
 *     would teach people to wave the check through.
 *
 * Neither counts when the PR also changed the guide, or its description says
 * `user-guide: unaffected`. The check is not required: red means "look", not
 * "stop" (`.github/workflows/ci-user-guide.yml`).
 *
 *     node scripts/check-user-guide.mjs                 # HEAD^1..HEAD (CI's merge commit)
 *     node scripts/check-user-guide.mjs --base origin/main
 *
 * PR_BODY (the PR's description) is read from the environment.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SOURCES = "next-app/app/om/brugervejledning/sources.json";
const GUIDE_TEXT = "next-app/lib/i18n/messages/userGuide.ts";
const MESSAGES = ["next-app/lib/i18n/messages/", "mobile/src/i18n/messages/"];

/** The guide's own files: changing any of them (but the list of screens) counts as having looked. */
export const GUIDE_FILES = ["next-app/app/om/brugervejledning/", GUIDE_TEXT, "next-app/public/brugervejledning/"];

/** The phrase in a PR's description that says the guide was checked and still holds. */
export const OPT_OUT = /user-guide:\s*unaffected/i;

/** A step's key starts with its guide's name (`userGuide.ts`): `inviteWeb3` is in #inviter. */
const GUIDE_OF_KEY = {
  find: "find-grupper",
  create: "opret-gruppe",
  invite: "inviter",
  event: "begivenhed",
  dm: "gruppebesked",
  chat: "gruppechat",
  verify: "verificering",
};

const covers = (path, file) => (path.endsWith("/") ? file.startsWith(path) : file === path);

export const updatesGuide = (changed) =>
  changed.some((file) => file !== SOURCES && GUIDE_FILES.some((path) => covers(path, file)));

/** The guides whose screens `changed` touches, each with the files. */
export function touchedScreens(changed, sources) {
  return Object.entries(sources)
    .filter(([id]) => id !== "//")
    .map(([id, paths]) => ({ id, files: changed.filter((file) => paths.some((path) => covers(path, file))) }))
    .filter((guide) => guide.files.length > 0);
}

/** Every bold label in the guide's Danish and English steps, with the guides that show it. */
export function guideLabels(source) {
  const labels = new Map();
  for (const side of ["const da = {", "const en: typeof da = {"]) {
    const start = source.indexOf(side);
    const body = source.slice(start, source.indexOf("\n};", start));
    for (const [, key, text] of body.matchAll(/^ {2}(\w+):\s*\n?\s*"((?:[^"\\]|\\.)*)"/gm)) {
      const guide = Object.entries(GUIDE_OF_KEY).find(([prefix]) => key.startsWith(prefix))?.[1];
      if (!guide) continue;
      for (const [, label] of text.matchAll(/\*\*(.+?)\*\*/g)) {
        if (label.length < 2) continue; // "+": an icon, said in words beside it
        labels.set(label, new Set([...(labels.get(label) ?? []), guide]));
      }
    }
  }
  return labels;
}

/** The strings on the code lines a diff removes, with their file ("+ Opret" as "Opret"). */
export function removedStrings(diff) {
  const out = [];
  let file = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- ")) file = line.replace(/^--- (a\/)?/, "");
    if (!line.startsWith("-") || line.startsWith("---")) continue;
    if (/^-\s*(\/\/|\/?\*)/.test(line)) continue; // a comment that quotes a label
    for (const [, text] of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) out.push({ file, text: text.replace(/^\+\s*/, "").trim() });
  }
  return out;
}

/**
 * The guide's labels a diff removed and that are gone from their file
 * (`current(file)`: its text after the PR), each with its guides.
 */
export function renamedLabels(diff, labels, current = () => "") {
  const found = new Map();
  for (const { file, text } of removedStrings(diff)) {
    if (!labels.has(text)) continue;
    const quoted = new RegExp(`["'\`](\\+\\s*)?${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`);
    if (!quoted.test(current(file))) found.set(text, labels.get(text));
  }
  return [...found].map(([label, guides]) => ({ label, guides: [...guides] }));
}

/** A workflow command's property value: GitHub splits them on "," and ":". */
const property = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/:/g, "%3A").replace(/,/g, "%2C");

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });

function main() {
  const at = process.argv.indexOf("--base");
  if (at > 0 && !process.argv[at + 1]) {
    console.error("--base needs a ref, e.g. --base origin/main");
    process.exit(2);
  }
  // CI checks out the PR's merge commit, whose first parent is the base branch.
  const range = `${at > 0 ? process.argv[at + 1] : "HEAD^1"}...HEAD`;
  const changed = git("diff", "--name-only", range).split("\n").filter(Boolean);
  if (updatesGuide(changed)) {
    console.log("user guide: the PR updates the guide");
    return;
  }
  const optedOut = OPT_OUT.test(process.env.PR_BODY ?? "");
  const sources = JSON.parse(readFileSync(new URL(`../${SOURCES}`, import.meta.url), "utf8"));
  const labels = guideLabels(readFileSync(new URL(`../${GUIDE_TEXT}`, import.meta.url), "utf8"));
  const atHead = (file) => {
    try {
      return git("show", `HEAD:${file}`);
    } catch {
      return ""; // the file is gone: everything in it was removed
    }
  };
  const renamed = renamedLabels(git("diff", "-U0", range, "--", ...MESSAGES), labels, atHead);
  const screens = touchedScreens(changed, sources);

  // One notice per file, naming every guide that shows it.
  const byFile = new Map();
  for (const g of screens) for (const file of g.files) byFile.set(file, [...(byFile.get(file) ?? []), g.id]);
  for (const [file, ids] of byFile) {
    const where = ids.map((id) => `#${id}`).join(", ");
    console.log(`::notice file=${property(file)},title=${property(`User guide (${where})`)}::The user guide (/om/brugervejledning ${where}) shows this screen. If a step or screenshot no longer matches, update the guide in this PR.`);
  }

  if (renamed.length === 0 || optedOut) {
    console.log(
      optedOut && renamed.length
        ? `user guide: ${renamed.map((r) => r.label).join(", ")} changed; the PR says the guide is unaffected`
        : `user guide: no label it names was changed${byFile.size ? ` (${byFile.size} screen file(s) it shows were, see the notices)` : ""}`,
    );
    return;
  }
  const lines = renamed.map((r) => `  "${r.label}" (/om/brugervejledning ${r.guides.map((id) => `#${id}`).join(", ")})`);
  const message =
    "This PR changes a label the user guide (/om/brugervejledning) names. Update the step in this PR " +
    "(next-app/lib/i18n/messages/userGuide.ts; retake the picture with next-app/scripts/guide-screenshots.mjs " +
    'if it shows the label), or, if the guide still holds, write "user-guide: unaffected" in the PR description.';
  console.error(`${message}\n${lines.join("\n")}`);
  console.log(`::error title=User guide::${message} Labels: ${renamed.map((r) => r.label).join(", ")}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### User guide\n\n${message}\n\n${lines.map((l) => `- ${l.trim()}`).join("\n")}\n`);
  }
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
