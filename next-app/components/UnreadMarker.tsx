"use client";

import { useT } from "@/lib/i18n/client";
import { cn } from "@/components/ui/cn";
import m from "@/lib/i18n/messages/cUnread";

/**
 * THE UNREAD MARKER ON ONE BELL ROW — a dot, and deliberately never a number.
 *
 * THE BADGE COUNTS ROWS (OSO-586). One row of the list is one point of
 * `Me.badges.unreadNotificationCount`, whether it collapses one comment or
 * ten, so the member can count the dots on the screen and arrive at the number
 * on the bell. That is the whole contract, and a "10" drawn on a row that
 * counts 1 towards the badge would break it — which is why `unreadCount`
 * arrives on the wire and is not rendered: it exists so the client knows a
 * partly-cleared row is still unread (`setUnreadCount`,
 * lib/hooks/useNotifications.ts), not so it can be printed.
 *
 * It used to be printed, for the opposite reason: the badge counted raw
 * notifications, so the number was the only thing that made the two reconcile
 * (OSO-524). The count moved, so the number is no longer needed to explain it.
 *
 * ONE COMPONENT BECAUSE THERE ARE TWO LISTS. The dropdown in `SiteHeader` and
 * the full page at `/notifikationer` render the same row and had the same
 * hand-written dot in both files.
 */
export function UnreadMarker({ count }: { count: number }) {
  const t = useT(m);
  if (count <= 0) return null;
  return <Dot label={t.unread} />;
}

/**
 * WHERE A LIST ROW'S UNREAD MARK GOES — the bell and messages dropdowns, and
 * the full lists on `/notifikationer` and `/beskeder`, with the row's ⋯
 * (`RowMenu`) to its right. The slot is there on a read row too, just
 * empty, so marking a row read or unread moves nothing beside it.
 */
export function UnreadSlot({ children }: { children?: React.ReactNode }) {
  return <span className="w-2.5 shrink-0 flex items-center">{children}</span>;
}

/**
 * THE MARKS THEMSELVES — one definition each, because they are drawn in seven
 * places between them
 *
 * `Dot` is the 10px blue dot: this file's unread mark and the DM inbox's
 * "unread messages" mark (`DmSignal.tsx`) were the same span written twice.
 * `CountBadge` is the count pill: it was hand-rolled in
 * SiteHeader twice, in ChatDock once and in `DmSignal` again, `99+` cap
 * included, which is how the header came to draw two badges side by side from
 * two sources of truth.
 *
 * `role="img"` IS NOT DECORATION. ARIA prohibits `aria-label` on a generic
 * element and screen readers do not expose it, so an empty `<span aria-label>`
 * passes `getByLabelText` in a test and says nothing at all to the person who
 * needs it. Every mark here names itself through a role that can carry a name.
 */
export function Dot({ label, className }: { label?: string; className?: string }) {
  return (
    <span
      // No label: the thing it marks already says it in words (a new comment's "Ny").
      {...(label ? { role: "img", "aria-label": label, title: label } : { "aria-hidden": true })}
      // `forced-colors`: high-contrast mode drops background colours, and a
      // dot that is only a background vanished — unread looked like read.
      className={cn("size-2.5 bg-blue-500 forced-colors:bg-[CanvasText] rounded-full shrink-0", className)}
    />
  );
}

/**
 * The count pill on an icon or a nav item. The brand's violet, never red:
 * red says urgent, and an unread count is not. `label` is optional: on a
 * button that already says "Notifikationer" the number is decoration, and a
 * second announcement of it is noise.
 */
export function CountBadge({
  count,
  label,
  className,
}: {
  count: number;
  label?: string;
  className?: string;
}) {
  if (count <= 0) return null;
  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      data-count-badge
      // The transparent border draws the pill in forced-colors mode, where the fill is dropped.
      className={`min-w-[18px] min-h-[18px] flex items-center justify-center px-1 text-[0.625rem] font-bold text-primary-foreground bg-primary border border-transparent rounded-full${className ? ` ${className}` : ""}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/**
 * AN UNREAD ROW'S GROUND — one value for every list that marks unread
 * (the notification and message dropdowns, Notifikationer, Beskeder), so
 * unread looks the same everywhere. Purple, while the row under the pointer
 * is grey: in light mode the old violet-50 at half strength could not be told
 * from the grey hover. Dark mode is as it was. `unread-row` is the hook for
 * Høj kontrast, which adds a bar so unread does not rest on a tint (globals.css);
 * a row that draws its own bar (Notifikationer's page) takes the ground alone.
 */
export const UNREAD_ROW_GROUND = "bg-violet-100 dark:bg-violet-950/50";
export const UNREAD_ROW_BG = `unread-row ${UNREAD_ROW_GROUND}`;
