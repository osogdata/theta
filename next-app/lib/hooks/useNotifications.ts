"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { components, Page } from "@theta/api-client";
import { thetaApi, dataOf, pollablePageOf } from "@/lib/api/theta";
import { meKey, useMe, useUnreadBadgeTotal } from "./useConversations";
import { retryUnlessRefused } from "./queryRetry";

type Schemas = components["schemas"];

/**
 * NOTIFICATIONS, ON /api/v1 — AND 170 LINES OF FORMATTER DELETED
 *
 * THE TEXT IS SERVER-RENDERED NOW (§4.1 step 3, §1.12). Every row carries
 * `text` (Danish), `href` and `template: {key, params}`. What that replaces,
 * in this file alone:
 *
 *  - `formatNotifText`, an 18-arm switch over integer notification codes that
 *    rebuilt every sentence on the client;
 *  - `formatActorNames`, which reimplemented Danish list grammar — "A og B",
 *    "A, B og C", "A, B og 3 andre" — including the `anden`/`andre` singular
 *    split, from `unique_actor_count` and a partial `other_actor_names` array;
 *  - `getNotifHref`, a ten-branch cascade over `topic_id`, `post_number`,
 *    `group_slug`, `conversation_id` and `event_id` that guessed the URL the
 *    server already knew;
 *  - `lib/notificationTypes.ts` and its drift test, whose own header said
 *    "delete this file, this test and that import together" once this hook
 *    stopped switching on the codes. It has.
 *
 * `notificationType` is a STRING open enum now (D15), so a client renders a
 * type it has never heard of — which is exactly what the old integer switch's
 * `default:` arm could not do, because it had no text to fall back to.
 *
 * WHAT ELSE CHANGED
 *  - CURSOR PAGES (§1.3). The legacy endpoint capped at 60 rows and the page
 *    silently ended there; this one keeps going.
 *  - `?ifChanged=` instead of a 5-second refetch of the whole list (D12), and
 *    the poll is bounded to the FIRST page — somebody who has scrolled into
 *    history is reading, not watching.
 *  - THE UNREAD COUNT IS THE SERVER'S. It comes from `GET /me`'s badge
 *    counters, not from `notifications.filter(n => !n.read).length` over
 *    whatever the page happened to hold. It counts ROWS of this list — see
 *    `useUnreadNotificationCount`.
 */
export type Notification = Schemas["Notification"];
type MarkNotificationsReadResult = Schemas["MarkNotificationsReadResult"];
type MarkNotificationsUnreadResult = Schemas["MarkNotificationsUnreadResult"];
type DeleteNotificationsResult = Schemas["DeleteNotificationsResult"];

export const notificationsKey = ["v1", "notifications"] as const;

/**
 * The list under Ulæste (OSO-1280): its own cache entry under the same
 * prefix, so every write below reaches both lists and every invalidation
 * re-reads both. The server filters (`?unreadOnly=true`), so it pages.
 */
const listKey = (unreadOnly: boolean) =>
  unreadOnly ? ([...notificationsKey, "unread"] as const) : notificationsKey;

/**
 * The bell dropdown's own unread list (`useBellNotifications`): apart from the
 * Ulæste tab's, because the dropdown throws it away when it closes.
 */
export const bellUnreadKey = [...notificationsKey, "unread", "bell"] as const;

/** The cadence to use until the server has named one (D12). */
const FALLBACK_POLL_MS = 5_000;

/**
 * THE LONG-POLL (backend THETA_NOTIFICATIONS_LONG_POLL). While the server has
 * it on, every bell answer carries `X-Theta-Long-Poll`, and only then does
 * this hook add `?wait=` to its `?ifChanged=` poll: the server holds an
 * unchanged answer until one of the member's notifications is written or
 * `LONG_POLL_WAIT_S` pass. Keyed on the header rather than sent blind, so a
 * server with the flag off, or an older build in a rolling deploy whose strict
 * querystring would 400 an unknown `wait`, never sees it. No timeout of ours
 * sits under it: `thetaApi` sets none, and the fetch is aborted only by
 * react-query (unmount, a cancelling refetch), which also frees the server's
 * waiter.
 */
