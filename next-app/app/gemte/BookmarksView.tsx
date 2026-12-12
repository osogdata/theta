"use client";

import { PostCard } from "@/components/PostCard";
import { SignInToSee } from "@/components/SignInToSee";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { PageHeader } from "@/components/ui/PageHeader";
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

  return (
    <div className="min-h-below-header bg-ground">
      <div className="max-w-2xl mx-auto p-4">
        {/* In the app the WebView's own header says it. */}
        <PageHeader title={t.title} titleClassName="native:sr-only" />
        {isLoading ? (
          <Loader />
        ) : entries.length > 0 ? (
          <div className="space-y-4">
            {entries.map((entry) => (
              <PostCard key={entry.post.id} post={entry.post} showGroup />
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
