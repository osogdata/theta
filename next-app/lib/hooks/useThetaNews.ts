"use client";

import { useCallback, useEffect, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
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
 * THE SLIM FEED CARD (v2): `{ id, headline, publishAt }` or `null`. Not
 * refetched on focus or reconnect: a card the member is about to tap must not
 * be swapped under their finger.
 */
export function useThetaNewsTop() {
  const { data: user } = useCurrentUser();
  return useQuery({
    queryKey: thetaNewsTopKey,
    queryFn: fetchThetaNewsTop,
    enabled: !!user,
    retry: retryUnlessRefused,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/**
 * The article was opened, or its card closed: the server's next answer is no
 * card, so the cache says so at once, and the feed drawn again (back from the
 * article, say) does not show it and then take it away.
 */
export function dropSeenFromTop(queryClient: QueryClient, postId: number) {
  queryClient.setQueryData<ThetaNewsTop>(thetaNewsTopKey, (top) =>
    top?.post?.id === postId ? { ...top, post: null } : top,
  );
}

/** Articles whose seen this page has sent: the card's link and the article page's mount are one write. */
const seenSent = new Set<number>();

/**
 * `POST /theta-news/seen` for one article, once per page load, and the card
 * out of the cache at once unless `keepCard` (the card's own link: it stays
 * drawn while the article loads, and the article page takes it out). Fire and
 * forget: a failed write only brings the card back on the next load.
 */
export function useMarkThetaNewsSeen() {
  const queryClient = useQueryClient();
  return useCallback(
    (postId: number, { keepCard = false }: { keepCard?: boolean } = {}) => {
      if (!keepCard) dropSeenFromTop(queryClient, postId);
      if (seenSent.has(postId)) return;
      seenSent.add(postId);
      markThetaNewsSeen(postId).catch(() => seenSent.delete(postId));
    },
    [queryClient],
  );
}

/** Opening an article counts as seeing it: signed in and published only. */
export function useSeenOnOpen(post: Pick<PostCard, "id" | "thetaNews"> | null | undefined) {
  const { data: user } = useCurrentUser();
  const markSeen = useMarkThetaNewsSeen();
  const id = post?.id ?? null;
  const published = post?.thetaNews?.published === true;
  const signedIn = !!user;
  useEffect(() => {
    if (signedIn && id != null && published) markSeen(id);
  }, [signedIn, id, published, markSeen]);
}

/** The member's two switches: "Notifikationer om nyheder" and "Vis i mit feed". */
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
 * Each write rolls back and settles only ITS OWN fields: two switches flipped
 * quickly are two writes, and the first one failing or answering must not
 * undo the second one's value on screen.
 *
 * `pushHere` is whether THIS browser can show a push at all: "no" refused
 * here, "unsupported" (iPhone Safari outside the home screen, say), "yes"
 * otherwise, the app included, which pushes natively. The answer is kept
 * either way; the caller says the truth about this browser.
 */
export function useUpdateThetaNewsSettings() {
  const queryClient = useQueryClient();
  const push = usePushSubscription();
  const inApp = useInNativeShell();
  // Not the mutation's own `isError`, which is the LAST write's: a first
  // write failing under a second one that went through is still said.
  const [failed, setFailed] = useState(false);
  const mutation = useMutation({
    mutationFn: updateThetaNewsSettings,
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: thetaNewsSettingsKey });
      const before = queryClient.getQueryData<ThetaNewsSettings>(thetaNewsSettingsKey);
      if (before) queryClient.setQueryData<ThetaNewsSettings>(thetaNewsSettingsKey, { ...before, ...change });
      return { before };
    },
    onError: (_error, change, context) => {
      setFailed(true);
      const before = context?.before;
      if (!before) return;
      // Back only where the screen still shows this write's value.
      queryClient.setQueryData<ThetaNewsSettings>(thetaNewsSettingsKey, (now) => {
        if (!now) return now;
        const next = { ...now };
        if (change.push !== undefined && now.push === change.push) next.push = before.push;
        if (change.inFeed !== undefined && now.inFeed === change.inFeed) next.inFeed = before.inFeed;
        return next;
      });
    },
    onSuccess: (settings, change) => {
      queryClient.setQueryData<ThetaNewsSettings>(thetaNewsSettingsKey, (now) => ({
        ...(now ?? settings),
        ...(change.push !== undefined ? { push: settings.push } : {}),
        ...(change.inFeed !== undefined ? { inFeed: settings.inFeed } : {}),
      }));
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
    setFailed(false);
    mutation.mutate(change);
  };
  const pushHere: "yes" | "no" | "unsupported" =
    inApp || push.loading ? "yes" : !push.supported ? "unsupported" : push.permission === "denied" ? "no" : "yes";
  return { save, isError: failed, isPending: mutation.isPending, pushHere };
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

/** Headline or time (D13). The body is `PATCH /posts/{id}`, the post editor's. */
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
