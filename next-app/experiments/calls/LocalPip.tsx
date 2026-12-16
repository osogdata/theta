"use client";

import { useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import { FlipIcon, MicOffIcon } from "./icons";
import { projectToEdge } from "./fling";
import { useEdgeDrag } from "./useEdgeDrag";
import { VideoTile } from "./VideoTile";

const SMALL = { w: 90, h: 160 };
const BIG = { w: 170, h: 300 };

/**
 * The local camera in the corner (iOS §6.5): 90x160, bottom-right to start.
 * Once connected it follows the pointer 1:1, flings onto a side edge, and a
 * tap expands it to 170x300 with the flip-camera button. `pos` is its top-left
 * inside the screen; null = the CSS bottom-right anchor.
 */
export function LocalPip({
  track,
  micOn,
  connected,
  flipLabel,
  onFlip,
}: {
  track: MediaStreamTrack;
  micOn: boolean;
  connected: boolean;
  flipLabel: string;
  onFlip(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const size = expanded ? BIG : SMALL;
  const { pos, setPos, dragging, bounds, bind } = useEdgeDrag({
    ref,
    size,
    enabled: connected,
    onTap: () => {
      const next = !expanded;
      setExpanded(next);
      // Grown at an edge, it stays inside the screen.
      const b = bounds();
      if (b && pos) setPos(projectToEdge(pos, { x: 0, y: 0 }, b, next ? BIG : SMALL));
    },
  });

  return (
    <div
      ref={ref}
      data-call-pip
      data-expanded={expanded || undefined}
      {...bind}
      style={{ width: size.w, height: size.h, ...(pos ? { left: pos.x, top: pos.y } : {}) }}
      className={cn(
        "absolute z-10 touch-none overflow-hidden rounded-[10px] bg-black shadow-lg",
        !pos && "bottom-36 right-1",
        connected && "cursor-grab",
        dragging
          ? "cursor-grabbing"
          : "motion-safe:transition-[left,top,width,height] motion-safe:duration-[350ms] motion-safe:ease-[cubic-bezier(0.32,0.72,0,1)]",
      )}
    >
      <VideoTile track={track} mirrored />
      {!micOn ? (
        <span data-call-pip-mic-off className="absolute bottom-1 left-1 flex size-7 items-center justify-center rounded-full bg-black/70 text-white">
          <MicOffIcon width={16} height={16} />
        </span>
      ) : null}
      {expanded && connected ? (
        <button
          type="button"
          aria-label={flipLabel}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={onFlip}
          className="absolute right-1 top-1 flex size-12 items-center justify-center rounded-full bg-black/70 text-white active:opacity-60"
        >
          <FlipIcon />
        </button>
      ) : null}
    </div>
  );
}
