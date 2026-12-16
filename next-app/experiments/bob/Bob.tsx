"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Group } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import { usePrefersReducedMotion } from "@/lib/hooks/useIsDesktop";
import { BobEngine } from "./engine";
import { useBobAsleep, useGroupBob } from "./useBob";
import m from "./messages";

/**
 * BOB'S STAGE: the group card, in one positioned box. He stands on its inside
 * bottom edge and stays within it.
 *
 * Always the same wrapper, Bob or no Bob, so turning him on never remounts the
 * card. The box takes the card's place in the page column, so the column's
 * spacing (GroupFrame's `space-y-4`) still falls between it and the tabs.
 * Bob comes AFTER the card: the card's own content is read and tabbed to
 * first, and his z-index keeps him in front of it.
 */
export function BobStage({ group, children }: { group: Group; children: ReactNode }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const { data } = useGroupBob(group);
  const on = data?.granted === true && data.enabled;
  return (
    <div ref={stageRef} className="relative">
      {children}
      {on && <BobSlot key={group.id} groupId={group.id} stageRef={stageRef} />}
    </div>
  );
}

/**
 * Bob, or where he sleeps when this browser put him to bed. Putting him to bed
 * or waking him swaps one control for the other, so focus moves with it.
 */
function BobSlot({ groupId, stageRef }: { groupId: number; stageRef: RefObject<HTMLDivElement | null> }) {
  const t = useT(m);
  const [asleep, setAsleep] = useBobAsleep(groupId);
  // Set by the swap itself, so a page that merely loads with him asleep or awake steals no focus.
  const moveFocus = useRef(false);
  const focusIfMoved = (el: HTMLElement | null) => {
    if (el && moveFocus.current) {
      moveFocus.current = false;
      el.focus({ preventScroll: true });
    }
  };
  if (asleep) {
    return (
      <button
        ref={focusIfMoved}
        data-bob
        type="button"
        onClick={() => {
          moveFocus.current = true;
          setAsleep(false);
        }}
        aria-label={t.wake}
        title={t.wake}
        className="absolute left-2 top-2 z-[2] rounded-md border border-border bg-surface/85 px-1.5 py-0.5 font-mono text-[11px] leading-4 tracking-wider text-muted-foreground backdrop-blur-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden>{t.snore}</span>
      </button>
    );
  }
  return (
    <BobLayer
      stageRef={stageRef}
      handleRef={focusIfMoved}
      // Decided when "Læg Bob i seng" is chosen; dropped if focus has gone
      // somewhere else on the page by the time he has faded out.
      onTuck={() => {
        moveFocus.current = true;
      }}
      onAsleep={() => {
        const at = document.activeElement;
        if (at && at !== document.body && !stageRef.current?.contains(at)) moveFocus.current = false;
        setAsleep(true);
      }}
    />
  );
}

function BobLayer({
  stageRef,
  handleRef: onHandle,
  onTuck,
  onAsleep,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  handleRef: (el: HTMLElement | null) => void;
  onTuck: () => void;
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
  const onHandleRef = useRef(onHandle);
  useEffect(() => {
    reducedRef.current = reduced;
    onAsleepRef.current = onAsleep;
    onHandleRef.current = onHandle;
  });

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const handle = handleRef.current;
    if (!stage || !canvas || !handle) return;
    onHandleRef.current(handle);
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
      {/* eslint-disable-next-line jsx-a11y/no-aria-hidden-on-focusable -- a <canvas> without tabIndex is not focusable; jsx-a11y counts every canvas as interactive */}
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 z-[1] h-full w-full [image-rendering:pixelated]"
      />
      <button
        ref={handleRef}
        data-bob
        type="button"
        aria-label={t.handleLabel}
        className="absolute left-0 top-0 z-[2] cursor-grab touch-none select-none rounded-md bg-transparent [-webkit-tap-highlight-color:transparent] active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {menu && (
        <div
          data-bob
          role="menu"
          aria-label={t.menuLabel}
          // Only when focus went somewhere: Safari blurs a pressed button with
          // no target, which would close the menu before its click lands.
          onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(null);
          }}
          className="absolute z-[3] rounded-lg border border-border bg-surface p-1 shadow-lg"
          style={{ left: menu.x, top: menu.y, transform: "translate(-50%, calc(-100% - 6px))" }}
        >
          <button
            ref={menuItemRef}
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              onTuck();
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
