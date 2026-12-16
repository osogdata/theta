import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * FLIP for a grid whose tiles move when people come and go: every child with
 * `data-flip="<key>"` that has moved or changed size since the last render
 * slides and scales from where it was, over 300 ms. Skipped under reduced motion.
 */
export function useFlip(ref: RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const before = last.current;
    const after = new Map<string, DOMRect>();
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const el of root.querySelectorAll<HTMLElement>("[data-flip]")) {
      const key = el.dataset.flip!;
      const to = el.getBoundingClientRect();
      after.set(key, to);
      const from = before.get(key);
      if (!from || reduced || typeof el.animate !== "function") continue;
      if (from.left === to.left && from.top === to.top && from.width === to.width && from.height === to.height) continue;
      el.animate(
        [
          {
            transformOrigin: "0 0",
            transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${to.width ? from.width / to.width : 1}, ${to.height ? from.height / to.height : 1})`,
          },
          { transformOrigin: "0 0", transform: "none" },
        ],
        { duration: 300, easing: "cubic-bezier(0.32,0.72,0,1)" },
      );
    }
    last.current = after;
  });
}
