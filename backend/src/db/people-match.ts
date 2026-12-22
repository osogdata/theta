import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

/**
 * THE PEOPLE SEARCHES' NAME MATCH — OSO-2363 (Kontakter R15), drizzle/0234.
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
 * FROM AN INDEX: `users.name_fold` is `people_fold(name)`, stored (0234 says
 * why not an expression index) with a trigram GIN on it (0235), and each word
 * is one `name_fold LIKE '%' || people_fold(w) || '%'`. A folded word starts
 * with a space, which is what pins it to a word's start, and it can hold no
 * LIKE wildcard: `%`, `_` and `\` all fold to a space. Pass `users.nameFold`
 * (or `u.name_fold`) as `nameFold`.
 */

/** next-app/lib/peopleMatch.ts `MAX_QUERY_WORDS`: further words are ignored, there as here. */
export const MAX_QUERY_WORDS = 6;

/** A word of only separators folds to nothing (`foldName`'s `DROPPED` and `SEPARATORS`). */
const NOTHING_TO_FOLD = /^[-‐–—.,()/_&+%"\\'’`]*$/;

/** The typed words, as `queryWords` there splits them, still unfolded. */
export function peopleQueryWords(term: string): string[] {
  return term
    .split(/\s+/)
    .filter((w) => w !== "" && !NOTHING_TO_FOLD.test(w))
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
  return peopleQueryWords(term).some((w) => [...w].length >= min);
}
