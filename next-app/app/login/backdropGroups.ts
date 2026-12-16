/**
 * THE GROUPS WHOSE NAMES THE SIGN-IN SCREENS' BACKGROUND SPELLS OUT
 * (`GroupNamesBackdrop`): generic kinds of group, not real ones. Edit this
 * list to change them: one name per entry, written exactly as it should
 * appear. A name listed twice is shown as one.
 *
 * They are content, not UI text, so this file is in `i18nIgnoreFiles` and the
 * names stay in the language the group is named in.
 */
export const BACKDROP_GROUPS: readonly string[] = [
  "Spejdergruppen",
  "Mødregruppen",
  "Håndboldklubben",
  "Studiegruppen",
  "Vennechatten",
  "Familiegruppen",
  "Dine private samtaler",
  "Planlæg juleaften",
  "Hæklegruppen",
  "Diagnosefællesskabet",
  "Lokalfællesskabet",
  "Forældregruppen",
  "Gives væk",
  "Rådgivningsgruppen",
  "Brevkassegruppen",
  "Hjælpegruppen",
  "Hundeluftergruppen",
  "Frivilligfællesskabet",
  "Medarbejdergruppen",
  "Faggruppen",
  "Årgangsgruppen",
  "Fanklubben",
  "Litteraturklubben",
  "Vinklubben",
  "Andelsforeningen",
  "Minoritetsfællesskabet",
  "Regnbuefamiliegruppen",
  "Beredskabsfællesskabet",
  "Preppergruppen",
  "Aftenskolegruppen",
  "Efterskolegruppen",
  "Aktivistgruppen",
  "Mobiliseringsfællesskabet",
  "Nabofællesskabet",
  "Fællesspisningen",
  "Loppemarkedsgruppen",
  "Den sociale bevægelse",
  "Partigruppen",
  "Protestgruppen",
  "Patientfællesskabet",
  "Grundejerforeningen",
  "Livsstilsgruppen",
  "Menighedsrådet",
  "Åndsfællesskabet",
  "Debatgruppen",
  "Abonnentgruppen",
  "Medieklubhuset",
  "Saunaklubben",
  "Naboværnet",
  "LGBTQIA+-fællesskabet",
  "Støttegruppen",
  "Haveforeningen",
  "Vejfesten",
  "Festivalen",
  "Madklubben",
  "Familiechatten",
  "Pigegruppen",
  "Klassefællesskabet",
  "Bestyrelsen",
  "Repræsentantskabet",
  "Koret",
  "Din runde fødselsdag",
  "Yndlings TV-programmet",
  "Brugsforeningen",
  "Fødevarefællesskabet",
  "Det Grønne Nabofællesskab",
  "Rollespillerne",
  "Brætspilsklubben",
  "Fankulturen",
  "Filmnørderne",
  "Kunstklubben",
  "Medlemsfællesskabet",
  "Alle os der…",
  "Det sker i…",
  "Opslagstavlen",
  "Bygruppen",
];

/**
 * What Theta stands for, spread among the names and lit in havgrøn instead of
 * violet. Same rules as `BACKDROP_GROUPS`.
 */
export const BACKDROP_VALUES: readonly string[] = [
  "Demokratisk ejet",
  "Non-profit",
  "Open source",
  "Verificering",
  "Begivenheder",
  "Privatbeskeder",
  "Gruppebeskeder",
  "Flyt dine data",
  "Integrerbart med andre systemer",
  "Support fra et menneske",
];

/** No name comes back within this many names of itself. */
export const REPEAT_GAP = 3;

/**
 * An endless random stream of `names` in which a name never reappears within
 * the next `gap` names. With fewer than `gap + 1` distinct names that cannot
 * hold, and the stream keeps as far apart as the list allows (two names
 * alternate).
 */
export function groupStream(
  names: readonly string[],
  gap = REPEAT_GAP,
  random: () => number = Math.random,
): () => string {
  const distinct = [...new Set(names)];
  const keep = Math.min(gap, distinct.length - 1);
  const recent: number[] = [];
  return () => {
    const pool = distinct.map((_, i) => i).filter((i) => !recent.includes(i));
    const pick = pool[Math.floor(random() * pool.length)];
    if (pick === undefined) return "";
    recent.push(pick);
    if (recent.length > keep) recent.shift();
    return distinct[pick];
  };
}

/**
 * Between two values come this many names, at least and at most. A laptop's
 * half of the sign-in screen holds about 200 names, so about one of each value.
 */
export const NAMES_PER_VALUE = [16, 24] as const;

/** One line of the field: its text, and where in it the values are ([start, end)). */
export interface BackdropLine {
  text: string;
  values: [number, number][];
}

/**
 * `rows` lines of at least `cols` characters, filled from one `groupStream` of
 * `names` with a `values` entry after every so many names (`NAMES_PER_VALUE`),
 * all values in turn before any comes back: each line starts on a fresh name
 * and its last entry runs past the edge.
 */
export function layoutLines(
  names: readonly string[],
  cols: number,
  rows: number,
  random: () => number = Math.random,
  values: readonly string[] = [],
): BackdropLine[] {
  const clean = names.map(withoutEmoji).filter((n) => n.length > 0);
  if (clean.length === 0) return Array.from({ length: rows }, () => ({ text: "", values: [] }));
  const next = groupStream(clean, REPEAT_GAP, random);
  const cleanValues = values.map(withoutEmoji).filter((n) => n.length > 0);
  const nextValue = cleanValues.length > 0 ? groupStream(cleanValues, cleanValues.length - 1, random) : null;
  const [lo, hi] = NAMES_PER_VALUE;
  const gap = () => lo + Math.floor(random() * (hi - lo + 1));
  let untilValue = gap();
  return Array.from({ length: rows }, () => {
    const line: BackdropLine = { text: "", values: [] };
    let first = true;
    while (line.text.length < cols) {
      if (!first) line.text += " · ";
      const isValue = !first && nextValue !== null && untilValue <= 0;
      const entry = isValue ? nextValue() : next();
      if (isValue) {
        line.values.push([line.text.length, line.text.length + entry.length]);
        untilValue = gap();
      } else untilValue--;
      line.text += entry;
      first = false;
    }
    return line;
  });
}

/**
 * A name without its emoji: the field draws one UTF-16 unit per cell, so an
 * emoji would come out as two broken halves.
 */
export function withoutEmoji(name: string): string {
  return name
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
