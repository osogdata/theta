"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { PostCard } from "@/components/PostCard";
import { Button } from "@/components/ui/Button";
import {
  useMarkThetaNewsSeen,
  useThetaNewsTop,
  useUpdateThetaNewsSettings,
} from "@/lib/hooks/useThetaNews";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

/** How long the card has to be in view to count as seen (D8, "about a second"). */
export const SEEN_AFTER_MS = 1000;

/**
 * THE NEWEST "NYHEDER FRA THETA" POST, AT THE TOP OF THE FEED (OSO-2326, D8).
 *
 * From its own endpoint (`GET /theta-news/top`), never inside `/feed`, so an
 * app that predates it sees nothing new. Seen = at least half of it on screen
 * for about a second, once: the card stays while it is being read and is not
 * there on the next load. The first card a member meets asks about the push
 * (D10); either answer takes the question away for good.
 */
export function ThetaNewsFeedCard() {
  const t = useT(m);
  const { data } = useThetaNewsTop();
  const post = data?.post ?? null;
  const markSeen = useMarkThetaNewsSeen(post);
  const ref = useRef<HTMLDivElement>(null);
  useSeenOnScreen(ref, markSeen, post != null);
  const [answered, setAnswered] = useState<boolean | null>(null);

  // The answered row goes; focus goes to the top of the same card, not to the page's start.
  useEffect(() => {
    if (answered !== null) ref.current?.querySelector<HTMLElement>("a[href]")?.focus();
  }, [answered]);

  if (!post) return null;
  return (
    <div ref={ref} data-testid="theta-news-card">
      <PostCard
        post={post}
        showGroup
        banner={data?.askPush && answered === null ? <PushQuestion onAnswer={setAnswered} /> : null}
      />
      <p role="status" className="sr-only">
        {answered === true ? t.answeredYes : answered === false ? t.answeredNo : ""}
      </p>
    </div>
  );
}

/** "Få en notifikation, når vi skriver nyt? [Ja tak] [Nej tak]" (D10). */
function PushQuestion({ onAnswer }: { onAnswer: (yes: boolean) => void }) {
  const t = useT(m);
  const { save } = useUpdateThetaNewsSettings();
  const answer = (yes: boolean) => {
    save({ push: yes });
    onAnswer(yes);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface-2 px-gutter py-2.5">
      <p className="min-w-0 flex-1 text-sm font-medium text-foreground">{t.askPush}</p>
      <div className="flex gap-2">
        <Button onClick={() => answer(true)}>{t.yes}</Button>
        <Button variant="outline" onClick={() => answer(false)}>{t.no}</Button>
      </div>
    </div>
  );
}

/**
 * Calls `onSeen` once the element has been at least half on screen for
 * `SEEN_AFTER_MS`. "Half" is half of the card, or half of the screen for a
 * card taller than two screens, which can never be half in view.
 */
function useSeenOnScreen(ref: RefObject<HTMLElement | null>, onSeen: () => void, enabled: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const half =
          entry.isIntersecting &&
          (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= window.innerHeight / 2);
        if (half && !timer) {
          timer = setTimeout(onSeen, SEEN_AFTER_MS);
        } else if (!half && timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [ref, onSeen, enabled]);
}
