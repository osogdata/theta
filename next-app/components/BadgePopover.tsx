"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { Tooltip } from "./ui/Tooltip";
import { cn } from "./ui/cn";

/** React bubbles the popover's events through the card or row it sits in: they stop here. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * Put the popover under the trigger (over it when there is no room below),
 * inside the window. It is `position: fixed` so a row that clips (`truncate`,
 * `overflow-hidden`) does not cut it off; it is measured at 0,0 first, so an
 * ancestor with a transform, which moves where "fixed" starts, is allowed for.
 */
function place(trigger: HTMLElement, panel: HTMLElement) {
  const r = trigger.getBoundingClientRect();
  panel.style.top = "0px";
  panel.style.left = "0px";
  const origin = panel.getBoundingClientRect();
  const w = panel.offsetWidth;
  const h = panel.offsetHeight;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8 && r.top - h - 6 >= 8) top = r.top - h - 6;
  panel.style.left = `${left - origin.left}px`;
  panel.style.top = `${top - origin.top}px`;
}

export interface BadgePopoverProps {
  /** What the button shows: an icon, or an icon and words. */
  children: ReactNode;
  /** The button's name, when it shows only an icon. */
  label?: string;
  buttonClassName: string;
  /** Shown on hover and keyboard focus. */
  tooltip: string;
  /**
   * The tooltip says more than the button's name (the badge's source), so it
   * is also the button's description. Otherwise it repeats the name and is
   * only seen.
   */
  tooltipDescribes?: boolean;
  /** A tooltip of a sentence or two: it wraps in a narrow box instead of one line. */
  tooltipWraps?: boolean;
  /** What a click or a tap opens. */
  panel: ReactNode;
  className?: string;
}

/**
 * A BADGE THAT SAYS WHAT IT PROMISES: a real `<button>`, a tooltip on hover
 * or keyboard focus, and a small non-modal popover on a click or a tap (the
 * touch path, as `Tooltip` ignores touch).
 *
 * The popover follows the button in the document, so Tab goes from the button
 * into it (its "Læs mere"); focus stays on the button when it opens. Escape and
 * a press outside close it, and focus goes back to the button when it was in
 * the popover. Focus leaving both closes it too.
 */
export function BadgePopover({ children, label, buttonClassName, tooltip, tooltipDescribes, tooltipWraps, panel, className }: BadgePopoverProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const tooltipId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const wrapper = useRef<HTMLSpanElement>(null);

  // Back to the button when focus was in the popover (or lost), not when the press outside put it somewhere.
  const close = () => {
    const active = document.activeElement;
    const hadFocus = !active || active === document.body || !!wrapper.current?.contains(active);
    setOpen(false);
    if (hadFocus) trigger.current?.focus();
  };
  const panelRef = useDismissable<HTMLSpanElement>(open, close, {
    returnFocus: trigger,
    ignore: trigger,
    swallowOutside: true,
  });

  useLayoutEffect(() => {
    if (open && trigger.current && panelRef.current) place(trigger.current, panelRef.current);
  }, [open, panelRef]);
  useEffect(() => {
    if (!open) return;
    const again = () => {
      if (trigger.current && panelRef.current) place(trigger.current, panelRef.current);
    };
    window.addEventListener("resize", again);
    window.addEventListener("scroll", again, true);
    return () => {
      window.removeEventListener("resize", again);
      window.removeEventListener("scroll", again, true);
    };
  }, [open, panelRef]);

  return (
    <span
      ref={wrapper}
      className={cn("inline-flex align-middle", className)}
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null) && e.relatedTarget) setOpen(false);
      }}
    >
      <Tooltip
        label={tooltip}
        decorative={!tooltipDescribes}
        id={tooltipDescribes ? tooltipId : undefined}
        suppressed={open}
        floating
        bubbleClassName={tooltipWraps ? "w-64 max-w-[calc(100vw-1rem)] whitespace-normal leading-snug" : undefined}
      >
        <button
          ref={trigger}
          type="button"
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-describedby={tooltipDescribes ? tooltipId : undefined}
          onClick={(e) => {
            // A badge inside a card or a row: the press is the badge's alone.
            e.stopPropagation();
            e.preventDefault();
            setOpen((o) => !o);
          }}
          className={buttonClassName}
        >
          {children}
        </button>
      </Tooltip>
      {open && (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- only keeps the popover's presses from reaching the card or row around it; the popover has its own link
        <span
          ref={panelRef}
          id={panelId}
          onClick={stop}
          onPointerDown={stop}
          className="fixed z-[210] block w-72 max-w-[calc(100vw-1rem)] whitespace-normal rounded-xl border border-border bg-surface p-3 text-left text-sm font-normal text-foreground shadow-lg"
        >
          {panel}
        </span>
      )}
    </span>
  );
}
