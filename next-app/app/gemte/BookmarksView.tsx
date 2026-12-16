"use client";

import { useEffect, useRef, useState } from "react";
import { PostCard } from "@/components/PostCard";
import { SignInToSee } from "@/components/SignInToSee";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MyGroupsSearchField } from "@/components/PageLoading";
import { Loader } from "@/components/ui/Loading";
import { PAGE_TITLE } from "@/components/ui/PageHeader";
import { savedItemKey, useSaved } from "@/lib/hooks/useBookmarks";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/bookmarks";
import feed from "@/lib/i18n/messages/feed";
import { SavedCommentCard } from "./SavedCommentCard";

/**
 * GEMTE (OSO-2354): the saved posts and comments in one list, newest saved
 * first, a post as the feed draws it (the group tab on top) and a comment as
 * `SavedCommentCard`, more as the end comes into view, and a search over
 * both on top. Not polled (the list is the viewer's own doing); "Fjern fra
 * gemte" takes a row out at once (`useSetBookmarked`).
 */
export function BookmarksView() {
  const t = useT(m);
  const tf = useT(feed);
  useTitle(t.title);
  const signedIn = useSignedIn();
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const { data, isLoading, isError, isPlaceholderData, hasNextPage, isFetchingNextPage, fetchNextPage } = useSaved(q);
  const sentinel = useInfiniteScrollRef(hasNextPage, isFetchingNextPage, fetchNextPage);
  const entries = data?.pages.flatMap((page) => page.items) ?? [];
  // Nothing saved at all: no search to offer, only how to save something. A
  // new search's wait counts as searchable, so the field never unmounts under focus.
  const searchable = search !== "" || q !== "" || entries.length > 0 || isPlaceholderData;
  // The answer for `q` itself, not the last search's list shown while it comes.
  const settled = !isLoading && !isPlaceholderData && !isError;
  // A search that found nothing: said in the list's place, not as "nothing saved".
  const noMatches = q !== "" && entries.length === 0 && settled;

  /**
   * WHAT A SEARCH FOUND, READ OUT ONCE PER SEARCH, when its answer lands: not
   * again as more pages come or a row is taken off meanwhile. `nth` keys the
   * text, so a second search finding as many is a new node, read out too.
   */
  const [said, setSaid] = useState<{ q: string; text: string; nth: number } | null>(null);
  if (q === "" ? said !== null : settled && said?.q !== q) {
    setSaid(
      q === ""
        ? null
        : { q, text: entries.length > 0 ? t.found(entries.length, hasNextPage) : t.noMatches(q), nth: (said?.nth ?? 0) + 1 },
    );
  }

  /**
   * A ROW TAKEN OFF THE LIST TAKES ITS ⋮ WITH IT, and focus with it to the
   * top of the page (WCAG 2.4.3). So focus goes on to the next row, or the
   * one before when it was the last, or the heading when none is left. Only
   * when focus was IN that row (`focused`) and fell to the page with it: a
   * row that leaves on a re-read while you scroll or tap elsewhere moves
   * nothing, and the page does not jump. A row is `savedItemKey`: a post's
   * and a comment's ids never meet, but the key says which.
   */
  const rows = useRef(new Map<string, HTMLElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<string[]>([]);
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const before = shown.current;
    const now = new Set((data?.pages ?? []).flatMap((page) => page.items.map(savedItemKey)));
    shown.current = [...now];
    const left = focused.current;
    if (left === null || now.has(left) || !before.includes(left)) return;
    focused.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const gone = before.indexOf(left);
    const next =
      before.slice(gone + 1).find((key) => now.has(key)) ?? before.slice(0, gone).reverse().find((key) => now.has(key));
    if (next !== undefined) rows.current.get(next)?.focus();
    else heading.current?.focus();
  }, [data]);
  const row = (key: string) => ({
    ref: (el: HTMLElement | null) => {
      if (el) rows.current.set(key, el);
      else rows.current.delete(key);
    },
    onFocusCapture: () => {
      focused.current = key;
    },
    onBlurCapture: (e: React.FocusEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      // Still on the page after the blur: focus went elsewhere. Gone with it:
      // the row was taken off, and the effect above hands focus on.
      queueMicrotask(() => {
        if (focused.current === key && rows.current.get(key)?.isConnected) focused.current = null;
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
        {!isLoading && searchable && (
          <div className="mb-4">
            <MyGroupsSearchField>
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                // Escape empties it, as the group search's does.
                onKeyDown={(e) => {
                  if (e.key === "Escape" && search !== "") setSearch("");
                }}
                placeholder={t.search}
                aria-label={t.search}
                // The server's own limit on `q`: a longer paste would be refused.
                maxLength={200}
                className="h-10 pl-9"
              />
            </MyGroupsSearchField>
          </div>
        )}
        {/* Always mounted, so a screen reader hears each answer as it lands. */}
        <p role="status" className="sr-only">
          {said && <span key={said.nth}>{said.text}</span>}
        </p>
        {isLoading || (entries.length === 0 && isPlaceholderData) ? (
          <Loader />
        ) : entries.length > 0 ? (
          <div className="space-y-4">
            {entries.map((item) => {
              const key = savedItemKey(item);
              return (
                <div
                  key={key}
                  {...row(key)}
                  tabIndex={-1}
                  className="rounded-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {item.kind === "post" ? <PostCard post={item.post} showGroup /> : <SavedCommentCard comment={item.comment} />}
                </div>
              );
            })}
            {hasNextPage && <div ref={sentinel} className="h-10" />}
            {isFetchingNextPage && <Loader fill={false} label={tf.loadingMore} className="py-4" />}
          </div>
        ) : noMatches ? (
          <Card className="p-6 text-center">
            <p className="text-sm text-muted-foreground">{t.noMatches(q)}</p>
          </Card>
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
