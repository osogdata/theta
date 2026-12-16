"use client";

import { useEffect, useState } from "react";
import type { PostCard } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import m from "@/experiments/channels/messages";
import { scrollBehavior } from "@/lib/scrollBehavior";

/** How far above the bottom still counts as reading the newest post (about one short row). */
const NEAR_BOTTOM_PX = 120;

/**
 * New posts that land below a reader who has scrolled up (OSO-855). The
 * stream is live (`useLiveHead`), but a post arriving at the bottom of a
 * `column-reverse` box is out of sight there — so count them for a
 * "N nye opslag" pill that jumps down, as Slack does.
 *
 * "Seen" is the newest `createdAt` the reader was at the bottom for, not a
 * post id: a seen post may be deleted, and older pages only add older posts.
 *
 * THE READER'S OWN POST JUMPS DOWN instead: it was just written in the
 * composer under the stream, and should show there — Slack does the same.
 *
 * `setBox` is the scroll box's callback ref.
 */
export function useNewPosts(posts: PostCard[], meId: number | null) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [seenUpTo, setSeenUpTo] = useState<string | null>(null);
  const newest = posts[0]?.createdAt ?? null;
  // At the bottom every new post is in view as it lands.
  if (atBottom && newest !== seenUpTo) setSeenUpTo(newest);

  const unseen = seenUpTo === null ? [] : posts.filter((p) => p.createdAt > seenUpTo);
  const ownUnseen = meId !== null && unseen.some((p) => p.author?.id === meId);

  useEffect(() => {
    if (!box) return;
    // `column-reverse`: 0 at the bottom, negative above it.
    const onScroll = () => setAtBottom(Math.abs(box.scrollTop) < NEAR_BOTTOM_PX);
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [box]);

  const jumpToNewest = () => scrollToBottom(box);

  useEffect(() => {
    if (ownUnseen) scrollToBottom(box);
  }, [ownUnseen, box]);

  return { box, setBox, count: ownUnseen ? 0 : unseen.length, jumpToNewest };
}

function scrollToBottom(box: HTMLElement | null) {
  box?.scrollTo({ top: 0, behavior: scrollBehavior() });
}

/**
 * The pill over the bottom of the stream. Its wrapper is a live region that
 * is always there, so a screen reader hears the count when it appears.
 */
export function NewPostsPill({ count, onClick }: { count: number; onClick: () => void }) {
  const t = useT(m);
  return (
    <div aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
      {count > 0 && (
        <button
          type="button"
          onClick={onClick}
          className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-primary-solid px-3.5 py-1.5 text-sm font-semibold text-primary-solid-foreground shadow-md hover:bg-primary-solid-hover"
        >
          {t.newPosts(count)}
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  );
}
