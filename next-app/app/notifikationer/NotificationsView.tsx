"use client";

import Link from "next/link";
import { useState } from "react";
import {
  notificationsOf,
  useNotifications,
  useUnreadNotificationCount,
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
} from "@/lib/hooks/useNotifications";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { useTitle } from "@/lib/hooks/useTitle";
import { TimeAgo } from "@/components/TimeAgo";
import { NotificationFace } from "@/components/NotificationFace";
import { PageHeader, PAGE_HEADER_ACTION_CLASS } from "@/components/ui/PageHeader";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { NOT_READY_CLASS, READY_IN_CLASS } from "@/components/ui/notReady";
import { UnreadSwitch } from "@/components/UnreadSwitch";
import { NotificationRowMenu } from "@/components/NotificationRowMenu";
import { ContactRequestActions } from "@/components/ContactRequestActions";
import { NotificationMuteDialog } from "@/components/NotificationMuteDialog";
import { Dot, UNREAD_ROW_GROUND, UnreadSlot } from "@/components/UnreadMarker";
import mu from "@/lib/i18n/messages/cUnread";
import common from "@/lib/i18n/messages/common";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/notifications";

/**
 * THE LIST RENDERS THE SERVER'S SENTENCE.
 *
 * `n.text` and `n.href` come off the row; the 18-arm switch and the
 * ten-branch href cascade that used to build them here are deleted (§1.12).
 * The page also no longer stops at 60 rows — `GET /notifications` is
 * cursor-paged, so the list keeps going.
 */
/**
 * NOTIFIKATIONER. Before it arrives, `NotificationsLoading` stands in for it:
 * its title, then the loader where the list lands.
 */
