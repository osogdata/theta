/**
 * ONE PEOPLE MATCHER (OSO-2363, Kontakter spec R15), for the web, the app
 * (mobile/ imports this file) and, in SQL, the server.
 *
 * WHAT MATCHES. Each typed word matches the START of any word of the name, in
 * any order: "chem niels" finds Niels Ørbæk Chemnitz, "isa" does not find
 * Lisa. ø, o and oe are one letter, æ and ae, å and aa; accents go (é is e).
 * No typo tolerance (Niels, 2026-12-21).
 *
 * HOW. Both sides are FOLDED to the same plain form, with a space in front:
 * "Niels Ørbæk-Chemnitz" is " niels orbaek chemnitz". A typed word, folded
 * the same way, then matches when the folded name CONTAINS it: the leading
 * space is what pins it to a word's start. A typed word that holds a
 * separator ("anne-m") folds to " anne m" and matches those words in that
 * order.
 *
 * THE SERVER FOLDS WITH `people_fold()` (backend/drizzle/0236; its typed
 * words with a TypeScript copy of `foldName`, backend/src/db/people-match.ts),
 * and the two must give the same answer for every name, or a contact shown at once by
 * this file is dropped (or doubled) when the server's answer comes in.
 * `backend/test/people-fold-cases.json` is the shared list: the backend suite
 * runs it through `people_fold()` and `lib/__tests__/peopleMatch.test.ts`
 * through `foldName`. Change one fold, change both, and add the case.
 *
 * Pure, no imports: the app's checks run it under plain node.
 */