const LONG_POLL_HEADER = "x-theta-long-poll";
const LONG_POLL_WAIT_S = 25;
/**
 * The interval under a long-poll. The server answers a held request with
 * "ask again now" (its floor, 1 ms when there is none), but react-query's
 * `refetchInterval` is a repeating timer that keeps ticking while a request is
 * in flight (each tick is deduplicated against it), so a 1 ms interval would
 * be thousands of empty ticks per long-poll. One second costs at most that
 * much between two long-polls, and nothing written meanwhile is lost: the
 * next request re-reads before it waits.
 */
const LONG_POLL_TICK_MS = 1_000;

const EMPTY_PAGE: Page<Notification> = {
  items: [],
  nextCursor: null,
  prevCursor: null,
  hasMore: false,
};

/**
 * `enabled` IS ABOUT BEING SIGNED IN, and it is not optional politeness
 * (OSO-575). `GET /notifications` is the one header read with no anonymous
 * answer — `GET /me` returns `null` for a signed-out visitor, this route
 * returns 401 — so an ungated hook had every anonymous tab asking, every five
 * seconds, for a document that cannot exist, for as long as it stayed open.
 * Found in the breadcrumbs of a Sentry event from a shared link opened in
 * Facebook's in-app browser: five 401s in half a minute, on a page with no
 * bell on it.
 *
 * The same shape as `useConversations`, second gate included: a disabled query
 * does not poll either, and saying so in `refetchInterval` too costs one `&&`
 * and removes the question.
 */
export function useNotifications({
  enabled = true,
  unreadOnly = false,
  queryKey = listKey(unreadOnly),
  snapshot = false,
}: {
  enabled?: boolean;
  unreadOnly?: boolean;
  queryKey?: QueryKey;
  /** Read once per mount of the list: no placeholder, no poll, no refetch on focus (the bell's unread list). */
  snapshot?: boolean;
} = {}) {
  const queryClient = useQueryClient();
  const seen = useRef(new Map<string, { state: string; page: Page<Notification> }>());
  const pollAfterMs = useRef<number | null>(null);
  const longPoll = useRef(false);

  return useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: async (context) => {
      const { pageParam } = context;
      const key = `${unreadOnly}:${pageParam ?? ""}`;
      const previous = seen.current.get(key);
      // Only the watched first page waits, and only while it is the only one
      // loaded: a refetch of several pages runs them in turn, and a held first
      // page would hold the rest behind it.
      const pagesLoaded = queryClient.getQueryData<{ pages: unknown[] }>(queryKey)?.pages.length ?? 0;
      const wait =
        longPoll.current && !snapshot && previous !== undefined && !pageParam && pagesLoaded <= 1;

      const response = await thetaApi.http.GET("/notifications", {
        params: {
          query: {
            ...(unreadOnly ? { unreadOnly: "true" as const } : {}),
            ...(pageParam ? { cursor: pageParam } : {}),
            ...(previous ? { ifChanged: previous.state } : {}),
            ...(wait ? { wait: LONG_POLL_WAIT_S } : {}),
          },
        },
        // Read only when waiting: react-query aborts a query whose signal was
        // read when it is cancelled or unobserved, and an ordinary poll keeps
        // today's behaviour.
        ...(wait ? { signal: context.signal } : {}),
      });
      const result = pollablePageOf<Notification>(response);

      longPoll.current = response.response.headers.has(LONG_POLL_HEADER);
      pollAfterMs.current = result.pollAfterMs;
      // An unchanged tick has NO document — returning the same object
      // reference is what stops react-query re-rendering the bell every tick.
      if (result.unchanged) return previous?.page ?? EMPTY_PAGE;

      seen.current.set(key, { state: result.state ?? "", page: result.data });
      return result.data;
    },
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    enabled,
    // Switching between Alle and Ulæste keeps the list on screen until its answer comes.
    placeholderData: snapshot ? undefined : keepPreviousData,

    refetchInterval: (query) =>
      enabled &&
      !snapshot &&
      typeof document !== "undefined" &&
      document.visibilityState !== "hidden" &&
      (query.state.data?.pages.length ?? 0) <= 1
        ? longPoll.current
          ? Math.max(pollAfterMs.current ?? FALLBACK_POLL_MS, LONG_POLL_TICK_MS)
          : (pollAfterMs.current ?? FALLBACK_POLL_MS)
        : (false as const),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: !snapshot,
    staleTime: 0,
    gcTime: 5 * 60 * 1000,
  });
}

