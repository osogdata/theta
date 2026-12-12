"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { FeedEntry, Page } from "@theta/api-client";
import { thetaApi, pageOf } from "@/lib/api/theta";
import { setBookmarked } from "@/lib/api/posts";
import { cachedBookmarked, patchPostEverywhere } from "@/lib/patchPostCan";
import { showNotice } from "@/lib/notice";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/bookmarks";
import { retryUnlessRefused } from "./queryRetry";
import { postKey } from "./useFeedItem";
import { homeFeedKey } from "./useHomeFeed";
import { eventPostsPrefix } from "./useEvents";

export const bookmarksKey = ["v1", "bookmarks"];

type BookmarkPages = InfiniteData<Page<FeedEntry>, string | null>;

/**
 * GEMTE OPSLAG, `GET /me/bookmarks`: the viewer's saved posts as the feed's
 * own entries, newest saved first. Not pollable, so no `?ifChanged=` and no
 * interval: a save anywhere invalidates it (`useSetBookmarked`).
 */
export function useBookmarks() {
  return useInfiniteQuery({
    queryKey: bookmarksKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      thetaApi.http
        .GET("/me/bookmarks", { params: { query: pageParam ? { cursor: pageParam } : {} } })
        .then(pageOf<FeedEntry>),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    retry: retryUnlessRefused,
  });
}

/** Where an unsaved post stood in the list, so a failure puts back that one entry. */
interface Removed {
  entry: FeedEntry;
  page: number;
  index: number;
}

/**
 * "Gem opslag" / "Fjern fra gemte" on a post's ⋮. The label flips at once in
 * every cached copy of the post, and an unsaved post leaves the list at once;
 * a failure puts back that post's flag as it was and its entry where it
 * stood, and nothing else (the list may have moved meanwhile). The notices
 * are said here rather than by the caller: on `/gemte` the card that asked
 * is gone before the answer comes.
 */
export function useSetBookmarked(postId: number) {
  const t = useT(m);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => setBookmarked(postId, on),
    onMutate: async (on) => {
      // A read already on its way would bring the old flag, or the card, back.
      await Promise.all(
        [bookmarksKey, postKey(postId), homeFeedKey, ["v1", "group-posts"]].map((queryKey) =>
          queryClient.cancelQueries({ queryKey }),
        ),
      );
      const was = cachedBookmarked(queryClient, postId) ?? !on;
      const list = queryClient.getQueryData<BookmarkPages>(bookmarksKey);
      let removed: Removed | null = null;
      for (const [p, page] of (list?.pages ?? []).entries()) {
        const index = page.items.findIndex((e) => e.post.id === postId);
        if (index >= 0) {
          removed = { entry: page.items[index]!, page: p, index };
          break;
        }
      }
      patchPostEverywhere(queryClient, postId, { isBookmarked: on });
      if (!on && list && removed) {
        queryClient.setQueryData<BookmarkPages>(bookmarksKey, {
          ...list,
          pages: list.pages.map((page) => ({ ...page, items: page.items.filter((e) => e.post.id !== postId) })),
        });
      }
      return { was, removed };
    },
    onSuccess: (_none, on) => showNotice(on ? t.saved : t.removed),
    onError: (_error, on, context) => {
      const removed = context?.removed;
      if (removed) {
        queryClient.setQueryData<BookmarkPages>(bookmarksKey, (list) => {
          if (!list || list.pages.some((page) => page.items.some((e) => e.post.id === postId))) return list;
          const at = Math.min(removed.page, list.pages.length - 1);
          return {
            ...list,
            pages: list.pages.map((page, p) =>
              p === at ? { ...page, items: [...page.items.slice(0, removed.index), removed.entry, ...page.items.slice(removed.index)] } : page,
            ),
          };
        });
      }
      patchPostEverywhere(queryClient, postId, { isBookmarked: context?.was ?? !on });
      showNotice(on ? t.failed : t.removeFailed);
    },
    // A feed read that crossed the write may have brought the old flag back.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: bookmarksKey });
      void queryClient.invalidateQueries({ queryKey: postKey(postId) });
      void queryClient.invalidateQueries({ queryKey: homeFeedKey });
      void queryClient.invalidateQueries({ queryKey: ["v1", "group-posts"] });
      void queryClient.invalidateQueries({ queryKey: eventPostsPrefix });
    },
  });
}
