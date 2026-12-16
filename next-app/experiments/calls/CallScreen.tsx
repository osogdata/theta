"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import { BlurredAvatar, CallLayer, type CallPeer } from "./CallLayer";
import { CallControls } from "./CallControls";
import { ChevronLeftIcon } from "./icons";
import { LocalPip } from "./LocalPip";
import messages from "./messages";
import type { CallSession, CallSnapshot } from "./session";
import { TogglePill } from "./TogglePill";
import { useAutoHide } from "./useAutoHide";
import { VideoTile } from "./VideoTile";

export type CallActions = Pick<CallSession, "hangUp" | "setMic" | "setCamera" | "flipCamera">;

/** `MM:SS`, and `H:MM:SS` after an hour. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return now;
}

/** The `reconnecting` blink: opacity 1 and 0.2 over 0.7 s, alternating; back to 1 at once when it stops. */
function useBlink(on: boolean) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof el.animate !== "function") return;
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const anim = el.animate([{ opacity: 1 }, { opacity: 0.2 }], {
      duration: 700,
      iterations: Infinity,
      direction: "alternate",
      easing: "ease-in-out",
    });
    return () => anim.cancel();
  }, [on]);
  return ref;
}

/** A button's own click must not toggle the chrome. */
export const isControl = (e: MouseEvent) => (e.target as HTMLElement).closest("button, [role=menu], [data-call-pip]") !== null;

/** Browsers can refuse to start remote audio before a gesture: offer one tap to start it. */
export function useSoundBlocked(remoteCount: number): [boolean, () => void] {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const check = () =>
      setBlocked([...document.querySelectorAll<HTMLMediaElement>("audio[data-call-audio]")].some((a) => a.paused));
    const id = setInterval(check, 1000);
    return () => clearInterval(id);
  }, [remoteCount]);
  const enable = () => {
    for (const a of document.querySelectorAll<HTMLMediaElement>("audio[data-call-audio]")) void a.play().catch(() => {});
    setBlocked(false);
  };
  return [blocked, enable];
}

/** The 1:1 call (iOS §6): remote video or blurred avatar, header, local PiP, controls. */
export function CallScreen({
  snapshot,
  peer,
  actions,
  onBack,
}: {
  snapshot: CallSnapshot;
  peer: CallPeer;
  actions: CallActions;
  onBack(): void;
}) {
  const t = useT(messages);
  const { phase, status, connectedAt, micOn, cameraOn, localVideo, remotes } = snapshot;
  const connected = connectedAt !== null;
  const remoteVideo = remotes[0]?.video ?? null;
  const vanity = !connected && cameraOn && localVideo !== null;
  const reconnecting = phase === "reconnecting";
  const chrome = useAutoHide(remoteVideo !== null && !reconnecting);
  const now = useNow(connected);
  const blink = useBlink(status === "reconnecting");
  const [soundBlocked, enableSound] = useSoundBlocked(remotes.length);

  // The pill names what just changed.
  const [seen, setSeen] = useState({ micOn, cameraOn });
  const [pill, setPill] = useState<{ id: number; text: string } | null>(null);
  if (seen.micOn !== micOn || seen.cameraOn !== cameraOn) {
    setSeen({ micOn, cameraOn });
    // No microphone: it going off is not news, the notice says it.
    if (!(snapshot.micAvailable === false && seen.micOn !== micOn)) {
      const text = seen.micOn !== micOn ? (micOn ? t.micOn : t.micOff) : cameraOn ? t.cameraOn : t.cameraOff;
      setPill({ id: (pill?.id ?? 0) + 1, text });
    }
  }

  const statusText = status ? t[status] : connected ? formatElapsed(now - connectedAt) : "";
  const fade = cn("transition-opacity duration-150 ease-in-out", !chrome.visible && "pointer-events-none opacity-0");

  return (
    <CallLayer label={peer.name} onClick={(e) => !isControl(e) && chrome.toggle()}>
      {remoteVideo ? (
        <VideoTile track={remoteVideo} />
      ) : vanity ? (
        <VideoTile track={localVideo} mirrored />
      ) : (
        <BlurredAvatar peer={peer} />
      )}

      <header className={cn("absolute inset-x-0 top-0 flex items-start px-2 pt-[max(0.5rem,env(safe-area-inset-top))]", fade)}>
        <button
          type="button"
          aria-label={t.back}
          onClick={onBack}
          className="flex size-10 items-center justify-center rounded-full active:opacity-60"
        >
          <ChevronLeftIcon />
        </button>
        <div className="min-w-0 flex-1 px-2 text-center [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]">
          <h1 className="truncate text-lg font-semibold">{peer.name}</h1>
          <p
            ref={blink}
            data-reconnecting={status === "reconnecting" ? "true" : undefined}
            className="text-sm tabular-nums text-white/80"
          >
            {statusText}
          </p>
        </div>
        <div className="size-10" aria-hidden="true" />
      </header>

      {cameraOn && localVideo && !vanity ? (
        <LocalPip track={localVideo} micOn={micOn} connected={connected} flipLabel={t.flipCamera} onFlip={() => void actions.flipCamera()} />
      ) : null}

      <div className="absolute inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-4">
        <TogglePill message={pill} />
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
    </CallLayer>
  );
}
