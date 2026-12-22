import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { peopleQueryWords } from "../src/db/people-match.ts";
import { admin, closeFactories } from "./factories.ts";

/**
 * ONE FOLD, TWO PLACES (OSO-2363). The server matches names with
 * `people_fold()` (drizzle/0233); the web and the app match your contacts on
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

  it("splits a term into words as queryWords does, dropping words of separators only", () => {
    expect(peopleQueryWords("  chem   niels ")).toEqual(["chem", "niels"]);
    expect(peopleQueryWords("anne-m - %% Hansen")).toEqual(["anne-m", "Hansen"]);
    expect(peopleQueryWords("a b c d e f g h")).toHaveLength(6);
  });
});
