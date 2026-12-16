"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import {
  LOADER_AFTER_MS,
  arrivedAfterWait,
  holdUntil,
  loaderHandingOver,
  noteArrived,
  noteContentShown,
  noteLoaderGone,
  noteLoaderShown,
  waitStartedAt,
} from "@/lib/loadClock";
import { cn } from "./cn";

/**
 * WHAT A PAGE SHOWS WHILE ITS CONTENT IS ON ITS WAY (2026-10-21): nothing for
 * the first second, then a turning circle in the middle of where the content
 * will be (`loadClock`). Screen readers hear "Indlæser…"; with no words on
 * screen the turn is the only cue, so it turns under "reduce motion" too
 * (2026-10-23). In high contrast it is drawn in the system's text colour: a
 * rim with a solid piece running inside it.
 *
 * Draw it wherever a loading view stood before: every step of one wait draws
 * the same loader, so it comes once and does not restart.
 */
export function Loader({
  label,
  late = false,
  fill = true,
  className,
}: {
  label?: string;
  /** The caller has already waited its second (a search times its own): shown at once. */
  late?: boolean;
  /**
   * Where a page's content will land, it takes the rest of the screen below
   * it and the circle sits in the middle of that (2026-10-23). Off for a
   * small part — "load more" at a list's end, a dialog, a card's corner.
   */
  fill?: boolean;
  className?: string;
}) {
  const t = useT(common);
  const shown = useShownAfterWait(late);
  const room = useRestOfScreen(fill);
  useNoFadeAround(room, shown === "there");
  // One turn a second for every loader on the site, so a step handing over to
  // the next does not restart the turn.
  const [phase] = useState(() => -(Date.now() % 1000));
  useEffect(() => {
    if (!shown) return;
    noteLoaderShown();
    return () => noteLoaderGone();
  }, [shown]);
  // Gone, shown or not: the wait it stood for is over, and the next one — a
  // filter, a form sent — counts from its own start, not from the tap.
  useEffect(() => () => noteArrived(), []);
  // Its room is kept from the start, so the circle coming at the second
  // pushes nothing below it down.
  return (
    <div
      ref={room}
      data-loader
      role={shown ? "status" : undefined}
      aria-hidden={!shown || undefined}
      className={cn("flex items-center justify-center py-12", className)}
    >
      {shown ? (
        // It fades in when it comes at the second; a later step of the same
        // wait takes over from a loader already there, so it is simply there.
        <span className={cn("flex", shown === "coming" && "animate-[fade-in_0.3s_ease-out]")}>
          <Spinner phase={phase} />
          <span className="sr-only">{label ?? t.loading}</span>
        </span>
      ) : (
        <div className="h-10 w-10" />
      )}
    </div>
  );
}

/** The loader's circle: an arc running round its track, one turn a second. */
function Spinner({ phase }: { phase: number }) {
  return (
    <svg
      aria-hidden
      // The turn's phase is the clock's: a server-drawn circle's differs.
      suppressHydrationWarning
      width="40"
      height="40"
      viewBox="0 0 40 40"
      fill="none"
      strokeWidth="4"
      style={{ animationDelay: `${phase}ms` }}
      className="shrink-0 animate-spin"
    >
      <g className="forced-colors:hidden">
        <circle cx="20" cy="20" r="17" stroke="currentColor" className="text-border" />
        <circle cx="20" cy="20" r="17" stroke="currentColor" strokeLinecap="round" strokeDasharray="30 77" className="text-foreground" />
      </g>
      {/* High contrast: two rims and a solid piece between them, all in the
          text colour — no colour to tell apart, only shape. */}
      <g className="hidden forced-colors:inline" stroke="currentColor">
        <circle cx="20" cy="20" r="17" strokeWidth="2" />
        <circle cx="20" cy="20" r="11" strokeWidth="2" />
        <circle cx="20" cy="20" r="14" strokeLinecap="round" strokeDasharray="24 64" />
      </g>
    </svg>
  );
}

/**
 * True from a second after the wait began (the tap that started it, or now).
 * Worked out before the first paint rather than during render, so the page
 * the server drew — which knows no tap — is the one the browser hydrates.
 */
function useShownAfterWait(late: boolean): false | "coming" | "there" {
  const [shown, setShown] = useState<false | "coming" | "there">(late && "coming");
  useLayoutEffect(() => {
    if (late) return;
    const left = loaderHandingOver() ? 0 : waitStartedAt() + LOADER_AFTER_MS - Date.now();
    // Past the second already (a later step of the same wait): before the
    // paint, so the loader does not go for a frame between two steps — and
    // simply there, not fading in a moment later.
    if (left <= 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShown("there");
      return;
    }
    const timer = setTimeout(() => setShown("coming"), left);
    return () => clearTimeout(timer);
  }, [late]);
  return shown;
}

/**
 * A loader taking over from one already on screen does not fade in — and nor
 * may the box it arrives in (2026-10-23): a page or card fading in as it
 * arrives, still waiting, would bring the circle a second time. So the box
 * loses its fade before the first paint, and the content in it fades in by
 * itself when it comes. A class taken off here stays off: the box's fade was
 * decided when it arrived.
 */
