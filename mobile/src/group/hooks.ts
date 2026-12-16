import { notifyManager, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { knownInLists } from "../knownInLists";
import { useIsFocused } from "expo-router";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import type { ViewToken } from "react-native";

import { useApi, useOnScreen } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import type { Group } from "../groups/api";
import { myGroupsKey } from "../groups/hooks";
import type { CardPost } from "../post/types";
import type { FeedSort } from "../post/api";

/** Everything the group page caches starts with this — one invalidation after a join or a leave. */
export const groupKey = (slug: string) => ["group", slug] as const;

/** A page of cards as the API sent them (the cache convention in src/post/hooks.ts). */
export type PostPage = { rows: CardPost[]; next: string | null };

export const noRetryOn404 = (n: number, e: unknown) => !(e instanceof ApiError && (e.status === 404 || e.status === 401)) && n < 2;

/** The group's document — the group page's header, and the post screen's `allowAnonymousPosts`. */
export function useGroup(slug: string | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  // A GROUP IN MINE GRUPPER IS ALREADY KNOWN (2026-10-22), or one in Udforsk's
  // list (2026-10-23): the list carries the same document, so its card shows
  // at once and only the posts under it wait — the web's `useV1Group`. It
  // counts as read when the list was.
  return useQuery({
    queryKey: groupKey(slug ?? ""),
    queryFn: async () => (await api.group(slug!)).data,
    enabled: !!slug,
    retry: noRetryOn404,
    // A pending applicant's copy is always stale (OSO-1475, the web's
    // `useV1Group`): it waits on somebody else's decision.
    staleTime: ({ state }) => (state.data?.viewerMembership?.status === "pending" ? 0 : 30_000),
    // Looked up when the query is made, not on every render.
    initialData: () => knownGroup(qc, slug)?.group,
    initialDataUpdatedAt: () => knownGroup(qc, slug)?.updatedAt,
  });
}

/**
 * After a join or a leave: the group's document, under the canonical `slug`
 * and the `routeRef` its page was opened with, awaited; Mine grupper and the
 * invitations under it (OSO-1511) behind it — not awaited, so a button's
 * spinner does not wait for that whole list.
 */
export function useMembershipRefresh(slug: string, routeRef: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: myGroupsKey });
    void qc.invalidateQueries({ queryKey: ["groups", "invited"] });
    // OSO-1524: joining ends a follow, and a follow is what this refreshes too.
    void qc.invalidateQueries({ queryKey: ["groups", "following"] });
    return Promise.all([
      qc.invalidateQueries({ queryKey: groupKey(slug) }),
      routeRef !== slug && qc.invalidateQueries({ queryKey: groupKey(routeRef) }),
    ]);
  };
}

/**
 * The group's document only if this phone already has it (read before, or in
 * Mine grupper or Udforsk), with no request and no query of its own: an Om
 * card's rows, which may be twenty (OSO-1537, the web's `useCachedGroup`). A
 * query per row would also count as a recent group and push the ones the
 * reader visited out of the offline snapshot (cache.ts).
 */
export function useKnownGroup(slug: string): Group | undefined {
  const qc = useQueryClient();
  const read = () => qc.getQueryData<Group>(groupKey(slug)) ?? knownGroup(qc, slug)?.group;
  // Batched as react-query's own useIsFetching: no update in the middle of another component's render.
  const subscribe = useCallback((onChange: () => void) => qc.getQueryCache().subscribe(notifyManager.batchCalls(onChange)), [qc]);
  return useSyncExternalStore(subscribe, read, read);
}

/** The group at `slug` from a list read before — Mine grupper, then Udforsk's — and when it was read. */
function knownGroup(qc: QueryClient, slug: string | undefined): { group: Group; updatedAt: number } | null {
  const mine = qc.getQueryData<Group[]>(myGroupsKey)?.find((g) => g.slug === slug);
  if (mine) return { group: mine, updatedAt: qc.getQueryState(myGroupsKey)?.dataUpdatedAt ?? 0 };
  const listed = knownInLists<Group>(qc, ["groups", "directory"], (g) => g.slug === slug);
  return listed && { group: listed.row, updatedAt: listed.updatedAt };
}

