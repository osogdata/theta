"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import { BlurredAvatar, CallLayer } from "./CallLayer";
import { CallControls } from "./CallControls";
import { isControl, useSoundBlocked, type CallActions } from "./CallScreen";
import { GroupTile } from "./GroupTile";
import { gridShape, pickTiles } from "./gridLayout";
import { ChevronLeftIcon, InfoIcon } from "./icons";
import { JoinLeaveBanner } from "./JoinLeaveBanner";
import { LocalPip } from "./LocalPip";
import messages from "./messages";
import { OverflowStrip } from "./OverflowStrip";
import { ParticipantSheet } from "./ParticipantSheet";
import type { CallSnapshot } from "./session";
import { useFlip } from "./useFlip";
import { useAutoHide } from "./useAutoHide";
import type { CallRoster } from "./useCallPeer";
import { VideoTile } from "./VideoTile";

const SWIPED_KEY = "theta:calls:swiped";
const HINT_AFTER_MS = 3000;
/** 72 tall at 9:16. */
const PIP = { w: 40.5, h: 72 };

function swiped(): boolean {
  try {
    return localStorage.getItem(SWIPED_KEY) === "1";
  } catch {
    return false;
  }
}

/** The hint shows once 3 s have passed, unless the person has ever scrolled the pager. */
function useSwipeHint(enabled: boolean) {
  const [hint, setHint] = useState(false);
  useEffect(() => {
    if (!enabled || swiped()) return;
    const id = setTimeout(() => setHint(true), HINT_AFTER_MS);
    return () => clearTimeout(id);
  }, [enabled]);
  const onScroll = () => {
    setHint(false);
    try {
      localStorage.setItem(SWIPED_KEY, "1");
    } catch {
      /* it may show again next time */
    }
  };
  return [hint, onScroll] as const;
}

/**
 * The group call (iOS §7): up to 6 tiles of the latest speakers in a 2-column
 * grid, the rest in a strip, a speaker page under the grid, join/leave banners
 * and the participant sheet. The ringing caller is already in the room.
 */
