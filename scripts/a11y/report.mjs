// How a check says what broke: one block per finding in the log, a GitHub
// annotation on the line (`::error file=…,line=…::…`) and a Markdown table in
// the job summary ($GITHUB_STEP_SUMMARY). Every finding names its rule, where,
// why it matters and the fix.
import { appendFileSync } from "node:fs";

/**
 * @typedef {{ rule: string, file: string, line: number, what: string, why: string, fix: string }} Finding
 */

const inActions = process.env.GITHUB_ACTIONS === "true";

/** `%`, CR and LF must be escaped in an annotation's message; `,` and `:` too in its properties. */
const escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
const escCell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");

/**
 * Print the findings and write the job summary. Returns the exit code: 1 when anything was found.
 * @param {string} title  The check's name, as the job shows it.
 * @param {Finding[]} findings
 * @param {{ passed: string[], notes?: string[], blocking: boolean, rerun?: string }} info
 */
export function report(title, findings, { passed, notes = [], blocking, rerun }) {
  for (const f of findings) {
    const text = `${f.what} Why: ${f.why} Fix: ${f.fix}`;
    if (inActions) {
      console.log(`::error file=${escProp(f.file)},line=${f.line},title=${escProp(f.rule)}::${escData(text)}`);
    }
    console.log(`\n✗ ${f.rule} — ${f.file}:${f.line}\n  ${f.what}\n  Why: ${f.why}\n  Fix: ${f.fix}`);
  }
  for (const n of notes) console.log(`note: ${n}`);

  const lines = [];
  if (findings.length) {
    lines.push(`## ❌ ${title}: ${findings.length} rule${findings.length === 1 ? "" : "s"} broken`);
    lines.push("");
    lines.push(
      blocking
        ? "This check **blocks merging**: these break WCAG 2.1 AA."
        : "This check **does not block merging**, but these break Theta's own accessibility rules (stricter than WCAG AA). Fix them, or say in the PR why not.",
    );
    lines.push("");
    lines.push("| Rule | Where | What | Why it matters | Fix |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const f of findings) {
      lines.push(`| ${escCell(f.rule)} | \`${escCell(f.file)}:${f.line}\` | ${escCell(f.what)} | ${escCell(f.why)} | ${escCell(f.fix)} |`);
    }
  } else {
    lines.push(`## ✅ ${title}: all rules hold`);
  }
  lines.push("");
  lines.push("<details><summary>What was checked</summary>");
  lines.push("");
  for (const p of passed) lines.push(`- ${p}`);
  for (const n of notes) lines.push(`- Note: ${n}`);
  lines.push("");
  lines.push("</details>");
  lines.push("");
  lines.push(`Run it yourself: \`${rerun ?? `node scripts/a11y/check.mjs ${blocking ? "aa" : "house"}`}\` (see CONVENTIONS.md, “Accessibility rules CI enforces”).`);
  lines.push("");

  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  console.log(findings.length ? `\n${title}: ${findings.length} rule(s) broken.` : `\n${title}: all rules hold.`);
  return findings.length ? 1 : 0;
}
