"use client";

import { useEffect, useRef, useState } from "react";
import type { PostCard } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import m from "@/experiments/channels/messages";
import { DAY_PILL } from "@/experiments/channels/dayLabel";

const SEEN_KEY = "theta-channel-seen";

/**
 * Slack's "Nye" line (OSO-855): above the first post that arrived since you
 * were last in this channel. The server knows when you last visited, but
 * does not send it — so "last time" is kept in this browser: the newest
 * post's `createdAt` per channel, written while the channel is open.
 *
 * THE MARK IS READ ONCE, when the channel opens, and the line stays where it
 * was for the whole visit. A visit that opens with nothing new gets no line:
 * a post that arrives while you read it was seen as it came.
 *
 * DECIDED ON A FRESH READ (`fresh`): coming back to a channel shows its
 * cached posts first, and those hold nothing new by definition.
 *
 * Your own posts are never new to you. `complete` says the oldest page is in:
 * until then the oldest loaded post may not be the first new one.
 *
 * Returns `id`, the post the line goes above (or null), and `older`: the line
 * is further back than the loaded pages, so the next one should be read.
 */
export function useNewSince(
  slug: string,
  posts: PostCard[],
  meId: number | null,
  fresh: boolean,
  complete: boolean,
): { id: number | null; older: boolean } {
  const [mark, setMark] = useState<string | null>(() => readSeen(slug));
  const [decided, setDecided] = useState(false);
  const newest = posts[0]?.createdAt ?? null;
  const isNew = (p: PostCard) => mark !== null && p.createdAt > mark && p.author?.id !== meId;

  if (!decided && fresh && newest !== null && meId !== null) {
    setDecided(true);
    if (!posts.some(isNew)) setMark(null);
  }

  useEffect(() => {
    if (newest !== null) writeSeen(slug, newest);
  }, [slug, newest]);

  if (!decided || mark === null) return { id: null, older: false };
  // The loaded pages end at the oldest UNPINNED post — the group serves pins
  // first, whatever their age. While that one is after the mark (yours too),
  // the next page may hold new posts.
  const edge = posts.findLast((p) => !p.isPinned);
  if (!complete && edge !== undefined && edge.createdAt > mark) return { id: null, older: true };
  // `posts` is newest first: the first new post is the last one found.
  const at = posts.findLastIndex(isNew);
  return { id: at < 0 ? null : posts[at].id, older: false };
}

function readAll(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    // No storage (server, blocked) or a broken value: nothing seen yet.
    return {};
  }
}

function readSeen(slug: string): string | null {
  const value = readAll()[slug];
  return typeof value === "string" ? value : null;
}

/** Only forward: another tab, or a deleted newest post, must not move the mark back. */
function writeSeen(slug: string, createdAt: string) {
  const all = readAll();
  if (all[slug] !== undefined && all[slug] >= createdAt) return;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ ...all, [slug]: createdAt }));
  } catch {
    // The line just will not show next time.
  }
}

/** Room left above the line when the channel opens at it: the end of what you read last time. */
const CONTEXT_PX = 48;

/**
 * The line itself: red across the stream, "Nye" at its right end, as in Slack.
 * `day`: the line also starts a day, so it takes the day divider's place and
 * carries its date pill in the middle.
 *
 * THE CHANNEL OPENS AT IT: the stream starts at the bottom, so with more new
 * posts than fit, the line is far above. Once, when it appears, the stream is
 * scrolled up to it — only if it is out of sight, so a few new posts still
 * open at the newest.
 */
export function NewSinceDivider({ day = null }: { day?: string | null }) {
  const t = useT(m);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const line = ref.current;
    const box = line && scrollBox(line);
    if (!line || !box) return;
    const above = line.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (above < 0) box.scrollBy({ top: above - CONTEXT_PX });
  }, []);
  return (
    <div
      ref={ref}
      role="separator"
      aria-label={day ? t.newSinceDayLabel(day) : t.newSinceLabel}
      className={`relative flex px-4 ${day ? "justify-center py-2" : "justify-end py-1"}`}
    >
      <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-destructive" />
      {day && (
        <span aria-hidden="true" className={DAY_PILL}>
          {day}
        </span>
      )}
      <span
        aria-hidden="true"
        className={`${day ? "absolute right-4 top-1/2 -translate-y-1/2" : "relative"} bg-surface px-1.5 text-xs font-semibold text-destructive`}
      >
        {t.newSince}
      </span>
    </div>
  );
}

function scrollBox(el: HTMLElement): HTMLElement | null {
  // Short of the page: `<html>` says `overflow-y: scroll` to keep the scrollbar's room.
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
}
