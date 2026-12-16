"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import { CircleAvatar } from "./CallLayer";
import messages from "./messages";
import type { RemotePeer } from "./session";
import type { CallRoster } from "./useCallPeer";

const SLIDE_MS = 350;
const HOLD_MS = 2000;
/** Joins that come within this of each other share a banner. */
const BATCH_MS = 150;

interface Event {
  kind: "joined" | "left";
  ids: number[];
}

/**
 * "Anna og Bo deltager nu" (§7.4): slides down, holds 2 s, slides up; one at a
 * time, joins and leaves that arrive together batched. Only for what happens
 * after `joined`: the people already there when you arrive are not news.
 */
export function JoinLeaveBanner({ remotes, joined, roster }: { remotes: RemotePeer[]; joined: boolean; roster: CallRoster }) {
  const t = useT(messages);
  const [current, setCurrent] = useState<Event | null>(null);
  const [shown, setShown] = useState(false);
  const push = useRef<(e: Event) => void>(() => {});
  const known = useRef<Set<number> | null>(null);

  useEffect(() => {
    const queue: Event[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let busy = false;
    let scheduled = false;
    const later = (ms: number, fn: () => void) => {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
    };
    const next = () => {
      scheduled = false;
      if (busy || queue.length === 0) return;
      busy = true;
      const kind = queue[0]!.kind;
      const ids = queue.filter((e) => e.kind === kind).flatMap((e) => e.ids);
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i]!.kind === kind) queue.splice(i, 1);
      setCurrent({ kind, ids });
      setShown(false);
      later(20, () => setShown(true));
      later(20 + SLIDE_MS + HOLD_MS, () => setShown(false));
      later(20 + 2 * SLIDE_MS + HOLD_MS, () => {
        setCurrent(null);
        busy = false;
        next();
      });
    };
    push.current = (e) => {
      queue.push(e);
      if (!busy && !scheduled) {
        scheduled = true;
        later(BATCH_MS, next);
      }
    };
    return () => {
      push.current = () => {};
      for (const id of timers) clearTimeout(id);
    };
  }, []);

  useEffect(() => {
    if (!joined) {
      known.current = null;
      return;
    }
    const now = new Set(remotes.map((p) => p.userId));
    const before = known.current;
    known.current = now;
    if (!before) return;
    const arrived = [...now].filter((id) => !before.has(id));
    const gone = [...before].filter((id) => !now.has(id));
    if (arrived.length) push.current({ kind: "joined", ids: arrived });
    if (gone.length) push.current({ kind: "left", ids: gone });
  }, [remotes, joined]);

  if (!current) return null;
  const people = current.ids.map((id) => roster.person(id));
  const names = people.map((p) => p.name);
  const text = current.kind === "joined" ? t.joinedBanner(names) : t.leftBanner(names);
  return (
    <div className="pointer-events-none absolute inset-x-0 top-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))] z-20 flex justify-center px-2">
      <div
        role="status"
        className={cn(
          "flex min-h-16 w-full max-w-lg items-center gap-3 rounded-lg bg-black/40 px-4 py-2 text-base backdrop-blur-xl transition-opacity duration-[350ms]",
          "motion-safe:transition-[opacity,transform]",
          shown ? "translate-y-0 opacity-100" : "motion-safe:-translate-y-[150%] opacity-0",
        )}
      >
        {people.length === 1 ? <CircleAvatar peer={people[0]!} size={40} /> : null}
        <span className="min-w-0 flex-1">{text}</span>
      </div>
    </div>
  );
}
