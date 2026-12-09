"use client";

import { useLayoutEffect, useRef } from "react";

/** The space kept between an open list and whatever ends the visible area under it. */
export const FIT_GAP = 16;
/** Never shorter than one row: a list the keyboard still walks through must show something. */
const MIN_HEIGHT = 48;
/** What is kept in view over the list when its dialog body scrolls up for it: the field it opens from. */
const FIELD_ROOM = 72;

/**
 * The nearest ancestor that is a scroll box by its CSS, whether or not it
 * overflows yet, short of the page itself: `<body>` and `<html>` (which may
 * say `overflow-y: scroll` to keep the scrollbar's room) count as the page,
 * null.
 */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

/** The bottom of what can be seen of the page: above a phone's keyboard, where `visualViewport` knows it. */
function pageBottom(): number {
  const vv = window.visualViewport;
  return vv ? vv.offsetTop + vv.height : window.innerHeight;
}

/**
 * A LIST THAT ENDS WHERE THE VISIBLE AREA DOES. An open list in a dialog's
 * body ran on under the dialog's footer (its button) or off the screen. Its
 * height is capped at the room left under its top, with `FIT_GAP` to spare:
 * the bottom of the scroll box it sits in (a dialog's body ends at its
 * footer), or of what can be seen of the page (above a phone's keyboard).
 * Never under one row (`MIN_HEIGHT`), or a list walked by the keyboard would
 * pick what nobody saw.
 *
 * Inside a dialog's body, which is short and made for this, the body scrolls
 * up first when that gives the list more room, as far as the field over it
 * stays in view. The page itself is never scrolled for it: on a full page the
 * list only fits, and the reader scrolls.
 *
 * Measured again on open, on scroll and resize (the keyboard's too), and when
 * the picker changes size (a chip that wraps moves the list down). Written
 * straight to the node, like `useScrollFloor`: a measurement, not state.
 */
export function useFitBelow<T extends HTMLElement>(open: boolean, max: number) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const parent = scrollParent(el);
    const bottom = () => (parent ? parent.getBoundingClientRect().bottom : pageBottom());
    const room = () => bottom() - el.getBoundingClientRect().top - FIT_GAP;
    const apply = () => {
      el.style.maxHeight = `${Math.max(MIN_HEIGHT, Math.min(max, room()))}px`;
    };

    if (parent) {
      const short = Math.min(max - room(), el.getBoundingClientRect().top - parent.getBoundingClientRect().top - FIELD_ROOM);
      if (short > 0) parent.scrollTop += short;
    }
    apply();

    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    };
    const target: HTMLElement | Window = parent ?? window;
    target.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("scroll", fit);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (observer && el.parentElement) observer.observe(el.parentElement);
    if (observer && parent) observer.observe(parent);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      target.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("scroll", fit);
      el.style.maxHeight = "";
    };
  }, [open, max]);
  return ref;
}