export function NotificationsView() {
  const t = useT(m);
  const tu = useT(mu);
  const tc = useT(common);
  useTitle(t.title);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const query = useNotifications({ unreadOnly });
  const notifications = notificationsOf(query.data);
  const unreadCount = useUnreadNotificationCount();
  const markRead = useMarkNotificationRead();
  // "Vis mig mindre som dette" (OSO-1640): the row whose dialog is open.
  const [showLessFor, setShowLessFor] = useState<number | null>(null);
  const markAllRead = useMarkAllNotificationsRead();

  const gate = useLoadGate(!query.isLoading, { once: true });
  // Nothing came back: said so, with a retry, not as an empty list. A failed
  // refetch over rows already shown keeps them.
  const failed = query.isError && !query.data;
  const empty = gate.show && !failed && !query.isPlaceholderData && notifications.length === 0;

  const sentinelRef = useInfiniteScrollRef(
    query.hasNextPage,
    query.isFetchingNextPage,
    query.fetchNextPage,
  );

  return (
    <div className="max-w-2xl mx-auto p-4">
      <PageHeader title={t.title}>
        {unreadCount > 0 && (
          <button onClick={() => markAllRead()} className={`${PAGE_HEADER_ACTION_CLASS} ${READY_IN_CLASS}`}>
            {t.markAllRead}
          </button>
        )}
      </PageHeader>

      <NotificationsFilter unreadOnly={unreadOnly} onUnreadOnly={setUnreadOnly} />

      {/* The loader (`PageLoading`, which a tapped link to this page draws
          too). */}
      {!gate.show && <Loader label={t.loadingNotifications} />}

      {gate.show && failed && (
        <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-subtle-foreground">
          {t.loadFailed}
          <button type="button" onClick={() => void query.refetch()} className="text-primary underline">
            {tc.tryAgain}
          </button>
        </div>
      )}

      {empty && (
        // Under Ulæste the status below says it; read once, not twice.
        <div aria-hidden={unreadOnly || undefined} className="text-center text-subtle-foreground text-sm py-12">
          {unreadOnly ? t.noUnread : t.empty}
        </div>
      )}
      {/* Always there, so its text changing is read out: under Ulæste, an
          empty list is the answer to pressing it. */}
      <p role="status" className="sr-only">
        {unreadOnly && empty ? t.noUnread : ""}
      </p>

      {/* Where focus goes after the last row's Slet (`NotificationRowMenu`). */}
      <div data-notification-list tabIndex={-1} className={`space-y-1 outline-none${gate.fade ? " animate-arrive" : ""}`}>
        {gate.show && notifications.map((notif) => (
          /* THE ROW IS A LINK WITH A BUTTON BESIDE IT, NOT A LINK CONTAINING
             ONE. The ⋯ (OSO-1640, before it the envelope of OSO-519) has to sit on the row, and an
             interactive element nested inside an anchor is both invalid and
             unreachable — the anchor swallows the click and navigates, which
             is the one thing this button must not do. So the frame, the
             background and the unread rule move to a wrapper and the anchor
             keeps only the part that is actually a link. */
          <div
            key={notif.id}
            /* NOTHING INSIDE MOVES WHEN THE ROW FLIPS. The unread border is
               3px where the read one is 1px, so the link's left padding is
               2px smaller on an unread row (14px, not 16px): border + padding
               is 17px either way. Only the border, the left corners, the
               background, the dot and the bold time-and-quote line change. */
            className={`flex flex-wrap items-center gap-x-3 border border-border pr-3 transition-colors ${
              notif.isRead
                ? "bg-surface rounded-xl hover:bg-surface-2"
                : `${UNREAD_ROW_GROUND} rounded-r-xl border-l-[3px] border-l-violet-500`
            }`}
          >
            <Link
              href={notif.href}
              onClick={() => {
                // `can.markRead` is the server's own predicate — the same one
                // the route enforces — so a row it says no to is not written to.
                if (!notif.isRead && notif.can.markRead) {
                  markRead(notif.id, notif.groupedIds);
                }
              }}
              className={`flex flex-1 min-w-0 items-center gap-3 pr-4 py-3 ${notif.isRead ? "pl-4" : "pl-[14px]"}`}
            >
              <NotificationFace n={notif} />
              <div className="flex-1 min-w-0">
                <p className="text-sm text-foreground">{notif.text}</p>
                {/* Time beside the quote rather than under it — see the same
                    row in the bell dropdown (OSO-605). */}
                <div className={`flex items-baseline gap-2 mt-0.5 ${!notif.isRead ? "font-semibold" : ""}`}>
                  <TimeAgo date={notif.createdAt} />
                  {notif.excerpt && (
                    <p className="min-w-0 flex-1 text-xs text-subtle-foreground truncate">
                      {t.quoted(notif.excerpt)}
                    </p>
                  )}
                </div>
              </div>
            </Link>
            <UnreadSlot>{!notif.isRead && <Dot label={tu.unread} />}</UnreadSlot>
            <NotificationRowMenu n={notif} onShowLess={() => setShowLessFor(notif.id)} />
            {/* A contact request's Accepter / Afvis (OSO-2340), a line of their own
                under the text: the link's padding, the face's 40px and the gap. */}
            <ContactRequestActions n={notif} className={`w-full -mt-1 pb-3 ${notif.isRead ? "pl-[68px]" : "pl-[66px]"}`} />
          </div>
        ))}
      </div>

      {showLessFor !== null && (
        <NotificationMuteDialog notificationId={showLessFor} onClose={() => setShowLessFor(null)} />
      )}

      <div ref={sentinelRef} className="h-8" />
      {query.isFetchingNextPage && <Loader fill={false} label={t.loadingMore} className="py-4" />}
    </div>
  );
}

/**
 * NOTIFIKATIONER BEFORE IT ARRIVES (`NavigationPending`): the page's title,
 * there at once, Alle / Ulæste drawn not ready in its place, and under it
 * nothing for a second, then the loader (2026-10-23). "Markér alle som læst"
 * comes with the list, as it does on the page — it needs the count.
 */
export function NotificationsLoading() {
  const t = useT(m);
  return (
    <div className="max-w-2xl mx-auto p-4">
      <PageHeader title={t.title} />
      <NotificationsFilter />
      <Loader label={t.loadingNotifications} />
    </div>
  );
}

/**
 * Alle / Ulæste (`UnreadSwitch`, Beskeder's) on its own line under the
 * title, with Beskeder's room under it to the list. Shared by the page and
 * its stand-in so they cannot drift; without
 * `onUnreadOnly` it is drawn not ready (`NOT_READY_CLASS`): "Alle" chosen,
 * not pressable.
 */
function NotificationsFilter({
  unreadOnly = false,
  onUnreadOnly,
}: {
  unreadOnly?: boolean;
  onUnreadOnly?: (unreadOnly: boolean) => void;
}) {
  const t = useT(m);
  const ready = onUnreadOnly != null;
  return (
    <div
      inert={!ready || undefined}
      aria-hidden={!ready || undefined}
      className={`flex pb-3${ready ? "" : ` ${NOT_READY_CLASS}`}`}
    >
      <UnreadSwitch label={t.showLabel} unreadOnly={unreadOnly} onUnreadOnly={onUnreadOnly} />
    </div>
  );
}
