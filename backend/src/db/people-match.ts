import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

/**
 * THE PEOPLE SEARCHES' NAME MATCH — OSO-2363 (Kontakter R15), drizzle/0236.
 *
 * Each typed word matches the START of any word of the name, in any order,
 * with ø/o/oe, æ/ae and å/aa as one letter: "chem niels" is Niels Ørbæk
 * Chemnitz, "isa" is not Lisa. Used by every people search: `GET /users`
 * (the pickers, @-tagging in a group), a group's member list and the people
 * in `GET /search`, so a name is found the same way everywhere.
 *
 * THE WEB AND THE APP MATCH YOUR CONTACTS ON THE DEVICE THE SAME WAY
 * (next-app/lib/peopleMatch.ts), before this answers, and drop or keep them
 * by what this answers. The words are split here exactly as there (on white
 * space, at most `MAX_QUERY_WORDS`), each folded by `people_fold()` in SQL,
 * and test/people-fold-cases.json holds the fold to `foldName` there.
 *
 * FROM AN INDEX: `users.name_fold` is `people_fold(name)`, stored (0236 says
 * why not an expression index) with a trigram GIN on it (0237), and each word
 * is one `name_fold LIKE '%' || people_fold(w) || '%'`. A folded word starts
 * with a space, which is what pins it to a word's start, and it can hold no
 * LIKE wildcard: `%`, `_` and `\` all fold to a space. Pass `users.nameFold`
 * (or `u.name_fold`) as `nameFold`.
 */

/** next-app/lib/peopleMatch.ts `MAX_QUERY_WORDS`: further words are ignored, there as here. */
export const MAX_QUERY_WORDS = 6;

/**
 * `foldName` from next-app/lib/peopleMatch.ts, line for line: `people_fold()`
 * (drizzle/0236) in TypeScript, for what the server decides before it asks
 * Postgres (which typed words count, how long each is). The names themselves
 * are folded only in SQL. test/people-fold.test.ts holds all three to
 * test/people-fold-cases.json.
 */
const DROPPED = /['’`]/g;
const SEPARATORS = /[-\u2010\u2013\u2014.,()/_&+%"\\ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;

export function foldName(text: string): string {
  const folded = text
    .normalize("NFC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/a\u030a/g, "\u00e5")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00f8/g, "o")
    .replace(/oe/g, "o")
    .replace(/\u00e6/g, "ae")
    .replace(/\u00e5/g, "aa")
    .replace(/\u03c2/g, "\u03c3")
    .replace(DROPPED, "")
    .replace(SEPARATORS, " ")
    .trim();
  return folded ? ` ${folded}` : "";
}

/**
 * The typed words, as `queryWords` there splits them: on white space, at
 * most `MAX_QUERY_WORDS`, and none that folds to nothing ("-", a lone
 * accent), which would be `LIKE '%%'` and match everybody. Still unfolded:
 * Postgres folds them, as it folds the names.
 */
export function peopleQueryWords(term: string): string[] {
  return term
    .split(/\s+/)
    .filter((w) => foldName(w) !== "")
    .slice(0, MAX_QUERY_WORDS);
}

/**
 * Every typed word starts some word of `name`. `false` for a term with no
 * words in it: nothing typed that could match a name matches nobody.
 */
export function peopleNameMatch(nameFold: PgColumn | SQL, term: string): SQL {
  const words = peopleQueryWords(term);
  if (words.length === 0) return sql`false`;
  return sql.join(
    words.map((w) => sql`${nameFold} LIKE '%' || (SELECT people_fold(${w})) || '%'`),
    sql` AND `,
  );
}

/**
 * The tier of a match, `matchTier` there: 0 the name starts with what was
 * typed, word by word ("lisa jen" for Lisa Jensen), 1 its first word starts
 * with the first typed word, 2 any other match. Only for rows that match.
 */
export function peopleNameTier(nameFold: PgColumn | SQL, term: string): SQL<number> {
  const [first = ""] = peopleQueryWords(term);
  return sql<number>`(CASE
      WHEN ${nameFold} LIKE (SELECT people_fold(${term})) || '%' THEN 0
      WHEN ${nameFold} LIKE (SELECT people_fold(${first})) || '%' THEN 1
      ELSE 2
    END)`;
}

/**
 * Has the term a word of two letters or more? A stranger is found from two
 * letters (`PEOPLE_SEARCH_MIN_LENGTH`, Niels 2026-11-11), and "a b" is two
 * one-letter words, not two letters of a name.
 */
export function peopleTermLongEnough(term: string, min: number): boolean {
  // Letters as folded, word by word: "j." and "o'" are one letter, "aa" for å is still one word of two.
  return peopleQueryWords(term).some((w) => foldName(w).trim().split(" ").some((part) => [...part].length >= min));
}
