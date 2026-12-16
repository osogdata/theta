import { useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";

import { Button } from "../ui/Button";
import { HeaderIconButton } from "../ui/HeaderButtons";
import { useConfirm } from "../ui/confirm";
import { useT } from "../i18n";
import m from "../i18n/messages/dm";
import dmsWeb from "../../../next-app/lib/i18n/messages/dms";
import { useLeaveGroupChat } from "./hooks";
import type { Conversation } from "./types";

/** A group's own chat you are seated in: the one place "Forlad chatten" stands in a bar. */
export const showsLeaveGroupChat = (c: Conversation) => c.group != null && c.can.leave && !c.preview;

/** A small button's 32pt, out to a finger's 44. */
const SLOP = { top: 6, bottom: 6, left: 4, right: 4 };

/**
 * "FORLAD CHATTEN" IN VIEW (group chat opt-in; the web's LeaveGroupChatButton):
 * on the group's Chat tab beside its "…", and atop the thread in Beskeder. Only
 * for a group's own chat you have joined; in its preview "Deltag i chatten" is
 * the action. Om samtalen's leave (`useLeaveGroupChat`): one press, no
 * question, and the thread turns into the preview where it stands. The button
 * goes from under the finger, so what happened is said aloud (the web's words).
 *
 * `iconOnly`, the thread's navigation bar: the exit glyph alone, named
 * "Forlad chatten", so the chat's name keeps its room beside it (Niels,
 * 2026-12-10), as the web's thread header on a phone.
 */
export function LeaveGroupChatButton({
  conversation,
  iconOnly = false,
}: {
  conversation: Conversation;
  iconOnly?: boolean;
}) {
  const tm = useT(m);
  const tdm = useT(dmsWeb);
  const { sayFailed } = useConfirm();
  const leaveGroupChat = useLeaveGroupChat();
  const [busy, setBusy] = useState(false);
  // One tap, one leave: `busy` only holds the button after the next render,
  // and a quick double tap lands both before it.
  const sending = useRef(false);
  if (!showsLeaveGroupChat(conversation)) return null;
  const onLeave = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await leaveGroupChat(conversation.id);
      AccessibilityInfo.announceForAccessibility(tdm.leftGroupChat);
    } catch {
      sayFailed(tm.leaveFailed);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  if (iconOnly) return <HeaderIconButton icon="exit-outline" label={tm.leaveGroupChat} onPress={() => void onLeave()} />;
  return (
    <Button
      label={tm.leaveGroupChat}
      variant="outline"
      size="small"
      busy={busy}
      onPress={() => void onLeave()}
      hitSlop={SLOP}
    />
  );
}
