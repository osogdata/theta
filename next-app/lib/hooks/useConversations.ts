"use client";

import { messageSearchKey } from "./useMessageSearch";
import { useRef } from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { thetaApi, unreadBadgeTotal } from "@/lib/api/theta";
import { userMessagingKey } from "@/lib/hooks/useUserMessaging";
import { useHydrated } from "@/lib/hooks/useHydrated";
import { claimDrafts } from "@/lib/hooks/useDraft";
import { MY_GROUPS_KEY } from "@/lib/hooks/useMyGroups";
import { FOLLOWED_GROUPS_KEY } from "@/lib/hooks/myGroupsKey";
import type { Me, Page } from "@theta/api-client";
import { setVerificationRule } from "../verificationSheet";
import {
  getConversations,
  sendMessage,
  startConversation,
  type Conversation,
  type UserSummary,
} from "../api/messages";

/** The inbox and the requests — ONE collection in v1, filtered by `?state=`. */
export const conversationsKey = ["v1", "conversations"] as const;

/** `GET /me`: the signed-in user AND both unread counters, in one document. */
export const meKey = ["v1", "me"] as const;

const EMPTY_PAGE: Page<Conversation> = {
  items: [],
  nextCursor: null,
  prevCursor: null,
  hasMore: false,
};

const FALLBACK_INBOX_POLL_MS = 5_000;
const FALLBACK_ME_POLL_MS = 10_000;

/**
 * The inbox list, cursor-paged and conditionally read.
 *
 * `enabled` lets the header dropdown share this exact cache without paying for
 * it on every page: the popup passes `enabled: open`, so the list is fetched
 * the first time it is opened and then kept warm by whoever else is mounted.
 *
 * The `?ifChanged=` cache is keyed by cursor because a token is only valid for
 * the document it came from; the poll is bounded to the FIRST page, exactly as
 * the old hook bounded it, because somebody who has scrolled into history is
 * reading rather than watching for new messages.
 *
 * `unreadOnly` and `search` (OSO-1280) are the server's filters, so a filtered
 * list pages like the whole one. Each filter is its own cache entry UNDER
 * `conversationsKey`, so every invalidation of the inbox reaches it too; the
 * unfiltered list keeps the bare key the dropdown and `knownConversation` read.
 */
export function useConversations({
  enabled = true,
  unreadOnly = false,
  search = "",
}: { enabled?: boolean; unreadOnly?: boolean; search?: string } = {}) {
  const seen = useRef(new Map<string, { state: string; page: Page<Conversation> }>());
  const pollAfterMs = useRef<number | null>(null);
  const q = search.trim();
  const filtered = unreadOnly || q !== "";

  return useInfiniteQuery({
    queryKey: filtered ? [...conversationsKey, { unreadOnly, q }] : conversationsKey,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const key = `${unreadOnly}:${q}:${pageParam ?? ""}`;
      const previous = seen.current.get(key);
      const result = await getConversations({
        unreadOnly,
        search: q,
        cursor: pageParam,
        ...(previous ? { ifChanged: previous.state } : {}),
      });
      pollAfterMs.current = result.pollAfterMs;
      if (result.unchanged) return previous?.page ?? EMPTY_PAGE;
      seen.current.set(key, { state: result.state ?? "", page: result.data });
      return result.data;
    },
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    enabled,
    // A new search or filter keeps the list on screen until its answer comes.
    placeholderData: keepPreviousData,

    refetchInterval: (query) =>
      enabled &&
      typeof document !== "undefined" &&
      document.visibilityState !== "hidden" &&
      (query.state.data?.pages.length ?? 0) <= 1
        ? (pollAfterMs.current ?? FALLBACK_INBOX_POLL_MS)
        : (false as const),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
    gcTime: 5 * 60 * 1000,
  });
}

/**
 * `GET /me` — the signed-in user, or `null` when signed out, NEVER an error
 * (§1.6). That is why the logged-in guard the old hook needed is gone: there
 * is no `ensure_logged_in` endpoint to poll into a 403 loop from /login.
 *
 * §1.10 lists `/me` as one document precisely so the header does not need
 * three polls, so this is the ONLY place the badge counters are read. Anything
 * else that wants them — the bell, the OS badge — reads this same key.
 *
 * STILL LOADING UNTIL HYDRATED (OSO-938, Sentry THETA-APP-F). The server never
 * has `/me`, so its HTML is drawn for "loading". The header hydrates first and
 * starts the fetch; a page behind a `loading.tsx` boundary or a lazy chunk can
 * hydrate after it answers, and a first client render that knows the viewer
 * (or knows there is none) differs from that HTML — React throws the tree away.
 * Held back here, under `useCurrentUser` and `useSignedIn`, so no reader of
 * `/me` is left out.
 *
 * NARROWED TO WHAT IS READ. The four fields are all any caller uses, and
 * returning the query itself — never a spread of it — keeps react-query's
 * per-field tracking: a spread reads every field, and every poll's
 * `isFetching` flip then re-renders every reader.
 */
export type MeQuery = Pick<UseQueryResult<Me | null>, "data" | "isLoading" | "isPending" | "isError">;

const HYDRATING: MeQuery = { data: undefined, isLoading: true, isPending: true, isError: false };

