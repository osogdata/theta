import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { useCallback, useEffect, useRef } from "react";

import { useAuthMaybe } from "../auth/AuthProvider";
import { isSignedOut, useApi, useBadgeFollows, useOnScreen } from "../dm/hooks";
import { dismissReadNotifications } from "../push";
import { allRead, idsOf, mergeHead, pageOf, setUnreadCount, stateOf, withoutRow, type Notification, type NotificationId, type NotificationPage, type NotificationPages } from "./rows";

/**
 * The web's useNotifications (next-app/lib/hooks/useNotifications.ts), native.
 * The badge is `/me`'s, so every mark ends with a /me read (`refreshMe`).
 */
export const notificationsKey = ["notifications"] as const;
/**
 * Ulæste (OSO-1280): a list of its own beside the whole one, filtered by
 * the server so it pages. Every write below goes to both (`eachList`).
 */
const listKey = (unreadOnly: boolean) => (unreadOnly ? ([...notificationsKey, "unread"] as const) : notificationsKey);
const LIST_KEYS = [listKey(false), listKey(true)];
/** The first-page poll: under `notificationsKey`, so a mark's `cancelQueries` stops it too. */
const headKey = (unreadOnly: boolean) => [...notificationsKey, "head", unreadOnly] as const;
const FALLBACK_POLL_MS = 5_000;
const EMPTY: NotificationPage = { items: [], nextCursor: null };

export function useNotifications(focused: boolean, unreadOnly = false) {
  const api = useApi();
  const qc = useQueryClient();
  const onScreen = useOnScreen(focused);
  const pollMs = useRef(FALLBACK_POLL_MS);
  const key = listKey(unreadOnly);
  const filter = unreadOnly ? { unreadOnly: "true" as const } : {};

  // The list: loads, pages, and refetches every loaded page on a pull. Never polls.
  const query = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      // An unchanged answer is the page AS CACHED — not a copy kept here,
      // which would put back a row an optimistic mark just changed.
      const cached = () => {
        const d = qc.getQueryData<NotificationPages>(key);
        const i = d?.pageParams.indexOf(pageParam) ?? -1;
        return i >= 0 ? d!.pages[i] : undefined;
      };
      // The token of the page as cached, never one kept aside (OSO-1717): a
      // refetch cancelled by a mark is rolled back, and its token with it.
      const state = stateOf(qc.getQueryData<NotificationPages>(key), pageParam);
      const res = await api.notifications({ ...filter, ...(pageParam ? { cursor: pageParam } : {}), ...(state ? { ifChanged: state } : {}) });
      if (res.meta.pollAfterMs) pollMs.current = res.meta.pollAfterMs;
      if (res.meta.unchanged) return cached() ?? EMPTY;
      return pageOf(res);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Switching between Alle and Ulæste keeps the list on screen until its answer comes.
    placeholderData: keepPreviousData,
    retry: (n, e) => !isSignedOut(e) && n < 2,
  });

  // The poll: page one alone, merged in front of the loaded pages (`mergeHead`).
  // Enabled only on screen, so coming back to the tab or the app — enabled
  // again, and stale — reads at once.
  useQuery({
    queryKey: headKey(unreadOnly),
    enabled: onScreen && !!query.data,
    refetchInterval: () => pollMs.current,
    retry: false,
    queryFn: async ({ signal }) => {
      const state = stateOf(qc.getQueryData<NotificationPages>(key), null);
      const res = await api.notifications({ ...filter, ...(state ? { ifChanged: state } : {}) });
      // Cancelled by a mark while in flight: its answer predates the mark.
      if (signal.aborted) throw new Error("cancelled");
      if (res.meta.pollAfterMs) pollMs.current = res.meta.pollAfterMs;
      if (!res.meta.unchanged) {
        const head = pageOf(res);
        qc.setQueryData<NotificationPages>(key, (d) => mergeHead(d, head));
      }
      return res.meta.state ?? state ?? "";
    },
  });

  // `/me`'s count: bell rows with anything unread in them.
  useBadgeFollows(onScreen, query.data && notificationsOf(query.data).filter((n) => n.unreadCount > 0).length);

  return query;
}

export const notificationsOf = (data: NotificationPages | undefined): Notification[] => data?.pages.flatMap((p) => p.items) ?? [];

/** One write to both lists, the whole one and Ulæste's (`listKey`). */
function eachList(qc: QueryClient, update: (d: NotificationPages | undefined) => NotificationPages | undefined) {
  for (const key of LIST_KEYS) qc.setQueryData<NotificationPages>(key, update);
}
/** What both lists hold now, to put back when a write fails. */
const bothLists = (qc: QueryClient) => LIST_KEYS.map((key) => [key, qc.getQueryData<NotificationPages>(key)] as const);
const putBack = (qc: QueryClient, saved: ReturnType<typeof bothLists>) => saved.forEach(([key, data]) => qc.setQueryData(key, data));

/**
 * A contact request from `askerId` answered (src/contacts/hooks.ts): the
 * server read its rows, so both lists show them read, as the web's
 * `readRequestRows` does. The caller reads `/me` for the badge.
 *
 * A row with several askers rolled into it (R17) is the server's to shrink
 * ("og 3 andre", or a single request again), so the lists read again instead.
 */
export function readContactRequestRows(qc: QueryClient, askerId: number) {
  const waiting = (n: Notification) => n.notificationType === "contact_request" && n.unreadCount > 0;
  const rolledUp = LIST_KEYS.some((key) => notificationsOf(qc.getQueryData<NotificationPages>(key)).some((n) => waiting(n) && n.uniqueActorCount > 1));
  eachList(qc, (d) =>
    d && {
      ...d,
      pages: d.pages.map((page) => ({
        ...page,
        items: page.items.map((n) =>
          waiting(n) && n.uniqueActorCount <= 1 && n.actor?.id === askerId
            ? { ...n, unreadCount: 0, isRead: true, can: { ...n.can, markRead: false } }
            : n,
        ),
      })),
    },
  );
  if (rolledUp) void qc.invalidateQueries({ queryKey: notificationsKey });
}

