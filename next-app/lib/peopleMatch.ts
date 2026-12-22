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
 * THE SERVER FOLDS WITH `people_fold()` (backend/drizzle/0233), and the two
 * must give the same answer for every name, or a contact shown at once by
 * this file is dropped (or doubled) when the server's answer comes in.
 * `backend/test/people-fold-cases.json` is the shared list: the backend suite
 * runs it through `people_fold()` and `lib/__tests__/peopleMatch.test.ts`
 * through `foldName`. Change one fold, change both, and add the case.
 *
 * Pure, no imports: the app's checks run it under plain node.
 */

/** Dropped, joining the letters on either side: "O'Brien" is "obrien". */
const DROPPED = /['’`]/g;
/** Word breaks; also every LIKE wildcard and escape, so a folded word is safe in a pattern. */
const SEPARATORS = /[-‐–—.,()/_&+%"\\\s]+/g;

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
 * The server's tiers (`peopleNameRank`), so a list sorts the same either side.
 */
export function matchTier(foldedName: string, words: readonly string[], foldedTerm: string): 0 | 1 | 2 | null {
  if (words.length === 0 || !words.every((w) => foldedName.includes(w))) return null;
  if (foldedName.startsWith(foldedTerm)) return 0;
  return foldedName.startsWith(words[0]) ? 1 : 2;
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
 * `local` is what this file matched among your contacts, shown before the
 * server has answered; `remote` is the server's answer when it has (undefined
 * before). A person in both is drawn where `local` put them, as the server
 * wrote them (it knows more about them: shared groups, the badge).
 *
 * `restricted`: a list with rules of its own (a group's invitation, an
 * event's, @-tagging inside a group) drops a contact the server left out.
 * The server ranks contacts first in every such list, so a contact missing
 * from a COMPLETE answer, or from one that went on past the contacts, was
 * left out by the rule. Only a cut-off answer made of contacts alone cannot
 * tell, and keeps them.
 */
export function contactsFirst<T extends { id: number }>(
  local: readonly T[],
  remote: readonly T[] | undefined,
  {
    restricted,
    hasMore = false,
    isContact,
  }: { restricted: boolean; hasMore?: boolean; isContact: (person: T) => boolean },
): T[] {
  if (!remote) return [...local];
  const answered = new Map(remote.map((p) => [p.id, p]));
  const certain = !hasMore || remote.some((p) => !isContact(p));
  const shown = local.flatMap((p) => {
    const theirs = answered.get(p.id);
    if (theirs) return [theirs];
    return restricted && certain ? [] : [p];
  });
  const first = new Set(shown.map((p) => p.id));
  return [...shown, ...remote.filter((p) => !first.has(p.id))];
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
