"use client";

import { useEffect, useRef } from "react";
import type { FeedEntry } from "@theta/api-client";
import { PostCard } from "@/components/PostCard";
import { SignInToSee } from "@/components/SignInToSee";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { PAGE_TITLE } from "@/components/ui/PageHeader";
import { useBookmarks } from "@/lib/hooks/useBookmarks";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/bookmarks";
import feed from "@/lib/i18n/messages/feed";

/**
 * The saved posts as the feed draws them: the same cards, the group tab on
 * top, more as the end comes into view. Not polled (the list is the viewer's
 * own doing); "Fjern fra gemte" takes a card out at once (`useSetBookmarked`).
 */
export function BookmarksView() {
  const t = useT(m);
  const tf = useT(feed);
  useTitle(t.title);
  const signedIn = useSignedIn();
  const { data, isLoading, isError, hasNextPage, isFetchingNextPage, fetchNextPage } = useBookmarks();
  const sentinel = useInfiniteScrollRef(hasNextPage, isFetchingNextPage, fetchNextPage);
  const entries = data?.pages.flatMap((page) => page.items) ?? [];

  /**
   * A CARD TAKEN OFF THE LIST TAKES ITS ⋮ WITH IT, and focus with it to the
   * top of the page (WCAG 2.4.3). So focus goes on to the next card, or the
   * one before when it was the last, or the heading when none is left. Only
   * when focus was lost: a card that leaves because of a re-read while you
   * are elsewhere on the page moves nothing.
   */
  const cards = useRef(new Map<FeedEntry["post"]["id"], HTMLElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<FeedEntry["post"]["id"][]>([]);
  useEffect(() => {
    const before = shown.current;
    const now = new Set((data?.pages ?? []).flatMap((page) => page.items.map((e) => e.post.id)));
    shown.current = [...now];
    const gone = before.findIndex((id) => !now.has(id));
    const active = document.activeElement;
    if (gone < 0 || (active && active !== document.body)) return;
    const next =
      before.slice(gone + 1).find((id) => now.has(id)) ?? before.slice(0, gone).reverse().find((id) => now.has(id));
    (next === undefined ? heading.current : cards.current.get(next))?.focus();
  }, [data]);
  const card = (id: FeedEntry["post"]["id"]) => (el: HTMLElement | null) => {
    if (el) cards.current.set(id, el);
    else cards.current.delete(id);
  };

  return (
    <div className="min-h-below-header bg-ground">
      <div className="max-w-2xl mx-auto p-4">
        {/* In the app the WebView's own header says it. */}
        <h1 ref={heading} tabIndex={-1} className={`${PAGE_TITLE} mb-4 outline-none native:sr-only`}>
          {t.title}
        </h1>
        {isLoading ? (
          <Loader />
        ) : entries.length > 0 ? (
          <div className="space-y-4">
            {entries.map((entry) => (
              <div
                key={entry.post.id}
                ref={card(entry.post.id)}
                tabIndex={-1}
                className="rounded-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <PostCard post={entry.post} showGroup />
              </div>
            ))}
            {hasNextPage && <div ref={sentinel} className="h-10" />}
            {isFetchingNextPage && <Loader fill={false} label={tf.loadingMore} className="py-4" />}
          </div>
        ) : (
          <Card className="p-6 text-center">
            {/* A failed read is not an empty one: an expired session's 401 most often. */}
            {isError && signedIn === false ? (
              <SignInToSee what={t.signInToSeeWhat} className="py-0" />
            ) : isError ? (
              <>
                <p className="text-sm font-medium text-foreground">{t.loadFailed}</p>
                <p className="text-sm text-muted-foreground mt-1">{tf.reloadHint}</p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t.empty}</p>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
