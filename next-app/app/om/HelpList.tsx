"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * THE HELP BOX'S LIST: a bold label and its link per row, on one line where
 * every row fits; if even one does not, every label stands above its link,
 * so the three rows always look alike (Thea, 2026-12-05). Measured side by
 * side each time, so the result does not depend on itself. A link keeps its
 * words together beside its label; once below it, it may wrap, so large text
 * never runs past the box.
 */
export function HelpList({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const place = () => {
      // Laid out side by side first: does any link drop below its label?
      ul.dataset.stacked = "false";
      const wraps = [...ul.querySelectorAll("li")].some((li) => {
        const label = li.firstElementChild;
        const link = li.lastElementChild;
        return (
          !!label &&
          !!link &&
          link.getBoundingClientRect().top >
            label.getBoundingClientRect().top + 2
        );
      });
      ul.dataset.stacked = String(wraps);
    };
    place();
    // On the next frame: placing changes the list's height, and doing that
    // inside the observer's own callback would loop.
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const observer = new ResizeObserver(later);
    observer.observe(ul);
    // A web font arriving later changes the text's width but not the box's.
    // (No `document.fonts` in the tests' jsdom.)
    const fonts = document.fonts as FontFaceSet | undefined;
    fonts?.addEventListener("loadingdone", place);
    void fonts?.ready.then(place);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", place);
    };
  }, []);
  return (
    <ul
      ref={list}
      className={`${className} [&[data-stacked=true]_a]:whitespace-normal [&[data-stacked=true]_strong]:block`}
    >
      {children}
    </ul>
  );
}
