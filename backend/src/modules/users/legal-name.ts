/**
 * The words of a legal name, for "Navn bekræftet" (drizzle/0196): pure
 * rules, shared by the repository and the routes.
 */

/** One space between words, none around: how a legal name is kept and compared. */
export function normaliseLegalName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** The words a shown name is picked from. A hyphenated name is one word. */
export function legalNameWords(legalName: string): string[] {
  const normal = normaliseLegalName(legalName);
  return normal === "" ? [] : normal.split(" ");
}

/**
 * The words kept, as indexes into the legal name: at least two, in the
 * name's own order, none twice. Any word may be left out (a person may drop
 * a given name, a middle name, or keep them all).
 */
export function isValidPick(words: string[], keep: number[]): boolean {
  if (keep.length < 2) return false;
  return keep.every((i, k) => Number.isInteger(i) && i >= 0 && i < words.length && (k === 0 || i > keep[k - 1]!));
}

/** The kept words as a name: the last one is the last name, the rest the first name. */
export function namesOfPick(words: string[], keep: number[]): { firstName: string; lastName: string } {
  const kept = keep.map((i) => words[i]!);
  return { firstName: kept.slice(0, -1).join(" "), lastName: kept[kept.length - 1]! };
}

/** The default pick: the first word and the last. `null` for a one-word name. */
export function defaultPick(words: string[]): number[] | null {
  return words.length >= 2 ? [0, words.length - 1] : null;
}
