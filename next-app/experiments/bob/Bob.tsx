"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Group } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import { usePrefersReducedMotion } from "@/lib/hooks/useIsDesktop";
import { BobEngine } from "./engine";
import { useBobAsleep, useGroupBob } from "./useBob";
import m from "./messages";

/**
 * BOB'S STAGE: the group card and the tab row under it, in one positioned box.
 *
 * Always the same wrapper, Bob or no Bob, so turning him on never remounts the
 * card. `space-y-4` repeats the page column's own spacing (GroupFrame), so the
 * card and the tabs sit exactly as they did as its direct children. Bob goes
 * FIRST: he is absolutely placed, and the last child must stay the tab row,
 * which `space-y` leaves without a bottom margin.
 */
export function BobStage({ group, children }: { group: Group; children: ReactNode }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const { data } = useGroupBob(group);
  const on = data?.granted === true && data.enabled;
  return (
    <div ref={stageRef} className="relative space-y-4">
      {on && <BobSlot key={group.id} groupId={group.id} stageRef={stageRef} />}
      {children}
    </div>
  );
}

/** Bob, or where he sleeps when this browser put him to bed. */
function BobSlot({ groupId, stageRef }: { groupId: number; stageRef: RefObject<HTMLDivElement | null> }) {
  const t = useT(m);
  const [asleep, setAsleep] = useBobAsleep(groupId);
  if (asleep) {
    return (
      <button
        type="button"
        onClick={() => setAsleep(false)}
        aria-label={t.wake}
        title={t.wake}
        className="absolute left-2 top-2 z-[2] rounded-md border border-border bg-surface/85 px-1.5 py-0.5 font-mono text-[11px] leading-4 tracking-wider text-muted-foreground backdrop-blur-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden>{t.snore}</span>
      </button>
    );
  }
  return <BobLayer stageRef={stageRef} onAsleep={() => setAsleep(true)} />;
}

function BobLayer({
  stageRef,
  onAsleep,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  onAsleep: () => void;
}) {
  const t = useT(m);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const menuItemRef = useRef<HTMLButtonElement>(null);
  const engineRef = useRef<BobEngine | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const reduced = usePrefersReducedMotion();
  const reducedRef = useRef(reduced);
  const onAsleepRef = useRef(onAsleep);
  useEffect(() => {
    reducedRef.current = reduced;
    onAsleepRef.current = onAsleep;
  });

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const handle = handleRef.current;
    if (!stage || !canvas || !handle) return;
    const engine = new BobEngine({
      stage,
      canvas,
      handle,
      reducedMotion: () => reducedRef.current,
      onMenu: setMenu,
      onLeft: () => onAsleepRef.current(),
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [stageRef]);

  // The menu: focus its item, and close on Escape or a press anywhere else.
  useEffect(() => {
    if (!menu) return;
    menuItemRef.current?.focus();
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        handleRef.current?.focus();
      } else if (menuItemRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
    };
  }, [menu]);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 z-[1] h-full w-full [image-rendering:pixelated]"
      />
      <button
        ref={handleRef}
        type="button"
        aria-label={t.handleLabel}
        aria-haspopup="menu"
        className="absolute left-0 top-0 z-[2] cursor-grab touch-none select-none rounded-md bg-transparent [-webkit-tap-highlight-color:transparent] active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {menu && (
        <div
          role="menu"
          aria-label={t.menuLabel}
          className="absolute z-[3] rounded-lg border border-border bg-surface p-1 shadow-lg"
          style={{ left: menu.x, top: menu.y, transform: "translate(-50%, calc(-100% - 6px))" }}
        >
          <button
            ref={menuItemRef}
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              engineRef.current?.leave();
            }}
            className="block whitespace-nowrap rounded-md px-3 py-1.5 text-left text-sm text-foreground hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
          >
            {t.tuck}
          </button>
        </div>
      )}
    </>
  );
}
