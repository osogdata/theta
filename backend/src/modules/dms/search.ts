import type { DataContext } from "../../data/context.ts";
import { dmsRepo } from "../../data/index.ts";
import type { SearchableMessage } from "../../data/dms.ts";
import { htmlExcerpt } from "./serialize.ts";

/**
 * SEARCH IN MESSAGE TEXT (OSO-815).
 *
 * Message text is sealed at rest (OSO-935), so no index and no SQL can look
 * inside it. The server opens the viewer's own messages in memory, newest
 * first, compares, and drops the text again: nothing new is stored, so the
 * promise "nobody can read them by looking in the database" is unchanged.
 *
 * A search stops at whichever comes first: `HITS` matches, `SCAN` messages
 * looked at, or `TIME_MS`. The caller hands back the last id looked at to go
 * further back, which the member does with "Søg længere tilbage".
 */
export const SEARCH_HITS = 20;
export const SEARCH_SCAN = 5_000;
export const SEARCH_BATCH = 1_000;
export const SEARCH_TIME_MS = 1_500;
/** Characters of context on each side of the match in the excerpt. */
export const SEARCH_CONTEXT = 40;

export interface SearchHit {
  message: SearchableMessage;
  /** Plain text around the match, with "…" where it was cut. */
  excerpt: string;
  /** Where the matched words sit in `excerpt`, in UTF-16 units. */
  matchStart: number;
  matchLength: number;
}

export interface SearchRun {
  hits: SearchHit[];
  /** The oldest message looked at, when there is more to look through; else null. */
  continueBefore: number | null;
}

/** Lowercase by Danish rules. Æ, ø and å stay their own letters: no accent folding. */
export function foldCase(text: string): string {
  return text.toLocaleLowerCase("da");
}

/**
 * The first place `needle` (already folded) occurs in `text`, as a cut of the
 * text around it. `null` when it is not there.
 *
 * Lowercasing can change a string's length (a handful of letters outside
 * Danish do); then the match is still a match, but the offsets are measured on
 * the folded text, which is what the excerpt is cut from.
 */
export function matchExcerpt(
  text: string,
  needle: string,
  context = SEARCH_CONTEXT,
): { excerpt: string; matchStart: number; matchLength: number } | null {
  if (needle === "") return null;
  const folded = foldCase(text);
  const at = folded.indexOf(needle);
  if (at < 0) return null;
  const source = folded.length === text.length ? text : folded;

  let start = Math.max(0, at - context);
  let end = Math.min(source.length, at + needle.length + context);
  // Cut at a space where there is one near, so no word is shown half.
  if (start > 0) {
    const space = source.indexOf(" ", start);
    if (space !== -1 && space < at) start = space + 1;
  }
  if (end < source.length) {
    const space = source.lastIndexOf(" ", end);
    if (space > at + needle.length) end = space;
  }
  const head = start > 0 ? "…" : "";
  const tail = end < source.length ? "…" : "";
  return {
    excerpt: head + source.slice(start, end) + tail,
    matchStart: head.length + (at - start),
    matchLength: needle.length,
  };
}

/**
 * A message's text as it reads: formatting inside a word does not split it
 * ("God <strong>mor</strong>gen" holds "morgen"), while paragraphs and line
 * breaks still part words (`htmlExcerpt` makes every other tag a space).
 */
const INLINE_TAG = /<\/?(?:a|b|strong|i|em|u|s|del|ins|code|span|mark|sub|sup)\b[^>]*>/gi;
export function searchableText(bodyHtml: string): string {
  return htmlExcerpt(bodyHtml.replace(INLINE_TAG, ""), Number.POSITIVE_INFINITY);
}

/**
 * ONE SEARCH AT A TIME PER MEMBER. A search opens up to `SEARCH_SCAN` sealed
 * messages; quick typing or a script must not run many of those at once for
 * one account. The next waits for the one before it (the general rate limit
 * still caps how many). Per process, as that limit is.
 */
const running = new Map<number, Promise<unknown>>();
export function oneSearchAtATime<T>(userId: number, run: () => Promise<T>): Promise<T> {
  const ahead = running.get(userId) ?? Promise.resolve();
  const mine = ahead.catch(() => undefined).then(run);
  const settled = mine.catch(() => undefined);
  running.set(userId, settled);
  void settled.then(() => {
    if (running.get(userId) === settled) running.delete(userId);
  });
  return mine;
}

/** The viewer's messages that contain `query`, newest first. */
export async function searchMessages(
  ctx: DataContext,
  query: string,
  beforeId: number | null,
  now: () => number = Date.now,
): Promise<SearchRun> {
  const needle = foldCase(query.trim().replace(/\s+/g, " "));
  const hits: SearchHit[] = [];
  const started = now();
  let scanned = 0;
  let before = beforeId;

  for (;;) {
    const asked = Math.min(SEARCH_BATCH, SEARCH_SCAN - scanned);
    const batch = await dmsRepo.searchableMessages(ctx, { beforeId: before, limit: asked });
    for (const message of batch) {
      scanned += 1;
      before = message.id;
      const found = matchExcerpt(searchableText(message.bodyHtml), needle);
      if (found) hits.push({ message, ...found });
      if (hits.length >= SEARCH_HITS) {
        // Stopped on a hit: there may be more behind it, and asking costs one query.
        return { hits, continueBefore: message.id };
      }
    }
    // Fewer rows than asked for: that was the oldest message.
    if (batch.length < asked) return { hits, continueBefore: null };
    if (scanned >= SEARCH_SCAN || now() - started >= SEARCH_TIME_MS) {
      return { hits, continueBefore: before };
    }
  }
}
