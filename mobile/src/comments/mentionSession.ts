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
 * with the caret elsewhere is the caret moving away.
 *
 * A KEYSTROKE REACHES THE FIELD AS TWO CHANGES, IN EITHER ORDER, by
 * platform: the text and then the caret, or the caret and then the text.
 *   - Text first: a caret that then catches up with the text just typed, to
 *     exactly where that text puts it (`expect`), is still typing (`typed`).
 *   - Caret first: the caret moves one place (past the end of the text, when
 *     typing at its end) while the text is still the old one. That step keeps
 *     the query as it was (`ahead`) and the text that follows decides. Any
 *     other caret move is the caret moving away.
 */
import { mentionClosesOnSpace, mentionQueryAt } from "../../../next-app/lib/peopleMatch";

export type MentionOpen = {
  start: number;
  query: string;
  text: string;
  caret: number;
  /** The text changed and the caret has not followed yet. */
  typed: boolean;
  /** Where the caret lands when it follows `typed` text: moved on by what the text grew (or shrank). */
  expect?: number;
  /** The caret moved one place and the text has not followed yet. */
  ahead?: boolean;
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
  // Caret first: the text of the keystroke is on its way. Not twice (a second move is a move),
  // nor when the text came first (`typed`): then the caret is catching up with it.
  if (prev && !prev.ahead && !prev.typed && text === prev.text && caret > prev.start && (caret > text.length || Math.abs(caret - prev.caret) === 1)) {
    return { ...prev, caret, typed: false, ahead: true };
  }
  const textChanged = prev !== null && text !== prev.text;
  const typing = prev !== null && (textChanged || caret === prev.caret || (prev.typed && caret === prev.expect));
  const m = mentionQueryAt(text, caret, typing ? prev.start : null);
  if (!m) return null;
  if (prev && m.start === prev.start && /\s$/.test(m.query) && !/\s$/.test(prev.query)) {
    const before = m.query.trimEnd();
    // Not drawn yet for the query before the space (typed quickly): not a reason to close.
    const matched = shown && shown.query.trim() === before.trim() ? shown.any : true;
    if (mentionClosesOnSpace(m.query, matched)) return null;
  }
  return {
    start: m.start,
    query: m.query,
    text,
    caret,
    typed: textChanged && caret === prev?.caret,
    expect: prev ? caret + text.length - prev.text.length : caret,
  };
}
