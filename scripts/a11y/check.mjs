#!/usr/bin/env node
// Theta's accessibility checks, run by .github/workflows/ci-a11y.yml. Plain
// Node, no install. From the repo root:
//
//   node scripts/a11y/check.mjs aa       WCAG 2.1 A/AA read from the files: the
//                                        colour tokens' contrast (web and Native)
//                                        and the source scanners in aa-scan.mjs.
//                                        Blocks merging, with jsx-a11y lint and the
//                                        accessibility tests (see wcag-map.mjs).
//   node scripts/a11y/check.mjs house    Theta's stricter rules: 7:1 text, edges in
//                                        Høj kontrast, colour tokens instead of raw
//                                        colours, Windows high contrast. Red, but
//                                        does not block.
//   node scripts/a11y/check.mjs aa|house --write-ratchets
//                                        Rewrite aa-ratchets.json / ratchets.json
//                                        to today's counts (to lower them after a
//                                        clean-up, or to raise one on purpose).
//   --results file.json                  (aa) also write each rule's pass/fail,
//                                        for the WCAG table in the job summary.
//   node --test scripts/a11y/*.test.mjs  The checks' own tests.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fmt } from "./colour.mjs";
import { report } from "./report.mjs";
import { BARS, measure } from "./tokens.mjs";
import { RATCHET_FILE, countsOf, scanAll } from "./scan.mjs";
import { AA_RATCHET_FILE, AA_RULES, scanAA } from "./aa-scan.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

const KIND = {
  text: { what: "text", aaRule: "Text contrast (WCAG 1.4.3)", houseRule: "Text contrast 7:1 (Theta rule, WCAG 1.4.6)" },
  large: { what: "large text", aaRule: "Text contrast (WCAG 1.4.3)", houseRule: "Text contrast 7:1 (Theta rule, WCAG 1.4.6)" },
  edge: { what: "a control's edge or a state mark", aaRule: "Non-text contrast (WCAG 1.4.11)", houseRule: "Edges you can see (Theta rule)" },
};

/** The colour-token findings at one level ("aa" or "house"). */
function tokenFindings(level) {
  const findings = [];
  const rows = measure(ROOT);
  for (const r of rows) {
    const { pair, theme, platform, tok } = r;
    const house = level === "house";
    if (!house && (pair.hcOnly || pair.houseOnly)) continue;
    const where = `${platform}, ${theme.name}`;
    if (r.error) {
      if (house) continue; // the AA check reports it
      findings.push({
        rule: "Colour token the check cannot read",
        file: theme.file,
        line: r.errorLine ?? 1,
        what: `${where}: ${r.error}, so ${tok(pair.fg)} on ${tok(pair.bg)} (${pair.why}) cannot be measured.`,
        why: "The contrast of every theme is checked from these values; an unreadable one could hide a failure.",
        fix: `Give it a hex or rgb() value, or var(--another-token); if the token was renamed on purpose, rename it in the pair list in scripts/a11y/tokens.mjs.`,
      });
      continue;
    }
    const bar = BARS[level][pair.kind];
    if (r.ratio >= bar) continue;
    const k = KIND[pair.kind];
    const aaBar = BARS.aa[pair.kind];
    const line = r.fgLine ?? r.bgLine ?? 1;
    const grounded = r.overCard ? " (the see-through ground laid over the card)" : "";
    findings.push({
      rule: house ? (pair.kind === "edge" ? (pair.hcOnly ? "Edges you can see in Høj kontrast (Theta rule)" : k.houseRule) : k.houseRule) : k.aaRule,
      file: theme.file,
      line,
      what: `${where}: ${tok(pair.fg)} on ${tok(pair.bg)}${grounded} is ${fmt(r.ratio)}:1, under ${bar}:1 — ${pair.why}. (${tok(pair.fg)} is set at line ${r.fgLine}, ${tok(pair.bg)} at line ${r.bgLine}.)`,
      why:
        pair.kind === "edge"
          ? `Under ${bar}:1 people with low vision cannot see where the control is or what state it is in${house ? "" : "; this breaks WCAG 2.2 AA"}.`
          : house
            ? `Theta promises 7:1 text in every theme (Lys, Mørk, Høj kontrast)${r.ratio < aaBar ? "; this one is under WCAG AA too" : ""}.`
            : `Text under ${bar}:1 is hard to read with low vision; this breaks WCAG 2.2 AA.`,
      fix: `Move ${tok(pair.fg)}${theme.contrast ? " in this Høj kontrast block" : ""} (or ${tok(pair.bg)}) a step along its Tailwind scale until the pair reaches ${bar}:1, and update its comment's ratio.${platform === "Web" ? " Native's palette in mobile/src/ui/theme.ts usually needs the same change." : " The web's tokens in next-app/app/globals.css usually need the same change."}`,
    });
  }
  return { findings, measured: rows.length };
}

