"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import { FlipIcon, HangUpIcon, MicIcon, MicOffIcon, SpeakerIcon, VideoIcon, VideoOffIcon } from "./icons";
import { showNotice } from "@/lib/notice";
import messages from "./messages";

/** 56 px buttons, 48 under 375 px wide; 16 apart, 12 under. Press is opacity 0.6, never a scale. */
const BUTTON = "flex size-12 min-[375px]:size-14 items-center justify-center rounded-full active:opacity-60";

export function RoundButton({
  label,
  on = true,
  danger,
  disabled,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  danger?: boolean;
  /** Looks off and says so (`aria-disabled`), but stays tappable: a tap can explain why. */
  disabled?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={disabled ? label : undefined}
      aria-disabled={disabled || undefined}
      onClick={onClick}
      className={cn(BUTTON, disabled && "opacity-40", danger ? "bg-destructive-solid text-white" : on ? "bg-white/20 text-white" : "bg-white text-black")}
    >
      {children}
    </button>
  );
}

/** `[lydudgang?] [flip?] [video] [mikrofon] [læg på]`. */
export function CallControls({
  micOn,
  micAvailable = true,
  cameraOn,
  showFlip,
  onMic,
  onCamera,
  onFlip,
  onHangUp,
}: {
  micOn: boolean;
  /** false = no microphone on this machine: the button is shown off, and a tap explains. */
  micAvailable?: boolean;
  cameraOn: boolean;
  /** Before connect only: afterwards flip lives in the expanded PiP. */
  showFlip: boolean;
  onMic(on: boolean): void;
  onCamera(on: boolean): void;
  onFlip(): void;
  onHangUp(): void;
}) {
  const t = useT(messages);
  return (
    <div data-call-controls className="flex items-center justify-center gap-3 min-[375px]:gap-4">
      <AudioOutput label={t.audioOutput} />
      {showFlip && cameraOn ? (
        <RoundButton label={t.flipCamera} onClick={onFlip}>
          <FlipIcon />
        </RoundButton>
      ) : null}
      <RoundButton label={cameraOn ? t.cameraOff : t.cameraOn} on={cameraOn} onClick={() => onCamera(!cameraOn)}>
        {cameraOn ? <VideoIcon /> : <VideoOffIcon />}
      </RoundButton>
      {micAvailable ? (
        <RoundButton label={micOn ? t.micOff : t.micOn} on={micOn} onClick={() => onMic(!micOn)}>
          {micOn ? <MicIcon /> : <MicOffIcon />}
        </RoundButton>
      ) : (
        <RoundButton label={t.noMicrophone} on={false} disabled onClick={() => showNotice(t.noMicNotice)}>
          <MicOffIcon />
        </RoundButton>
      )}
      <RoundButton label={t.hangUp} danger onClick={onHangUp}>
        <HangUpIcon />
      </RoundButton>
    </div>
  );
}

type Sinkable = HTMLMediaElement & { setSinkId(id: string): Promise<void> };

/** Shown only where `setSinkId` exists and there are at least two outputs. */
export function AudioOutput({ label }: { label: string }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof HTMLMediaElement === "undefined" || !("setSinkId" in HTMLMediaElement.prototype)) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    let alive = true;
    navigator.mediaDevices
      .enumerateDevices()
      .then((all) => alive && setDevices(all.filter((d) => d.kind === "audiooutput")))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  if (devices.length < 2) return null;
  const choose = (deviceId: string) => {
    setOpen(false);
    for (const el of document.querySelectorAll<HTMLMediaElement>("audio[data-call-audio]")) {
      void (el as Sinkable).setSinkId(deviceId).catch(() => {});
    }
  };
  return (
    <div ref={ref} className="relative">
      <RoundButton label={label} onClick={() => setOpen((v) => !v)}>
        <SpeakerIcon />
      </RoundButton>
      {open ? (
        <div role="menu" aria-label={label} className="absolute bottom-full left-0 mb-2 min-w-48 rounded-card bg-surface py-1 text-sm text-foreground shadow-xl">
          {devices.map((d, i) => (
            <button
              key={d.deviceId || i}
              type="button"
              role="menuitem"
              onClick={() => choose(d.deviceId)}
              className="block w-full truncate px-4 py-2 text-left hover:bg-muted"
            >
              {d.label || `${label} ${i + 1}`}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
