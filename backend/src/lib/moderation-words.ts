/**
 * The text and a word as the word list compares them (OSO-2215): NFKC folds
 * compatibility forms onto the plain letter (fullwidth `ｆ` is `f`, `ﬁ` is
 * `fi`, a decomposed `å` is `å`), invisible characters are dropped (Unicode
 * `Cf` and `Default_Ignorable_Code_Point`: zero-width space and joiner, soft
 * hyphen, word joiner, BOM, combining grapheme joiner, variation selectors,
 * Hangul filler), so a word split by one still reads as the word, and case is
 * ignored. For the comparison only; the post is stored as written.
 *
 * KNOWN EDGES, left as they are: `toLowerCase` is locale-free, so Turkish `İ`
 * becomes `i` plus a combining dot (`İstanbul` does not match a listed
 * `istanbul`), and Greek `σ` and final `ς` stay two letters (a listed word
 * matches only the sigma it was written with). Tag characters are dropped
 * with the other invisible ones, so the subdivision flag emoji (England,
 * Scotland, Wales) all fold to the same black flag.
 */
function foldForWordMatch(s: string): string {
  // NFKC twice: the first maps compatibility forms (some of which become
  // ignorable characters, such as the halfwidth Hangul filler) before the
  // strip; the second composes a letter an ignorable character had kept
  // apart (`a`, a combining grapheme joiner, a combining ring is `å` again).
  return s
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .normalize("NFKC")
    .toLowerCase();
}

/**
 * The words of `words` found in `text`, as a substring, after both are folded
 * the same way. A word that folds to nothing matches nothing.
 */
export function matchModerationWords(words: string[], text: string): string[] {
  const haystack = foldForWordMatch(text);
  return words.filter((word) => {
    const needle = foldForWordMatch(word);
    return needle.trim() !== "" && haystack.includes(needle);
  });
}
