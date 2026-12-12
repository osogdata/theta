"use client";

import { useRef } from "react";
import {
  useDeleteNotification,
  useMarkNotificationRead,
  useMarkNotificationUnread,
  type Notification,
} from "@/lib/hooks/useNotifications";
import { showNotice } from "@/lib/notice";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/notificationMenu";
import mu from "@/lib/i18n/messages/cUnread";
import common from "@/lib/i18n/messages/common";
import { ActionMenuItem } from "./ui/ActionMenu";
import { focusAfterRow, RowMenu } from "./RowMenu";

/**
 * A NOTIFICATION'S ⋯ (OSO-1640), on /notifikationer and in the bell's
 * dropdown alike: Markér som læst / ulæst · Vis mig mindre som dette · Slet.
 * Each acts on the whole collapsed row (`groupedIds`), as opening it does.
 *
 * "VIS MIG MINDRE SOM DETTE" ONLY WHEN SOMETHING FITS: `can.muteOptions`,
 * the server's word on the row (never on a moderation notice), so the menu
 * has its rows the moment it opens. What exactly is offered is asked when
 * the dialog opens. The caller opens the dialog, because in the dropdown the
 * row is gone with the dropdown by then.
 *
 * SLET TAKES THE ROW, AND THE ⋯ WITH IT, so focus goes on to the next row's ⋯
 * (the one before it on the last row, the list itself when it was the only
 * one): the list says where, `data-notification-list`.
 */
export function NotificationRowMenu({
  n,
  onShowLess,
  inDropdown,
}: {
  n: Notification;
  onShowLess: () => void;
  /** In the bell's dropdown: see `ActionMenu`. */
  inDropdown?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const t = useT(m);
  const tu = useT(mu);
  const tc = useT(common);
  const markRead = useMarkNotificationRead();
  const markUnread = useMarkNotificationUnread();
  const remove = useDeleteNotification();

  return (
    <span ref={ref} data-notification-menu className="contents">
    <RowMenu label={t.actions(n.text)} inDropdown={inDropdown}>
      {n.isRead ? (
        <ActionMenuItem onSelect={() => void markUnread(n.id, n.groupedIds)}>{tu.markUnread}</ActionMenuItem>
      ) : (
        n.can.markRead && (
          <ActionMenuItem onSelect={() => void markRead(n.id, n.groupedIds)}>{tu.markRead}</ActionMenuItem>
        )
      )}
      {n.can.muteOptions && <ActionMenuItem onSelect={onShowLess}>{t.showLess}</ActionMenuItem>}
      {n.can.delete && (
        <ActionMenuItem
          destructive
          // Focus is moved here, not back to this row's ⋯, which is going.
          keepOpen
          onSelect={() => {
            focusAfterRow(ref.current, "[data-notification-list]", "[data-notification-menu]");
            remove(n.id, n.groupedIds).then(
              () => showNotice(t.deleted),
              () => showNotice(t.deleteFailed),
            );
          }}
        >
          {tc.delete}
        </ActionMenuItem>
      )}
    </RowMenu>
    </span>
  );
}