const RULE_TEXT = {
  rawPalette: {
    rule: "Colour tokens, not raw colours (Theta rule)",
    what: (n, max, lines, sample) => `${n} raw Tailwind palette colour${n === 1 ? "" : "s"} (such as \`${sample}\`), ${max} allowed for this file; on lines ${lines}.`,
    why: "A raw colour does not follow the theme, so in Mørk or Høj kontrast it can lose its contrast; only tokens are checked and retuned.",
    fix: "Use a token class instead: `bg-primary`, `text-muted-foreground`, `bg-muted`, `border-border`, `text-destructive`, `bg-success-muted` … (all in next-app/app/globals.css). If a raw colour is truly needed (a brand mark, a picture's overlay), raise this file's count in scripts/a11y/ratchets.json and say why in the commit.",
  },
  fillOnlyIconButton: {
    rule: "Windows high contrast: button drawn by its fill alone (Theta rule)",
    what: (n, max, lines, sample) => `${n} icon-only control${n === 1 ? "" : "s"} (\`${sample}\` with an aria-label) whose only shape is a bg- fill, ${max} allowed for this file; on lines ${lines}.`,
    why: "Windows high contrast removes background fills, so the button becomes a bare icon nobody can tell is a button.",
    fix: "Add BUTTON_EDGE from next-app/components/ui/forcedColors.ts to its className (or a `border`, which the mode always draws), or use ui/Button.",
  },
  chosenByFillOnly: {
    rule: "Windows high contrast: chosen state shown by fill alone (Theta rule)",
    what: (n, max, lines, sample) => `${n} element${n === 1 ? "" : "s"} (\`${sample}\`) with a chosen/selected/current state and a bg- fill but nothing for forced colours, ${max} allowed for this file; on lines ${lines}.`,
    why: "Windows high contrast removes fills, so the chosen option looks exactly like the others.",
    fix: "Add CHOSEN_FILL from next-app/components/ui/forcedColors.ts to the chosen state's classes (UNCHOSEN_TAB on a tab row's other tabs), or show the state with a border, underline or tick as well.",
  },
};

/**
 * Hits counted per file against a ratchet file: a file over its count is a finding.
 * @param {Record<string, Record<string, {line: number, detail: string}[]>>} hits  rule → file → hits
 * @param {(rule: string) => {rule: string, what: Function, why: string, fix: string, hard?: boolean}} textFor
 */
