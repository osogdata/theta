"use client";

import Link from "next/link";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { useMarkThetaNewsSeen, useThetaNewsTop } from "@/lib/hooks/useThetaNews";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * "NYT FRA THETA: <OVERSKRIFT> →", A SLIM VIOLET CARD AT THE TOP OF THE FEED
 * (OSO-2326 v2). Never the article itself: one line that opens it, and an ×
 * that closes the card. Either one is `POST /theta-news/seen`, and the card
 * stays away until a newer article comes (the server's rule, at most 7 days).
 *
 * From its own endpoint (`GET /theta-news/top`), never inside `/feed`.
 * The link only sends the write: the card stays drawn while the article
 * loads, and the article page takes it out of the cache when it opens, so the
 * feed does not jump under the tap. The × takes it away at once.
 */
export function ThetaNewsFeedCard() {
  const t = useT(m);
  const { data } = useThetaNewsTop();
  const markSeen = useMarkThetaNewsSeen();
  const post = data?.post ?? null;
  if (!post) return null;
  return (
    <div
      data-testid="theta-news-card"
      className="flex items-stretch rounded-card border border-primary bg-primary-muted text-primary-muted-foreground"
    >
      <Link
        href={`${THETA_NEWS_PATH}/${post.id}`}
        onClick={() => markSeen(post.id, { keepCard: true })}
        className={`flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-l-card px-gutter py-2 text-sm hover:underline ${FOCUS}`}
      >
        <span className="min-w-0 truncate">
          <span className="font-semibold">{t.slimLabel}</span> {post.headline}
        </span>
        <span aria-hidden="true" className="shrink-0">
          →
        </span>
      </Link>
      <button
        type="button"
        onClick={() => markSeen(post.id)}
        aria-label={t.closeCard(post.headline)}
        className={`flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-r-card hover:bg-surface ${BUTTON_EDGE} ${FOCUS}`}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
      </button>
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
