"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/components/ui/cn";
import type { RemoteVideo } from "./session";

/** One video track in a `<video>`, aspect-fill by default. A remote one is attached through LiveKit (adaptiveStream). */
export function VideoTile({
  track,
  mirrored = false,
  fit = "cover",
  className,
}: {
  track: MediaStreamTrack | RemoteVideo;
  mirrored?: boolean;
  fit?: "cover" | "contain";
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if ("attach" in track) {
      track.attach(el);
      return () => void track.detach(el);
    }
    el.srcObject = new MediaStream([track]);
    void Promise.resolve(el.play?.()).catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [track]);
  return (
    <video
      ref={ref}
      autoPlay
      muted
      playsInline
      className={cn("size-full", fit === "cover" ? "object-cover" : "object-contain", mirrored && "-scale-x-100", className)}
    />
  );
}
