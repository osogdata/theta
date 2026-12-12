"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useHoverEscape } from "@/lib/hooks/useHoverEscape";
import { cn } from "./cn";

/**
 * Where the label sits. The gap to the trigger is PADDING on the label's own
 * box, not a margin: the pointer crosses it without leaving the tooltip.
 */
const SIDE = {
  top: "bottom-full left-1/2 -translate-x-1/2 pb-1.5",
  "top-end": "bottom-full right-0 pb-1.5",
  bottom: "top-full left-1/2 -translate-x-1/2 pt-1.5",
  left: "right-full top-1/2 -translate-y-1/2 pr-1.5",
  right: "left-full top-1/2 -translate-y-1/2 pl-1.5",
} as const;

export interface TooltipProps {
  label: ReactNode;
  children: ReactNode;
  side?: keyof typeof SIDE;
  /** The trigger's wrapper: its position or display, when the default `relative inline-flex` is not it. */
  className?: string;
  /** The label's own box, for a look of its own (the emoji preview). */
  bubbleClassName?: string;
  /** Seen, not read: the control's own name already says it. */
  decorative?: boolean;
  /** The layer it draws in, when `z-50` is above what it should stay under. */
  layerClassName?: string;
  "data-testid"?: string;
  /** The label's id, for a trigger that names it in its own `aria-describedby`. */
  id?: string;
  /** Kept hidden for now: a popover the trigger opened says it already. */
  suppressed?: boolean;
  /**
   * Drawn on top of the page, not inside the trigger's parents: a card that
   * clips (`overflow-hidden`) or a neighbour in a higher layer (an avatar)
   * cannot cut it off. Placed above the trigger (below when there is no room),
   * inside the window. `side` is ignored.
   */
  floating?: boolean;
}

const neverChanges = () => () => {};

/** Above the trigger, centred, inside the window; below it when there is no room above. */
function placeFloating(trigger: HTMLElement, label: HTMLElement) {
  const r = trigger.getBoundingClientRect();
  const w = label.offsetWidth;
  const h = label.offsetHeight;
  const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
  const above = r.top - h;
  label.style.left = `${left}px`;
  if (above >= 8) {
    label.style.top = `${above}px`;
    label.style.paddingTop = "0px";
    label.style.paddingBottom = "6px";
  } else {
    label.style.top = `${r.bottom}px`;
    label.style.paddingTop = "6px";
    label.style.paddingBottom = "0px";
  }
}

/**
 * A LABEL ON HOVER OR KEYBOARD FOCUS, as WCAG 1.4.13 asks of content that
 * appears that way:
 *  - DISMISSIBLE: Escape hides it, wherever focus and the pointer are, until
 *    the pointer and focus have both left the trigger. It takes the key from
 *    nothing: whatever else is open answers the same Escape (`useHoverEscape`).
 *  - HOVERABLE: the pointer can move onto the label (to read it under a
 *    magnifier) without it going: the label is inside the wrapper, and the gap
 *    to the trigger is part of it. Hidden, it lets every press through.
 *  - PERSISTENT: it stays while hovered or focused; there is no timer.
 * A mouse's hover and the KEYBOARD's focus show it (`:focus-visible`): a click
 * or a tap focuses the control too, and left a label over the page.
 */
export function Tooltip({ label, children, side = "top", className, bubbleClassName, decorative, layerClassName, "data-testid": testId, id, suppressed, floating }: TooltipProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const active = hovered || focused;

  const shown = active && !dismissed && !suppressed;

  // A floating label lives in <body>, so it waits for the browser to have one.
  const mounted = useSyncExternalStore(neverChanges, () => true, () => false);
  const floatingLabel = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!floating || !shown || !wrapper.current || !floatingLabel.current) return;
    const trigger = wrapper.current;
    const box = floatingLabel.current;
    const again = () => placeFloating(trigger, box);
    again();
    window.addEventListener("resize", again);
    window.addEventListener("scroll", again, true);
    return () => {
      window.removeEventListener("resize", again);
      window.removeEventListener("scroll", again, true);
    };
  }, [floating, shown]);

  // Escape hides it, and is left for whatever else answers it too (`useHoverEscape`).
  const wrapper = useRef<HTMLSpanElement>(null);
  useHoverEscape(shown, () => setDismissed(true));
  // A focused trigger that is DISABLED (a send button, once the message is
  // sent) loses focus without a blur in some browsers: the next press or key
  // finds focus gone from it, and the label goes too.
  useEffect(() => {
    if (!focused) return;
    const check = () => {
      if (wrapper.current?.contains(document.activeElement)) return;
      setFocused(false);
      // As a blur would: with the pointer gone too, the next hover or focus shows it again.
      if (!hovered) setDismissed(false);
    };
    document.addEventListener("pointerdown", check, true);
    document.addEventListener("keydown", check, true);
    return () => {
      document.removeEventListener("pointerdown", check, true);
      document.removeEventListener("keydown", check, true);
    };
  }, [focused, hovered]);
  // Once the pointer and focus have both left, the next hover or focus shows it again.
  const onMouseLeave = () => {
    setHovered(false);
    if (!focused) setDismissed(false);
  };
  const onBlur = (e: FocusEvent<HTMLSpanElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setFocused(false);
    if (!hovered) setDismissed(false);
  };

  const bubble = (
    <span
      ref={floating ? floatingLabel : undefined}
      role={decorative ? undefined : "tooltip"}
      id={id}
      aria-hidden={decorative || undefined}
      data-testid={testId}
      data-shown={shown || undefined}
      className={cn(
        "transition-opacity",
        floating ? "fixed left-0 top-0 z-[205]" : cn("absolute z-50", SIDE[side]),
        layerClassName,
        shown ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      <span
        className={cn(
          "block whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium",
          "bg-foreground text-background shadow-md forced-colors:border forced-colors:border-[CanvasText]",
          bubbleClassName,
        )}
      >
        {label}
      </span>
    </span>
  );

  return (
    <span
      ref={wrapper}
      className={cn("relative inline-flex", className)}
      onPointerEnter={(e: PointerEvent) => {
        if (e.pointerType !== "touch") setHovered(true);
      }}
      onPointerLeave={onMouseLeave}
      onFocus={(e) => {
        if ((e.target as Element).matches(":focus-visible")) setFocused(true);
      }}
      onBlur={onBlur}
    >
      {children}
      {floating ? (mounted ? createPortal(bubble, document.body) : null) : bubble}
    </span>
  );
}
