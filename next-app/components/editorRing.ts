/**
 * THE FOCUS RING OF AN EDITOR WITH NO BORDER (post composer, post editor,
 * Nyheder fra Theta's composer). It is drawn INSIDE the box, in the box's own
 * padding: an outer ring is clipped by the formatting row above (OSO-671),
 * and the `ring-inset` that fixes that, on top of a `ring-offset`, drew the
 * ring 4px into the box, across the words. `-mx-2` keeps the words where
 * the padding would otherwise push them, so no `w-full` beside it: the box
 * widens into the margin instead.
 */
export const BORDERLESS_EDITOR_RING =
  "-mx-2 px-2 py-1 rounded-sm bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
