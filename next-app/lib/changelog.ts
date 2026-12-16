import fs from "fs";
import path from "path";
import { CATEGORIES } from "./changelogCategories";
import type { Category, CategoryCounts } from "./changelogCategories";

/**
 * Re-exported so a SERVER caller has one import. A client component must take
 * them from `./changelogCategories` directly — this module reads the disk.
 */
export {
  CATEGORIES,
  CATEGORY_LABEL,
  CATEGORY_COUNT_LABEL,
  tallySentence,
} from "./changelogCategories";
export type { Category, CategoryCounts } from "./changelogCategories";

/**
 * THE CHANGELOG ON DISK — read here and nowhere else.
 *
 * Every user-facing change writes its own file (see CONVENTIONS.md). `/om/nyheder/changelog` renders
 * the record; the feed card's "Nye funktioner" chip shows the last few days as
 * counts. One reader is what stops the two disagreeing about what a day
 * contains.
 *
 * SERVER ONLY. `fs` at module scope: importing this from a `"use client"`
 * component is a build error, which is the intended guard rail. A client
 * surface takes the finished data as a prop — see `app/feed/page.tsx`.
 */

export type ChangelogEntry = { date: string } & Partial<Record<Category, string[]>>;

export interface ChangelogDayData {
  /** Every line that day, in category order — the record, and what `/om/nyheder/changelog` lists. */
  byCategory: Record<Category, string[]>;
}

function emptyDay(): ChangelogDayData {
  return { byCategory: { tilfoejet: [], aendret: [], fikset: [] } };
}

function readJsonDir<T>(dir: string): T[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8")) as T);
}

/** Every day that has entries, keyed by date. */
export function loadChangelog(): Record<string, ChangelogDayData> {
  const byDate: Record<string, ChangelogDayData> = {};
  for (const entry of readJsonDir<ChangelogEntry>(
    path.join(process.cwd(), "app/om/changelog"),
  )) {
    byDate[entry.date] ??= emptyDay();
    for (const c of CATEGORIES) {
      const lines = entry[c];
      if (lines) byDate[entry.date].byCategory[c].push(...lines);
    }
  }
  return byDate;
}

/** How many lines of each kind that day. */
export function countsFor(day: ChangelogDayData): CategoryCounts {
  return {
    tilfoejet: day.byCategory.tilfoejet.length,
    aendret: day.byCategory.aendret.length,
    fikset: day.byCategory.fikset.length,
  };
}

/** Every line that day, whatever its category. */
export function allLines(day: ChangelogDayData): string[] {
  return CATEGORIES.flatMap((c) => day.byCategory[c]);
}

export interface DayCounts {
  date: string;
  counts: CategoryCounts;
  /** Everything that day, so a caller can say "og X mere" without recounting. */
  total: number;
}

/**
 * HOW MANY DAYS ARE OPEN BY DEFAULT — on `/om/nyheder/changelog` and on the feed's card alike.
 *
 * One number on purpose: the card links each of its days to `/om/nyheder/changelog#{date}`,
 * and the changelog folds everything older than this under "Vis ældre". Were the two to
 * drift, a link from the card could land on a day that is folded away.
 */
export const RECENT_DAYS = 3;

/**
 * The most recent `days` days that have anything in them, newest first — what
 * the feed's card shows.
 *
 * COUNTS RATHER THAN TEXT. The card used to show the newest day's summary,
 * which read well but only ever described one day and took a lot of column to
 * do it. Three lines of "3 ting ændret, 4 ting tilføjet og 2 ting fikset" say
 * more, in less, and each links to that day on `/om/nyheder/changelog` for the words.
 *
 * A day with no lines at all is skipped rather than shown as three zeroes.
 */
export function recentDayCounts(days = RECENT_DAYS): DayCounts[] {
  const byDate = loadChangelog();
  return Object.keys(byDate)
    .sort()
    .reverse()
    .map((date) => {
      const day = byDate[date];
      return { date, counts: countsFor(day), total: allLines(day).length };
    })
    .filter((d) => d.total > 0)
    .slice(0, days);
}
