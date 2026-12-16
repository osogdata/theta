"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import { Spinner } from "@/components/ui/Spinner";
import { useT } from "@/lib/i18n/client";
import { CircleAvatar, type CallPeer } from "./CallLayer";
import { NO_MEDIA_TIMEOUT_MS } from "./constants";
import { avatarSize } from "./gridLayout";
import { MicOffIcon } from "./icons";
import messages from "./messages";
import type { RemotePeer } from "./session";
import { VideoTile } from "./VideoTile";

/** The tile's width, for the avatar's size. Before the first measure (and in jsdom) 200 px: the largest picture. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(200);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * One person in the grid (§7.3): their video, or a round picture over a
 * blurred copy of it. A person none of whose media has arrived shows a
 * spinner, and after `NO_MEDIA_TIMEOUT_MS` says so.
 */
export function GroupTile({ peer, person, big = false, className }: { peer: RemotePeer; person: CallPeer; big?: boolean; className?: string }) {
  const t = useT(messages);
  const [ref, width] = useWidth();
  const waiting = !peer.hasMedia && !peer.video;
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(() => setTimedOut(true), NO_MEDIA_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [waiting]);

  return (
    <div
      ref={ref}
      className={cn("relative min-h-0 min-w-0 overflow-hidden rounded-[10px] bg-white/10", className)}
      data-grid-tile={big ? undefined : ""}
      data-flip={big ? undefined : peer.identity}
    >
      {peer.video ? (
        <VideoTile track={peer.video} />
      ) : (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- a blurred backdrop, not content */}
          <img src={person.avatar ?? ""} alt="" aria-hidden="true" className="absolute inset-0 size-full scale-110 object-cover opacity-50 blur-2xl" hidden={!person.avatar} />
          <div className="relative flex size-full flex-col items-center justify-center gap-2 px-2 text-center">
            {waiting && timedOut ? (
              <p className="text-sm text-white/80">{t.noMedia(person.name)}</p>
            ) : waiting ? (
              <Spinner className="size-8" />
            ) : (
              <CircleAvatar peer={person} size={avatarSize(big ? 200 : width)} />
            )}
          </div>
        </>
      )}
      <span className="absolute bottom-1 left-1 flex max-w-[calc(100%-8px)] items-center gap-1 rounded-full bg-black/50 px-2 py-0.5 text-xs">
        {!peer.audioOn ? <MicOffIcon width={12} height={12} /> : null}
        <span className="truncate">{person.name}</span>
      </span>
    </div>
  );
}