/** A group's posts in one order; "newest" keeps the key it always had, which the composer and the cards refresh by. */
export const groupPostsKey = (slug: string, sort: FeedSort = "newest") =>
  sort === "newest" ? [...groupKey(slug), "posts"] : [...groupKey(slug), "posts", sort];

/**
 * The group's posts, cursor-paged, pinned first (the server's order). Polled
 * with `ifChanged` per page like the web's `useV1GroupPosts`, and — as there —
 * only while one page is loaded: a reader deep in the list is not re-fetching
 * every page on a timer.
 */
export function useGroupPosts(slug: string, enabled: boolean, sort: FeedSort = "newest") {
  const api = useApi();
  const qc = useQueryClient();
  const onScreen = useOnScreen(useIsFocused());
  const states = useRef(new Map<string, string>());
  const pollMs = useRef(10_000);
  const key = groupPostsKey(slug, sort);
  return useInfiniteQuery({
    queryKey: key,
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<PostPage> => {
      // "Unchanged" answers with the page as it is CACHED now — reactions and
      // votes spliced into it since — not as it last arrived.
      const cached = qc.getQueryData<InfiniteData<PostPage, string>>(key);
      const had = cached?.pages[cached.pageParams.indexOf(pageParam)];
      const state = had ? states.current.get(`${sort}:${pageParam}`) : undefined;
      const res = await api.groupPosts(slug, { cursor: pageParam || undefined, ...(sort !== "newest" ? { sort } : {}), ...(state ? { ifChanged: state } : {}) });
      if (res.meta.pollAfterMs) pollMs.current = res.meta.pollAfterMs;
      if (res.meta.unchanged && had) return had;
      if (res.meta.state) states.current.set(`${sort}:${pageParam}`, res.meta.state);
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    enabled,
    retry: noRetryOn404,
    refetchInterval: (q) => (onScreen && (q.state.data?.pages.length ?? 0) <= 1 ? pollMs.current : false),
  });
}

/** Eight members, pictured ones first (OSO-765), for the facepile. Signed-in readers of the content only (OSO-695). */
export const groupChatKey = (slug: string) => [...groupKey(slug), "chat"] as const;

/**
 * The group's own chat (OSO-1016): its conversation once an admin has turned
 * it on — the Chat tab — and whether this viewer may (Faner). `null` from
 * a backend that has no such route.
 */
export function useGroupChat(slug: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: groupChatKey(slug),
    queryFn: async () => (await api.groupChat(slug).catch(() => null))?.data ?? null,
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useFacepile(slug: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: [...groupKey(slug), "facepile"],
    // An older backend 400s the unknown `sort`: fall back to join order rather than lose the row.
    queryFn: async () =>
      (
        await api.activeMembers(slug, { sort: "avatarFirst" }).catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 400) return api.activeMembers(slug);
          throw e;
        })
      ).data,
    enabled,
    retry: noRetryOn404,
  });
}

/** Om's "Administratorer" / "Moderatorer" — a sub-group's admins are often the parent's (`includeInherited`). */
export function useStaff(slug: string, role: "admin" | "moderator") {
  const api = useApi();
  return useQuery({
    queryKey: [...groupKey(slug), "staff", role],
    queryFn: async () => (await api.activeMembers(slug, { role, limit: 20, ...(role === "admin" ? { includeInherited: "true" as const } : {}) })).data,
    retry: noRetryOn404,
  });
}

/** Which cards are on screen: the list's viewability, off entirely when the screen is covered. */
export function useVisibleCards() {
  const focused = useIsFocused();
  const [visible, setVisible] = useState<ReadonlySet<number>>(new Set());
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<{ id: number }>[] }) =>
    setVisible(new Set(viewableItems.map((v) => v.item.id))),
  ).current;
  return {
    isActive: (id: number) => focused && visible.has(id),
    listProps: { onViewableItemsChanged, viewabilityConfig: VIEWABILITY },
  };
}
export const VIEWABILITY = { itemVisiblePercentThreshold: 50 };
