"use client";

import { useState } from "react";
import { ThetaError } from "@theta/api-client";
import { Notice } from "@/components/ui/Notice";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import { showNotice } from "@/lib/notice";
import { BlurredAvatar, CallLayer, CircleAvatar } from "./CallLayer";
import { AudioOutput, RoundButton } from "./CallControls";
import { CALL_FULL_TOAST_MS, CALL_MAX_PARTICIPANTS, GROUP_RING_MAX_MEMBERS } from "./constants";
import { ChevronLeftIcon, FlipIcon, MicIcon, MicOffIcon, PhoneIcon, VideoIcon, VideoOffIcon } from "./icons";
import messages from "./messages";
import type { CallSession, CallSnapshot } from "./session";
import { useCallDetail } from "./useCallQueries";
import type { CallRoster } from "./useCallPeer";
import { useEntered } from "./useEntered";
import { VideoTile } from "./VideoTile";

export type LobbyActions = Pick<CallSession, "hangUp" | "setMic" | "setCamera" | "flipCamera" | "start">;

/**
 * The group lobby (iOS §7.1): the camera preview, the group's face and who
 * will be rung or is already in, the controls, and the big green button.
 * It stays up while joining (a spinner in the button), and it is what a lost
 * connection falls back to, with its notice.
 */
export function Lobby({
  snapshot,
  roster,
  actions,
}: {
  snapshot: CallSnapshot;
  roster: CallRoster;
  actions: LobbyActions;
}) {
  const t = useT(messages);
  const entered = useEntered();
  const activeCallId = snapshot.activeCallId ?? snapshot.call?.id ?? null;
  const detail = useCallDetail(activeCallId).data;
  const [ring, setRing] = useState(true);
  const [refused, setRefused] = useState(false);
  const { micOn, cameraOn, localVideo, phase } = snapshot;

  const running = activeCallId !== null;
  const inCall = (detail?.participants ?? []).filter((p) => p.state === "joined").map((p) => roster.person(Number(p.userId)).name);
  const full = refused || inCall.length >= CALL_MAX_PARTICIPANTS;
  const joining = phase !== "lobby";
  const small = roster.memberCount <= GROUP_RING_MAX_MEMBERS;
  // A running call says nothing until its names are known.
  const status = running
    ? inCall.length > 0
      ? t.inCall(inCall)
      : null
    : small && ring
      ? t.ringingAll(roster.others)
      : t.notified(roster.others);
  const lost = snapshot.call !== null;

  const tooFull = () => showNotice(t.callFullToast(CALL_MAX_PARTICIPANTS), undefined, { ms: CALL_FULL_TOAST_MS });
  const go = () => {
    if (joining) return;
    if (full) return tooFull();
    actions.start(running ? {} : { ring: small && ring }).catch((err: unknown) => {
      if (err instanceof ThetaError && err.code === "callFull") {
        setRefused(true);
        tooFull();
      } else if (err instanceof ThetaError && err.code === "alreadyInCall") showNotice(t.alreadyInCall);
      else showNotice(t.failed);
    });
  };

  return (
    <CallLayer label={roster.name}>
      {cameraOn && localVideo ? <VideoTile track={localVideo} mirrored className="absolute inset-0" /> : <BlurredAvatar peer={roster} />}
      <div className="absolute inset-0 bg-black/30" />
      <button
        type="button"
        aria-label={t.close}
        onClick={() => void actions.hangUp()}
        className="absolute left-2 top-[max(0.5rem,env(safe-area-inset-top))] flex size-10 items-center justify-center rounded-full active:opacity-60"
      >
        <ChevronLeftIcon />
      </button>

      <div
        className={cn(
          "relative flex h-full flex-col items-center px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(4rem,env(safe-area-inset-top))] transition-opacity duration-200",
          "motion-safe:transition-[opacity,transform] motion-safe:ease-out",
          entered ? "scale-100 opacity-100" : "motion-safe:scale-150 opacity-0",
        )}
      >
        {lost ? <Notice tone="destructive" className="mb-4 w-full max-w-md text-center">{t.connectionLost}</Notice> : null}
        <div className="mt-auto flex flex-col items-center gap-2 text-center [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]">
          <CircleAvatar peer={roster} size={96} />
          <h1 className="max-w-full truncate text-2xl font-semibold">{roster.name}</h1>
          {status ? <p className="max-w-md text-base text-white/80">{status}</p> : null}
          {!cameraOn ? <p className="text-sm text-white/70">{t.cameraIsOff}</p> : null}
        </div>

        <div data-call-controls className="mt-6 flex items-center justify-center gap-3 min-[375px]:gap-4">
          <AudioOutput label={t.audioOutput} />
          {cameraOn ? (
            <RoundButton label={t.flipCamera} onClick={() => void actions.flipCamera()}>
              <FlipIcon />
            </RoundButton>
          ) : null}
          <RoundButton label={cameraOn ? t.cameraOff : t.cameraOn} on={cameraOn} onClick={() => void actions.setCamera(!cameraOn)}>
            {cameraOn ? <VideoIcon /> : <VideoOffIcon />}
          </RoundButton>
          {snapshot.micAvailable === false ? (
            <RoundButton label={t.noMicrophone} on={false} disabled onClick={() => showNotice(t.noMicNotice)}>
              <MicOffIcon />
            </RoundButton>
          ) : (
            <RoundButton label={micOn ? t.micOff : t.micOn} on={micOn} onClick={() => void actions.setMic(!micOn)}>
              {micOn ? <MicIcon /> : <MicOffIcon />}
            </RoundButton>
          )}
          {!running ? (
            <RoundButton
              label={small && ring ? t.ringOn : t.ringOff}
              on={small && ring}
              onClick={() => (small ? setRing(!ring) : showNotice(t.groupTooBig))}
            >
              <PhoneIcon />
            </RoundButton>
          ) : null}
        </div>

        <button
          type="button"
          onClick={go}
          aria-busy={joining || undefined}
          aria-label={joining ? t.connecting : undefined}
          className={cn(
            "mt-6 flex h-12 w-full max-w-sm items-center justify-center rounded-full text-base font-semibold text-white active:opacity-60",
            full && !joining ? "bg-white/25" : "bg-green-600",
          )}
        >
          {joining ? <Spinner className="size-6" /> : full ? t.callFull : running ? t.join : t.startCall}
        </button>
      </div>
    </CallLayer>
  );
}
