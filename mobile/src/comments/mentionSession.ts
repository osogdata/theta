/**
 * @-TAGGING ACROSS SPACES IN A PLAIN TEXT FIELD (OSO-2363, Kontakter R15),
 * the web's rule (next-app/lib/peopleMatch.ts `mentionQueryAt`): a space does
 * not end the query while somebody still matches, for at most three words;
 * a space typed when nobody matched closes it, and the text is plain text;
 * moving the caret away closes it too. Pure (no React Native), so
 * scripts/check-mentions.cjs runs it under plain node.
 *
 * The field only says what its text and caret are, one change at a time, so
 * the open query is carried from one step to the next: `mentionStep` takes
 * the last one and gives the next. A query with a space in it only goes on
 * from one that was open at the same `@` and only by typing: the same text
 * with the caret elsewhere is the caret moving away. A keystroke reaches the
 * field as two changes, the text and then the caret (or the other way round,
 * by platform), so a caret that catches up with text just typed is still
 * typing (`typed`).
 */
import { mentionClosesOnSpace, mentionQueryAt } from "../../../next-app/lib/peopleMatch";

export type MentionOpen = {
  start: number;
  query: string;
  text: string;
  caret: number;
  /** The text changed and the caret has not followed yet. */
  typed: boolean;
};

/**
 * The query at the caret after this change, or null. `shown`: what the list
 * drew last, for which query and whether anybody was in it; a space typed
 * after a query nobody matched closes it.
 */
export function mentionStep(
  prev: MentionOpen | null,
  text: string,
  caret: number,
  shown: { query: string; any: boolean } | null,
): MentionOpen | null {
  // Asked again for the same change (a render repeated): the same answer.
  if (prev && text === prev.text && caret === prev.caret) return prev;
  const textChanged = prev !== null && text !== prev.text;
  const typing = prev !== null && (textChanged || caret === prev.caret || prev.typed);
  const m = mentionQueryAt(text, caret, typing ? prev.start : null);
  if (!m) return null;
  if (prev && m.start === prev.start && /\s$/.test(m.query) && !/\s$/.test(prev.query)) {
    const before = m.query.trimEnd();
    // Not drawn yet for the query before the space (typed quickly): not a reason to close.
    const matched = shown && shown.query.trim() === before.trim() ? shown.any : true;
    if (mentionClosesOnSpace(m.query, matched)) return null;
  }
  return { start: m.start, query: m.query, text, caret, typed: textChanged && caret === prev?.caret };
}