/** Dropped, joining the letters on either side: "O'Brien" is "obrien". */
const DROPPED = /['’`]/g;
/**
 * Word breaks; also every LIKE wildcard and escape, so a folded word is safe
 * in a pattern. The white space is LISTED, not `\s`: Postgres' `[:space:]`
 * leaves out the no-break spaces JavaScript's `\s` takes, and the two sides
 * must break words at the same places. `people_fold()` lists the same set.
 */
const SEPARATORS = /[-\u2010\u2013\u2014.,()/_&+%"\\ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;

/** `text` in the matcher's form: lower case, folded, one space before each word. Empty text is "". */
export function foldName(text: string): string {
  const folded = text
    .normalize("NFC")
    .toLowerCase()
    .normalize("NFD")
    // `search_fold()` (drizzle/0226): a decomposed å is put back together, other accents go.
    .replace(/a\u030a/g, "\u00e5") // i18n-ignore: a letter folded, never shown
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ø/g, "o")
    .replace(/oe/g, "o")
    .replace(/æ/g, "ae")
    .replace(/å/g, "aa")
    // JavaScript lowers a word-final Σ to ς, Postgres always to σ: one letter.
    .replace(/\u03c2/g, "\u03c3") // i18n-ignore: a letter folded, never shown
    .replace(DROPPED, "")
    .replace(SEPARATORS, " ")
    .trim();
  return folded ? ` ${folded}` : "";
}

/**
 * At most this many typed words are matched; the rest are ignored. The
 * server's limit too (`peopleNameMatch`), so the two never disagree on a
 * long query.
 */
export const MAX_QUERY_WORDS = 6;

/** The typed words, each folded (" anne m"), empty ones left out. */
export function queryWords(term: string): string[] {
  return term
    .split(/\s+/)
    .map(foldName)
    .filter((w) => w !== "")
    .slice(0, MAX_QUERY_WORDS);
}

/**
 * How well `name` (folded) matches the typed words, or null for no match:
 *   0  the name starts with what was typed, word by word ("lisa jen", Lisa Jensen)
 *   1  its first word starts with the first typed word
 *   2  every typed word starts some word of it
 * The server's tiers (`peopleNameTier`, backend/src/db/people-match.ts), so a list sorts the same either side.
 */
export function matchTier(foldedName: string, words: readonly string[], foldedTerm: string): 0 | 1 | 2 | null {
  if (words.length === 0 || !words.every((w) => foldedName.includes(w))) return null;
  if (foldedName.startsWith(foldedTerm)) return 0;
  return foldedName.startsWith(words[0]) ? 1 : 2;
}

/**
 * DOES THE SERVER SEARCH PEOPLE FOR THIS TERM? `GET /search` and a stranger
 * search in `GET /users` need a word of two letters as folded
 * (`peopleTermLongEnough`, backend/src/db/people-match.ts): "j", "a b" and
 * "j." get no people at all, and an empty answer to them says nothing about
 * your contacts.
 */
export const PEOPLE_SEARCH_MIN_LETTERS = 2;
/** At most this many people for one term in `GET /search` (`PEOPLE_SEARCH_MAX` on the server). */
export const PEOPLE_SEARCH_MAX = 20;

export function peopleSearched(term: string): boolean {
  return queryWords(term).some((w) => w.trim().split(" ").some((part) => [...part].length >= PEOPLE_SEARCH_MIN_LETTERS));
}

type Named = { id: number; name?: string | null };

/** Each list's folded names, worked out once: a list of a few thousand is matched at every keystroke. */
const foldedLists = new WeakMap<readonly Named[], string[]>();

function foldedNames(people: readonly Named[]): string[] {
  let folded = foldedLists.get(people);
  if (!folded) {
    folded = people.map((p) => foldName(p.name ?? ""));
    foldedLists.set(people, folded);
  }
  return folded;
}

/**
 * Of `people`, those matching `term`, best tier first and, within a tier, in
 * the order given: your contacts A-Å as `GET /me/contacts` sorts them, a
 * server's answer as it ranked it. An empty term matches nobody. Pass the
 * same array again (a query's data) and its names are not folded twice.
 */
export function matchPeople<T extends Named>(people: readonly T[], term: string): T[] {
  const words = queryWords(term);
  if (words.length === 0) return [];
  const foldedTerm = foldName(term);
  const folded = foldedNames(people);
  const tiers: T[][] = [[], [], []];
  people.forEach((person, i) => {
    const tier = matchTier(folded[i], words, foldedTerm);
    if (tier !== null) tiers[tier].push(person);
  });
  return tiers.flat();
}

/**
 * YOUR CONTACTS FIRST, THEN THE SERVER'S ANSWER BELOW, ONCE EACH (R15).
 *
 * `local` is what this file matched among your contacts; `remote` the
 * server's answer as far as the list has one (undefined before any). A person
 * in both is drawn where `local` put them, as the server wrote them (it knows
 * more about them: shared groups, the badge); the rest of `remote` follows.
 *
 * `current`: `remote` answers the term in the field (not an earlier term's
 * answer, narrowed). Only then may it drop a contact, and only when it is
 * CERTAIN: complete, or going on past the contacts. The server ranks the
 * contacts it would offer first in every people list, so a contact missing
 * from such an answer is not one it would offer (deactivated, suspended,
 * not in the group, already invited). A cut-off answer of contacts alone
 * cannot tell.
 *
 * `confirmed`: for a list with rules of its own (a group's invitation, an
 * event's, a group's members, @-tagging), the people an answer for THIS list
 * has already offered. A contact outside it is never shown, not even before
 * the server answers, nor when it fails: picking one would invite or tag
 * somebody the rule refuses. Leave it out for a list that offers every
 * contact you may write to (Ny besked, Søg).
 */
export function contactsFirst<T extends { id: number }>(
  local: readonly T[],
  remote: readonly T[] | undefined,
  {
    current = false,
    hasMore = false,
    confirmed,
    isContact,
  }: { current?: boolean; hasMore?: boolean; confirmed?: ReadonlySet<number>; isContact: (person: T) => boolean },
): T[] {
  const answered = new Map((remote ?? []).map((p) => [p.id, p]));
  const certain = !!remote && current && (!hasMore || remote.some((p) => !isContact(p)));
  const shown = local.flatMap((p) => {
    const theirs = answered.get(p.id);
    if (theirs) return [theirs];
    if (certain || (confirmed && !confirmed.has(p.id))) return [];
    return [p];
  });
  const first = new Set(shown.map((p) => p.id));
  return [...shown, ...(remote ?? []).filter((p) => !first.has(p.id))];
}

/**
 * @-TAGGING ACROSS SPACES (R15). The query at the caret, from an `@` at the
 * start of the text or after a space or "(", or null when there is none.
 *
 * A query of one word is found from the text alone, as it always was. One
 * with spaces in it ("@chem ni") only CONTINUES a query that is already open
 * at that same `@`: `open` is where the caller's open query starts, or null.
 * So a list closed by Esc, by the caret moving away or by a space typed when
 * nobody matched (`mentionClosesOnSpace`) stays closed, and the text after it
 * is plain text. At most `MENTION_MAX_WORDS` words, never across a line.
 */
export const MENTION_MAX_WORDS = 3;

export function mentionQueryAt(text: string, caret: number, open: number | null): { start: number; query: string } | null {
  let spaces = 0;
  for (let i = caret - 1; i >= 0 && caret - i <= 120; i--) {
    const ch = text[i];
    if (ch === "\n") return null;
    if (ch === "@" && (i === 0 || /[\s(]/.test(text[i - 1]))) {
      const query = text.slice(i + 1, caret);
      if (spaces === 0) return { start: i, query };
      return open === i && query.trim().split(/\s+/).length <= MENTION_MAX_WORDS && !/^\s/.test(query)
        ? { start: i, query }
        : null;
    }
    if (/\s/.test(ch)) {
      if (open === null || ++spaces > MENTION_MAX_WORDS) return null;
    }
  }
  return null;
}

/**
 * Does the space just typed close the query? When nobody matched what was
 * typed before it, or it would start a fourth word. `query` is the query with
 * the space; `matched`, whether the list showed anybody for the one before.
 */
export function mentionClosesOnSpace(query: string, matched: boolean): boolean {
  if (!/\s$/.test(query)) return false;
  return !matched || query.trim().split(/\s+/).length >= MENTION_MAX_WORDS;
}
