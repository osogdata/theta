"use client";

import { useLayoutEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "./cn";
import { SteadyLabel } from "./TabRow";
import { useSlidingMarker } from "@/lib/hooks/useSlidingMarker";

/**
 * ONE LIST, A FEW WAYS TO SEE IT — a segmented control (iOS, Material 3's
 * "segmented button"). For a choice that changes what a list shows: not a
 * second row of tabs, which Nielsen Norman Group advises against because two
 * rows of the same control blur which level you are on.
 *
 * One container holds every option; the chosen one is lifted out of it —
 * white (a step lighter in dark mode) and bold, so it is told apart by weight
 * and shape as well as colour. No shadow: the step in ground is enough. The
 * lifted chip SLIDES to the option you choose (`useSlidingMarker`), the way
 * the tab rows' bar does. In Windows high contrast, where grounds are thrown
 * away, the chip takes the system's selection colours.
 *
 * An option may be an icon (list / calendar): its name is then its
 * accessible name and its tooltip.
 *
 * `radio` when the choice is a SETTING (Lys / Mørk / System, the language):
 * a screen reader then says "radio button, 1 of 3, checked" rather than
 * "toggle button, pressed" — a choice that is kept, not a view of a list.
 * As a radio group it is ONE Tab stop, the chosen option, and the arrow keys
 * move the choice (WAI-ARIA radio group pattern) — or, `arrowsSelect={false}`
 * where a choice costs something (the language reloads the page), only move
 * between the options, and Enter or Space chooses.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  radio = false,
  arrowsSelect = true,
  fill = false,
  wrap = false,
  className,
  optionClassName,
}: {
  /** What is being chosen, for a screen reader ("Vis"). */
  label: string;
  /** `lang` when the label is in another language than the page ("English" on a Danish page). */
  /** `describedBy`: the id of the text that says what this option means, read with it. */
  options: { value: T; label: string; icon?: ReactNode; lang?: string; describedBy?: string }[];
  value: T;
  onChange: (value: T) => void;
  radio?: boolean;
  /** As a radio group: whether an arrow key chooses, or only moves (a choice that reloads or saves something heavy). */
  arrowsSelect?: boolean;
  /** As wide as its container, the options sharing it equally (a dialog's switch). */
  fill?: boolean;
  /**
   * Compact as usual, but where its container is too narrow the options go
   * onto more rows, whole words each, and share each row — Udseende's
   * settings at a larger text size (OSO-1243), or Greenlandic's long names.
   * While they all fit on one row the chip slides as usual; once they
   * actually wrap, the chosen option carries its own ground instead, since
   * the chip only moves along one row.
   */
  wrap?: boolean;
  className?: string;
  /** Added to every option — a tighter padding where room is short. */
  optionClassName?: string;
}) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const oneRow = useOneRow(wrap ? node : null);
  const sliding = useSlidingMarker(node, "[data-chosen]", value);
  const marker = !wrap || oneRow ? sliding : null;
  // The one Tab stop: the chosen option, or the first while none is (a value not offered, still loading).
  const stop = Math.max(0, options.findIndex((o) => o.value === value));
  const arrows = (e: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    // Alt/Ctrl/Cmd+arrow is the browser's (Back, a word, the line's end), not the choice's.
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const next = options[(at + step + options.length) % options.length];
    if (arrowsSelect) onChange(next.value);
    node?.querySelectorAll<HTMLButtonElement>("button")[options.indexOf(next)]?.focus();
  };
  return (
    <div
      ref={setNode}
      role={radio ? "radiogroup" : "group"}
      aria-label={label}
      className={cn(
        "relative gap-0.5 p-[3px] rounded-[10px] bg-gray-200 dark:bg-gray-800 border border-transparent",
        fill ? "flex w-full" : "inline-flex",
        wrap && "flex-wrap max-w-full",
        className,
      )}
    >
      {/* The chip, behind the options; until it is placed, the chosen option is its own. */}
      {marker && (
        <span
          aria-hidden
          style={marker}
          className="pointer-events-none absolute left-0 top-[3px] bottom-[3px] rounded-lg bg-surface dark:bg-gray-700 high-contrast:shadow-[inset_0_0_0_1px_var(--foreground)] transition-[transform,width] duration-250 ease-out motion-reduce:transition-none forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight]"
        />
      )}
      {options.map((option, at) => {
        const chosen = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role={radio ? "radio" : undefined}
            aria-checked={radio ? chosen : undefined}
            tabIndex={radio && at !== stop ? -1 : undefined}
            onKeyDown={radio ? (e) => arrows(e, at) : undefined}
            aria-pressed={radio ? undefined : chosen}
            data-chosen={chosen || undefined}
            lang={option.lang}
            aria-label={option.icon ? option.label : undefined}
            aria-describedby={option.describedBy}
            title={option.icon ? option.label : undefined}
            onClick={() => onChange(option.value)}
            className={cn(
              "relative min-h-[30px] py-1 rounded-lg text-[0.8125rem] whitespace-nowrap border border-transparent transition-colors duration-250 motion-reduce:transition-none",
              option.icon ? "px-2.5 flex items-center" : "px-3.5",
              fill && "flex-1",
              wrap && "grow",
              optionClassName,
              chosen
                ? cn(
                    "text-foreground font-semibold forced-colors:forced-color-adjust-none forced-colors:text-[HighlightText]",
                    !marker && "bg-surface dark:bg-gray-700 high-contrast:border-foreground forced-colors:bg-[Highlight]",
                  )
                : "text-muted-foreground font-medium hover:text-foreground",
            )}
          >
            {/* Keeps its width when it turns bold, so the words do not move. */}
            {option.icon ?? <SteadyLabel>{option.label}</SteadyLabel>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Whether a wrapping control's options all sit on one row. Measured from the options'
 * tops whenever the control changes size, which it does when a row is added.
 */
function useOneRow(container: HTMLElement | null): boolean {
  const [oneRow, setOneRow] = useState(true);
  useLayoutEffect(() => {
    if (!container) return;
    const measure = () => {
      const tops = Array.from(container.querySelectorAll<HTMLElement>(":scope > button"), (b) => b.offsetTop);
      setOneRow(tops.every((top) => top === tops[0]));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);
  return oneRow;
}
