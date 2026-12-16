"use client";

import type { ReactNode } from "react";
import { ActionMenu, ActionMenuItem } from "./ui/ActionMenu";
import { Icon } from "./ui/MenuRows";
import { cn } from "./ui/cn";

const SORT_ICON = (
  <>
    <path d="M7 4v16" />
    <path d="m3 8 4-4 4 4" />
    <path d="M17 20V4" />
    <path d="m13 16 4 4 4-4" />
  </>
);
const CHECK_ICON = <path d="M20 6 9 17l-5-5" />;

/**
 * HOW A LIST IS ORDERED: a MENU, not a switch — it only orders the list, and
 * always-visible options read as filters (Thea, 2026-10-23). The ✓ marks the
 * current order without relying on colour. One menu for every list with an
 * order: the group list, a group's feed and the home feed.
 *
 * THE OPEN LIST IS AS WIDE AS ITS LONGEST OPTION in the reader's language:
 * `w-max` sizes it to its widest row. `flex-col` is what
 * makes that the widest and not the sum: the rows are inline-block buttons,
 * and without it the panel measured all of them side by side (346px for
 * three short words).
 *
 * TEXT AND ICON, NO BOX, FROM A TABLET UP (Thea, 2026-11-05): the order and
 * its ⇅, with the icon on the side the menu is aligned to — left on Udforsk
 * grupper, right at the end of a feed's row, in small grey text. No side
 * padding, so the text and icon line up with the edges around them (Thea,
 * 2026-11-05); the 36px height stays, so it is as easy to hit. Hover
 * colours the text and the icon together: they are one button.
 * ON A PHONE, THE ICON ALONE IN A BOXED BUTTON, as on Native; its name still
 * says the order. `boxOnPhone={false}`: the icon alone without the box, grey
 * as the text is on a wider screen (a group's feed; Thea, 2026-11-05).
 *
 * ONE WIDTH WHATEVER IT SAYS (Thea, 2026-10-26): every option is drawn
 * invisibly in the same cell, so the trigger is as wide as the longest in the
 * reader's language and a shorter one sits against the icon.
 *
 * `children`: rows under the orders, after a line (Udforsk grupper's Kun
 * offentlige grupper and its explainer on a phone, OSO-1430). `badge`: a mark
 * on the trigger's corner.
 */
export function SortMenu<T extends string>({
  sort,
  options,
  onChange,
  label,
  align = "left",
  boxOnPhone = true,
  children,
  badge,
}: {
  sort: T;
  options: { value: T; label: string }[];
  onChange: (sort: T) => void;
  /** The trigger's name, given the current order's label: "Sortér opslag: Populært". */
  label: (current: string) => string;
  /** The panel edge that lines up with the trigger: `right` for a menu at the right end of its row. */
  align?: "left" | "right";
  boxOnPhone?: boolean;
  children?: ReactNode;
  badge?: ReactNode;
}) {
  const current = options.find((opt) => opt.value === sort)!.label;
  return (
    <ActionMenu
      label={label(current)}
      align={align}
      className="w-max"
      // The list opens right under the trigger's 36px, not 4px lower: there its
      // top edge fell on a group feed's first card (Thea, 2026-11-05).
      panelClassName="top-9 flex w-max min-w-0 flex-col"
      triggerClassName={cn(
        "relative inline-flex items-center gap-1.5 h-9 px-2.5 sm:px-0 rounded-control border transition-colors sm:text-[0.8125rem]",
        boxOnPhone
          ? "border-border bg-surface text-foreground hover:bg-surface-2 sm:border-transparent sm:bg-transparent sm:text-muted-foreground sm:hover:bg-transparent sm:hover:text-primary"
          : "border-transparent text-muted-foreground hover:text-primary",
        align === "right" && "flex-row-reverse",
      )}
      triggerContent={
        <>
          <Icon size={15}>{SORT_ICON}</Icon>
          <span className={cn("hidden sm:grid", align === "right" ? "text-right" : "text-left")}>
            {options.map((opt) => (
              <span key={opt.value} className="[grid-area:1/1] invisible" aria-hidden>
                {opt.label}
              </span>
            ))}
            <span className="[grid-area:1/1]">{current}</span>
          </span>
          {badge}
        </>
      }
    >
      {options.map((opt) => (
        <ActionMenuItem key={opt.value} checked={opt.value === sort} onSelect={() => onChange(opt.value)}>
          <span className="flex items-center gap-2">
            <span className="w-4 flex">{opt.value === sort && <Icon>{CHECK_ICON}</Icon>}</span>
            <span className={`whitespace-nowrap${opt.value === sort ? " font-semibold" : ""}`}>{opt.label}</span>
          </span>
        </ActionMenuItem>
      ))}
      {children && <div role="separator" className="my-1 border-t border-border" />}
      {children}
    </ActionMenu>
  );
}