/** Every loaded page, flattened. The list screens want one array. */
export function notificationsOf(
  data: { pages: Page<Notification>[] } | undefined,
): Notification[] {
  return data ? data.pages.flatMap((page) => page.items) : [];
}

type NotificationPages = { pages: Page<Notification>[]; pageParams: unknown[] };

/** The branded id — `EntityId<"notification">`, so a post id cannot be passed here. */
type NotificationId = Notification["id"];

/**
 * Set the unread count of ONE collapsed row, keeping `isRead` in step with it.
 * The optimistic write, its reconciliation and its rollback all go through
 * here, in both directions.
 *
 * OSO-524 × OSO-519: `unreadCount` is what `UnreadMarker` reads, so it must
 * move with `isRead` — an unread row with a count of 0 shows no marker at all,
 * and a read row with a count shows one nobody can clear. The marker is a dot
 * either way (OSO-586); the count decides whether it is drawn, not what it says.
 *
 * OSO-536: A COUNT, NOT A FLAG. `groupedIds` is capped
 * (`NOTIFICATION_GROUP_MEMBER_LIMIT`) at exactly what `POST /notifications/read`
 * accepts, so a row collapsing MORE notifications than that is only PARTLY
 * covered by the one request its ids can make — the rest were clipped before
 * the client ever saw them. Forcing the count to 0 claimed the row was cleared
 * when the server had marked what it was handed and no more; setting it from
 * what the server reports leaves the mark on the row, where it agrees with the
 * bell badge — which still counts that row, because a row with anything unread
 * left in it counts one. Such a row is emptied by "marker alle som læst".
 */
function setUnreadCount(
  data: NotificationPages | undefined,
  id: NotificationId,
  unread: number,
): NotificationPages | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((n) => {
        if (n.id !== id) return n;
        const unreadCount = Math.min(Math.max(unread, 0), n.notificationCount);
        // `can.markRead` is the server's `!allRead` (notifications/
        // capabilities.ts) — a fact about the row's state, not a permission —
        // so it has to move with that state. Left as served, a row read on
        // load and then marked unread kept `markRead: false`, and its closed
        // envelope drew as a plain mark nobody could press.
        return { ...n, unreadCount, isRead: unreadCount === 0, can: { ...n.can, markRead: unreadCount > 0 } };
      }),
    })),
  };
}

/** The row's unread count as the cache holds it now — what every write moves from. */
function unreadCountOf(queryClient: QueryClient, id: NotificationId): number {
  const rows = queryClient
    .getQueriesData<NotificationPages>({ queryKey: notificationsKey })
    .flatMap(([, data]) => notificationsOf(data));
  return rows.find((n) => n.id === id)?.unreadCount ?? 0;
}

/**
 * §1.8's ONE bulk operation: `POST /notifications/read` with `{ids}` or
 * `{all: true}`, never both. It replaces N sequential `PUT
 * /notifications/mark-read` calls — one per id in a collapsed group.
 *
 * THE RESPONSE IS PER-ITEM RESULTS, NOT A STATUS. An unknown, foreign or
 * already-read id comes back as `not_found` / `already_read` rather than
 * failing the request, because collapsed batches overlap between polls and a
 * 404 would turn the normal case into a failed mutation that rolled the bell
 * back. So the optimistic update RECONCILES against `results` — the row's count
 * is set from how many ids the server really marked — instead of assuming the
 * whole batch took.
 */
