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

type PostId = FeedEntry["post"]["id"];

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
   * when focus was IN that card (`focused`) and fell to the page with it: a
   * card that leaves on a re-read while you scroll or tap elsewhere moves
   * nothing, and the page does not jump.
   */
  const cards = useRef(new Map<PostId, HTMLElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<PostId[]>([]);
  const focused = useRef<PostId | null>(null);
  useEffect(() => {
    const before = shown.current;
    const now = new Set((data?.pages ?? []).flatMap((page) => page.items.map((e) => e.post.id)));
    shown.current = [...now];
    const left = focused.current;
    if (left === null || now.has(left) || !before.includes(left)) return;
    focused.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const gone = before.indexOf(left);
    const next =
      before.slice(gone + 1).find((id) => now.has(id)) ?? before.slice(0, gone).reverse().find((id) => now.has(id));
    // The next card slides into the place of the one that left: no scroll needed.
    if (next !== undefined) cards.current.get(next)?.focus({ preventScroll: true });
    else heading.current?.focus();
  }, [data]);
  const card = (id: PostId) => ({
    ref: (el: HTMLElement | null) => {
      if (el) cards.current.set(id, el);
      else cards.current.delete(id);
    },
    onFocusCapture: () => {
      focused.current = id;
    },
    onBlurCapture: (e: React.FocusEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      // Still on the page after the blur: focus went elsewhere. Gone with it:
      // the card was taken off, and the effect above hands focus on.
      queueMicrotask(() => {
        if (focused.current === id && cards.current.get(id)?.isConnected) focused.current = null;
      });
    },
  });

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
                {...card(entry.post.id)}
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
