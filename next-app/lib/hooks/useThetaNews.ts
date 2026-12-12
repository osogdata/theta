"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import type { Page, PostCard } from "@theta/api-client";
import {
  createThetaNews,
  deleteThetaNews,
  fetchThetaNews,
  fetchThetaNewsAudience,
  fetchThetaNewsSettings,
  fetchThetaNewsTop,
  markThetaNewsSeen,
  updateThetaNews,
  updateThetaNewsSettings,
  type CreateThetaNewsInput,
  type ThetaNewsSettings,
  type ThetaNewsTop,
  type UpdateThetaNewsInput,
} from "@/lib/api/thetaNews";
import { useCurrentUser } from "./useCurrentUser";
import { usePushSubscription } from "./usePushSubscription";
import { useInNativeShell } from "@/lib/nativeBridge";
import { retryUnlessRefused } from "./queryRetry";
import { postKey } from "./useFeedItem";

/**
 * "NYHEDER FRA THETA" (OSO-2326), one hook per resource. Every key starts
 * `["v1", "theta-news"]`, so a write that changes the blog invalidates the
 * whole of it, the feed card included; the member's switches are their own
 * (`["v1", "me", "theta-news"]`), read by `/om/nyheder` and Indstillinger ›
 * Notifikationer alike, so the two pages stay in step.
 */
export const thetaNewsKey = ["v1", "theta-news"] as const;
const listKey = [...thetaNewsKey, "list"] as const;
export const thetaNewsTopKey = [...thetaNewsKey, "top"] as const;
const audienceKey = [...thetaNewsKey, "audience"] as const;
export const thetaNewsSettingsKey = ["v1", "me", "theta-news"] as const;

/** The blog's posts, newest first, seeded with the server's first page. */
export function useThetaNewsList(seed?: Page<PostCard> | null) {
  return useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchThetaNews(pageParam),
    getNextPageParam: (last: Page<PostCard>) => (last.hasMore ? last.nextCursor : undefined),
    retry: retryUnlessRefused,
    ...(seed
      ? { initialData: { pages: [seed], pageParams: [null] } as InfiniteData<Page<PostCard>, string | null> }
      : {}),
  });
}

/**
 * THE FEED CARD (D8). Not refetched on focus: the member is reading it, and a
 * card they have just seen would vanish under them. It goes on the next load,
 * which is when `seen` has its effect (`useMarkThetaNewsSeen` only marks the
 * answer stale).
 */
export function useThetaNewsTop() {
  const { data: user } = useCurrentUser();
  return useQuery({
    queryKey: thetaNewsTopKey,
    queryFn: fetchThetaNewsTop,
    enabled: !!user,
    retry: retryUnlessRefused,
    refetchOnWindowFocus: false,
  });
}

/**
 * The card was on screen, or its page was opened: once per post per visit.
 * The card is not taken away now (it is being read); it is not there on the
 * next load.
 */
export function useMarkThetaNewsSeen(post: Pick<PostCard, "id" | "thetaNews"> | null | undefined) {
  const queryClient = useQueryClient();
  const { data: user } = useCurrentUser();
  const sent = useRef<number | null>(null);
  const mark = useMutation({
    mutationFn: markThetaNewsSeen,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: thetaNewsTopKey, refetchType: "none" }),
  });
  const { mutate } = mark;
  const id = post?.id ?? null;
  const published = post?.thetaNews?.published === true;
  const signedIn = !!user;
  return useCallback(() => {
    if (!signedIn || id == null || !published || sent.current === id) return;
    sent.current = id;
    mutate(id);
  }, [signedIn, id, published, mutate]);
}

/** Opening a Nyt post's own page counts as seeing it (D8). */
export function useSeenOnOpen(post: Pick<PostCard, "id" | "thetaNews"> | null | undefined) {
  const markSeen = useMarkThetaNewsSeen(post);
  useEffect(() => markSeen(), [markSeen]);
}

/** The member's two switches (D9, D10, D12). */
export function useThetaNewsSettings() {
  const { data: user } = useCurrentUser();
  return useQuery({
    queryKey: thetaNewsSettingsKey,
    queryFn: fetchThetaNewsSettings,
    enabled: !!user,
    retry: retryUnlessRefused,
  });
}

/**
 * Write one or both switches. Turning the push on goes through this browser's
 * web push subscription as every other notification does (`usePushSubscription`,
 * the browser's own question) unless it is already on here, was refused here,
 * or this is the app, which pushes natively. Asked IN the click, before any
 * await, or Safari no longer counts it as the member's own gesture.
 *
 * Either push answer also takes the feed card's question away (D10) without
 * reading the card again, which could take the card itself away mid-read.
 */
export function useUpdateThetaNewsSettings() {
  const queryClient = useQueryClient();
  const push = usePushSubscription();
  const inApp = useInNativeShell();
  const mutation = useMutation({
    mutationFn: updateThetaNewsSettings,
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: thetaNewsSettingsKey });
      const before = queryClient.getQueryData<ThetaNewsSettings>(thetaNewsSettingsKey);
      if (before) queryClient.setQueryData<ThetaNewsSettings>(thetaNewsSettingsKey, { ...before, ...change });
      return { before };
    },
    onError: (_error, _change, context) => {
      if (context?.before) queryClient.setQueryData(thetaNewsSettingsKey, context.before);
    },
    onSuccess: (settings, change) => {
      queryClient.setQueryData(thetaNewsSettingsKey, settings);
      if (change.push !== undefined) {
        queryClient.setQueryData<ThetaNewsTop>(thetaNewsTopKey, (top) => (top ? { ...top, askPush: false } : top));
      }
      if (change.inFeed !== undefined) void queryClient.invalidateQueries({ queryKey: thetaNewsTopKey });
    },
  });
  const save = (change: { push?: boolean; inFeed?: boolean }) => {
    if (
      change.push === true &&
      !inApp &&
      push.supported &&
      !push.subscribed &&
      push.permission !== "denied" &&
      !push.loading
    ) {
      void push.subscribe();
    }
    mutation.mutate(change);
  };
  return { save, isError: mutation.isError, isPending: mutation.isPending };
}

/** "Udgiv og send til N" (D13). Site admins only; read when the confirm opens. */
export function useThetaNewsAudience(enabled: boolean) {
  return useQuery({
    queryKey: audienceKey,
    queryFn: fetchThetaNewsAudience,
    enabled,
    staleTime: 0,
    retry: retryUnlessRefused,
  });
}

function useBlogWrite<V>(mutationFn: (v: V) => Promise<unknown>, postIdOf?: (v: V) => number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: thetaNewsKey });
      if (postIdOf) void queryClient.invalidateQueries({ queryKey: postKey(postIdOf(variables)) });
    },
  });
}

export function useCreateThetaNews() {
  return useBlogWrite((input: CreateThetaNewsInput) => createThetaNews(input));
}

/** Headline, time or closed comments (D13). The body is the post's own edit. */
export function useUpdateThetaNews() {
  return useBlogWrite(
    ({ id, change }: { id: number; change: UpdateThetaNewsInput }) => updateThetaNews(id, change),
    (v) => v.id,
  );
}

/** Deleting a post takes its card away everywhere (D13). */
export function useDeleteThetaNews() {
  return useBlogWrite((id: number) => deleteThetaNews(id), (id) => id);
}
