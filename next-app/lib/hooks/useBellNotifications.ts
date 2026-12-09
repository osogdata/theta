"use client";

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  bellUnreadKey,
  notificationsKey,
  notificationsOf,
  useNotifications,
  type Notification,
} from "./useNotifications";
import { useTrimPagesOnClose } from "./useTrimPagesOnClose";

type Id = Notification["id"];
/** true: the row sits with the unread rows at the top. */
type Places = ReadonlyMap<Id, boolean>;

const NO_PLACES: Places = new Map();

/**
 * The unread list's rows the full list does not hold yet. A collapsed row is
 * grouped from its unread members alone under `?unreadOnly=true`, so the same
 * row can carry a different id in the two lists: they are matched on members.
 */
function extraUnread(all: Notification[], unread: Notification[]): Notification[] {
  const members = new Set<Id>(all.flatMap((n) => [n.id, ...n.groupedIds]));
  return unread.filter((n) => !members.has(n.id) && !n.groupedIds.some((id) => members.has(id)));
}

const newestFirst = (a: Notification, b: Notification) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/**
 * UNREAD ROWS FIRST, THEN THE REST, EACH NEWEST FIRST.
 *
 * A row is placed when the open dropdown first shows it, and stays there
 * until it closes: reading a row from its ⋯, or "Marker alle som læst", does
 * not pull the list out from under the pointer. Unplaced, a row goes by
 * whether it is read.
 *
 * The top is sorted, not appended: the two lists poll apart, so a new row can
 * reach the unread list before the full one.
 */
export function unreadFirst(all: Notification[], unread: Notification[], places: Places) {
  const isTop = (n: Notification) => places.get(n.id) ?? !n.isRead;
  return {
    top: [...all, ...extraUnread(all, unread)].filter(isTop).sort(newestFirst),
    rest: all.filter((n) => !isTop(n)),
  };
}

/** Places the rows not placed yet; null when there are none. */
export function placeNew(all: Notification[], unread: Notification[], places: Places): Places | null {
  const fresh = [...all, ...extraUnread(all, unread)].filter((n) => !places.has(n.id));
  if (fresh.length === 0) return null;
  const next = new Map(places);
  for (const n of fresh) next.set(n.id, !n.isRead);
  return next;
}

/**
 * THE BELL DROPDOWN'S LIST: UNREAD FIRST.
 *
 * The full list is by time and pages, so an older unread row used to sit
 * below the fold while the heading said it was there. Open, the dropdown also
 * reads `?unreadOnly=true` and draws those rows first; the read rows follow
 * once every unread one is drawn, so nothing is inserted above them later.
 * It is read once per open and dropped on close: the next open starts from
 * the server again, and nothing polls it.
 */
export function useBellNotifications({
  signedIn,
  open,
  unreadCount,
}: {
  signedIn: boolean;
  open: boolean;
  unreadCount: number;
}) {
  const queryClient = useQueryClient();
  const allQuery = useNotifications({ enabled: signedIn });
  // Read once per open. No placeholder: a reopened dropdown waits for this
  // open's answer rather than drawing the last one as fresh. No poll: a row
  // read while open would drop out of the answer and vanish from under the
  // pointer, and a new notification is the newest, so the full list's own
  // poll brings it.
  const unreadQuery = useNotifications({
    enabled: signedIn && open,
    unreadOnly: true,
    queryKey: bellUnreadKey,
    snapshot: true,
  });
  const all = notificationsOf(allQuery.data);
  const unread = open ? notificationsOf(unreadQuery.data) : [];

  // Closed, the bell gives back the pages it loaded, so /notifikationer keeps polling.
  useTrimPagesOnClose(open, notificationsKey);
  useEffect(() => {
    if (!open) return;
    return () => {
      void queryClient.cancelQueries({ queryKey: bellUnreadKey, exact: true });
      queryClient.removeQueries({ queryKey: bellUnreadKey, exact: true });
    };
  }, [open, queryClient]);

  // Kept from render to render while open; forgotten on close.
  const [places, setPlaces] = useState<Places>(NO_PLACES);
  if (!open && places.size > 0) setPlaces(NO_PLACES);
  const next = open ? placeNew(all, unread, places) : null;
  if (next) setPlaces(next);
  const { top, rest } = unreadFirst(all, unread, next ?? places);

  // The read rows wait until every unread one is drawn. The badge counts
  // rows, so when the full list already holds that many unread rows the
  // unread list has nothing to add. Once shown, they stay shown until close:
  // a poll or a failed retry does not take them away again.
  const settled =
    !unreadQuery.hasNextPage && (!unreadQuery.isLoading || all.filter((n) => !n.isRead).length >= unreadCount);
  const [shownRest, setShownRest] = useState(false);
  if (open && settled && !shownRest) setShownRest(true);
  if (!open && shownRest) setShownRest(false);
  const unreadDone = !open || shownRest || settled;

  const { hasNextPage: moreUnread, fetchNextPage: fetchUnread } = unreadQuery;
  const fetchAll = allQuery.fetchNextPage;
  const fetchMore = useCallback(() => (moreUnread ? fetchUnread() : fetchAll()), [moreUnread, fetchUnread, fetchAll]);

  return {
    rows: unreadDone ? [...top, ...rest] : top,
    /** Still finding unread rows: say so rather than "no notifications". */
    waiting: !unreadDone,
    hasMore: moreUnread || (unreadDone && allQuery.hasNextPage),
    fetchingMore: unreadQuery.isFetchingNextPage || allQuery.isFetchingNextPage,
    fetchMore,
  };
}
