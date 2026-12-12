"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { FeedEntry, Page } from "@theta/api-client";
import { thetaApi, pageOf } from "@/lib/api/theta";
import { setBookmarked } from "@/lib/api/posts";
import { patchPostEverywhere } from "@/lib/patchPostCan";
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

/**
 * "Gem opslag" / "Fjern fra gemte" on a post's ⋮. The label flips at once in
 * every cached copy of the post, and an unsaved post leaves the list at once;
 * a failure puts both back. The notices are said here rather than by the
 * caller: on `/gemte` the card that asked is gone before the answer comes.
 */
export function useSetBookmarked(postId: number) {
  const t = useT(m);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => setBookmarked(postId, on),
    onMutate: async (on) => {
      // A list read already on its way would put the card back.
      await queryClient.cancelQueries({ queryKey: bookmarksKey });
      const list = queryClient.getQueryData<BookmarkPages>(bookmarksKey);
      patchPostEverywhere(queryClient, postId, { isBookmarked: on });
      if (!on && list) {
        queryClient.setQueryData<BookmarkPages>(bookmarksKey, {
          ...list,
          pages: list.pages.map((page) => ({ ...page, items: page.items.filter((e) => e.post.id !== postId) })),
        });
      }
      return { list };
    },
    onSuccess: (_none, on) => showNotice(on ? t.saved : t.removed),
    onError: (_error, on, context) => {
      patchPostEverywhere(queryClient, postId, { isBookmarked: !on });
      if (context?.list) queryClient.setQueryData(bookmarksKey, context.list);
      showNotice(t.failed);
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
