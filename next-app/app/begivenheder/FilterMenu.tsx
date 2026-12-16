"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";
import { useDismissable } from "@/lib/hooks/useDismissable";

const CHEVRON = (
  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted-foreground">
    <path d="M6 8l4 4 4-4" />
  </svg>
);

/**
 * A FILTER AS ONE BUTTON THAT SAYS WHAT IS CHOSEN (OSO-2357): Sted ("Aarhus
 * C, 10 km") and, on a phone, Tid ("I weekenden"). It opens a panel under it;
 * not modal: a click outside or Escape closes it and the focus goes back to
 * the button; the focus moving on past it closes it too. `children` gets `close`, for a choice that is final.
 *
 * `active`: something other than the default is chosen, said by the edge and
 * the weight, not by a fill alone.
 */
export function FilterMenu({
  text,
  label,
  panelLabel,
  icon,
  active,
  align = "start",
  className,
  children,
}: {
  /** What the button shows. */
  text: string;
  /** Its name for a screen reader: what it is, what is chosen, and that it opens. */
  label: string;
  panelLabel: string;
  icon?: ReactNode;
  active: boolean;
  /** Which edge the panel lines up with: `end` for a button at the end of its row. */
  align?: "start" | "end";
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const panel = useDismissable<HTMLDivElement>(open, () => setOpen(false), { returnFocus: button, ignore: button });
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div
      className={cn("relative min-w-0", className)}
      // Tabbing on past the panel closes it, so two are never open at once. A
      // click on the panel's own background moves the focus to nothing
      // (`relatedTarget` null): that stays open; a click outside is `useDismissable`'s.
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (open && to && !e.currentTarget.contains(to)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? `${ids}-panel` : undefined}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "inline-flex max-w-full min-h-9 items-center gap-1.5 rounded-control border bg-surface px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-surface-2",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active ? "border-primary font-medium" : "border-border",
        )}
      >
        {icon && <span className={active ? "text-primary" : "text-muted-foreground"}>{icon}</span>}
        <span className="truncate">{text}</span>
        {CHEVRON}
      </button>
      {open && (
        <div
          ref={panel}
          id={`${ids}-panel`}
          role="dialog"
          aria-label={panelLabel}
          className={cn(
            "animate-arrive absolute top-full z-30 mt-1.5 w-[min(22rem,calc(100vw-2.5rem))] rounded-card border border-border bg-surface p-3 shadow-lg",
            align === "end" ? "right-0" : "left-0",
          )}
        >
          <PanelBody render={children} close={close} />
        </div>
      )}
    </div>
  );
}

/** The panel's content, given the way to close it (a component, so `close` is a prop, not a call in render). */
function PanelBody({ render, close }: { render: (close: () => void) => ReactNode; close: () => void }) {
  return <>{render(close)}</>;
}