/**
 * Mark ONE row read (`read: true`) or unread — the whole collapsed group. The
 * optimistic guess assumes every id moves; the server's `results` then say how
 * many really did (`already_read`/`not_found` moved nothing), and the row's
 * count is set from that — the web's OSO-536 reasoning, unchanged.
 */
export function useMarkNotification() {
  const api = useApi();
  const qc = useQueryClient();
  const refreshMe = useAuthMaybe()?.refreshMe;
  return useCallback(
    async (n: Notification, read: boolean) => {
      // A poll or refetch in flight answers from before this write: stop it,
      // or it lands after the optimistic change and puts the row back.
      await qc.cancelQueries({ queryKey: notificationsKey });
      const ids = idsOf(n);
      const before = LIST_KEYS.flatMap((key) => notificationsOf(qc.getQueryData<NotificationPages>(key))).find((x) => x.id === n.id)?.unreadCount ?? 0;
      const sign = read ? -1 : 1;
      const set = (unread: number) => eachList(qc, (d) => setUnreadCount(d, n.id, unread));
      set(before + sign * ids.length);
      try {
        const res = read ? await api.markNotificationsRead({ ids }) : await api.markNotificationsUnread(ids);
        set(before + sign * res.data.results.filter((r) => r.status === "marked").length);
        if (read) dismissReadNotifications(ids);
      } catch {
        set(before);
      }
      refreshMe?.();
    },
    [api, qc, refreshMe],
  );
}

/**
 * "Marker alle som læst" (OSO-960), the web's useMarkAllNotificationsRead:
 * `{all: true}` is bell-scoped — every row of the list, loaded or not.
 */
export function useMarkAllNotificationsRead() {
  const api = useApi();
  const qc = useQueryClient();
  const refreshMe = useAuthMaybe()?.refreshMe;
  return useCallback(async () => {
    await qc.cancelQueries({ queryKey: notificationsKey });
    const previous = bothLists(qc);
    eachList(qc, allRead);
    try {
      dismissReadNotifications(markedIds(await api.markNotificationsRead({ all: true })));
    } catch {
      putBack(qc, previous);
    }
    refreshMe?.();
  }, [api, qc, refreshMe]);
}

/**
 * A tapped push (OSO-905): the ONE notification it carries (`data.notification_id`)
 * is read — not the rest of a collapsed row, whose other members the reader has
 * not been told about. Then the list and the badge are read again.
 */
export function useMarkPushRead() {
  const api = useApi();
  const qc = useQueryClient();
  const refreshMe = useAuthMaybe()?.refreshMe;
  return useCallback(
    // A bare number: the push payload is untyped JSON.
    async (id: number) => {
      await api.markNotificationsRead({ ids: [id as NotificationId] }).catch(() => {});
      qc.invalidateQueries({ queryKey: notificationsKey });
      refreshMe?.();
    },
    [api, qc, refreshMe],
  );
}

/**
 * An opened post or event reads every notification about it (OSO-1051) — the
 * server leaves moderation notices for their own page. Once per target per
 * mount, and only while the badge says something is unread; then the list and
 * the badge. `null` until the screen has its document.
 */
export function useMarkOpenedRead(target: Opened | null) {
  const api = useApi();
  const qc = useQueryClient();
  const auth = useAuthMaybe();
  const unread = auth?.state.status === "signedIn" && auth.state.me.badges.unreadNotificationCount > 0;
  const refreshMe = auth?.refreshMe;
  // The target is a fresh object each render; its ids are what the effect watches.
  const postId = target && "postId" in target ? target.postId : null;
  const eventId = target && "eventId" in target ? target.eventId : null;
  const sent = useRef<string | null>(null);
  useEffect(() => {
    const body = postId ? { postId } : eventId ? { eventId } : null;
    const key = JSON.stringify(body);
    if (!body || !unread || sent.current === key) return;
    sent.current = key;
    api.markNotificationsRead(body).then(
      (res) => {
        dismissReadNotifications(markedIds(res));
        qc.invalidateQueries({ queryKey: notificationsKey });
        refreshMe?.();
      },
      // Not sent after all: the next run of this effect tries again.
      () => {
        sent.current = null;
      },
    );
  }, [postId, eventId, unread, api, qc, refreshMe]);
}
/** The rows a read moved, to take out of the shade (OSO-1325). */
const markedIds = (res: { data: components["schemas"]["MarkNotificationsReadResult"] }) =>
  res.data.results.filter((r) => r.status === "marked").map((r) => r.id);

type Opened = Extract<components["schemas"]["MarkNotificationsReadBodyInput"], { postId: unknown } | { eventId: unknown }>;

/**
 * "Slet notifikation" (OSO-822): the whole collapsed row, gone at once and put
 * back if the server refuses. The badge may have counted it, so /me is read.
 */
export function useDeleteNotification() {
  const api = useApi();
  const qc = useQueryClient();
  const refreshMe = useAuthMaybe()?.refreshMe;
  return useCallback(
    async (n: Notification) => {
      await qc.cancelQueries({ queryKey: notificationsKey });
      const previous = bothLists(qc);
      eachList(qc, (d) => withoutRow(d, n.id));
      try {
        await api.deleteNotifications(idsOf(n));
      } catch {
        putBack(qc, previous);
      }
      refreshMe?.();
    },
    [api, qc, refreshMe],
  );
}

