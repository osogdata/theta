/**
 * Turning what a person typed into a `tsquery`, safely.
 *
 * `to_tsquery()` takes an OPERATOR EXPRESSION, not free text: a stray `&`,
 * `!`, `(` or `:` is a syntax error, and a syntax error inside a search box is
 * a 500 on every third keystroke. `plainto_tsquery` and `websearch_to_tsquery`
 * escape that problem but neither supports PREFIX matching, and prefix
 * matching is the whole behaviour of a search-as-you-type box: the old API's
 * `ILIKE '%nabo%'` matched "nabofællesskab" after four characters, and losing
 * that would read as "search got worse".
 *
 * So: split on anything that is not a letter or a digit, keep the pieces, and
 * join them with `&` as prefix terms. The pieces cannot contain a tsquery
 * metacharacter by construction — that is what makes passing the result as a
 * bound parameter safe.
 *
 * Stop words ("og", "en", "det") stem to nothing under the Danish config, so
 * a term that is one would match no rows — and a search box sees "da" on its
 * way to "Danmark". The repository therefore also reads the result as typed
 * (`prefixQuery` in data/discovery.ts).
 */
export function toPrefixTsQuery(term: string): string | null {
  const tokens = term
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);

  if (tokens.length === 0) return null;
  return tokens.map((token) => `${token}:*`).join(" & ");
}

/**
 * Escape the wildcards in a user-supplied `ILIKE` pattern.
 *
 * Without this, a search for "50%" is a search for "50<anything>", and "_"
 * matches any single character — both of which turn a specific query into a
 * table scan that returns everything.
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * The words `ts_headline` puts around a match in a search snippet (OSO-499).
 * Control characters, so no post text can contain them — `snippetSource`
 * strips both first — and so the marks are positions to turn into ranges,
 * never markup to pass on. Here, beside the query builder, because both the
 * repository (the SQL options) and the serializer (the parse) need them.
 */
export const HEADLINE_START = "\u0002";
export const HEADLINE_STOP = "\u0003";

// A folded word can be shorter than its source. Use match.index and the
// original word for every UTF-16 range; never slice by a normalized offset.
export function foldedSnippet(text: string, term: string) {
  const fold = (s: string) => s.normalize("NFC").toLowerCase().normalize("NFD")
    .replaceAll("a\u030a", "å").replace(/[\u0300-\u036f]/gu, "");
  const tokens = fold(term).match(/[\p{L}\p{N}]+/gu) ?? [];
  const highlights: { start: number; end: number }[] = [];
  let start = 0, end = 0;
  for (const word of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    if (end && word.index >= end) break;
    if (!tokens.some((t) => fold(word[0]).startsWith(t))) continue;
    if (!end) {
      start = text.indexOf(" ", Math.max(0, word.index - 80)) + 1;
      if (word.index <= 80 || start > word.index) start = 0;
      end = text.indexOf(" ", word.index + 160);
      if (end < 0) end = text.length;
    }
    const offset = word.index - start + (start ? 2 : 0);
    highlights.push({ start: offset, end: offset + word[0].length });
  }
  if (!highlights.length) return null;
  return { text: (start ? "… " : "") + text.slice(start, end) + (end < text.length ? " …" : ""), highlights };
}
