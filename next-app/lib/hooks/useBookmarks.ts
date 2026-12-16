"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import type { components, Page } from "@theta/api-client";
import { thetaApi, pageOf } from "@/lib/api/theta";
import { setBookmarked } from "@/lib/api/posts";
import { patchCommentEverywhere, patchPostEverywhere } from "@/lib/patchPostCan";
import { showNotice } from "@/lib/notice";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/bookmarks";
import { retryUnlessRefused } from "./queryRetry";
import { postKey } from "./useFeedItem";
import { homeFeedKey } from "./useHomeFeed";
import { eventPostsPrefix } from "./useEvents";
import { commentsKey } from "./useComments";

export type SavedItem = components["schemas"]["SavedItem"];

/** Every search's list; `savedKey` + the search is one of them. */
export const savedKey = ["v1", "saved"];

type SavedPages = InfiniteData<Page<SavedItem>, string | null>;

/** A row's own key: a post and a comment are both rows of `posts`, but say which. */
export function savedItemKey(item: SavedItem): string {
  return item.kind === "post" ? `post:${item.post.id}` : `comment:${item.comment.id}`;
}

/**
 * GEMTE, `GET /me/saved`: the viewer's saved posts and comments in one list,
 * newest saved first, kept to what `q` finds (the text or the author's name).
 * A cursor belongs to its search, so the search is in the key. The list under
 * a new search keeps the last one on screen until it lands. Not pollable: a
 * save anywhere invalidates it (`useSetBookmarked`).
 */
export function useSaved(q: string) {
  return useInfiniteQuery({
    queryKey: [...savedKey, q],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      thetaApi.http
        .GET("/me/saved", {
          params: { query: { ...(pageParam ? { cursor: pageParam } : {}), ...(q ? { q } : {}) } },
        })
        .then(pageOf<SavedItem>),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    placeholderData: keepPreviousData,
    retry: retryUnlessRefused,
  });
}

/** Where an unsaved row stood in one list, so a failure puts back that one entry. */
interface Removed {
  queryKey: QueryKey;
  entry: SavedItem;
  page: number;
  index: number;
}

/**
 * "Gem opslag" / "Gem kommentar" / "Fjern fra gemte" on a ⋮. The label flips
 * at once in every cached copy, and an unsaved row leaves every list at once;
 * a failure puts back that flag (`!on`: the caller sends the opposite of what
 * it shows) and the row where it stood, and nothing else (the list may have
 * moved meanwhile). The notices are said here rather than by the caller: on
 * `/gemte` the row that asked is gone before the answer comes.
 *
 * A comment is saved with its thread's root (`comment`): the thread and the
 * post are what to read again.
 */
export function useSetBookmarked(id: number, comment?: { rootId: number }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const key = comment ? `comment:${id}` : `post:${id}`;
  const postId = comment ? comment.rootId : id;
  // A comment's flag is read again from its thread and its post; a feed card's
  // preview keeps the optimistic patch until its own next read.
  const touched = comment
    ? [postKey(postId), commentsKey(postId)]
    : [postKey(postId), homeFeedKey, ["v1", "group-posts"], eventPostsPrefix];
  const patch = (on: boolean) =>
    comment
      ? patchCommentEverywhere(queryClient, id, { isBookmarked: on })
      : patchPostEverywhere(queryClient, id, { isBookmarked: on });
  return useMutation({
    mutationFn: (on: boolean) => setBookmarked(id, on),
    onMutate: async (on) => {
      // A read already on its way would bring the old flag, or the row, back.
      await Promise.all([savedKey, ...touched].map((queryKey) => queryClient.cancelQueries({ queryKey })));
      const removed: Removed[] = [];
      for (const [queryKey, list] of queryClient.getQueriesData<SavedPages>({ queryKey: savedKey })) {
        for (const [p, page] of (list?.pages ?? []).entries()) {
          const index = page.items.findIndex((e) => savedItemKey(e) === key);
          if (index >= 0) {
            removed.push({ queryKey, entry: page.items[index]!, page: p, index });
            break;
          }
        }
      }
      patch(on);
      if (!on) {
        for (const { queryKey } of removed) {
          queryClient.setQueryData<SavedPages>(queryKey, (list) =>
            list && {
              ...list,
              pages: list.pages.map((page) => ({ ...page, items: page.items.filter((e) => savedItemKey(e) !== key) })),
            },
          );
        }
      }
      return { removed: on ? [] : removed };
    },
    onSuccess: (_none, on) => showNotice(on ? t.saved : t.removed),
    onError: (_error, on, context) => {
      for (const removed of context?.removed ?? []) {
        queryClient.setQueryData<SavedPages>(removed.queryKey, (list) => {
          if (!list || list.pages.some((page) => page.items.some((e) => savedItemKey(e) === key))) return list;
          const at = Math.min(removed.page, list.pages.length - 1);
          return {
            ...list,
            pages: list.pages.map((page, p) =>
              p === at ? { ...page, items: [...page.items.slice(0, removed.index), removed.entry, ...page.items.slice(removed.index)] } : page,
            ),
          };
        });
      }
      patch(!on);
      showNotice(comment ? (on ? t.commentFailed : t.commentRemoveFailed) : on ? t.failed : t.removeFailed);
    },
    // A feed read that crossed the write may have brought the old flag back.
    onSettled: () => {
      for (const queryKey of [savedKey, ...touched]) void queryClient.invalidateQueries({ queryKey });
    },
  });
}
