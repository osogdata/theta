"use client";

import { useT } from "@/lib/i18n/client";
import { BlurredAvatar, CallLayer, type CallPeer } from "./CallLayer";
import { HangUpIcon, PhoneIcon, VideoIcon } from "./icons";
import messages from "./messages";

/**
 * The ring (iOS §6.2): the caller's picture dark and blurred, name and kind
 * of call, `[Afvis] [Besvar]`; a video call adds "Besvar uden video" above.
 * No swipe, no pulse, no appear animation.
 */
export function IncomingScreen({
  media,
  peer,
  isGroup = false,
  groupName = "",
  answer,
  decline,
}: {
  media: "audio" | "video";
  /** A group ring is always video: `[Afvis] [Besvar] [Besvar uden video]` in one row. */
  isGroup?: boolean;
  /** The group's name, for its heading; `peer` is who is calling. */
  groupName?: string;
  peer: CallPeer;
  answer(withVideo: boolean): void;
  decline(): void;
}) {
  const t = useT(messages);
  const video = media === "video";
  if (isGroup) {
    return (
      <CallLayer label={groupName || peer.name}>
        <BlurredAvatar peer={peer} />
        <div className="absolute inset-0 bg-black/40" />
        <div className="relative flex h-full flex-col items-center px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[max(5rem,env(safe-area-inset-top))]">
          <h1 className="max-w-full truncate text-3xl font-semibold">{groupName || peer.name}</h1>
          <p className="mt-1 text-base text-white/80">{t.groupCalling(peer.name)}</p>
          <div className="mt-auto flex w-full max-w-[430px] items-start gap-3 [&>div]:flex-1">
            <RoundAction label={t.decline} color="bg-destructive-solid" onClick={decline}>
              <HangUpIcon width={32} height={32} />
            </RoundAction>
            <RoundAction label={t.answer} color="bg-green-600" onClick={() => answer(true)}>
              <VideoIcon width={32} height={32} />
            </RoundAction>
            <RoundAction label={t.answerWithoutVideo} color="bg-white/25" onClick={() => answer(false)}>
              <PhoneIcon width={32} height={32} />
            </RoundAction>
          </div>
        </div>
      </CallLayer>
    );
  }
  return (
    <CallLayer label={peer.name}>
      <BlurredAvatar peer={peer} />
      <div className="absolute inset-0 bg-black/40" />
      <div className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-black/60 to-transparent" />
      <div className="relative flex h-full flex-col items-center px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[max(5rem,env(safe-area-inset-top))]">
        <h1 className="max-w-full truncate text-3xl font-semibold">{peer.name}</h1>
        <p className="mt-1 text-base text-white/80">{video ? t.videoCallIncoming : t.voiceCallIncoming}</p>
        <div className="mt-auto flex flex-col items-center gap-5">
          {video ? (
            <button
              type="button"
              aria-label={t.answerWithoutVideo}
              onClick={() => answer(false)}
              className="rounded-full bg-white/25 px-6 py-3 text-base text-white active:opacity-60"
            >
              {t.answerWithoutVideo}
            </button>
          ) : null}
          <div className="flex items-start gap-[124px]">
            <RoundAction label={t.decline} color="bg-destructive-solid" onClick={decline}>
              <HangUpIcon width={32} height={32} />
            </RoundAction>
            <RoundAction label={t.answer} color="bg-green-600" onClick={() => answer(video)}>
              {video ? <VideoIcon width={32} height={32} /> : <PhoneIcon width={32} height={32} />}
            </RoundAction>
          </div>
        </div>
      </div>
    </CallLayer>
  );
}

function RoundAction({
  label,
  color,
  onClick,
  children,
}: {
  label: string;
  color: string;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className={`flex size-16 items-center justify-center rounded-full text-white active:opacity-60 ${color}`}
      >
        {children}
      </button>
      <span aria-hidden="true" className="text-sm">
        {label}
      </span>
    </div>
  );
}