export function GroupGrid({
  snapshot,
  roster,
  actions,
  onBack,
}: {
  snapshot: CallSnapshot;
  roster: CallRoster;
  actions: CallActions;
  onBack(): void;
}) {
  const t = useT(messages);
  const { phase, call, micOn, cameraOn, localVideo, remotes, connectedAt } = snapshot;
  const connected = connectedAt !== null;
  const reconnecting = phase === "reconnecting";
  const chrome = useAutoHide(remotes.some((p) => p.video) && !reconnecting);
  const [soundBlocked, enableSound] = useSoundBlocked(remotes.length);
  const gridRef = useRef<HTMLDivElement>(null);
  useFlip(gridRef);
  const [sheet, setSheet] = useState(false);
  const pager = remotes.length >= 2;
  const [hint, onPagerScroll] = useSwipeHint(pager);

  const { grid, overflow } = pickTiles(remotes);
  const rows = gridShape(grid.length).rows;
  const speaker = remotes.reduce<(typeof remotes)[number] | null>((best, p) => (!best || p.lastSpokeAt > best.lastSpokeAt ? p : best), null);

  const ringing = phase === "ringing" && remotes.length === 0;
  const ringed = (call?.participants ?? [])
    .filter((p) => p.state === "ringing" || p.state === "invited")
    .map((p) => roster.person(Number(p.userId)).name);
  const statusText = phase === "ending" && snapshot.status ? t[snapshot.status] : reconnecting ? t.reconnecting : ringing ? t.ringingGroup(ringed.length ? ringed : roster.others) : "";
  const fade = cn("transition-opacity duration-150 ease-in-out", !chrome.visible && "pointer-events-none opacity-0");
  const bigPip = remotes.length > 1;
  const vanity = remotes.length === 0 && cameraOn && localVideo !== null;

  const people = [
    { ...roster.self, id: -1, muted: !micOn },
    ...remotes.map((p) => ({ ...roster.person(p.userId), id: p.userId, muted: !p.audioOn })),
  ];

  // One flat grid, so a tile keeps its element (and its video) as people come and go.
  const spans = rows.flatMap((cols) => Array.from({ length: cols }, () => cols === 1));
  const gridView = (
    <div
      ref={gridRef}
      style={{ gridTemplateRows: `repeat(${rows.length}, minmax(0, 1fr))` }}
      className="grid size-full grid-cols-2 gap-1.5 p-1.5 pb-32 pt-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))]"
    >
      {grid.map((p, i) => (
        <GroupTile key={p.identity} peer={p} person={roster.person(p.userId)} className={spans[i] ? "col-span-2" : undefined} />
      ))}
    </div>
  );

  return (
    <CallLayer label={roster.name} onClick={(e) => !isControl(e) && chrome.toggle()}>
      {vanity ? <VideoTile track={localVideo} mirrored /> : <BlurredAvatar peer={roster} />}

      {remotes.length > 0 ? (
        pager ? (
          <div data-pager onScroll={onPagerScroll} className="absolute inset-0 snap-y snap-mandatory overflow-y-auto overscroll-contain">
            <div className="h-full snap-start">{gridView}</div>
            <div data-speaker-page className="flex h-full snap-start p-1.5 pb-32 pt-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))]">
              {speaker ? <GroupTile peer={speaker} person={roster.person(speaker.userId)} big className="flex-1" /> : null}
            </div>
          </div>
        ) : (
          <div className="absolute inset-0">{gridView}</div>
        )
      ) : null}

      {hint ? (
        <p className="pointer-events-none absolute inset-x-0 bottom-36 z-10 text-center text-sm text-white/80 transition-opacity duration-200 [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]">
          {t.swipeHint}
        </p>
      ) : null}

      <header className={cn("absolute inset-x-0 top-0 z-10 flex items-start px-2 pt-[max(0.5rem,env(safe-area-inset-top))]", fade)}>
        <button type="button" aria-label={t.back} onClick={onBack} className="flex size-10 items-center justify-center rounded-full active:opacity-60">
          <ChevronLeftIcon />
        </button>
        <div className="min-w-0 flex-1 px-2 text-center [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]">
          <h1 className="truncate text-lg font-semibold">{roster.name}</h1>
          <p className="truncate text-sm text-white/80">{statusText}</p>
        </div>
        <button type="button" aria-label={t.participants} onClick={() => setSheet(true)} className="flex size-10 items-center justify-center rounded-full active:opacity-60">
          <InfoIcon />
        </button>
      </header>

      <JoinLeaveBanner remotes={remotes} joined roster={roster} />

      {overflow.length > 0 ? <OverflowStrip peers={overflow} roster={roster} pipWidth={bigPip ? PIP.w : 0} /> : null}

      {cameraOn && localVideo && !vanity ? (
        bigPip ? (
          <div
            data-call-pip
            style={{ width: PIP.w, height: PIP.h }}
            className="absolute bottom-32 right-1.5 z-10 overflow-hidden rounded-[10px] bg-black shadow-lg"
          >
            <VideoTile track={localVideo} mirrored />
          </div>
        ) : (
          <LocalPip track={localVideo} micOn={micOn} connected={connected} flipLabel={t.flipCamera} onFlip={() => void actions.flipCamera()} />
        )
      ) : null}

      <div className="absolute inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-10 flex flex-col items-center gap-4">
        {soundBlocked ? (
          <button type="button" onClick={enableSound} className="rounded-full bg-white/25 px-4 py-2 text-sm active:opacity-60">
            {t.enableSound}
          </button>
        ) : null}
        <div className={fade}>
          <CallControls
            micOn={micOn}
            micAvailable={snapshot.micAvailable !== false}
            cameraOn={cameraOn}
            showFlip={!connected}
            onMic={(on) => void actions.setMic(on)}
            onCamera={(on) => void actions.setCamera(on)}
            onFlip={() => void actions.flipCamera()}
            onHangUp={() => void actions.hangUp()}
          />
        </div>
      </div>

      {sheet ? <ParticipantSheet people={people} onClose={() => setSheet(false)} /> : null}
    </CallLayer>
  );
}
