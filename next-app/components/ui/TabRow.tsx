"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { usePrefersReducedMotion } from "@/lib/hooks/useIsDesktop";
import { useScrollableEdges } from "@/lib/hooks/useScrollableEdges";
import { useSlidingMarker } from "@/lib/hooks/useSlidingMarker";
import { tabPeek } from "@/lib/tabPeek";
import { cn } from "./cn";
import { UNCHOSEN_TAB } from "./forcedColors";

/**
 * THE SITE'S TAB ROW — one value, one choice — as ONE component: a group's
 * pages under its card, a group's admin pages and the settings pages on a
 * phone, and Kommende / Tidligere on Begivenheder. Three hand-made copies had
 * already drifted (one faded at its ends, the next was cut off sharply), so
 * every row is this.
 *
 * ONE CONTAINER: the tabs stand on a shared line, which is what makes them
 * read as one control rather than buttons that happen to sit together. The
 * line always fades out at both ends, so it never stops with a hard edge even
 * when the row is scrolled all the way to one end. While there is more to
 * scroll, the tabs themselves fade at that end too (OSO-545) — the page's grey,
 * since the row stands on the page's ground. Eight tabs are ~750px against the
 * ~370 a phone gives them; without the fade the row was simply cut off
 * mid-word, which reads as a fault rather than as something to drag. The
 * fades are `pointer-events-none` (they lie over the end tabs) and
 * `aria-hidden` (a screen reader is never the one who cannot tell it goes on).
 *
 * THE BAR SLIDES to the tab you choose, and the tab's name fades to purple
 * as it arrives (`useSlidingMarker`): one mark that moves, rather than one
 * that vanishes here and appears there.
 *
 * THE CHOSEN TAB is centred in the row by moving the ROW sideways only
 * (`scrollIntoView` also moved the page up or down to reach it): at once when
 * the page opens; after a tap the row GLIDES there while the bar slides, both
 * from the tap and both smooth. (An instant re-centre on top of the glide was
 * what made the bar jerk on a phone.)
 *
 * THE EDGE CUTS A TAB: where the tabs run on past the row, every tab gets a
 * little more room (`tabPeek`, the `--tab-peek` its `tabClass` adds) so the
 * row's right edge never falls in a gap between two tabs — a half tab under
 * the fade is what tells a reader there is more.
 */
export function TabRow({
  id,
  label,
  activeKey,
  fill = false,
  className,
  children,
}: {
  /** For a page that scrolls the row into place (the group's Chat tab). */
  id?: string;
  label: string;
  /**
   * A few tabs that fit: they share the line equally (two tabs, half each)
   * instead of bunching at its start. More than fit, and the row scrolls.
   */
  fill?: boolean;
  /** Changes when the chosen tab does — the row centres it then. */
  activeKey: string;
  className?: string;
  children: ReactNode;
}) {
  const { ref, node, start, end } = useScrollableEdges<HTMLElement>(activeKey);
  // Before the bar is measured (its hook comes after), so it lands on the
  // widened tab rather than sliding there.
  usePeek(node, fill);
  const marker = useSlidingMarker(node, '[data-active="true"]', activeKey);

  const reducedMotion = usePrefersReducedMotion();
  const placed = useRef(false);
  useEffect(() => {
    const active = node?.querySelector<HTMLElement>('[data-active="true"]');
    if (!node || !active) return;
    if (!placed.current || reducedMotion) {
      placed.current = true;
      centreInRow(active, false);
      return;
    }
    centreInRow(active, true);
  }, [node, activeKey, reducedMotion]);

  return (
    <div id={id} className={cn("relative", className)}>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[linear-gradient(to_right,transparent,var(--color-border)_24px,var(--color-border)_calc(100%-24px),transparent)]"
      />
      {start && (
        <div
          aria-hidden
          data-testid="tabs-fade-start"
          className={`pointer-events-none absolute inset-y-0 left-0 w-8 z-10 bg-gradient-to-r from-ground to-transparent ${HC_EDGE} forced-colors:border-r`}
        >
          <span className="hidden forced-colors:inline">‹</span>
        </div>
      )}
      {end && (
        <div
          aria-hidden
          data-testid="tabs-fade-end"
          className={`pointer-events-none absolute inset-y-0 right-0 w-8 z-10 bg-gradient-to-l from-ground to-transparent ${HC_EDGE} forced-colors:border-l`}
        >
          <span className="hidden forced-colors:inline">›</span>
        </div>
      )}
      {/* `data-own-pending`: a tab draws its own page's placeholder (`PendingTab`). */}
      {/* Once the sliding bar is placed, it is the bar: the chosen tab's own
          (the first paint's) gives way to it. */}
      <nav
        ref={ref}
        aria-label={label}
        data-own-pending
        data-sliding={marker ? "" : undefined}
        className={cn(
          "relative flex gap-1 overflow-x-auto no-scrollbar [&[data-sliding]>[data-active=true]]:border-transparent forced-colors:[&[data-sliding]>[data-active=true]]:border-b-[color:Canvas]",
          fill && "[&>a]:flex-1 [&>a]:justify-center [&>button]:flex-1 [&>button]:justify-center",
        )}
      >
        {children}
        {marker && (
          <span
            aria-hidden
            style={marker}
            className="pointer-events-none absolute left-0 bottom-0 h-[3px] bg-primary transition-[transform,width] duration-250 ease-out motion-reduce:transition-none forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight]"
          />
        )}
      </nav>
    </div>
  );
}

