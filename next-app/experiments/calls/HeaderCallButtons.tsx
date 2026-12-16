"use client";

import type { ReactNode } from "react";
import { otherParticipants, personName } from "@/app/beskeder/participants";
import { useExperiment } from "@/experiments/core";
import type { Conversation } from "@/lib/api/messages";
import { useLocale, useT } from "@/lib/i18n/client";
import { showNotice } from "@/lib/notice";
import { cn } from "@/components/ui/cn";
import { useCalls } from "./CallProvider";
import { PhoneIcon, VideoIcon } from "./icons";
import messages from "./messages";

const BUTTON = "p-2 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors";
const DISABLED = "opacity-40";

/**
 * The call buttons of a thread header (spec §3.2): voice and video in a 1:1,
 * one video button in a group DM, which becomes a green "Deltag"/"Tilbage"
 * pill while the group is in a call. A button that cannot be used keeps
 * `aria-disabled` and still takes the click, to say why. Nothing without the
 * experiment, and none inside the Expo app.
 */
export function HeaderCallButtons({ conversation }: { conversation: Conversation }) {
  const { active } = useExperiment("calls");
  const t = useT(messages);
  const locale = useLocale();
  const { session, snapshot, startCall, openLobby, setMinimised, inApp } = useCalls();
  if (!active || inApp) return null;

  const id = conversation.id as number;
  const live = session !== null;
  const call = conversation.activeCall;
  // A group's pill goes back to its call; a 1:1 goes back only to the live session of this thread.
  const inThisCall = call !== null && (call.joined || snapshot?.call?.id === (call.id as number));
  const liveHere = live && snapshot?.conversationId === id;

  /** Why the call cannot be made now, or null. */
  let reason: string | null = null;
  if (live && !(conversation.isGroup ? inThisCall : liveHere)) reason = t.alreadyInCall;
  else if (!live && !conversation.can.call) {
    const other = otherParticipants(conversation.participants)[0];
    reason = conversation.state !== "accepted" ? t.notAccepted : t.cannotCall(personName(other, locale));
  }

  const act = (run: () => void) => () => (reason ? showNotice(reason) : run());
  const backToCall = () => setMinimised(false);
  const base = (label: string, onClick: () => void, children: ReactNode, className = BUTTON) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-disabled={reason ? true : undefined}
      onClick={onClick}
      className={cn(className, reason && DISABLED)}
    >
      {children}
    </button>
  );

  if (conversation.isGroup) {
    if (call) {
      return base(
        inThisCall ? t.back : t.join,
        inThisCall ? () => setMinimised(false) : act(() => openLobby(id, call.id as number)),
        inThisCall ? t.back : t.join,
        "mx-1 rounded-full bg-green-600 px-3 py-1 text-sm font-semibold text-white transition-opacity hover:opacity-90 active:opacity-60",
      );
    }
    return base(t.videoCall, act(() => openLobby(id)), <VideoIcon width={18} height={18} />);
  }

  return (
    <>
      {base(t.voiceCall, liveHere ? backToCall : act(() => startCall(id, "audio", false)), <PhoneIcon width={18} height={18} />)}
      {base(t.videoCall, liveHere ? backToCall : act(() => startCall(id, "video", false)), <VideoIcon width={18} height={18} />)}
    </>
  );
}
