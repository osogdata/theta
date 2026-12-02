"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * ESCAPE HIDES CONTENT SHOWN ON HOVER OR FOCUS (WCAG 1.4.13), without the
 * pointer or focus moving: a tooltip, the folded side menu opened by a resting
 * pointer.
 *
 * IT HEARS EVERY ESCAPE AND TAKES NONE, as the profile card does
 * (`useEscapeLayer`, "the hover card, out on purpose"): it is not a layer, and
 * three rounds of deciding when a label may claim the key each found a surface
 * it took it from (the chat dock, the reaction picker, a profile card, a search
 * field's own clear). The cost, the card's too, knowingly accepted: one Escape
 * hides the label AND closes whatever else answers it (a dialog the label sits
 * in, an open picker). A label never stays up for want of an Escape, and no
 * surface ever loses its Escape to a label.
 */
export function useHoverEscape(shown: boolean, dismiss: () => void) {
  const latest = useRef(dismiss);
  useEffect(() => {
    latest.current = dismiss;
  });

  // A layout effect, so Escape works from the commit that shows the content.
  // A passive effect runs a moment later, after paint for an update from a
  // timer (the side menu opens on one): an Escape in between found no
  // listener, and the menu stayed open (OSO-1681).
  useLayoutEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") latest.current();
    };
    // Capture, so a listener that stops the key cannot keep it from the label.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown]);
}
