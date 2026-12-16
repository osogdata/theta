"use client";

import { useState, type ReactNode } from "react";
import { personName } from "@/app/beskeder/participants";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { cn } from "@/components/ui/cn";
import { useExperiment } from "@/experiments/core";
import { THETA_TIME_ZONE, formatTime } from "@/lib/dates";
import { useConversation } from "@/lib/hooks/useConversation";
import { useLocale, useT } from "@/lib/i18n/client";
import type { Message } from "@/lib/api/messages";
import { useCalls } from "./CallProvider";
import { callItemText } from "./callItemText";
import { PhoneIcon, VideoIcon } from "./icons";
import messages from "./messages";
import { useCallDetail } from "./useCallQueries";

/**
 * A call's line in the thread (spec §8.1) when the experiment is on, else
 * `fallback`, the thread's old system line. Only mounted for a message that
 * has a `call`.
 */
export function CallLine({
  message,
  conversationId,
  fallback,
}: {
  message: Message;
  conversationId: number | undefined;
  fallback: ReactNode;
}) {
  const { active } = useExperiment("calls");
  if (!active || !message.call || conversationId === undefined) return fallback;
  return <CallItem message={message} conversationId={conversationId} />;
}

function CallItem({ message, conversationId }: { message: Message; conversationId: number }) {
  const t = useT(messages);
  const locale = useLocale();
  const { session, startCall, openLobby, setMinimised, inApp } = useCalls();
  const conversation = useConversation(conversationId).data;
  const call = message.call!;
  const callId = call.id as number;
  const [confirming, setConfirming] = useState(false);

  const people = conversation?.participants ?? [];
  const viewerId = Number(people.find((p) => p.isSelf)?.user.id ?? 0);
  const nameOf = (userId: number | null) => personName(people.find((p) => Number(p.user.id) === userId)?.user, locale);

  const group = call.kind === "group";
  const needDetail = group && call.state !== "ended" && call.participantCount >= 2;
  const detail = useCallDetail(needDetail ? callId : null).data;
  const names = needDetail
    ? (detail?.participants ?? []).filter((p) => p.state === "joined").map((p) => nameOf(Number(p.userId)))
    : [];
  const starter = nameOf(call.createdBy === null ? null : Number(call.createdBy));

  const line = callItemText(call, viewerId, t, names, starter);
  const Icon = group || call.media === "video" ? VideoIcon : PhoneIcon;
  const time = formatTime(message.createdAt, locale, THETA_TIME_ZONE);
  const peer = people.find((p) => !p.isSelf)?.user;
  const canCall = conversation?.can.call ?? false;
  const calling = line.action === "callBack" || line.action === "callAgain";
  // A live session blocks a new call; the header says so with a notice.
  const blocked = session !== null;

  const label = line.action === "callBack" ? t.callBack : line.action === "callAgain" ? t.callAgain : line.action === "join" ? t.join : t.returnToCall;
  const run = () => {
    if (line.action === "join") openLobby(conversationId, callId);
    else if (line.action === "return") setMinimised(false);
    else setConfirming(true);
  };
  // Inside the Expo app there are no calls: the line, without its buttons.
  const showButton = !inApp && line.action !== null && (calling ? canCall && !blocked : true);

  return (
    <div className="py-2 text-center text-xs">
      {(() => {
        const cls = cn("inline-flex items-center gap-1.5", line.emphasis ? "text-destructive" : "text-subtle-foreground");
        const body = (
          <>
            <Icon width={14} height={14} />
            <span>
              {line.text} · {time}
            </span>
          </>
        );
        return showButton && calling ? (
          <button type="button" onClick={run} className={cls}>
            {body}
          </button>
        ) : (
          <p className={cls}>{body}</p>
        );
      })()}
      {showButton && (
        <div className="mt-1">
          <button
            type="button"
            onClick={run}
            className={cn(
              "rounded-full px-3 py-1 text-sm font-semibold transition-opacity active:opacity-60",
              calling ? "text-primary hover:underline" : "bg-green-600 text-white hover:opacity-90",
            )}
          >
            {label}
          </button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        title={t.callBackTitle}
        description={t.callBackBody(personName(peer, locale))}
        confirmLabel={t.call}
        cancelLabel={t.cancel}
        variant="primary"
        onConfirm={() => {
          setConfirming(false);
          startCall(conversationId, call.media, false);
        }}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
