import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

/**
 * THE CHANGELOG FILES ARE HAND-WRITTEN DATA, AND DATA CAN ROT
 *
 * Every user-facing change writes its own file in `app/om/changelog` (see
 * CONVENTIONS.md), one at a time, by whoever shipped it. Nothing about that file is
 * checked by the compiler: a mistyped category key is not a type error, and a
 * line that forgets its bold lead renders as a grey paragraph among headings
 * without failing anything. So the shape is asserted here.
 *
 * This file replaced `summaries.test.ts`. Days used to carry a hand-written
 * summary in `app/om/summaries/{date}.json`, and `/om` led a busy day with it
 * and hid the rest behind "Alle N ændringer". The summaries are gone: every
 * line now leads with its own bold header, so the list reads like the summary
 * did and nothing is one click away any more.
 */

const CHANGELOG = path.join(process.cwd(), "app/om/changelog");

const CATEGORIES = ["tilfoejet", "aendret", "fikset"] as const;
type Entry = { date: string } & Partial<Record<(typeof CATEGORIES)[number], string[]>>;

const entries = fs
  .readdirSync(CHANGELOG)
  .filter((f) => f.endsWith(".json"))
  .map((file) => ({
    file,
    data: JSON.parse(fs.readFileSync(path.join(CHANGELOG, file), "utf-8")) as Entry,
  }));

function linesOf(data: Entry): string[] {
  return CATEGORIES.flatMap((c) => data[c] ?? []);
}

/**
 * THE CATEGORIES ARE THE COUNTS, so an entry that names none of them is an
 * entry that quietly vanishes from the tally on `/om` and from the feed's card.
 */
describe("changelog entries carry a category", () => {
  it("uses only the three known categories, and at least one", () => {
    for (const { file, data } of entries) {
      const keys = Object.keys(data).filter((k) => k !== "date");
      expect(keys.length, `${file} has no category — nothing would count it`).toBeGreaterThan(0);
      for (const k of keys) {
        expect(
          CATEGORIES as readonly string[],
          `${file} uses an unknown key "${k}"`,
        ).toContain(k);
      }
    }
  });

  it("never files an empty category", () => {
    for (const { file, data } of entries) {
      for (const c of CATEGORIES) {
        if (data[c] !== undefined) {
          expect(data[c]!.length, `${file} has an empty "${c}"`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("names the date it is filed under", () => {
    for (const { file, data } of entries) {
      expect(file.startsWith(data.date), `${file} is filed under ${data.date}`).toBe(true);
    }
  });
});

/**
 * EVERY LINE LEADS WITH A BOLD HEADER — `**Kort overskrift** — resten.`
 *
 * That shape is what makes the day scannable now that there is no summary above
 * it: the reader takes the headers at a glance and stops at the one that
 * matters. A line without a lead is not a rendering bug, which is exactly why
 * it needs a test — it renders perfectly, as the paragraph the format exists to
 * avoid.
 */
describe("changelog lines lead with a bold header", () => {
  it("opens every line with **…** followed by an em-dash", () => {
    const offenders: string[] = [];
    for (const { file, data } of entries) {
      for (const line of linesOf(data)) {
        if (!/^\*\*[^*]+\*\* — \S/.test(line)) {
          offenders.push(`${file}: ${line.slice(0, 60)}…`);
        }
      }
    }
    expect(offenders, "lines with no bold lead").toEqual([]);
  });

  /**
   * The renderer splits on `**` and bolds every other piece, so a stray marker
   * later in the line would bold the rest of the sentence — and a line that
   * wants to SHOW `**` (the one about markdown did) has to say it another way.
   */
  it("uses the emphasis markers exactly once per line", () => {
    for (const { file, data } of entries) {
      for (const line of linesOf(data)) {
        expect(
          line.split("**").length,
          `${file}: extra ** in "${line.slice(0, 40)}…"`,
        ).toBe(3);
      }
    }
  });

  it("keeps the header short enough to scan", () => {
    for (const { file, data } of entries) {
      for (const line of linesOf(data)) {
        const header = line.slice(2, line.indexOf("**", 2));
        expect(
          header.length,
          `${file}: header is ${header.length} chars — "${header}"`,
        ).toBeLessThanOrEqual(70);
      }
    }
  });
});
