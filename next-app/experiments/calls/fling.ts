import { FLING_DURATION_MS, FLING_MIN_VELOCITY } from "./constants";

/** Gap between the PiP and the screen edge, CSS px. */
const INSET = 4;

/**
 * Where a released PiP comes to rest (iOS §6.5): thrown by its release
 * velocity (px/s, slower than `FLING_MIN_VELOCITY` counts as 0), then onto the
 * nearest left or right edge at any height, clamped inside the bounds.
 * `pos` is the PiP's top-left relative to the bounds.
 */
export function projectToEdge(
  pos: { x: number; y: number },
  velocity: { x: number; y: number },
  bounds: Pick<DOMRect, "width" | "height">,
  size: { w: number; h: number },
): { x: number; y: number } {
  const v = (n: number) => (Math.abs(n) < FLING_MIN_VELOCITY ? 0 : n);
  const t = FLING_DURATION_MS / 1000;
  const x = pos.x + v(velocity.x) * t;
  const y = pos.y + v(velocity.y) * t;
  const left = INSET;
  const right = Math.max(left, bounds.width - size.w - INSET);
  const bottom = Math.max(INSET, bounds.height - size.h - INSET);
  return {
    x: x + size.w / 2 < bounds.width / 2 ? left : right,
    y: Math.min(bottom, Math.max(INSET, y)),
  };
}
