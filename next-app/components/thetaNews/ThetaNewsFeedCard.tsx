"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PostCard } from "@/components/PostCard";
import { Button } from "@/components/ui/Button";
import {
  dropSeenFromTop,
  useMarkThetaNewsSeen,
  useThetaNewsTop,
  useUpdateThetaNewsSettings,
} from "@/lib/hooks/useThetaNews";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import { usePushHereHint } from "./pushHint";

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
  const queryClient = useQueryClient();
  const { data } = useThetaNewsTop();
  const post = data?.post ?? null;
  const markSeen = useMarkThetaNewsSeen(post);
  // The post this card counted as seen: it stays while it is read, and goes
  // from the cache when the card goes, so the feed is not drawn with it again.
  const seen = useRef<number | null>(null);
  const onSeen = useCallback(() => {
    if (post) seen.current = post.id;
    markSeen();
  }, [post, markSeen]);
  useEffect(
    () => () => {
      if (seen.current != null) dropSeenFromTop(queryClient, seen.current);
    },
    [queryClient],
  );
  const ref = useRef<HTMLDivElement>(null);
  useSeenOnScreen(ref, onSeen, post != null);
  const [answered, setAnswered] = useState<boolean | null>(null);
  const { save, isError, pushHere } = useUpdateThetaNewsSettings();
  const hint = usePushHereHint(pushHere);

  // The answered row goes; focus goes to the top of the same card, not to the page's start.
  useEffect(() => {
    if (answered !== null) ref.current?.querySelector<HTMLElement>("a[href]")?.focus();
  }, [answered]);

  if (!post) return null;
  // A write that failed asks again, with why: the answer was not kept.
  const asking = !!data?.askPush && (answered === null || isError);
  const banner = asking ? (
    <PushQuestion
      error={isError ? t.switchFailed : null}
      onAnswer={(yes) => {
        save({ push: yes });
        setAnswered(yes);
      }}
    />
  ) : answered === true && hint ? (
    <p className="border-b border-border bg-surface-2 px-gutter py-2.5 text-sm text-foreground">{hint}</p>
  ) : null;
  const said = answered === null || isError ? "" : answered ? t.answeredYes : t.answeredNo;
  return (
    <div ref={ref} data-testid="theta-news-card">
      <PostCard post={post} showGroup banner={banner} />
      <p role="status" className="sr-only">
        {said && answered && hint ? `${said}. ${hint}` : said}
      </p>
    </div>
  );
}

/**
 * The feed draws its slot once its reads have settled, so nothing lands above
 * it later (`FeedClient`'s no-jump rule). Settled = this card's read answered,
 * or not asked (signed out), or failed once: a slow or failing read must not
 * hold back a new member's welcome posts while it retries.
 */
export function useThetaNewsCardSettled(): boolean {
  const top = useThetaNewsTop();
  return !top.isLoading || top.failureCount > 0;
}

/** "Få en notifikation, når vi skriver nyt? [Ja tak] [Nej tak]" (D10). 44px buttons, as a finger needs. */
function PushQuestion({ onAnswer, error }: { onAnswer: (yes: boolean) => void; error: string | null }) {
  const t = useT(m);
  return (
    <div className="border-b border-border bg-surface-2 px-gutter py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-sm font-medium text-foreground">{t.askPush}</p>
        <div className="flex gap-2">
          <Button className="min-h-11" onClick={() => onAnswer(true)}>
            {t.yes}
          </Button>
          <Button className="min-h-11" variant="outline" onClick={() => onAnswer(false)}>
            {t.no}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="pt-2 text-sm text-destructive">
          {error}
        </p>
      )}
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
    let half = false;
    // Only a page in front counts: a tab in the background is not being read.
    const update = () => {
      const counting = half && document.visibilityState === "visible";
      if (counting && !timer) {
        timer = setTimeout(onSeen, SEEN_AFTER_MS);
      } else if (!counting && timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        half =
          entry.isIntersecting &&
          (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= window.innerHeight / 2);
        update();
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    observer.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      if (timer) clearTimeout(timer);
    };
  }, [ref, onSeen, enabled]);
}
