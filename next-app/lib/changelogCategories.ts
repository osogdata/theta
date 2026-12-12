import { joinList } from "./joinList";

/**
 * THE THREE CATEGORIES — the half of the changelog a CLIENT may hold.
 *
 * `lib/changelog.ts` reads the files off disk and therefore imports `fs`, which
 * makes it server-only by construction: importing it from a `"use client"`
 * component is a build error, and that is the intended guard rail. But the feed's
 * card is a client component and still needs the category names to write "3 ting
 * fikset" — so the names live here, in a module with no filesystem in it, and
 * both sides import from one place.
 *
 * (This file exists because the guard rail fired: the card first imported the
 * constants from `changelog.ts` directly, and `next build` refused with
 * `Module not found: Can't resolve 'fs'` for the client bundle. The split is the
 * fix the guard rail was asking for.)
 */

/**
 * `tilfoejet` is something that was not possible before, `aendret` is something
 * that already worked and now works differently, `fikset` is something that was
 * wrong.
 *
 * ASCII keys on purpose — a JSON key with `ø` in it is one somebody eventually
 * mistypes, and a mistyped key is not a type error in a hand-written file. The
 * Danish names live below, where a reader sees them.
 */
export const CATEGORIES = ["tilfoejet", "aendret", "fikset"] as const;
export type Category = (typeof CATEGORIES)[number];

/** The heading a group of lines sits under on `/om`. */
export const CATEGORY_LABEL: Record<Category, string> = {
  tilfoejet: "Tilføjet",
  aendret: "Ændret",
  fikset: "Fikset",
};

/** The word in a tally — "3 ting tilføjet" — which is a count, not a heading. */
export const CATEGORY_COUNT_LABEL: Record<Category, string> = {
  tilfoejet: "tilføjet",
  aendret: "ændret",
  fikset: "fikset",
};

export type CategoryCounts = Record<Category, number>;

/**
 * "3 ting tilføjet, 2 ting ændret og 4 ting fikset".
 *
 * A category with nothing in it is left out: "0 ting fikset" is noise rather
 * than information. Shared because `/om` and the feed's card both say it, and
 * two copies of a sentence are two sentences that drift.
 */
export function tallySentence(counts: CategoryCounts): string {
  const parts = CATEGORIES.filter((c) => counts[c] > 0).map(
    (c) => `${counts[c]} ting ${CATEGORY_COUNT_LABEL[c]}`,
  );
  return joinList(parts, "og");
}

/**
 * THE CHANGELOG'S PAGE (OSO-1684). It was the middle of `/om` until /om became
 * the page about Theta; the feed's card links each of its days here
 * (`/om/nyheder/changelog#{date}`), and a client may hold the path, so it
 * lives here. It moved under the blog in OSO-2326, which forwards an old
 * `/om/nyheder#{date}` link on.
 */
export const CHANGELOG_PATH = "/om/nyheder/changelog";

/** "Nyheder fra Theta", the team's blog (OSO-2326), and the changelog's parent. */
export const THETA_NEWS_PATH = "/om/nyheder";
