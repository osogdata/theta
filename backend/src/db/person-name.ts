import { sql, type SQL } from "drizzle-orm";
import { escapeLike } from "../modules/discovery/tsquery.ts";

/** From this many letters a term may be anywhere in a person's name. */
const ANYWHERE_FROM = 3;

/**
 * A TWO-LETTER PEOPLE SEARCH IS THE START OF A NAME: "bo" finds Bo and Anne
 * Bohr, not Ebbe Thorborg. From three letters the term may be anywhere
 * in the name.
 */
export function personNameMatches(name: SQL, term: string): SQL {
  const escaped = escapeLike(term);
  return term.length >= ANYWHERE_FROM
    ? sql`${name} ILIKE ${`%${escaped}%`}`
    : sql`(${name} ILIKE ${`${escaped}%`} OR ${name} ILIKE ${`% ${escaped}%`})`;
}