export function useMe(): MeQuery {
  const seen = useRef<{ state: string; me: Me | null } | null>(null);
  const pollAfterMs = useRef<number | null>(null);
  const hydrated = useHydrated();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: meKey,
    queryFn: async () => {
      const previous = seen.current;
      const result = await thetaApi.me(
        previous ? { ifChanged: previous.state } : {},
      );
      pollAfterMs.current = result.pollAfterMs;
      if (result.unchanged) return previous?.me ?? null;
      // Saved drafts are the signed-in reader's; another user's go (OSO-1216).
      if (result.data) claimDrafts(result.data.id);
      // The rule about mandatory verification, for every gate in the app (OSO-1577).
      setVerificationRule(result.data?.verification);
      seen.current = { state: result.state ?? "", me: result.data };
      /**
       * SOMEBODY POSTED IN ONE OF YOUR GROUPS: the groups' unread counts are on
       * `GET /groups?member=me`, which nothing polls, so they are read again
       * here — off the poll that is running anyway, and only when the marker
       * moved. Compared with the CACHED document, not `previous`: that ref is
       * per caller, and a first read is not a change.
       */
      const cached = queryClient.getQueryData<Me | null>(meKey);
      if (cached && result.data && cached.groupActivity !== result.data.groupActivity) {
        void queryClient.invalidateQueries({ queryKey: MY_GROUPS_KEY });
        // OSO-1524: the marker moves for followed groups too; their counts are under Følger.
        void queryClient.invalidateQueries({ queryKey: FOLLOWED_GROUPS_KEY });
      }
      return result.data;
    },
    refetchInterval: () =>
      typeof document !== "undefined" && document.visibilityState !== "hidden"
        ? (pollAfterMs.current ?? FALLBACK_ME_POLL_MS)
        : (false as const),
    refetchIntervalInBackground: false,
    /**
     * ONE POLL, NOT ONE PER MOUNT. `staleTime: 0` meant every component that
     * mounted later and called `useMe()` — and on a feed page a good many do,
     * after the cards render — found the cached answer stale and refetched it.
     * Measured against production: `/me` at 950 ms and again at 1816 ms, 866 ms
     * apart, on a document whose poll interval is ten seconds.
     *
     * The interval above is what keeps this fresh, so anything inside one tick
     * of it is a request the poll was already going to make. Matching the two
     * leaves the cadence exactly where §1.10 and `pollAfterMs` put it.
     *
     * `invalidateQueries(meKey)` — what the mutations below use — ignores
     * `staleTime` and refetches immediately, so a change the viewer MADE still
     * shows up at once.
     */
    staleTime: FALLBACK_ME_POLL_MS,
    gcTime: 5 * 60 * 1000,
  });
  return hydrated ? query : HYDRATING;
}

/**
 * The header's message badge: conversations with something unread, muted ones
 * excluded — a number the SERVER computes, from the same document the bell
 * count comes from. `/theta/conversations/unread-count` is deleted.
 *
 * NOTE: this hook deliberately does NOT call navigator.setAppBadge — the app
 * has exactly one setAppBadge caller, in useNotifications.ts. It adds this
 * count to the notification one through `useUnreadBadgeTotal` below, which is
 * one poll for the whole header (§1.10).
 */
export function useUnreadMessageCount(): number {
  const { data } = useMe();
  return data?.badges.unreadConversationCount ?? 0;
}

/**
 * EVERYTHING UNREAD AS ONE NUMBER — notifications plus conversations.
 *
 * Three surfaces show it: the OS badge (`useUnreadNotificationCount`), the
 * `(N)` in the tab title (`useTitle`, OSO-709) and any future one. They must
 * agree, so the addition is `unreadBadgeTotal` (`lib/api/theta.ts`) in all of
 * them — that function is pinned to the contract and stops compiling if either
 * counter is renamed on the server.
 *
 * It rides on the SAME `/me` document as every other badge, so a caller costs
 * a subscription to a query the header already polls, never a second request.
 */
export function useUnreadBadgeTotal(): number {
  const { data } = useMe();
  return data ? unreadBadgeTotal(data) : 0;
}

/**
 * ONE MESSAGE, wherever it belongs — the conversation already there with these
 * people (`conversationId`, the caller's lookup), or a new one with them —
 * without opening either: "Send som besked" (OSO-930, OSO-1311). A new one with
 * somebody you have not written with is a request the other side accepts, as
 * from `/beskeder/ny`; the server applies that gate, not this.
 */
export function useSendInto() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ conversationId, recipientUserIds, bodyMarkdown }: { conversationId: number | null; recipientUserIds: UserSummary["id"][]; bodyMarkdown: string }) => {
      if (conversationId != null) await sendMessage(conversationId, { bodyMarkdown });
      else await startConversation({ recipientUserIds, bodyMarkdown });
    },
    onSuccess: () => refreshAfterSend(queryClient),
  });
}

export function useStartConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: startConversation,
    onSuccess: () => refreshAfterSend(queryClient),
  });
}

function refreshAfterSend(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: conversationsKey });
  queryClient.invalidateQueries({ queryKey: meKey });
  // "Does a thread with this person exist?" now has a different answer for
  // everyone in it — and `/beskeder/ny` guards against a second thread on
  // exactly that answer, so leaving the pre-send `null` cached for its
  // minute would let the guard wave through the split it exists to stop.
  queryClient.invalidateQueries({ queryKey: userMessagingKey });
  // A message written, edited or deleted changes what a search finds (OSO-815).
  queryClient.invalidateQueries({ queryKey: messageSearchKey });
}
