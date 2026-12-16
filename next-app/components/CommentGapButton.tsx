"use client";

import { useEffect, useRef } from "react";
import type { Gap } from "@/lib/commentVisibility";
import { revealBatch } from "@/lib/commentVisibility";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cComments";

/**
 * One load-more button for a gap in the comment/reply list ("Method C",
 * OSO-646 redesign). A gap bounded by a guaranteed-visible item on both
 * sides gets one button that grows the visible set from both edges at once;
 * a gap open on one side (the tail of the list, or — replies only — its
 * very start, since replies have no positional default) gets the same
 * button growing from whichever edge is real. Either way it's one click,
 * one button: `revealBatch` decides which ids that click adds, and the
 * button simply disappears once its gap's `hiddenIds` is exhausted — no
 * scroll, no jump, even if that happens off-screen.
 */
export function CommentGapButton<Id extends number>({
  gap,
  kind,
  onReveal,
  count,
  onCountUnknown,
  earlier = false,
}: {
  gap: Gap<Id>;
  kind: "comment" | "reply";
  onReveal: (ids: Id[]) => void;
  /** How many this gap hides, or `null` while that isn't known yet — see
   *  `gapCounts`. Unknown draws the button INVISIBLE but in place, so the
   *  number fading in shifts nothing around it. */
  count: number | null;
  /** Called while `count` is unknown: the rows that would settle it are
   *  somewhere the card hasn't loaded, so it should fetch them (once). */
  onCountUnknown?: () => void;
  /** The fold above a feed card's new comments (OSO-1411): "Vis N tidligere kommentarer". */
  earlier?: boolean;
}) {
  const t = useT(m);
  const pending = count == null;
  useEffect(() => {
    if (pending) onCountUnknown?.();
  }, [pending, onCountUnknown]);
  const n = count ?? 0;
  const label = kind === "reply" ? t.gapReplies(n) : earlier ? t.gapEarlier(n) : t.gapComments(n);

  /**
   * A CLICK ON ROWS THIS CARD DOESN'T HAVE YET. The count can include rows
   * the feed preview left out (`gapCounts`), so what the card has in this gap
   * may be only SOME of it — a few rows the preview happened to carry, from
   * anywhere in the thread. Revealing "the next 3" of those revealed rows
   * that are really far apart, and once the whole thread landed they sat in
   * their true places with new gaps between them (42 became 29 · 8 · 2).
   *
   * So while the gap is incomplete, a click only starts the fetch
   * (`onReveal([])` → `enterThread`) and is kept until the gap holds every
   * row its number counts; then it reveals the next 3 in true order.
   */
  const complete = count == null || gap.hiddenIds.length >= count;
  const waiting = useRef(false);
  useEffect(() => {
    if (!waiting.current || gap.hiddenIds.length === 0 || !complete) return;
    waiting.current = false;
    onReveal(revealBatch(gap));
  }, [gap, onReveal, complete]);

  return (
    <button
      type="button"
      onClick={() => {
        const batch = complete ? revealBatch(gap) : [];
        if (batch.length === 0) waiting.current = true;
        onReveal(batch);
      }}
      aria-hidden={pending || undefined}
      tabIndex={pending ? -1 : undefined}
      className={cn(
        "self-start flex items-center text-primary hover:text-primary-muted-foreground hover:underline transition-[color,opacity] duration-150 py-1",
        kind === "comment" ? "gap-1.5 text-xs font-semibold" : "gap-1 text-[0.6875rem] font-bold",
        pending && "opacity-0 pointer-events-none",
      )}
    >
      {kind === "comment" ? (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v8M8 12h8" />
        </svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      )}
      {label}
    </button>
  );
}
