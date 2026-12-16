"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { projectToEdge } from "./fling";

/** Pointer travel (px) under which a press is a tap. */
const TAP_SLOP = 6;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Sample {
  t: number;
  x: number;
  y: number;
}

/**
 * The drag of a corner window (LocalPip, MiniWindow): it follows the pointer
 * 1:1, flings onto a side edge on release (`projectToEdge`), snaps there also
 * when the browser cancels the drag, and is re-clamped when the window
 * resizes. A press that does not travel is a tap (`onTap`). `pos` is the
 * element's top-left inside `getBounds()`; null = the element's CSS anchor.
 */
export function useEdgeDrag({
  ref,
  size,
  enabled = true,
  getBounds,
  onTap,
}: {
  ref: RefObject<HTMLElement | null>;
  size: { w: number; h: number };
  enabled?: boolean;
  /** The area the element lives in; default: its parent's box. */
  getBounds?: () => Box | undefined;
  onTap?: () => void;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ dx: number; dy: number; sx: number; sy: number; moved: boolean; samples: Sample[] } | null>(null);

  const bounds = useCallback(
    () => (getBounds ? getBounds() : ref.current?.parentElement?.getBoundingClientRect()),
    [getBounds, ref],
  );
  const toLocal = (e: PointerEvent) => {
    const b = bounds();
    return { x: e.clientX - (b?.left ?? 0), y: e.clientY - (b?.top ?? 0) };
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (!enabled || e.button > 0 || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const b = bounds();
    const origin = { x: rect.left - (b?.left ?? 0), y: rect.top - (b?.top ?? 0) };
    const p = toLocal(e);
    drag.current = { dx: p.x - origin.x, dy: p.y - origin.y, sx: e.clientX, sy: e.clientY, moved: false, samples: [{ t: e.timeStamp, ...p }] };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < TAP_SLOP) return;
    d.moved = true;
    setDragging(true);
    const p = toLocal(e);
    d.samples = [...d.samples.slice(-4), { t: e.timeStamp, ...p }];
    setPos({ x: p.x - d.dx, y: p.y - d.dy });
  };

  const release = (cancelled: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    setDragging(false);
    if (!d.moved) {
      if (!cancelled) onTap?.();
      return;
    }
    const b = bounds();
    if (!b || !pos) return;
    const first = d.samples[0]!;
    const last = d.samples[d.samples.length - 1]!;
    const dt = Math.max(1, last.t - first.t) / 1000;
    const velocity = cancelled ? { x: 0, y: 0 } : { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
    setPos(projectToEdge(pos, velocity, b, size));
  };

  // A smaller window brings a parked one back inside it.
  useEffect(() => {
    const onResize = () => {
      const b = bounds();
      if (b) setPos((p) => (p ? projectToEdge(p, { x: 0, y: 0 }, b, size) : p));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [bounds, size]);

  return {
    pos,
    setPos,
    dragging,
    bounds,
    bind: {
      onPointerDown,
      onPointerMove,
      onPointerUp: () => release(false),
      onPointerCancel: () => release(true),
    },
  };
}
