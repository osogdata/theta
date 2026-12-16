"use client";

import { useEffect, useRef, useState } from "react";
import { ActionMenuItem } from "@/components/ui/ActionMenu";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { focusAfterRow, RowMenu } from "@/components/RowMenu";
import { BodyPortal } from "@/components/BodyPortal";
import {
  useLeaveConversation,
  useLeaveGroupChat,
  useMarkConversationRead,
  useMarkConversationUnread,
  useMuteConversation,
} from "@/lib/hooks/useConversation";
import type { Conversation } from "@/lib/api/messages";
import { MUTE_CHOICES, useUnmuteLabel } from "@/lib/conversationMute";
import { showNotice } from "@/lib/notice";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmsMenu";
import md from "@/lib/i18n/messages/dms";
import mm from "@/lib/i18n/messages/cMessages";
import mu from "@/lib/i18n/messages/cUnread";
import common from "@/lib/i18n/messages/common";

/**
 * AN INBOX ROW'S ⋯ (OSO-1640), on /beskeder and in the header's dropdown:
 * Åbn i fuld visning (the dropdown only) · Markér som læst / ulæst · Slå lyd
 * fra · Forlad samtalen. What may be done is the server's `can`.
 *
 * "SLÅ LYD FRA" IS A SECOND STEP in the same menu — its four durations and
 * "Tilbage" — as the thread's ⋯ and the app's swipe offer it. Muted, the row
 * is "Slå lyd til (…)" and one press unmutes.
 *
 * Forlad asks first, as the thread's ⋯ does — except in a group's own
 * chat, whose "Forlad chatten" leaves at once (group chat opt-in). In the
 * dropdown the question is a dialog over a dropdown that must stay open under
 * it, so the dropdown is told (`onHold`) to stop closing on outside presses and Escape meanwhile,
 * until the question is answered or the row is gone.
 *
 * "Forlad chatten" takes the row, and its ⋯, at once: focus goes on to the
 * next row's ⋯ (`focusAfterRow`, as a notification's Slet), the list says
 * where (`data-conversation-list`), and a notice says it was done.
 */
export function ConversationRowMenu({
  conversation,
  title,
  onOpenFull,
  onHold,
  inDropdown,
}: {
  conversation: Conversation;
  /** What the row is called, for the ⋯'s name. */
  title: string;
  /** "Åbn i fuld visning": the dropdown's first row. */
  onOpenFull?: () => void;
  onHold?: (held: boolean) => void;
  inDropdown?: boolean;
}) {
  const t = useT(m);
  const td = useT(md);
  const tm = useT(mm);
  const tu = useT(mu);
  const tc = useT(common);
  const ref = useRef<HTMLSpanElement>(null);
  const { id, can, isRequest } = conversation;
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"main" | "mute">("main");
  const [confirming, setConfirming] = useState(false);
  const markRead = useMarkConversationRead(id);
  const markUnread = useMarkConversationUnread(id);
  const mute = useMuteConversation(id);
  const leave = useLeaveConversation(id);
  const leaveChat = useLeaveGroupChat(id).leave;
  const unmuteLabel = useUnmuteLabel(conversation);
  const unread = conversation.unreadCount > 0 || conversation.hasUnseenActivity;

  useEffect(() => {
    if (!confirming || !onHold) return;
    onHold(true);
    return () => onHold(false);
  }, [confirming, onHold]);

  const muteFailed = () => showNotice(t.muteFailed);

  // Arrays, not fragments: a menu with no rows draws no ⋯ (`ActionMenu`).
  const rows =
    step === "mute"
      ? [
          ...MUTE_CHOICES.map((choice) => (
            <ActionMenuItem key={String(choice)} onSelect={() => mute.mutate(choice, { onError: muteFailed })}>
              {/* The step's heading is seen, not read out: the row says it. */}
              <span className="sr-only">{t.mute}:</span> {t.muteFor(choice)}
            </ActionMenuItem>
          )),
          <ActionMenuItem key="back" keepOpen onSelect={() => setStep("main")}>
            {tc.back}
          </ActionMenuItem>,
        ]
      : [
          onOpenFull && (
            <ActionMenuItem key="full" onSelect={onOpenFull}>
              {tm.openFullView}
            </ActionMenuItem>
          ),
          // A request is not read or unread yet: it is accepted or declined.
          !isRequest && unread && can.markRead && (
            <ActionMenuItem key="read" onSelect={() => markRead.mutate(undefined)}>
              {tu.markRead}
            </ActionMenuItem>
          ),
          !isRequest && !unread && can.markUnread && (
            <ActionMenuItem key="unread" onSelect={() => markUnread.mutate()}>
              {tu.markUnread}
            </ActionMenuItem>
          ),
          can.mute &&
            (unmuteLabel ? (
              <ActionMenuItem key="unmute" onSelect={() => mute.mutate(false, { onError: muteFailed })}>
                {unmuteLabel}
              </ActionMenuItem>
            ) : (
              <ActionMenuItem key="mute" keepOpen landing onSelect={() => setStep("mute")}>
                {t.mute}
              </ActionMenuItem>
            )),
          can.leave &&
            (conversation.group != null ? (
              // A group's own chat is left in one press, and joined again from its preview (group chat opt-in).
              <ActionMenuItem
                key="leave"
                destructive
                // Closed here, not by the item: focus is moved on, not back to
                // this row's ⋯, which is going.
                keepOpen
                onSelect={() => {
                  setOpen(false);
                  setStep("main");
                  focusAfterRow(ref.current, "[data-conversation-list]", "[data-conversation-menu]");
                  // The promise, not `mutate`'s callbacks: those go with the row.
                  void leaveChat().then((left) => showNotice(left ? td.leftGroupChat : t.leaveFailed));
                }}
              >
                {t.leaveGroupChat}
              </ActionMenuItem>
            ) : (
              <ActionMenuItem key="leave" destructive onSelect={() => setConfirming(true)}>
                {t.leaveConversation}
              </ActionMenuItem>
            )),
        ];

  return (
    <span ref={ref} data-conversation-menu className="contents">
      <RowMenu
        label={t.rowActions(title)}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setStep("main");
        }}
        view={step}
        header={step === "mute" ? t.mute : undefined}
        inDropdown={inDropdown}
      >
        {rows}
      </RowMenu>

      {confirming && (
        <BodyPortal>
          <ConfirmDialog
            open
            title={t.leaveTitle}
            description={conversation.isGroup ? t.leaveBody : t.leaveBodyDirect}
            confirmLabel={t.leave}
            pending={leave.isPending}
            pendingLabel={t.leaving}
            onConfirm={() =>
              leave.mutate(undefined, {
                onSuccess: () => setConfirming(false),
                onError: () => {
                  setConfirming(false);
                  showNotice(t.leaveFailed);
                },
              })
            }
            onCancel={() => setConfirming(false)}
          />
        </BodyPortal>
      )}
    </span>
  );
}
