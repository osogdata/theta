import type { ReactNode } from "react";

/**
 * A LUCIDE GLYPH at a button's size (16px, 14 in a small one): stroke only,
 * in the text's colour, hidden from screen readers (the button names it).
 * "Inviter en ven" and Kontakter draw their row icons with it.
 */
export function Glyph({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

/** The ⋯ of a row's menu. */
export const EllipsisGlyph = () => (
  <Glyph>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </Glyph>
);

/** A fold's ⌄, turned over while it is open by the button around it. */
export const ChevronGlyph = () => (
  <Glyph>
    <path d="m6 9 6 6 6-6" />
  </Glyph>
);