/**
 * The fades' stand-in in Windows high contrast, which drops the page's grey
 * the fade was drawn in, leaving the end tab simply cut mid-word: a solid
 * edge with a line and a chevron that says the row goes on. Clear of the
 * line the bar stands on (`bottom-[3px]`).
 */
const HC_EDGE =
  "forced-colors:bg-none forced-colors:bg-[color:Canvas] forced-colors:w-[26px] forced-colors:bottom-[3px] forced-colors:border-[color:CanvasText] forced-colors:text-[color:CanvasText] forced-colors:flex forced-colors:items-center forced-colors:justify-center forced-colors:text-xl forced-colors:font-semibold";

/** The room `tabPeek` asks for, kept up as the row's width changes. */
function usePeek(node: HTMLElement | null, fill: boolean) {
  useLayoutEffect(() => {
    if (!node || fill) return;
    const apply = () => {
      const tabs = Array.from(node.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches("a, button"));
      const now = parseFloat(node.style.getPropertyValue("--tab-peek")) || 0;
      const natural = tabs.map((tab) => tab.getBoundingClientRect().width - 2 * now);
      const gap = parseFloat(getComputedStyle(node).columnGap) || 0;
      const next = tabPeek(natural, gap, node.clientWidth);
      if (next !== now) node.style.setProperty("--tab-peek", `${next}px`);
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, fill]);
}

/** Slide `tab` to the middle of its row, moving only the row. */
function centreInRow(tab: HTMLElement, smooth: boolean) {
  const row = tab.closest("nav");
  if (!row) return;
  const left = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  const target = Math.max(0, left);
  if (typeof row.scrollTo === "function") row.scrollTo({ left: target, behavior: smooth ? "smooth" : "auto" });
  else row.scrollLeft = target;
}

/**
 * A tab's look. The chosen one is purple with a 3px purple bar on the line,
 * and bold — told apart by bar and weight as well as colour, so it survives
 * without colour and in Windows high contrast (the bar is a border, and
 * borders are kept). The others are the muted grey, darker under the pointer;
 * their bar is see-through, which high contrast would paint in the text
 * colour — under every tab — so there it is the Canvas instead.
 * The focus ring is drawn INSIDE the tab, for the keyboard only: outside it,
 * the scrolling row cut it to two stray lines. (High contrast's ring is an
 * outline, `globals.css`, pulled inside the same way.)
 */
export function tabClass(active: boolean): string {
  return cn(
    "h-10 px-[calc(0.875rem+var(--tab-peek,0px))] shrink-0 flex items-center gap-1.5 whitespace-nowrap text-sm border-b-[3px] transition-colors duration-250 motion-reduce:transition-none outline-none -outline-offset-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary rounded-t-md",
    active
      ? "border-primary text-primary font-semibold"
      : `border-transparent ${UNCHOSEN_TAB} text-muted-foreground font-medium hover:text-gray-700 dark:hover:text-gray-300`,
  );
}

/**
 * A label that keeps its width when it turns bold: a bold copy drawn by CSS
 * (`::after`, invisible and zero-high) holds the room, so choosing a tab does
 * not nudge the words beside it. CSS rather than a second element, so the
 * word is in the page once — for a screen reader and for a search.
 */
export function SteadyLabel({ children }: { children: string }) {
  return (
    <span
      data-label={children}
      className="inline-flex flex-col after:content-[attr(data-label)] after:h-0 after:overflow-hidden after:invisible after:font-semibold"
    >
      {children}
    </span>
  );
}
