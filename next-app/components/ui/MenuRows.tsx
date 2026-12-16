"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { CHOSEN_FILL, CHOSEN_INVERSE } from "./forcedColors";

/**
 * THE SIDE MENU'S ROWS AND HEADINGS, for every vertical menu on the site —
 * the side menu itself, its admin menu, and the settings menu — so they look
 * and behave alike and cannot drift apart.
 */

export const ROW = "flex items-center gap-3 h-10 px-2.5 rounded-lg text-sm transition-colors";
export const ROW_IDLE = "font-medium text-foreground hover:bg-surface";
/**
 * Bold as well as tinted, so the row you are on is told apart without colour;
 * and in Windows high contrast, where the tint is thrown away, it takes the
 * system's own selection colours. In light mode a step deeper than the
 * site's own `primary-muted` (violet-50, all but invisible on the page's
 * grey): violet-100, with its violet-700 text at 6.4:1.
 *
 * Everything inside the row follows the selection's colours there
 * (`CHOSEN_FILL`); the text with `!` for a group's initials, whose colour is
 * an inline style.
 */
export const ROW_ACTIVE = `font-semibold bg-violet-100 dark:bg-primary-muted text-primary-muted-foreground ${CHOSEN_FILL} forced-colors:**:!text-[color:HighlightText]`;
/**
 * A place to go rather than one of your own things: no tile, regular weight.
 * Full-strength ink all the same — grey text on a control reads as disabled.
 */
export const ROW_QUIET = "w-full text-left text-foreground hover:bg-surface";

export function Icon({ size = 16, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function SectionHead({
  id,
  title,
  action,
  folded = false,
  as: Heading = "h2",
}: {
  id: string;
  title: string;
  /** `h1` where the menu's heading is the page's own (Indstillinger). */
  as?: "h1" | "h2";
  action?: ReactNode;
  /** Keeps its height — the pictures below must not move — but shows nothing. */
  folded?: boolean;
}) {
  return (
    <div className="flex items-center justify-between h-7 pl-2.5 pr-1 mb-1.5">
      <Heading
        id={id}
        aria-hidden={folded || undefined}
        className={cn(
          "text-xs font-semibold uppercase tracking-[0.08em] text-foreground transition-opacity duration-150",
          folded && "opacity-0",
        )}
      >
        {title}
      </Heading>
      {!folded && action}
    </div>
  );
}

/**
 * A row to a page: its icon in a 32px slot, its name, tinted and bold while
 * it is the page you are on.
 */
export function MenuRow({
  href,
  icon,
  label,
  current,
  folded = false,
  hover,
  badge,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  current: boolean;
  /** What is waiting there: the number for the eye, `label` read out instead. */
  badge?: { count: number; label: string };
  /** The hover fill, where the menu lies on a card rather than the page's grey. */
  hover?: string;
  /** The label is rolled out of sight, so it moves into the tooltip. */
  folded?: boolean;
}) {
  return (
    <Link
      href={href}
      title={folded ? label : undefined}
      aria-current={current ? "page" : undefined}
      className={cn(ROW, current ? ROW_ACTIVE : cn(ROW_QUIET, hover))}
    >
      <span className="w-8 h-8 shrink-0 flex items-center justify-center">
        <Icon size={20}>{icon}</Icon>
      </span>
      <span data-side-label className="truncate">{label}</span>
      {!!badge?.count && (
        <>
          <span aria-hidden="true" className={cn("ml-auto shrink-0 min-w-[1.25rem] h-5 px-1.5 flex items-center justify-center rounded-full bg-primary-solid text-primary-solid-foreground text-xs font-medium", current && CHOSEN_INVERSE)}>
            {badge.count}
          </span>
          <span className="sr-only">, {badge.label}</span>
        </>
      )}
    </Link>
  );
}
