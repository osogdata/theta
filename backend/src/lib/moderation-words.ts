/**
 * The text and a word as the word list compares them (OSO-2215): NFKC folds
 * compatibility forms onto the plain letter (fullwidth `ｆ` is `f`, `ﬁ` is
 * `fi`, a decomposed `å` is `å`), invisible format characters (Unicode `Cf`:
 * zero-width space and joiner, soft hyphen, word joiner, BOM) are dropped, so
 * a word split by one still reads as the word, and case is ignored. For the
 * comparison only; the post is stored as written.
 */
function foldForWordMatch(s: string): string {
  return s.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase();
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