export function useMarkNotificationRead() {
  const queryClient = useQueryClient();

  return useCallback(
    async (id: NotificationId, groupedIds?: NotificationId[]) => {
      const ids = groupedIds && groupedIds.length > 1 ? groupedIds : [id];
      const before = unreadCountOf(queryClient, id);

      // The optimistic guess assumes every id sent is unread. `results` then
      // says how many really were: `already_read` and `not_found` both mean
      // this request cleared nothing, so the row keeps that member.
      queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
        setUnreadCount(old, id, before - ids.length),
      );

      try {
        const result = dataOf<MarkNotificationsReadResult>(
          await thetaApi.http.POST("/notifications/read", { body: { ids } }),
        );
        const marked = result.results.filter((r) => r.status === "marked").length;
        queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
          setUnreadCount(old, id, before - marked),
        );
      } catch {
        queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
          setUnreadCount(old, id, before),
        );
      }
      // The badge lives on `GET /me`, so it is what has to be re-read.
      queryClient.invalidateQueries({ queryKey: meKey });
    },
    [queryClient],
  );
}

/**
 * OSO-519, and deliberately the same hook body upside down: the same
 * `setUnreadCount` helper, the same reconcile-against-`results` step, the same
 * badge invalidation. A bell row is read by being looked at, so this is the
 * only way back — "gem den til senere".
 *
 * ALWAYS THE WHOLE COLLAPSED GROUP, never the single primary id. Marking read
 * takes `groupedIds` and so does this; taking only `id` would put one member of
 * ten back and leave the row saying it holds nine things the member has dealt
 * with and one they have not.
 *
 * There is no `useMarkAllNotificationsUnread` and there is no endpoint for one.
 */
export function useMarkNotificationUnread() {
  const queryClient = useQueryClient();

  return useCallback(
    async (id: NotificationId, groupedIds?: NotificationId[]) => {
      const ids = groupedIds && groupedIds.length > 1 ? groupedIds : [id];
      const before = unreadCountOf(queryClient, id);

      queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
        setUnreadCount(old, id, before + ids.length),
      );

      try {
        const result = dataOf<MarkNotificationsUnreadResult>(
          await thetaApi.http.POST("/notifications/unread", { body: { ids } }),
        );
        const marked = result.results.filter((r) => r.status === "marked").length;
        queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
          setUnreadCount(old, id, before + marked),
        );
      } catch {
        queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
          setUnreadCount(old, id, before),
        );
      }
      queryClient.invalidateQueries({ queryKey: meKey });
    },
    [queryClient],
  );
}

/**
 * "Slet" in a row's ⋯ (OSO-1640; the app's long-press has had it since
 * OSO-822). The whole collapsed group, like the two above, and the row leaves
 * every list at once. A failure re-reads the lists, which puts the row back,
 * and is thrown on for the caller to say.
 */
export function useDeleteNotification() {
  const queryClient = useQueryClient();

  return useCallback(
    async (id: NotificationId, groupedIds?: NotificationId[]) => {
      const ids = groupedIds && groupedIds.length > 1 ? groupedIds : [id];
      // By members, not id alone: under `?unreadOnly=true` the same collapsed
      // row can carry another member's id (`useBellNotifications`).
      const gone = new Set<NotificationId>([id, ...ids]);
      const kept = (n: Notification) => !gone.has(n.id) && !n.groupedIds.some((m) => gone.has(m));
      queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
        old ? { ...old, pages: old.pages.map((page) => ({ ...page, items: page.items.filter(kept) })) } : old,
      );
      try {
        dataOf<DeleteNotificationsResult>(
          await thetaApi.http.POST("/notifications/delete", { body: { ids } }),
        );
      } catch (err) {
        queryClient.invalidateQueries({ queryKey: notificationsKey });
        throw err;
      } finally {
        // An unread row counted in the badge.
        queryClient.invalidateQueries({ queryKey: meKey });
      }
    },
    [queryClient],
  );
}

/**
 * `{all: true}` is BELL-SCOPED — the same set `GET /notifications` lists and
 * the same set `GET /me`'s badge counts. It does not touch the DM inbox.
 */
export function useMarkAllNotificationsRead() {
  const queryClient = useQueryClient();

  return useCallback(async () => {
    queryClient.setQueriesData<NotificationPages>({ queryKey: notificationsKey }, (old) =>
      old
        ? {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              items: page.items.map((n) => ({ ...n, isRead: true, unreadCount: 0 })),
            })),
          }
        : old,
    );

    try {
      dataOf<MarkNotificationsReadResult>(
        await thetaApi.http.POST("/notifications/read", { body: { all: true } }),
      );
    } catch {
      // Both lists may have been written (`listKey`); the server's answer puts them back.
      queryClient.invalidateQueries({ queryKey: notificationsKey });
    }
    queryClient.invalidateQueries({ queryKey: meKey });
  }, [queryClient]);
}

