import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { foldName, peopleQueryWords, peopleTermLongEnough } from "../src/db/people-match.ts";
import { admin, closeFactories } from "./factories.ts";

/**
 * ONE FOLD, TWO PLACES (OSO-2363). The server matches names with
 * `people_fold()` (drizzle/0234); the web and the app match your contacts on
 * the device with `foldName` (next-app/lib/peopleMatch.ts) before the server
 * has answered, and drop or keep each by the answer. If the two disagree on a
 * name, a contact flickers out of the list or shows twice.
 *
 * So both run the same cases: this file through Postgres, and
 * next-app/lib/__tests__/peopleMatch.test.ts through `foldName`. A new rule
 * on either side needs a case here first.
 */
const cases = JSON.parse(readFileSync(new URL("./people-fold-cases.json", import.meta.url), "utf8")) as [string, string][];

afterAll(closeFactories);

describe("people_fold()", () => {
  it("folds every shared case as foldName does", async () => {
    const rows = await admin<{ folded: string }[]>`
      SELECT people_fold(c.input) AS folded
        FROM unnest(${cases.map(([input]) => input)}::text[]) WITH ORDINALITY AS c(input, n)
       ORDER BY c.n`;
    expect(rows.map((r, i) => [cases[i]![0], r.folded])).toEqual(cases);
  });

  it("folds every shared case in TypeScript as Postgres does", () => {
    expect(cases.map(([input]) => [input, foldName(input)])).toEqual(cases);
  });

  it("splits a term into words as queryWords does, dropping words that fold to nothing", () => {
    expect(peopleQueryWords("  chem   niels ")).toEqual(["chem", "niels"]);
    expect(peopleQueryWords("anne-m - %% Hansen")).toEqual(["anne-m", "Hansen"]);
    // A lone accent folds to nothing: `LIKE '%%'` would match everybody.
    expect(peopleQueryWords("\u0301 lisa")).toEqual(["lisa"]);
    expect(peopleQueryWords("a b c d e f g h")).toHaveLength(6);
  });

  it("counts a word's letters as folded for the two-letter rule", () => {
    for (const term of ["a.", "j.", "o'", "a b", "\u0301\u0301", "-x-"]) expect([term, peopleTermLongEnough(term, 2)]).toEqual([term, false]);
    for (const term of ["jo", "å", "a bo", "anne-m"]) expect([term, peopleTermLongEnough(term, 2)]).toEqual([term, true]);
  });
});
