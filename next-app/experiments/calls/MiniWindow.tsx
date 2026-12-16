"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/components/ui/cn";
import { letterAvatarFallbackUrl } from "@/lib/avatar";
import { useT } from "@/lib/i18n/client";
import type { CallPeer } from "./CallLayer";
import messages from "./messages";
import type { CallSnapshot } from "./session";
import { useEdgeDrag, type Box } from "./useEdgeDrag";
import { VideoTile } from "./VideoTile";

const SIZE = { w: 160, h: 90 };
/** Room a thread's composer (and its Send button) needs at the bottom, CSS px. */
const COMPOSER = 56;

/** The area the window moves in: the viewport, less the composer, at every width. */
function viewportBounds(): Box {
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight - COMPOSER };
}

/**
 * The call while the user is elsewhere (iOS F8): 160x90 in the bottom-right
 * corner, the other side's video (the picture for a voice call) with your own
 * camera at 30% in its corner. Drags and flings like the local PiP; a tap
 * brings the call screen back. `z-[159]`: one step under the dialogs (160),
 * so it never covers an open one.
 */
export function MiniWindow({
  snapshot,
  peer,
  onRestore,
}: {
  snapshot: CallSnapshot;
  peer: CallPeer;
  onRestore(): void;
}) {
  const t = useT(messages);
  const ref = useRef<HTMLDivElement>(null);
  const { pos, dragging, bind } = useEdgeDrag({ ref, size: SIZE, getBounds: viewportBounds, onTap: onRestore });
  // Fades in on mount (0.2 s); reduced motion shows it at once.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const remote = snapshot.remotes.find((r) => r.video)?.video ?? null;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onRestore();
    }
  };

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={t.returnToCall}
      data-call-mini
      onKeyDown={onKeyDown}
      {...bind}
      style={{ width: SIZE.w, height: SIZE.h, ...(pos ? { left: pos.x, top: pos.y } : {}) }}
      className={cn(
        "fixed z-[159] cursor-grab touch-none overflow-hidden rounded-lg bg-black shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-white",
        // COMPOSER + the 4 px inset, matching where a fling comes to rest.
        !pos && "bottom-[60px] right-1",
        dragging && "cursor-grabbing",
        !dragging && "motion-safe:transition-[left,top] motion-safe:duration-[350ms] motion-safe:ease-[cubic-bezier(0.32,0.72,0,1)]",
      )}
    >
      <div
        data-call-mini-fade
        className={cn("size-full motion-safe:transition-opacity motion-safe:duration-200", shown ? "opacity-100" : "opacity-0")}
      >
      {remote ? (
        <VideoTile track={remote} />
      ) : (
        <div className="flex size-full items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- a small call avatar */}
          <img
            src={peer.avatar ?? letterAvatarFallbackUrl(peer.name)}
            alt=""
            draggable={false}
            className="size-14 rounded-full object-cover"
          />
        </div>
      )}
      {snapshot.localVideo ? (
        <div className="absolute bottom-1.5 right-1.5 h-[30%] w-[30%] overflow-hidden rounded-md bg-black">
          <VideoTile track={snapshot.localVideo} mirrored />
        </div>
      ) : null}
      </div>
    </div>
  );
}
