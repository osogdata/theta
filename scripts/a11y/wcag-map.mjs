// EVERY WCAG 2.1 LEVEL A AND AA CRITERION, AND WHAT GUARDS IT in the blocking
// "Accessibility AA" check. Theta claims AA (next-app/app/tilgaengelighed/
// wcagStatus.ts), so each of the 50 is checked by a machine, not applicable
// with the reason, or listed as not checked by a machine yet (`open`). Only
// machines judge: there is no checklist for the PR's author to tick (removed
// 2026-12-08).
//
// A guard is one of:
//   { scan: "<id>" }       a rule of `node scripts/a11y/check.mjs aa`
//                          (contrastText / contrastEdge, or aa-scan.mjs's ids)
//   { lint: ["jsx-a11y/…"] } next-app/eslint.a11y.config.mjs (jsx-a11y, as errors)
//   { test: "<path>" }     vitest files the job runs (relative to next-app/):
//                          contrastTokens and focusRings read the source;
//                          app/__tests__/axe/ renders Theta's main parts and
//                          runs axe-core's WCAG 2.0/2.1 A and AA rules on them
// `na` says why a criterion has nothing to guard; `open: true` that no machine guards it yet.
//
//   node scripts/a11y/wcag-map.mjs [--aa results.json] [--lint outcome] [--tests outcome]
// prints the table (to $GITHUB_STEP_SUMMARY too, on Actions);
//   node scripts/a11y/wcag-map.mjs --test-files
// prints the vitest files the job runs (relative to next-app/).
import { readFileSync, existsSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MEDIA_NA = "Theta publishes no recorded or live media of its own. Videos and sound clips are members' posts and messages; WCAG leaves captions for those to their authors.";

export const WCAG_MAP = [
  // Level A
  { crit: "1.1.1", level: "A", name: "Non-text content", guards: [{ lint: ["jsx-a11y/alt-text", "jsx-a11y/img-redundant-alt"] }, { test: "app/__tests__/axe" }] },
  { crit: "1.2.1", level: "A", name: "Audio-only and video-only (prerecorded)", na: MEDIA_NA },
  { crit: "1.2.2", level: "A", name: "Captions (prerecorded)", guards: [{ lint: ["jsx-a11y/media-has-caption"] }], note: MEDIA_NA },
  { crit: "1.2.3", level: "A", name: "Audio description or media alternative", na: MEDIA_NA },
  { crit: "1.3.1", level: "A", name: "Info and relationships", guards: [{ lint: ["jsx-a11y/label-has-associated-control", "jsx-a11y/scope", "jsx-a11y/heading-has-content", "jsx-a11y/role-has-required-aria-props"] }, { test: "app/__tests__/axe" }] },
  { crit: "1.3.2", level: "A", name: "Meaningful sequence", open: true },
  { crit: "1.3.3", level: "A", name: "Sensory characteristics", open: true },
  { crit: "1.4.1", level: "A", name: "Use of colour", open: true },
  { crit: "1.4.2", level: "A", name: "Audio control", guards: [{ scan: "autoplayWithSound" }] },
  { crit: "2.1.1", level: "A", name: "Keyboard", guards: [{ lint: ["jsx-a11y/click-events-have-key-events", "jsx-a11y/no-static-element-interactions", "jsx-a11y/no-noninteractive-element-interactions", "jsx-a11y/interactive-supports-focus", "jsx-a11y/mouse-events-have-key-events"] }, { test: "app/__tests__/axe" }] },
  { crit: "2.1.2", level: "A", name: "No keyboard trap", open: true },
  { crit: "2.1.4", level: "A", name: "Character key shortcuts", guards: [{ scan: "singleKeyShortcut" }] },
  { crit: "2.2.1", level: "A", name: "Timing adjustable", open: true },
  { crit: "2.2.2", level: "A", name: "Pause, stop, hide", guards: [{ lint: ["jsx-a11y/no-distracting-elements"] }] },
  { crit: "2.3.1", level: "A", name: "Three flashes or below", open: true },
  { crit: "2.4.1", level: "A", name: "Bypass blocks", guards: [{ scan: "skipLink" }] },
  { crit: "2.4.2", level: "A", name: "Page titled", guards: [{ scan: "pageWithoutTitle" }] },
  { crit: "2.4.3", level: "A", name: "Focus order", guards: [{ lint: ["jsx-a11y/tabindex-no-positive", "jsx-a11y/no-noninteractive-tabindex"] }] },
  { crit: "2.4.4", level: "A", name: "Link purpose (in context)", guards: [{ lint: ["jsx-a11y/anchor-has-content", "jsx-a11y/anchor-is-valid", "jsx-a11y/anchor-ambiguous-text"] }, { test: "app/__tests__/axe" }] },
  { crit: "2.5.1", level: "A", name: "Pointer gestures", open: true },
  { crit: "2.5.2", level: "A", name: "Pointer cancellation", guards: [{ scan: "actionOnPress" }] },
  { crit: "2.5.3", level: "A", name: "Label in name", open: true },
  { crit: "2.5.4", level: "A", name: "Motion actuation", guards: [{ scan: "motionActuation" }] },
  { crit: "3.1.1", level: "A", name: "Language of page", guards: [{ lint: ["jsx-a11y/html-has-lang"] }, { scan: "pageLanguage" }] },
  { crit: "3.2.1", level: "A", name: "On focus", open: true },
  { crit: "3.2.2", level: "A", name: "On input", open: true },
  { crit: "3.3.1", level: "A", name: "Error identification", open: true },
  { crit: "3.3.2", level: "A", name: "Labels or instructions", guards: [{ lint: ["jsx-a11y/label-has-associated-control"] }, { test: "app/__tests__/axe" }] },
  { crit: "4.1.1", level: "A", name: "Parsing", na: "Always met for HTML (W3C errata, removed in WCAG 2.2): React writes the markup, and duplicate attributes do not compile." },
  { crit: "4.1.2", level: "A", name: "Name, role, value", guards: [{ lint: ["jsx-a11y/aria-props", "jsx-a11y/aria-proptypes", "jsx-a11y/aria-role", "jsx-a11y/role-supports-aria-props", "jsx-a11y/aria-unsupported-elements", "jsx-a11y/no-aria-hidden-on-focusable", "jsx-a11y/iframe-has-title", "jsx-a11y/no-interactive-element-to-noninteractive-role"] }, { test: "app/__tests__/axe" }, { scan: "nativePressableWithoutRole" }] },
  // Level AA
  { crit: "1.2.4", level: "AA", name: "Captions (live)", na: "Theta broadcasts nothing live; a call is a two-way conversation, not synchronised media." },
  { crit: "1.2.5", level: "AA", name: "Audio description (prerecorded)", na: MEDIA_NA },
  { crit: "1.3.4", level: "AA", name: "Orientation", guards: [{ scan: "orientationLocked" }] },
  { crit: "1.3.5", level: "AA", name: "Identify input purpose", guards: [{ lint: ["jsx-a11y/autocomplete-valid"] }, { test: "app/__tests__/axe" }] },
  { crit: "1.4.3", level: "AA", name: "Contrast (minimum)", guards: [{ scan: "contrastText" }, { test: "app/__tests__/contrastTokens.test.ts" }] },
  { crit: "1.4.4", level: "AA", name: "Resize text", guards: [{ scan: "zoomBlocked" }, { scan: "nativeFontScalingOff" }] },
  { crit: "1.4.5", level: "AA", name: "Images of text", open: true },
  { crit: "1.4.10", level: "AA", name: "Reflow", open: true },
  { crit: "1.4.11", level: "AA", name: "Non-text contrast", guards: [{ scan: "contrastEdge" }] },
  { crit: "1.4.12", level: "AA", name: "Text spacing", open: true },
  { crit: "1.4.13", level: "AA", name: "Content on hover or focus", open: true },
  { crit: "2.4.5", level: "AA", name: "Multiple ways", open: true },
  { crit: "2.4.6", level: "AA", name: "Headings and labels", guards: [{ lint: ["jsx-a11y/heading-has-content"] }] },
  { crit: "2.4.7", level: "AA", name: "Focus visible", guards: [{ scan: "focusOutlineRemoved" }, { test: "app/__tests__/focusRings.test.ts" }] },
  { crit: "3.1.2", level: "AA", name: "Language of parts", guards: [{ lint: ["jsx-a11y/lang"] }, { test: "app/__tests__/axe" }] },
  { crit: "3.2.3", level: "AA", name: "Consistent navigation", open: true },
  { crit: "3.2.4", level: "AA", name: "Consistent identification", open: true },
  { crit: "3.3.3", level: "AA", name: "Error suggestion", open: true },
  { crit: "3.3.4", level: "AA", name: "Error prevention (legal, financial, data)", open: true },
  { crit: "4.1.3", level: "AA", name: "Status messages", open: true },
];

/** The vitest files the job runs: every `test` guard. */
export const TEST_FILES = [...new Set(WCAG_MAP.flatMap((r) => (r.guards ?? []).filter((g) => g.test).map((g) => g.test)))];

const MARK = { pass: "✅", fail: "❌", skipped: "➖", unknown: "❔" };

function outcome(value) {
  if (value === "success" || value === "pass") return "pass";
  if (value === "failure" || value === "fail") return "fail";
  if (value === "skipped") return "skipped";
  return "unknown";
}

/** The table as Markdown, with a result per guard and per criterion. */
export function table({ aa = {}, lint, tests }) {
  const rows = ["| WCAG | Level | Criterion | Guarded by | Result |", "| --- | --- | --- | --- | --- |"];
  for (const r of WCAG_MAP) {
    if (r.na) {
      rows.push(`| ${r.crit} | ${r.level} | ${r.name} | Not applicable: ${r.na} | ➖ |`);
      continue;
    }
    if (r.open) {
      rows.push(`| ${r.crit} | ${r.level} | ${r.name} | No machine checks this yet | ⚪ |`);
      continue;
    }
    const parts = [];
    const results = [];
    for (const g of r.guards) {
      let label;
      let res;
      if (g.scan) {
        label = `scan \`${g.scan}\``;
        res = outcome(aa[g.scan]);
      } else if (g.lint) {
        label = `lint ${g.lint.map((x) => `\`${x.replace("jsx-a11y/", "")}\``).join(", ")}`;
        res = outcome(lint);
      } else if (g.test) {
        label = `test \`${g.test.split("/").pop()}\``;
        res = outcome(tests);
      }
      parts.push(`${label} ${MARK[res]}`);
      results.push(res);
    }
    const overall = results.includes("fail") ? "fail" : results.includes("unknown") ? "unknown" : results.every((x) => x === "skipped") ? "skipped" : "pass";
    rows.push(`| ${r.crit} | ${r.level} | ${r.name} | ${parts.join("; ")} | ${MARK[overall]} |`);
  }
  return rows.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--test-files")) {
  console.log(TEST_FILES.join(" "));
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const json = (p) => (p && existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined);
  const md = [
    "## WCAG 2.1 A and AA: what guards each criterion",
    "",
    "✅ holds · ❌ broken · ➖ not applicable · ⚪ no machine checks it yet · ❔ did not run",
    "",
    table({ aa: json(arg("--aa")) ?? {}, lint: arg("--lint"), tests: arg("--tests") }),
    "",
  ].join("\n");
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
}
