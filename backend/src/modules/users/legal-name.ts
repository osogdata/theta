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

/** `first` any word but the last, `last` any word after it. */
export function isValidPick(words: string[], first: number, last: number): boolean {
  return Number.isInteger(first) && Number.isInteger(last) && first >= 0 && first < last && last < words.length;
}

/** The default pick: the first word and the last. `null` for a one-word name. */
export function defaultPick(words: string[]): { first: number; last: number } | null {
  return words.length >= 2 ? { first: 0, last: words.length - 1 } : null;
}
