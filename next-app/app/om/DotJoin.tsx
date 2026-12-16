"use client";

import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * PARTS JOINED BY " · ", e.g. "1.0.14 (1) · 01a24252". Each dot is tied to
 * the part after it, so a wrap carries it to the start of the new line; there
 * the line break already separates the two, so the dot is hidden (Thea,
 * 2026-12-05). Hidden with `visibility`, keeping its width, so hiding it can
 * never pull the part back up and make the dot come back.
 */
export function DotJoin({
  parts,
}: {
  parts: { key: string; node: ReactNode }[];
}) {
  const root = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const place = () => {
      el.querySelectorAll<HTMLElement>("[data-dot]").forEach((dot) => {
        const before = dot.parentElement?.previousElementSibling;
        const rects = before?.getClientRects();
        const last = rects?.[rects.length - 1];
        const own = dot.getBoundingClientRect();
        dot.style.visibility = last && own.top > last.top + 2 ? "hidden" : "";
      });
    };
    place();
    // The block around it: an inline span's own size is never observed.
    const observer = new ResizeObserver(place);
    observer.observe(el.parentElement ?? el);
    // A web font arriving later changes the text's width but not the box's.
    // (No `document.fonts` in the tests' jsdom.)
    const fonts = document.fonts as FontFaceSet | undefined;
    fonts?.addEventListener("loadingdone", place);
    void fonts?.ready.then(place);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", place);
    };
  }, []);
  return (
    <span ref={root}>
      {parts.map(({ key, node }, i) => (
        <Fragment key={key}>
          {i > 0 && " "}
          <span>
            {i > 0 && (
              <span data-dot aria-hidden>
                {"· "}
              </span>
            )}
            {node}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
