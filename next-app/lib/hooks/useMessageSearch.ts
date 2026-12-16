"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { searchMessages, type MessageSearchHit } from "@/lib/api/messages";
import { MESSAGE_SEARCH_MIN, searchWords } from "@/lib/messageSearch";
import { retrySearch } from "@/lib/hooks/queryRetry";

/**
 * SEARCH IN MESSAGE TEXT (OSO-815): the viewer's messages holding `q`, newest
 * first. The server looks through a bounded stretch per ask; `searchFurther`
 * asks for the next one ("Søg længere tilbage"), never by itself. Not polled.
 */
/** Every message search; a write to any conversation invalidates it. */
export const messageSearchKey = ["v1", "message-search"] as const;

export function useMessageSearch(q: string, enabled = true) {
  const words = searchWords(q);
  const on = enabled && words.length >= MESSAGE_SEARCH_MIN;
  const query = useInfiniteQuery({
    queryKey: [...messageSearchKey, words],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => searchMessages(words, pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    enabled: on,
    // Always asked afresh: a message just sent or received must be findable.
    staleTime: 0,
    gcTime: 60_000,
    retry: retrySearch,
    refetchOnWindowFocus: false,
  });
  // Off (too few letters, or "Ulæste"): nothing found, even with an earlier search still cached.
  const hits: MessageSearchHit[] = on ? (query.data?.pages.flatMap((p) => p.items) ?? []) : [];
  const tryAgain = () => void query.refetch();
  return {
    on,
    words,
    hits,
    loading: on && query.isLoading,
    failed: on && query.isError && hits.length === 0,
    hasMore: on && !!query.hasNextPage,
    /** "Søg længere tilbage" failed: said beside the button, which tries again. */
    furtherFailed: on && query.isFetchNextPageError,
    searchingFurther: query.isFetchingNextPage,
    searchFurther: () => void query.fetchNextPage(),
    retry: tryAgain,
  };
}

export type MessageSearch = ReturnType<typeof useMessageSearch>;
