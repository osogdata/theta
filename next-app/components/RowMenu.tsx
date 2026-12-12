"use client";

import { ActionMenu, type ActionMenuProps } from "./ui/ActionMenu";

/**
 * THE ⋯ ON A LIST ROW (OSO-1640): a notification or a conversation, on its
 * page and in the header's dropdown. Always there, not revealed by hover, and
 * in the same 28px of the row the read/unread envelope it replaced had, so the
 * rows did not move. `ActionMenu` with a horizontal ⋯ and its panel's width; one
 * component so the four lists cannot drift apart.
 */
export function RowMenu(props: Omit<ActionMenuProps, "size" | "triggerContent" | "triggerClassName" | "className" | "panelClassName">) {
  return (
    <ActionMenu
      {...props}
      size="sm"
      className="shrink-0"
      panelClassName="w-64"
      // 28px on a mouse; on a finger 44px (WCAG 2.5.5), taken back by the
      // negative margin so the row does not move.
      triggerClassName="flex rounded-lg p-1.5 pointer-coarse:p-3.5 pointer-coarse:-m-2 text-subtle-foreground hover:bg-muted hover:text-foreground transition-colors"
      triggerContent={
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.75" />
          <circle cx="12" cy="12" r="1.75" />
          <circle cx="19" cy="12" r="1.75" />
        </svg>
      }
    />
  );
}

/**
 * A ROW'S ⋯ WHOSE ACTION TAKES THE ROW, AND THE ⋯ WITH IT: focus goes on to
 * the next row's ⋯ (the one before it on the last row, the list itself when
 * it was the only one), not to the page. `row` is the element round this
 * row's ⋯, marked `menu`; the list round them all is marked `list` and
 * focusable (`tabIndex={-1}`).
 */
export function focusAfterRow(row: HTMLElement | null, list: string, menu: string) {
  const within = row?.closest<HTMLElement>(list);
  if (!row || !within) return;
  const menus = Array.from(within.querySelectorAll<HTMLElement>(menu));
  const at = menus.indexOf(row);
  const next = menus[at + 1] ?? menus[at - 1];
  (next?.querySelector<HTMLElement>('button[aria-haspopup="menu"]') ?? within).focus();
}
