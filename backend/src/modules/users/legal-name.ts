/**
 * The words of a legal name, for "Navn bekræftet" (drizzle/0199): pure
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

/**
 * The pick that shows `name`, or `null` when it is not words of the legal
 * name kept in order (a name change's undo, drizzle/0200, puts back only a
 * name the confirmed name could show). The last name is one word.
 */
export function pickOf(words: string[], name: { firstName: string | null; lastName: string | null }): number[] | null {
  const last = name.lastName?.trim() ?? "";
  if (last === "" || /\s/.test(last)) return null;
  const wanted = [...legalNameWords(name.firstName ?? ""), last];
  const keep: number[] = [];
  let from = 0;
  for (const word of wanted) {
    const at = words.indexOf(word, from);
    if (at < 0) return null;
    keep.push(at);
    from = at + 1;
  }
  return isValidPick(words, keep) ? keep : null;
}

/**
 * Is `legalName` (from MitID) another name than the one the confirmed name
 * stands on? Compared after the same normalisation `legalNameWords` uses, so
 * spacing is not a new name. `false` when it is off: there is nothing to
 * differ from, and turning it on is free anyway.
 */
export function legalNameChanged(current: { legalName: string } | null, legalName: string): boolean {
  if (!current) return false;
  return legalNameWords(current.legalName).join(" ") !== legalNameWords(legalName).join(" ");
}

/**
 * Is `legalName` MitID's stand-in for a person with name and address
 * protection ("NAVNE- OG ADRESSEBESKYTTELSE" or similar) rather than a name?
 * Such a person's real name is not sent, so a confirmed name cannot be made
 * from it: picked words of it would become their shown name.
 */
export function isNameProtectionPlaceholder(legalName: string): boolean {
  return /ADRESSEBESKYTTELSE/i.test(legalName);
}
