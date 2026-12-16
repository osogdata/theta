"use client";

import { opensElsewhere } from "@/lib/opensElsewhere";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { arrivedByPop, markPopNavigation, recordRoute, rememberTitle, takeKeepScroll } from "@/lib/routeHistory";
import { pauseScrollMemory, releaseScrollMemory, rememberScroll, restoreScroll } from "@/lib/scrollMemory";
import { scrollBehavior } from "@/lib/scrollBehavior";

/**
 * The writer of `lib/routeHistory.ts`'s record of where you have been, mounted
 * once in the root layout so every client-side navigation is seen — including
 * the ones between two pages that never render this component's readers. (A
 * tab only leaves a note for its own arrival: `keepScrollOnArrival`.)
 *
 * `usePathname()` is the TRIGGER, `window.location.pathname` is the VALUE:
 * readers compare against a path they built themselves and should not have to
 * guess which of the two spellings (encoded or not) Next handed us. One source
 * for the string, and the router stays out of the components that only ask.
 */
export function RouteHistory() {
  const pathname = usePathname();

  /**
   * THE BROWSER'S OWN SCROLL MEMORY, TURNED OFF — a Link to `/feed` from
   * anywhere else is a plain top-of-page navigation and the router already
   * scrolls to 0 for it, but `history.scrollRestoration` defaults to
   * `"auto"`: the browser ALSO remembers the last scroll offset it saw at
   * this history entry and can restore that on top of — or instead of — the
   * router's own reset, landing the reader mid-feed on a fresh click of the
   * logo (reported live on a dev box, 2026-09-25). Setting this once, app-wide,
   * on mount is the standard fix for a client-routed app: the router is
   * doing scroll restoration on purpose now, so the browser doing its own
   * on top is never correct here, on any page. Deliberately NOT `"manual"`
   * chosen locally per navigation — this is a one-time global switch, and
   * `lib/scrollMemory.ts` is the custom memory layered on it (OSO-646): a
   * step back puts the reader where they were.
   */
  useEffect(() => {
    if ("scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
  }, []);

  /**
   * EVERY LINK OPENS ITS PAGE AT THE TOP. The router alone does not promise
   * that: it only scrolls the changed segment into view if it is not already
   * visible, so a group opened from the menu while scrolled down could land
   * mid-page. Back/forward are left alone, and so is a `#kommentar-N` link,
   * which `CommentThread` scrolls to its target itself.
   *
   * A STEP BACK OR FORWARD goes to where the reader was on that page
   * (`lib/scrollMemory.ts`, OSO-646/OSO-1239).
   */
  useEffect(() => {
    releaseScrollMemory();
    const followedLink = recordRoute(window.location.pathname);
    // A tab keeps the page where it is (`keepScrollOnArrival`).
    const keep = takeKeepScroll(window.location.pathname);
    if (followedLink && !keep && !window.location.hash) window.scrollTo(0, 0);
    if (arrivedByPop()) return restoreScroll();
  }, [pathname]);

  /**
   * THE NAME OF THE PAGE A LINK LEAVES (`rememberTitle`), for the back chip
   * on the next one. In the capture phase, before the link's own handler or
   * the router can start drawing the next page and its title.
   */
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (opensElsewhere(event)) return;
      if (!(event.target instanceof Element) || !event.target.closest("a[href]")) return;
      rememberTitle(window.location.pathname, document.title);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    window.addEventListener("scroll", rememberScroll, { passive: true });
    return () => window.removeEventListener("scroll", rememberScroll);
  }, []);

  /**
   * A LINK TO THE PAGE YOU ARE ALREADY ON — the group you are reading, clicked
   * again in the menu — changes nothing in the URL, so none of the above runs.
   * It reads as "take me back to the top", smoothly, since the page stays.
   * A `#…` link is left to its own target — and so is a bare `href="#"`, a
   * button drawn as a link (a map's + / −, Leaflet's), which the URL alone
   * cannot tell from this page: it scrolled Statistik's map to the top
   * (Thea, 2026-10-27).
   */
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (opensElsewhere(event)) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self")) return;
      if (link.getAttribute("href")?.startsWith("#")) return;
      const url = new URL(link.href);
      const here = window.location;
      if (url.origin !== here.origin || url.pathname !== here.pathname || url.search !== here.search || url.hash) return;
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  /**
   * `popstate` fires before the router re-renders, so the flag is already set
   * when the page it lands on asks its question. A listener rather than a
   * comparison against a remembered path: only the event distinguishes "the
   * reader stepped back to a page they had open" from "the reader followed a
   * link to it again", and those two want opposite answers.
   */
  useEffect(() => {
    const onPop = () => {
      // A step back while a link was on its way: no page lands from that link.
      releaseScrollMemory();
      if (markPopNavigation(window.location.pathname)) pauseScrollMemory();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return null;
}