function useNoFadeAround(ref: RefObject<HTMLElement | null>, takingOver: boolean) {
  useLayoutEffect(() => {
    if (!takingOver) return;
    for (let box = ref.current?.parentElement; box; box = box.parentElement) {
      if (!box.classList.contains("animate-arrive")) continue;
      // Only a box arriving with it — its fade just begun. One that arrived
      // earlier, its fade under way or played, is not this loader's to stop.
      const arriving = box.getAnimations?.().some((a) => Number(a.currentTime ?? 0) < 100) ?? true;
      if (arriving) box.classList.remove("animate-arrive");
    }
  }, [ref, takingOver]);
}

/**
 * Stretches the loader to the bottom of the window from where it starts —
 * the room the page's content will land in — measured before the first
 * paint and again when the window changes size. A loader that starts in the
 * window's lowest quarter keeps its own height. A room that ends above the
 * window's bottom (a conversation's messages, over the composer already
 * there) is the caller's: `fill={false}` and the room's own height.
 *
 * No further than the page still fits the window: what stands under the
 * loader (the page's bottom padding) would otherwise make a loading page a
 * little taller than the screen, and the page's scrollbar showed a handle
 * almost its whole length until the content came (2026-12-08). So the
 * overflow it caused is taken off again; the page's own height stays.
 */
function useRestOfScreen(fill: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!fill || !el) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top;
      if (top >= window.innerHeight * 0.75) {
        el.style.minHeight = "";
        return;
      }
      // Whole pixels, rounded towards fitting, and the overflow measured to
      // the fraction (the page's box, not `scrollHeight`, which rounds it
      // away): on a screen with two pixels to each one, a page 0.4px too tall
      // still showed a scrollbar handle the whole screen long.
      const root = document.documentElement;
      const rest = window.innerHeight - Math.ceil(top);
      el.style.minHeight = `${rest}px`;
      const over = root.getBoundingClientRect().height - root.clientHeight;
      if (over > 0) el.style.minHeight = `${Math.max(0, rest - Math.ceil(over))}px`;
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [fill]);
  return ref;
}

/**
 * Whether content that is `ready` may show yet, and whether it fades in: it
 * waits behind a loader that came up less than half a second ago, and it
 * fades in when the reader waited for it. Content they had already (a page
 * seen before) is there at once.
 */
export function useLoadGate(
  ready: boolean,
  {
    once = false,
  }: {
    /**
     * A page's first load: once it has shown, it stays — a search inside it
     * reloads only its results, under their own gate.
     */
    once?: boolean;
  } = {},
): { show: boolean; fade: boolean } {
  const [state, setState] = useState(() => ({ show: ready && !holdUntil(false), fade: !ready }));
  // Content that was not there at once: its showing ends the wait a loader
  // stood for. A part ready at once (a menu beside the page) ends nothing.
  const [waited] = useState(!state.show);
  // Drawn by the server and already on screen: it never fades in again.
  const [painted] = useState(useHydrating());
  // Here at once: it fades in only if it came after a wait (the tap's), worked
  // out before the first paint — the server drew it without one.
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-time mount read of the clock, which render may not call; a layout effect, so it lands before the first paint
    if (state.show && !painted && arrivedAfterWait(Date.now())) setState({ show: true, fade: true });
    // On arrival only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Not ready again after showing — a new search, say — waits anew.
  const [wasReady, setWasReady] = useState(ready);
  if (ready !== wasReady) {
    setWasReady(ready);
    if (!ready && !once && state.show) setState({ show: false, fade: true });
  }

  /** When this wait began: the tap it belongs to, or when it started. */
  const start = useRef<number | null>(null);
  useEffect(() => {
    if (state.show) {
      start.current = null;
      return;
    }
    start.current ??= waitStartedAt();
    if (!ready) return;
    const now = Date.now();
    const until = holdUntil(now - start.current >= LOADER_AFTER_MS, now);
    if (!until) {
      setState({ show: true, fade: true });
      return;
    }
    const timer = setTimeout(() => setState({ show: true, fade: true }), until - now);
    return () => clearTimeout(timer);
  }, [ready, state.show]);

  useEffect(() => {
    if (!state.show) return;
    noteArrived();
    if (waited) noteContentShown();
  }, [state.show, waited]);

  // Only content on screen fades: a box drawn empty while it waits must not
  // play its fade then, and have none left when its content comes.
  return { show: state.show, fade: state.show && state.fade };
}


/** True while the page the server drew is being hydrated. */
function useHydrating(): boolean {
  return useSyncExternalStore(noSubscription, () => false, () => true);
}
const noSubscription = () => () => {};

/**
 * `children` once `ready` (and any loader before it has had its half second),
 * fading in when the reader waited; the `Loader` until then. `children` may
 * be a function, so it is only read once its data is there.
 */
export function LoadGate({
  ready,
  once,
  label,
  fill,
  className,
  loaderClassName,
  children,
}: {
  ready: boolean;
  once?: boolean;
  label?: string;
  /** The loader's own (`Loader`): off in a card, which keeps its room. */
  fill?: boolean;
  /** On the box the content comes in — it carries the fade, so give it the layout. */
  className?: string;
  loaderClassName?: string;
  children: ReactNode | (() => ReactNode);
}) {
  const { show, fade } = useLoadGate(ready, { once });
  if (!show) return <Loader label={label} fill={fill} className={loaderClassName} />;
  return (
    <div className={cn(fade && "animate-arrive", className)}>
      {typeof children === "function" ? children() : children}
    </div>
  );
}