function ratchetFindings(hits, ratchetFile, textFor, write, mode) {
  const counts = countsOf(hits);
  const path = join(ROOT, ratchetFile);
  if (write) {
    const header = {
      _about: `Per-file counts that may only fall (scripts/a11y/check.mjs ${mode}). Lower them when you clean a file up; raise one only on purpose, saying why in the commit. Rewrite with: node scripts/a11y/check.mjs ${mode} --write-ratchets`,
    };
    const kept = Object.fromEntries(Object.entries(counts).filter(([rule]) => !textFor(rule).hard));
    writeFileSync(path, JSON.stringify({ ...header, ...kept }, null, 2) + "\n");
    console.log(`Wrote ${ratchetFile}: ${Object.entries(kept).map(([r, f]) => `${r} ${Object.values(f).reduce((a, b) => a + b, 0)} in ${Object.keys(f).length} files`).join(", ")}.`);
  }
  const baseline = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const findings = [];
  const notes = [];
  const passed = [];
  const results = {};
  for (const [rule, files] of Object.entries(hits)) {
    const t = textFor(rule);
    const allowed = t.hard ? {} : (baseline[rule] ?? {});
    let total = 0;
    let broke = false;
    for (const [file, list] of Object.entries(files)) {
      total += list.length;
      const max = allowed[file] ?? 0;
      if (list.length <= max) continue;
      broke = true;
      if (t.hard) {
        for (const h of list) findings.push({ rule: t.rule, file, line: h.line, what: `${h.detail}.`, why: t.why, fix: t.fix });
      } else {
        const lines = list.map((h) => h.line).join(", ");
        findings.push({ rule: t.rule, file, line: list[list.length - 1].line, what: t.what(list.length, max, lines, list[list.length - 1].detail), why: t.why, fix: t.fix });
      }
    }
    results[rule] = broke ? "fail" : "pass";
    const lower = Object.entries(allowed).filter(([f, max]) => (files[f]?.length ?? 0) < max).map(([f]) => f);
    if (lower.length) notes.push(`${rule}: ${lower.length} file(s) now have fewer than ${ratchetFile} allows (${lower.slice(0, 5).join(", ")}${lower.length > 5 ? " …" : ""}). Lower them with \`node scripts/a11y/check.mjs ${mode} --write-ratchets\` so they cannot creep back.`);
    const allowedTotal = Object.values(allowed).reduce((a, b) => a + b, 0);
    passed.push(t.hard ? `${t.rule}: ${total ? "broken" : "holds"}` : `${t.rule}: ${total} found, ${allowedTotal} allowed by ${ratchetFile}`);
  }
  return { findings, notes, passed, results };
}

/** The AA scanners' wording: the rule's own title, why and fix. */
const AA_TEXT = Object.fromEntries(
  AA_RULES.map((r) => [
    r.id,
    {
      rule: `${r.title} (WCAG ${r.crit})`,
      hard: r.hard,
      what: (n, max, lines, sample) => `${n} found (such as \`${sample}\`), ${max} allowed for this file; on lines ${lines}.`,
      why: r.why,
      fix: r.fix,
    },
  ]),
);

const args = process.argv.slice(2);
const mode = args[0];
const write = args.includes("--write-ratchets");
const resultsPath = args.includes("--results") ? args[args.indexOf("--results") + 1] : null;

if (mode === "aa") {
  const tokens = tokenFindings("aa");
  const scans = ratchetFindings(scanAA(ROOT), AA_RATCHET_FILE, (rule) => AA_TEXT[rule], write, "aa");
  if (resultsPath) {
    const contrast = (kind) => (tokens.findings.some((f) => f.rule === KIND[kind].aaRule || (kind === "text" && f.rule.startsWith("Colour token"))) ? "fail" : "pass");
    writeFileSync(resultsPath, JSON.stringify({ contrastText: contrast("text"), contrastEdge: contrast("edge"), ...scans.results }, null, 2));
  }
  process.exit(
    report("Accessibility AA", [...tokens.findings, ...scans.findings], {
      blocking: true,
      notes: scans.notes,
      passed: [
        `Contrast of the colour tokens in all four themes (Lys, Mørk, Høj kontrast lys and mørk), web (next-app/app/globals.css) and Native (mobile/src/ui/theme.ts): ${tokens.measured} ink-on-ground pairs, text at 4.5:1, edges and state marks at 3:1. The pairs are listed in scripts/a11y/tokens.mjs.`,
        ...scans.passed,
      ],
    }),
  );
} else if (mode === "house") {
  const tokens = tokenFindings("house");
  const ratchets = ratchetFindings(scanAll(ROOT), RATCHET_FILE, (rule) => RULE_TEXT[rule], write, "house");
  process.exit(
    report("Theta accessibility rules", [...tokens.findings, ...ratchets.findings], {
      blocking: false,
      notes: ratchets.notes,
      passed: [
        `Text at 7:1 in every theme, web and Native, and edges you can see (3:1) in Høj kontrast: ${tokens.measured} pairs (scripts/a11y/tokens.mjs).`,
        ...ratchets.passed,
      ],
    }),
  );
} else {
  console.error("Usage: node scripts/a11y/check.mjs aa | house [--write-ratchets] [--results file.json]");
  process.exit(2);
}
