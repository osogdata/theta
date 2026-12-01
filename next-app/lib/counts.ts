/**
 * WHAT SURVIVED `lib/memberCounts.ts` — and what did not
 *
 * WHAT DIED: `displayMemberCount`, and the `MemberCounts` shape it took.
 *
 *   Math.max(g.member_count, g.source_member_count ?? 0)
 *
 * Imported groups got only their admins as live members, so the legacy wire
 * carried TWO figures and every screen had to know which one to believe. The
 * v1 `Group` carries ONE `memberCount`, and since OSO-401 it counts the people
 * who are actually in the group — the group import is not a member count
 * and no longer stands in for one. `?sort=largest` orders by that same number
 * (G1), so the list order and the label on each card cannot disagree.
 * `memberCountBasis` is deprecated and always `"live"`; nothing reads it.
 *
 * WHAT SURVIVED: the Danish rule that one member is a "medlem" and every other
 * number is "medlemmer", and the `da-DK` thousands separator. Those are not
 * the API's shape being undone — no field on the wire carries the sentence —
 * so they stay, in one place, rather than being written out at each of the
 * eight labels that need them.
 */

import { INTL_TAG, type Locale } from "./i18n/core";
import fmt from "./i18n/messages/format";

/** `1234` -> `"1.234"`. */
export function formatCount(n: number, locale: Locale): string {
  return n.toLocaleString(INTL_TAG[locale]);
}

export function memberWord(n: number, locale: Locale): string {
  return fmt[locale].member(n);
}

/**
 * The number and the word, in the order the language puts them: "1.234
 * medlemmer" in Danish and English, "ilaasortat 1.234" in Greenlandic, where
 * a numeral follows its noun. The order is a row per language in
 * `messages/format.ts`, like the date orders, not a branch here.
 */
export function countLabel(n: number, word: string, locale: Locale): string {
  return fmt[locale].count(formatCount(n, locale), word);
}

/** `1234` -> `"1.234 medlemmer"`. */
export function memberCountLabel(n: number, locale: Locale): string {
  return countLabel(n, memberWord(n, locale), locale);
}

/**
 * The same rule, for the other three quantities the batch's screens print.
 *
 * They were spelled out at the call site with a hardcoded plural — "1
 * medlemmer" on the OG card and the group header, "1 interesserede" on the
 * event card and the event page, "1 undergrupper" in the statistik headline —
 * beside imports of `formatCount` from this very file. A count the server
 * knows should not be spelled two different ways depending on which screen is
 * showing it.
 */
export function subGroupWord(n: number, locale: Locale): string {
  return fmt[locale].subGroup(n);
}

/** `1` -> `"1 interesseret"`. */
export function interestedCountLabel(n: number, locale: Locale): string {
  return countLabel(n, fmt[locale].interested(n), locale);
}

/**
 * `12804` -> `"12.804 kommentarer"`, `"1 reaktion"`: a post's top line
 * (OSO-1600). Zero is written out too — "0 kommentarer" tells a screen reader
 * the post is quiet (the eye is not shown a nought, or the reactions).
 */
export function commentCountLabel(n: number, locale: Locale): string {
  return countLabel(n, fmt[locale].comment(n), locale);
}

export function reactionCountLabel(n: number, locale: Locale): string {
  return countLabel(n, fmt[locale].reaction(n), locale);
}

/** `1` -> `"1 deltager"`. */
export function attendeeCountLabel(n: number, locale: Locale): string {
  return countLabel(n, fmt[locale].attendee(n), locale);
}
