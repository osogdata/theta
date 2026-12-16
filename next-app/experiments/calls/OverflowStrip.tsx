"use client";

import { useEntered } from "./useEntered";
import { CircleAvatar } from "./CallLayer";
import { MicOffIcon } from "./icons";
import type { RemotePeer } from "./session";
import type { CallRoster } from "./useCallPeer";
import { VideoTile } from "./VideoTile";
import { cn } from "@/components/ui/cn";

/** The people without a tile (§7.3): 72x72, 4 apart, from the right (where the local PiP is) leftwards, fading in over 0.15 s. */
export function OverflowStrip({ peers, roster, pipWidth }: { peers: RemotePeer[]; roster: CallRoster; pipWidth: number }) {
  const entered = useEntered();
  return (
    <div
      data-overflow-strip
      style={{ right: 6 + pipWidth + 4 }}
      className={cn(
        "absolute bottom-32 left-4 z-10 flex flex-row-reverse gap-1 overflow-x-auto transition-opacity duration-150",
        entered ? "opacity-100" : "opacity-0",
      )}
    >
      {peers.map((p) => {
        const person = roster.person(p.userId);
        return (
          <div
            key={p.identity}
            data-overflow-tile
            title={person.name}
            className="relative flex size-[72px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-white/15"
          >
            {p.video ? <VideoTile track={p.video} /> : <CircleAvatar peer={person} size={40} />}
            {!p.audioOn ? (
              <span className="absolute bottom-0.5 left-0.5 flex size-5 items-center justify-center rounded-full bg-black/70">
                <MicOffIcon width={12} height={12} />
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