type Opened = Extract<
  Schemas["MarkNotificationsReadBodyInput"],
  { postId: unknown } | { eventId: unknown }
>;

/**
 * OSO-1051: an opened post or event reads every notification about it — the
 * server leaves moderation notices for `/afgoerelser`. An explicit act (§1.6),
 * like `hasVisited`: once per target per mount, and only while the badge says
 * something is unread. `null` until the page has its document.
 */
export function useMarkOpenedRead(target: Opened | null) {
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const unread = (me?.badges.unreadNotificationCount ?? 0) > 0;
  // The target is a fresh object each render; its ids are what the effect watches.
  const postId = target && "postId" in target ? target.postId : null;
  const eventId = target && "eventId" in target ? target.eventId : null;
  const sent = useRef<string | null>(null);

  useEffect(() => {
    const body = postId ? { postId } : eventId ? { eventId } : null;
    const key = JSON.stringify(body);
    if (!body || !unread || sent.current === key) return;
    sent.current = key;
    thetaApi.http
      .POST("/notifications/read", { body })
      .then(dataOf<MarkNotificationsReadResult>)
      .then(
        () => {
          queryClient.invalidateQueries({ queryKey: notificationsKey });
          queryClient.invalidateQueries({ queryKey: meKey });
        },
        // Not sent after all: the next run of this effect tries again.
        () => {
          sent.current = null;
        },
      );
  }, [postId, eventId, unread, queryClient]);
}

/**
 * The bell badge. The SERVER's number, from `GET /me` — not a count of the
 * unread rows in whatever page happens to be loaded, which could not see past
 * its own end.
 *
 * IT COUNTS ROWS OF THE LIST (OSO-586), collapsed the way the list collapses
 * them: three comments on one post are one row and one point of this number.
 * So the badge is countable from the screen — one dot, one point — which is
 * the property it exists for and the one it did not have while it counted raw
 * notifications.
 */
export function useUnreadNotificationCount(): number {
  const { data: me } = useMe();
  const notifications = me?.badges.unreadNotificationCount ?? 0;

  /**
   * The OS badge covers everything unread — notifications AND conversations.
   * This is deliberately the app's ONLY `setAppBadge` caller; a second one
   * would fight over the badge. Both numbers come from the SAME `/me`
   * document (§1.10), so they can no longer disagree, and the RETURN value
   * stays notifications-only so the bell badge is unchanged.
   *
   * The addition itself is `useUnreadBadgeTotal`, shared with the tab title's
   * `(N)` (OSO-709): two surfaces showing "everything unread" that added it up
   * separately would be two numbers to keep in step.
   */
  const total = useUnreadBadgeTotal();

  useEffect(() => {
    if (typeof navigator === "undefined" || !("setAppBadge" in navigator)) return;
    if (total > 0) {
      navigator.setAppBadge(total);
    } else {
      navigator.clearAppBadge();
    }
  }, [total]);

  return notifications;
}

/**
 * ONE notification, read by its own id (OSO-666).
 *
 * `/afgoerelser/{id}` is reached from the bell, from a push tap and from an
 * e-mail, so it cannot assume the list is in the cache — and the row it needs
 * may be pages down. `GET /notifications/{id}` answers 404 for anybody else's,
 * which is what makes a guessed id useless.
 *
 * NOT POLLED. A moderation decision does not change after it is taken; the
 * only thing that could is the group's name, and re-reading for that is not
 * worth a request a second on a page somebody is reading.
 */
export function useNotification(id: number | null) {
  return useQuery({
    queryKey: ["v1", "notification", id],
    enabled: id !== null,
    queryFn: () =>
      thetaApi.http
        .GET("/notifications/{id}", { params: { path: { id: id! } } })
        .then(dataOf<Notification>),
    retry: retryUnlessRefused,
    staleTime: 5 * 60 * 1000,
  });
}
