"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useShownPathname } from "./NavigationPendingContext";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { Group } from "@theta/api-client";
import { OVERVIEW_ICON, adminWaitingFor, useAdminSections } from "@/components/GroupAdminSidebar";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Button } from "@/components/ui/Button";
import { FADE_PX, OverlayScrollArea } from "@/components/ui/OverlayScrollArea";
import { cn } from "@/components/ui/cn";
import { Icon, MenuRow, ROW, ROW_ACTIVE, ROW_IDLE, SectionHead } from "@/components/ui/MenuRows";
import { CHOSEN_INVERSE } from "@/components/ui/forcedColors";
import { NOT_READY_CLASS, READY_TRANSITION_CLASS } from "@/components/ui/notReady";
import { GroupPicture } from "@/components/GroupInitial";
import { formatCompactDateTime } from "@/lib/dates";
import { activeGroupSlug } from "@/lib/groupSlug";
import { buildGroupTree, moveInTree, treeOrder, treePath, visibleRows } from "@/lib/groupTree";
import { toggleFold, unfoldGroups, useMenuFolds } from "@/lib/menuFolds";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { flatEvents, useV1Events } from "@/lib/hooks/useEvents";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { SHORT, useIsDesktop, useMediaQuery, usePrefersReducedMotion } from "@/lib/hooks/useIsDesktop";
import { useDragReorder } from "@/lib/hooks/useDragReorder";
import { useMyGroups, useMyInvitations, useSaveGroupOrder } from "@/lib/hooks/useMyGroups";
import { useFollowedGroups } from "@/lib/hooks/useFollowGroup";
import groupFollowMessages from "@/lib/i18n/messages/groupFollow";
import { useJoinGroup, useLeaveGroup } from "@/lib/hooks/useMembers";
import { errorText } from "@/lib/errors";
import { useLocale, useT } from "@/lib/i18n/client";
import eventMessages from "@/lib/i18n/messages/events";
import cEventMessages from "@/lib/i18n/messages/cEvents";
import groupMessages from "@/lib/i18n/messages/cGroup";
import adminMessages from "@/lib/i18n/messages/cGroupAdmin";
import groupsMessages from "@/lib/i18n/messages/groups";
import headerMessages from "@/lib/i18n/messages/cSiteHeader";
import m from "@/lib/i18n/messages/cSideMenu";
import treeMessages from "@/lib/i18n/messages/cGroupTree";
import { isJoinHeld } from "@/lib/hooks/useVerification";
import { HeldJoinStatus } from "./VerificationSheet";
import { useHoverEscape } from "@/lib/hooks/useHoverEscape";

/**
 * ALL OF YOUR UPCOMING EVENTS, as "Mine begivenheder" lists them — asked for
 * a page at a time and read to the end; the list scrolls inside its section.
 * (It was the next three; Thea, 2026-10-09: a person with ten events should
 * see them.) Placeholders stand in for at most `MAX_EVENT_PLACEHOLDERS` rows.
 */
const EVENTS_PAGE = 50;
const MAX_EVENT_PLACEHOLDERS = 8;

/** Whether this tab's menu was last folded — see "animated only when it changes" in `SideMenu`. */
let lastShownFolded: boolean | null = null;
/**
 * And whose admin menu a folded menu shows — set while it is on screen, and
 * stamped when it leaves — so the NEW menu that replaces it (another
 * section's layout, drawn while the old one is still up) can fold that one
 * back in. Only then: a menu opened minutes later replays nothing.
 *
 * `peeking`: the strip was open when it left (OSO-1169) — a name in it was
 * clicked — so the new menu is already as wide as it opens to and has nothing
 * to fold back in.
 */
let lastFolded: { slug: string; leftAt: number | null; peeking: boolean } | null = null;
const REPLACED_WITHIN_MS = 4000;

/**
 * HOW MANY ROWS THE LISTS HAD LAST TIME, so the menu opened before they load
 * (just after a reload) draws that many placeholders and nothing moves when
 * they arrive. Only the two numbers, in this browser; read after hydration
 * (the server and the first paint draw the defaults).
 */
const ROWS_KEY = "theta.sideMenu.rows";
const DEFAULT_ROWS = { groups: 3, events: 1 };
function readRows(): string | null {
  try {
    return localStorage.getItem(ROWS_KEY);
  } catch {
    return null;
  }
}
function useRememberedRows(): { groups: number; events: number } {
  const raw = useSyncExternalStore(() => () => {}, readRows, () => null);
  try {
    const v = raw ? (JSON.parse(raw) as { groups?: unknown; events?: unknown }) : null;
    return {
      groups: typeof v?.groups === "number" ? Math.max(0, Math.round(v.groups)) : DEFAULT_ROWS.groups,
      events: typeof v?.events === "number" ? Math.min(MAX_EVENT_PLACEHOLDERS, Math.max(0, Math.round(v.events))) : DEFAULT_ROWS.events,
    };
  } catch {
    return DEFAULT_ROWS;
  }
}

/** For tests: forget what the last menu showed. */
export function __resetSideMenuMemory() {
  lastShownFolded = null;
  lastFolded = null;
  try {
    localStorage.removeItem(ROWS_KEY);
  } catch {
    // nothing stored
  }
}
/**
 * How long the admin menu is kept while it slides back — a little longer than
 * `.animate-side-menu-panel-out` (0.22s) in globals.css, because the animation
 * starts on the next paint and this timer starts before it.
 */
const FOLD_IN_MS = 280;
/** How long the pointer rests on the folded strip before it opens out (OSO-1169). */
const PEEK_DELAY_MS = 150;
/** The gutter left under the menu, as the column's own `py-4`. */
const BOTTOM_GAP_PX = 16;
/** Squeezed by a banner, it still keeps room for a heading, a few rows and the bottom two. */
const MIN_HEIGHT_PX = 320;

/**
 * WHAT THE MENU LIES ON, AND THE FILL A ROW LIFTS TO ON IT. On a computer the
 * menu is a card, like the posts beside it (OSO-957); in the phone drawer it
 * lies on the page's own grey, where `border-border` all but disappears.
 */
const ON_CARD = {
  hover: "hover:bg-muted",
  fill: "bg-muted",
  badgeRing: "ring-surface group-hover/row:ring-muted",
  fillRing: "ring-muted",
  rule: "border-border",
};
type Tone = typeof ON_CARD;
const ON_GROUND: Tone = {
  hover: "hover:bg-surface",
  fill: "bg-surface",
  badgeRing: "ring-ground group-hover/row:ring-surface",
  fillRing: "ring-surface",
  rule: "border-gray-400/80 dark:border-gray-700",
};

/** A group row's height plus the gap below it (h-10 + gap-1): one place in the list, for a drag. In rem, so it grows with the text size (OSO-1538). */
const ROW_STEP_REM = 2.75;

/** A sub-group's row, 20px in per level under its parent's (OSO-1309): the row's own 10px, then the steps. */
const INDENT: Record<number, string | undefined> = { 2: "pl-[30px]", 3: "pl-[50px]" };
/** No group folded in: the list while the order changes. */
const NONE_FOLDED: ReadonlySet<number> = new Set();


const PLUS = <path d="M12 5v14M5 12h14" />;
const COMPASS = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="m15.5 8.5-2.1 4.9-4.9 2.1 2.1-4.9z" />
  </>
);
/** Two arrows, one up and one down: the order of the list. */
const REORDER = (
  <>
    <path d="M7 4v16" />
    <path d="m3 8 4-4 4 4" />
    <path d="M17 20V4" />
    <path d="m21 16-4 4-4-4" />
  </>
);
/** Three lines — the handle a list row is moved by, as on a phone. */
const GRIP = <path d="M4 8h16M4 12h16M4 16h16" />;
const CALENDAR = (
  <>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 10h18M8 3v4M16 3v4" />
  </>
);

/**
 * POSTS YOU HAVE NOT SEEN, on the group's picture — the corner a number on an
 * app icon sits in, so it reads before the name does and stays on the strip
 * when the menu is folded. Drawn for the eye only; the row says it in words.
 * The ring is the row's own ground, so the badge is cut out of the picture.
 */
function UnreadBadge({ count, ringClass }: { count: number; ringClass: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "absolute -top-1 -right-1.5 min-w-[18px] min-h-[18px] px-[5px] box-border flex items-center justify-center rounded-full border border-transparent bg-primary text-primary-foreground ring-2 text-[0.6875rem] leading-none font-semibold transition-shadow",
        ringClass,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/**
 * THE HANDLE A GROUP IS MOVED BY while the order is being changed. Two ways to
 * use one control, so neither has to be found elsewhere: DRAG it, and the row
 * follows; CLICK it, and a menu offers the same moves in words — for the
 * keyboard, a screen reader, and a hand that cannot hold a drag (WCAG 2.2,
 * 2.5.7 Dragging Movements).
 */
function MoveHandle({
  group,
  index,
  count,
  canMove,
  onMove,
  dragProps,
}: {
  group: Group;
  index: number;
  count: number;
  /** Whether Flyt øverst, op, ned and nederst would change the list (`groupMoves`). */
  canMove: readonly boolean[];
  onMove: (from: number, to: number, stepPast: boolean) => void;
  dragProps: ReturnType<ReturnType<typeof useDragReorder>["handleProps"]>;
}) {
  const t = useT(m);
  const moves = [
    { label: t.moveTop, to: 0, icon: <path d="M5 5h14M6 15l6-6 6 6" /> },
    { label: t.moveUp, to: index - 1, icon: <path d="m6 15 6-6 6 6" /> },
    { label: t.moveDown, to: index + 1, icon: <path d="m6 9 6 6 6-6" /> },
    { label: t.moveBottom, to: count - 1, icon: <path d="M5 19h14M6 9l6 6 6-6" /> },
  ];
  return (
    <ActionMenu
      label={t.moveGroup(group.name)}
      size="sm"
      className="shrink-0"
      panelClassName="min-w-[150px]"
      triggerClassName="w-6 h-6 flex rounded-md text-muted-foreground transition-colors hover:text-foreground hover:bg-surface-2"
      triggerContent={
        <span
          {...dragProps}
          data-move-handle={group.id}
          title={t.moveHint}
          className="w-full h-full flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
        >
          <Icon size={20}>{GRIP}</Icon>
        </span>
      }
    >
      {moves.map((move, k) => (
        <ActionMenuItem key={move.label} disabled={!canMove[k]} onSelect={() => onMove(index, move.to, true)}>
          <span className="flex items-center gap-2">
            <Icon>{move.icon}</Icon>
            {move.label}
          </span>
        </ActionMenuItem>
      ))}
    </ActionMenu>
  );
}


/**
 * THE CHEVRON THAT FOLDS A GROUP'S SUB-GROUPS IN AND OUT (OSO-1309), over the
 * end of the parent's row, clear of the scroll handle as the Admin button is.
 * Pointing right while they are folded in, down while they are shown. What it
 * does is in its name, its state in `aria-expanded`; `aria-controls` names
 * the rows it shows. As tall as the row and 44px wide, and its target reaches
 * into the gaps above and below to 44px (the row step).
 */
function FoldButton({
  name,
  collapsed,
  controls,
  active,
  onToggle,
}: {
  name: string;
  collapsed: boolean;
  controls: string | undefined;
  /** It lies over the current row's selection fill in high contrast, so it takes that fill's text colour. */
  active: boolean;
  onToggle: () => void;
}) {
  const t = useT(treeMessages);
  const label = collapsed ? t.foldOut(name) : t.foldIn(name);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={!collapsed}
      aria-controls={controls}
      onClick={onToggle}
      className={cn(
        "absolute top-0 right-6 w-11 h-10 flex items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground before:absolute before:inset-x-0 before:-inset-y-0.5",
        // On the current row's Highlight: the chevron and its focus outline
        // (`chosen-focus`, `globals.css`) in the selection's text colour, the
        // outline drawn inside the button so it stays on the fill.
        active && "chosen-focus forced-colors:text-[color:HighlightText] forced-colors:hover:text-[color:HighlightText] forced-colors:focus-visible:-outline-offset-2",
      )}
    >
      <span className={cn("flex transition-transform motion-reduce:transition-none", !collapsed && "rotate-90")}>
        <Icon size={18}>
          <path d="m9 6 6 6-6 6" />
        </Icon>
      </span>
    </button>
  );
}

/**
 * The "+" beside a heading. Drawn, not pressable, while `ready` is false —
 * see `NOT_READY_CLASS` — so it never arrives late.
 */
function CreateLink({ href, label, ready, tone }: { href: string; label: string; ready: boolean; tone: Tone }) {
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      aria-disabled={!ready || undefined}
      tabIndex={ready ? undefined : -1}
      className={cn(
        "w-7 h-7 flex items-center justify-center rounded-lg border border-transparent text-foreground",
        READY_TRANSITION_CLASS,
        ready ? tone.hover : `pointer-events-none ${NOT_READY_CLASS}`,
      )}
    >
      <Icon size={18}>{PLUS}</Icon>
    </Link>
  );
}


/**
 * THE WAY INTO A GROUP'S ADMIN MENU, on the rows of the groups the viewer
 * moderates. It sits on a row that is itself a link, so it has to look like a
 * button of its own: outlined at rest, and FILLED under the pointer while the
 * row around it only takes a light fill — two hover looks, two things to click.
 *
 * Computers only — on a phone the way in is "Administration ›" above the
 * group card (`GroupHeader`).
 *
 * A `<button>`, not a `<Link>`: an anchor inside the row's anchor is not valid
 * HTML, so its click is stopped here instead. At least 24px tall — WCAG 2.2's
 * minimum target size (2.5.8).
 *
 * WHAT IS WAITING SITS ON ITS CORNER (visibility of system status): the
 * requests, flags and spam reports the admin menu badges one by one, added up
 * over the items this viewer may open — so the number never promises a page
 * they cannot reach. It is read out as part of the button's name; the drawn
 * number itself is hidden from screen readers so it is not said twice.
 */
function AdminButton({ group, active }: { group: Group; active: boolean }) {
  const t = useT(m);
  const router = useRouter();
  const waiting = adminWaitingFor(group);
  const label = waiting > 0 ? t.manageGroupWaiting(group.name, waiting) : t.manageGroup(group.name);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        router.push(`/grupper/${group.slug}/admin`);
      }}
      className={cn(
        "group/admin relative shrink-0 h-6 inline-flex items-center px-2.5 rounded-full border border-border-strong text-[0.6875rem] leading-4 font-semibold text-foreground transition-colors hover:bg-foreground hover:border-foreground hover:text-background focus-visible:bg-foreground focus-visible:border-foreground focus-visible:text-background",
        // On the current row's Highlight its fill under the pointer or the
        // keys is the selection's text colour; elsewhere the mode's own.
        active &&
          "forced-colors:hover:!bg-[color:HighlightText] forced-colors:hover:!text-[color:Highlight] forced-colors:focus-visible:!bg-[color:HighlightText] forced-colors:focus-visible:!text-[color:Highlight]",
      )}
    >
      {t.admin}
      {waiting > 0 && (
        // In high contrast it stands out inside the current row's Highlight
        // too, turned round; and on the button's own HighlightText fill, under
        // the pointer or the keys, it turns back to the Highlight.
        <span
          aria-hidden="true"
          className={cn(
            "absolute -top-2 -right-2 min-w-[18px] min-h-[18px] px-[5px] box-border flex items-center justify-center rounded-full border border-transparent bg-primary text-primary-foreground ring-2 ring-surface text-[0.6875rem] leading-none font-semibold",
            active && CHOSEN_INVERSE,
            "forced-colors:group-hover/admin:[&&]:!bg-[color:Highlight] forced-colors:group-hover/admin:[&&]:!text-[color:HighlightText] forced-colors:group-focus-visible/admin:[&&]:!bg-[color:Highlight] forced-colors:group-focus-visible/admin:[&&]:!text-[color:HighlightText]",
          )}
        >
          {waiting > 99 ? "99+" : waiting}
        </span>
      )}
    </button>
  );
}

/**
 * A GROUP'S ADMIN MENU, beside the folded main menu. The items, what the
 * viewer may open and what is waiting behind each are `GroupAdminSidebar`'s —
 * one list, two places that draw it. The arrow in its top right corner closes
 * it: it goes to the group's own page, and leaving the admin pages is what
 * unfolds the menu.
 */
function AdminMenu({
  slug,
  fallbackName,
  animate,
}: {
  slug: string;
  fallbackName: string | undefined;
  /** Slide out of the strip, or back into it — only on the change itself, see `SideMenu`. */
  animate: "in" | "out" | null;
}) {
  const t = useT(adminMessages);
  const tgr = useT(groupsMessages);
  const { data: group } = useV1Group(slug);
  const name = group?.name ?? fallbackName;

  return (
    <div
      className={cn(
        // 20px short of the room beside the folded strip, in either width of the menu (`MENU_COLUMN`).
        "flex-1 min-w-[11.875rem] roomy:min-w-[13.875rem] flex flex-col pl-2.5",
        animate === "in" && "animate-side-menu-panel-in",
        animate === "out" && "animate-side-menu-panel-out",
      )}
    >
      <div className="flex items-start gap-1.5 pb-2.5 pl-2.5">
        <div className="flex-1 min-w-0">
          {name ? (
            <p className="truncate text-[0.9375rem] leading-5 font-semibold text-foreground">{name}</p>
          ) : (
            // Its room, empty until the group's name comes (2026-10-23).
            <div aria-hidden className="h-5" />
          )}
          <p className="text-xs leading-4 text-subtle-foreground">{t.administration}</p>
        </div>
        <Link
          href={`/grupper/${slug}`}
          aria-label={tgr.backToGroup}
          title={tgr.backToGroup}
          className="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg border border-transparent text-foreground hover:bg-muted transition-colors"
        >
          <Icon size={20}>
            <path d="m15 6-6 6 6 6" />
          </Icon>
        </Link>
      </div>

      <OverlayScrollArea className="min-h-0 flex-1" chain>
        <AdminSections slug={slug} group={group} className="pt-1" />
      </OverlayScrollArea>
    </div>
  );
}

/**
 * A group's admin pages, in their four sections under the overview's own
 * link, with what is waiting behind each.
 */
function AdminSections({
  slug,
  group,
  className,
}: {
  slug: string;
  group: Group | undefined;
  className?: string;
}) {
  const t = useT(adminMessages);
  // Where a tapped link is going counts already (`NavigationPending`).
  const pathname = useShownPathname();
  const sections = useAdminSections(slug, group);
  const overview = `/grupper/${slug}/admin`;
  return (
    <div className={cn("flex flex-col gap-[18px]", className)}>
      {sections.length > 0 && (
        <AdminRow href={overview} icon={OVERVIEW_ICON} label={t.overview} active={pathname === overview} />
      )}
      {sections.map((section) => (
        <section key={section.title}>
          <h3 className="px-2.5 mb-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-foreground">
            {t[section.title]}
          </h3>
          <div className="flex flex-col gap-1">
            {section.items.map((item) => {
              const href = `${overview}/${item.path}`;
              return (
                <AdminRow
                  key={item.path}
                  href={href}
                  icon={item.icon}
                  label={t[item.label]}
                  count={item.count}
                  active={pathname === href || pathname.startsWith(`${href}/`)}
                />
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function AdminRow({
  href,
  icon,
  label,
  count,
  active,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  count?: number;
  active: boolean;
}) {
  const t = useT(adminMessages);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 h-9 pl-1 pr-1 rounded-lg text-sm transition-colors",
        active ? ROW_ACTIVE : "text-foreground hover:bg-muted",
      )}
    >
      <span className="w-6 h-7 shrink-0 flex items-center justify-center">{icon}</span>
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {/* Read out as words; the bubble is for the eye. */}
      {!!count && (
        <>
          <span
            aria-hidden="true"
            className={cn(
              "shrink-0 min-w-5 h-5 px-1.5 flex items-center justify-center rounded-full border border-transparent bg-primary text-primary-foreground text-xs font-medium",
              active && CHOSEN_INVERSE,
            )}
          >
            {count}
          </span>
          <span className="sr-only">, {t.waiting(count)}</span>
        </>
      )}
    </Link>
  );
}

/** A row scrolled into view comes this far in from the edge: past the list's faded end. */
const CLEAR_OF_FADE_PX = FADE_PX + 4;

/**
 * The part of a row the list's edge may cut it at: from half to three
 * quarters of it in sight. Less, and what shows lies under the solid end of
 * the fade, where the list looked finished after all.
 */
const CUT_MIN = 0.5;
const CUT_MAX = 0.75;

/** One of the menu's two lists: the area its section sizes, and the rows in it. */
type CutList = { area: RefObject<HTMLDivElement | null>; rows: RefObject<HTMLDivElement | null> };

/** When both lists are too long for the room, the groups get about this much of it and the events the rest. */
const GROUPS_SHARE = 2 / 3;

/**
 * But never less than this many events whole, the next one cut under the
 * fade, while the groups keep at least half the room (OSO-1458: with many
 * groups the events' third was a row and a half, and the second event lay
 * under the fade).
 */
const EVENTS_SHOWN = 3;

/**
 * TWO LISTS SHARE THE ROOM, and a list longer than its share ends on part of
 * a row, under the fade. With no scrollbar, a list whose edge falls in the
 * gap between two rows looks finished.
 *
 * The share: when both are long, the groups get about two thirds and the
 * events the rest, but at least `EVENTS_SHOWN` events whole while the groups
 * keep half the room: a long group list scrolls rather than crush the events,
 * and a short window keeps the old share. A list shorter than its share gets
 * its full length and the other one the rest.
 *
 * The cut row: 50–75% of it in sight, and never the LAST row — a faded row
 * always has more behind it, so nobody scrolls only to see the rest of a row
 * they can already read. Nor the first: a list never shows half a row on its
 * own. So a list of one or two is always whole, and three show the first and
 * part of the second, or all three.
 *
 * The room is the column's height less everything in it that is not a list,
 * at its own height — never squeezed — so the sections never run into each
 * other, and the gap between them holds still. Of the heights that suit both
 * lists, the one nearest two thirds with the least room over is taken; what
 * is left goes under the events. The rows themselves look as they always do.
 */
function useCutLists(
  navRef: RefObject<HTMLElement | null>,
  spacerRef: RefObject<HTMLDivElement | null>,
  [groups, events]: [CutList, CutList],
  enabled: boolean,
  deps: unknown[],
) {
  useLayoutEffect(() => {
    const nav = navRef.current;
    const spacer = spacerRef.current;
    const column = spacer?.parentElement;
    if (!nav || !spacer || !column) return;
    const lists = [groups, events].map(({ area, rows }) => ({ area: area.current, rows: rows.current }));
    const cut = () => {
      // As the layout gives it, before any cut.
      for (const { area } of lists) if (area) area.style.flex = area.style.height = "";
      spacer.style.flexBasis = spacer.style.flexShrink = "";
      if (!enabled) return;
      const measured = lists.map(({ area, rows }) => (area && rows ? measure(area, rows) : null));
      // Both fit: the layout's own heights stand.
      if (!measured.some((m) => m && m.full > m.room + 1)) return;
      const spacerHeight = spacer.getBoundingClientRect().height;
      const areas = lists.map(({ area }) => area);
      const room = column.clientHeight - spacerHeight - fixedHeight(column, spacer, areas);
      const heights = divide(measured[0], measured[1], Math.max(0, room));
      // Every list is held at its height, or the room one gives up would
      // flow into the other.
      heights.forEach((height, i) => {
        const area = areas[i];
        if (!area || height === undefined) return;
        area.style.flex = "none";
        area.style.height = `${height}px`;
      });
      // The gap between the sections holds still; what is over lies under the events.
      spacer.style.flexShrink = "0";
      spacer.style.flexBasis = `${spacerHeight}px`;
    };
    cut();
    if (typeof ResizeObserver !== "function") return;
    // The menu's own height (the window, a banner) and the lists' rows.
    const ro = new ResizeObserver(cut);
    ro.observe(nav);
    for (const { rows } of lists) if (rows) ro.observe(rows);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navRef, spacerRef, enabled, ...deps]);
}

/**
 * The height of everything in the column's sections that is not one of the
 * lists — headings, "Udforsk grupper", the empty line — each at its own height,
 * margins included. A section is shrunk by the layout when the column is
 * short; what is in it is not, so this is what it truly needs.
 */
function fixedHeight(column: HTMLElement, spacer: HTMLElement, areas: (HTMLElement | null)[]): number {
  let total = 0;
  for (const section of Array.from(column.children)) {
    if (section === spacer || !(section instanceof HTMLElement)) continue;
    for (const child of Array.from(section.children)) {
      if (!(child instanceof HTMLElement) || areas.includes(child)) continue;
      const style = getComputedStyle(child);
      if (style.position === "absolute" || style.position === "fixed") continue;
      total += child.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    }
  }
  return total;
}

/** A list's room as the layout gives it, its rows, its full length and the least it may show. */
export type Measured = { room: number; full: number; least: number; rows: { top: number; height: number }[] };

function measure(area: HTMLElement, list: HTMLElement): Measured {
  // The rows' own top: it moves with the scroll, so this is the list unscrolled.
  const origin = list.getBoundingClientRect().top;
  const rows = Array.from(list.children).map((row) => {
    const r = row.getBoundingClientRect();
    return { top: r.top - origin, height: r.height };
  });
  const full = list.offsetHeight;
  // Cut at the second row at the earliest, so a list of one or two is whole.
  const second = rows.length > 2 ? rows[1] : undefined;
  const least = second ? second.top + second.height * CUT_MIN : full;
  return { room: area.clientHeight, full, least, rows };
}

/**
 * The tallest height up to `room` that ends on 50–75% of a row with more
 * after it — not the first row, not the last; a list that fits, its own
 * length; none of those, null.
 */
function cutHeight(list: Measured, room: number, anyRow = false): number | null {
  if (list.full <= room + 1) return list.full;
  let best: number | null = null;
  (anyRow ? list.rows : list.rows.slice(1, -1)).forEach((row) => {
    const from = row.top + row.height * CUT_MIN;
    const to = Math.min(row.top + row.height * CUT_MAX, room);
    if (to >= from) best = to;
  });
  return best;
}

/** Whether `height` shows the list whole, or cuts it at a row with one before and one after. */
function keepsRules(list: Measured, height: number): boolean {
  if (height >= list.full - 1) return true;
  const cut = list.rows.findIndex((row) => row.top + row.height > height + 0.5);
  return cut >= 1 && cut <= list.rows.length - 2;
}

/**
 * The two lists' heights (`useCutLists`), from the room they have between
 * them. Either list missing: the other has all of it.
 */
export function divide(groups: Measured | null, events: Measured | null, room: number): (number | undefined)[] {
  if (!groups || !events) {
    const one = groups ?? events;
    const height = one ? (cutHeight(one, room) ?? Math.min(room, one.full)) : undefined;
    return groups ? [height, undefined] : [undefined, height];
  }
  // What the groups would get: two thirds when both are long; a list shorter
  // than its share, all of itself, and the other the rest.
  const targetFor = (eventsShare: number) =>
    events.full <= eventsShare ? room - events.full : groups.full <= room - eventsShare ? groups.full : room - eventsShare;
  const target = targetFor(room * (1 - GROUPS_SHARE));
  // But first `EVENTS_SHOWN` events whole, while the groups keep at least half
  // the room: a window too short for both has the old share.
  // (The row after them cut, unless it is the last, which never is.)
  const next = events.rows.length - 1 > EVENTS_SHOWN ? events.rows[EVENTS_SHOWN] : undefined;
  const eventsShown = next ? next.top + next.height * CUT_MIN : events.full;
  const groupsHalf = Math.max(groups.least, room / 2);
  const showsEvents = room - eventsShown >= groupsHalf;
  // Of every pair of heights that cuts each list where it may be cut (or
  // shows it whole), the one with the least room over, then nearest the
  // target. A list that must be whole is, the other gives way.
  // Too short for that — a window only a few rows tall — any row may be the
  // cut one, still 50–75% of it in sight.
  // Each pass: strict, the least each list may show, the target.
  type Pass = [boolean, number, number, number];
  const passes: Pass[] = [
    ...(showsEvents ? [[true, groupsHalf, Math.max(events.least, eventsShown), targetFor(Math.max(room * (1 - GROUPS_SHARE), eventsShown))] as Pass] : []),
    [true, groups.least, events.least, target],
    [false, 0, 0, target],
  ];
  for (const [strict, groupsMin, eventsMin, target] of passes) {
    let best: { g: number; e: number; score: number } | null = null;
    for (let tryG = 0; tryG <= room; tryG++) {
      const g = cutHeight(groups, tryG, !strict);
      if (g === null || g < groupsMin) continue;
      const e = cutHeight(events, room - g, !strict);
      if (e === null || e < eventsMin) continue;
      // Bent, as few rules as can be: each list cut at its first or last row costs.
      const bent = (strict ? 0 : 1000) * (Number(!keepsRules(groups, g)) + Number(!keepsRules(events, e)));
      const score = bent + (room - g - e) * 4 + Math.abs(g - target);
      if (!best || score < best.score) best = { g, e, score };
    }
    if (best) return [best.g, best.e];
  }
  // Not even that: the room shared out, never past it.
  const g = Math.min(groups.full, Math.max(room * GROUPS_SHARE, room - events.full));
  return [g, room - g];
}

/** The menu between its top and Feedback: still, or — while the groups are reordered — one scroll. */
function MenuColumnScroll({
  scrolls,
  thumbClassName,
  children,
}: {
  scrolls: boolean;
  thumbClassName?: string;
  children: ReactNode;
}) {
  if (!scrolls) return <div className="min-h-0 flex-1">{children}</div>;
  return (
    <OverlayScrollArea className="min-h-0 flex-1" thumbClassName={thumbClassName} chain>
      {children}
    </OverlayScrollArea>
  );
}

/**
 * A list row's room before its row comes (2026-10-23): the same height,
 * nothing drawn in it — the menu is the page's frame, so it holds its shape
 * rather than drawing a loader of its own.
 */
function RowRoom({ tall = false }: { tall?: boolean }) {
  return <div aria-hidden className={tall ? "h-12" : "h-10"} />;
}

/**
 * AN OPEN INVITATION TO A GROUP (OSO-1505): its picture and name, a link to
 * its page, and under them Accepter (the group page's own join, straight in,
 * then to the group) and Afvis (`DELETE …/membership`, which declines it).
 */
function InvitationRow({ group, hover }: { group: Group; hover?: string }) {
  const t = useT(m);
  const router = useRouter();
  const join = useJoinGroup(group.slug);
  const decline = useLeaveGroup(group.slug);
  const busy = join.isPending || decline.isPending;
  const failed = join.error ?? decline.error;
  // OSO-1577: accepting is kept until the person is verified.
  const held = isJoinHeld(join.error) && !decline.error;
  return (
    <div role="group" aria-label={t.invitationTo(group.name)} className="shrink-0">
      <Link href={`/grupper/${group.slug}`} prefetch={false} className={cn(ROW, ROW_IDLE, hover)}>
        <GroupPicture id={group.id} src={group.coverSquareUrl2x ?? group.coverImageUrl} name={group.name} fade />
        <span data-side-label className="flex-1 min-w-0 line-clamp-2 leading-4.5 break-words">
          {group.name}
        </span>
      </Link>
      <div className="flex gap-2 pl-[54px] pr-2.5 pb-1">
        <Button
          size="sm"
          disabled={busy}
          onClick={() => join.mutate(undefined, { onSuccess: () => router.push(`/grupper/${group.slug}`) })}
        >
          {t.acceptInvite}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => decline.mutate()}>
          {t.declineInvite}
        </Button>
      </div>
      {held ? (
        <HeldJoinStatus className="pl-[54px] pr-2.5 pb-1 text-xs text-muted-foreground" />
      ) : (
        failed && (
          <p role="alert" className="pl-[54px] pr-2.5 pb-1 text-xs text-destructive">
            {errorText(failed, t.inviteFailed)}
          </p>
        )
      )}
    </div>
  );
}

/**
 * A GROUP THE VIEWER FOLLOWS (OSO-1524), under Følger: its picture, its name
 * and its own unread count, which no total or badge adds up.
 */
function FollowedRow({ group, active, hover, ring }: { group: Group; active: boolean; hover?: string; ring: string }) {
  const t = useT(m);
  const unread = active ? 0 : group.unreadCount;
  return (
    <Link
      href={`/grupper/${group.slug}`}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      className={cn(ROW, "shrink-0", active ? ROW_ACTIVE : cn(ROW_IDLE, hover))}
    >
      <span className="relative isolate flex rounded-lg">
        <GroupPicture id={group.id} src={group.coverSquareUrl2x ?? group.coverImageUrl} name={group.name} fade />
        {unread > 0 && <UnreadBadge count={unread} ringClass={ring} />}
      </span>
      <span data-side-label className="flex-1 min-w-0 line-clamp-2 leading-4.5 break-words">
        {group.name}
      </span>
      {unread > 0 && <span className="sr-only">{t.unread(unread)}</span>}
    </Link>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-0.5 text-[0.8125rem] leading-[1.1875rem] text-subtle-foreground">{children}</p>;
}

const INFO = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 16v-4" />
    <path d="M12 8h.01" />
  </>
);

/**
 * THE DESKTOP LEFT MENU — your groups, your next events, and the two quiet
 * ways out at the bottom.
 *
 * WHAT IS LOUD IS WHAT IS USED. Opening one of your groups is the daily act,
 * so the group rows carry the weight; creating a group or an event is rare, so
 * each is a "+" beside its heading; "Udforsk grupper" and "Udforsk begivenheder" are
 * places, so they are quiet rows. The one filled button is on the empty state,
 * where finding a group IS the next step.
 *
 * THE GROUP LIST IS THE VIEWER'S OWN ORDER, kept by the server (§1.4): the
 * order they set here, then groups they have not placed — a new one lands at
 * the bottom; see `useMyGroups`. Nothing they did not do moves a group. All
 * of them are here: past five and a half rows the list scrolls in place, and
 * the half row is what says there is more.
 *
 * THE EVENTS ARE THE ONES YOU ANSWERED — "Deltager" or "Interesseret", soonest
 * first (`GET /events?attending=me`), a series once, by its next date
 * (OSO-1490). Somebody in no groups still gets the
 * section, because "Udforsk begivenheder" shows public events and an event is a
 * way into its group; they do not get the "+", since creating an event takes a
 * membership.
 *
 * The column that holds this pins it at `top-[4.5625rem]`, so the height is the
 * room below that offset less the column's own bottom gutter (OSO-591).
 */
export function SideMenu({
  variant = "desktop",
  onLeave,
}: {
  /**
   * `drawer`: the same menu inside the phone's slide-in drawer (`SiteHeader`).
   * It never folds, does not size itself to the window — the drawer does —
   * and has no Admin buttons.
   */
  variant?: "desktop" | "drawer";
  /** Called when something in the menu takes the reader somewhere else — the drawer closes. */
  onLeave?: () => void;
} = {}) {
  const inDrawer = variant === "drawer";
  const tone = inDrawer ? ON_GROUND : ON_CARD;
  const locale = useLocale();
  const t = useT(m);
  const tg = useT(groupMessages);
  const te = useT(eventMessages);
  const tce = useT(cEventMessages);
  const th = useT(headerMessages);
  // Where a tapped link is going counts already: its row is marked at the
  // tap (`NavigationPending`). The folding waits for the page (below).
  const pathname = useShownPathname();

  const { data: currentUser, isLoading: userLoading } = useCurrentUser();
  // `enabled` per the hook's rule: `GET /groups?member=me` 401s without a session.
  const groupsQuery = useMyGroups({ enabled: !!currentUser });
  /**
   * NOT FETCHED BELOW `lg`. The column that holds this menu is `hidden` there,
   * but hidden is still mounted — and this is the one request no other part of
   * the page shares, so on a phone it would be spent on rows nobody can see.
   */
  const isDesktop = useIsDesktop();
  const eventsQuery = useV1Events(
    { attending: true, limit: EVENTS_PAGE },
    { enabled: !!currentUser && (isDesktop || inDrawer) },
  );
  // OSO-1505: the open invitations, under the groups, as the events are fetched.
  const invitations = useMyInvitations({ enabled: !!currentUser && (isDesktop || inDrawer) }).data ?? [];
  // OSO-1524: the public groups the viewer follows, under the groups.
  const followed = useFollowedGroups({ enabled: !!currentUser && (isDesktop || inDrawer) }).data ?? [];
  const tf = useT(groupFollowMessages);

  /**
   * THREE ANSWERS, NOT TWO: loading, known, and "we could not find out". Only
   * a list that was actually read may be called empty — a failed read draws
   * the way out ("Udforsk grupper") and makes no claim about what is in it.
   */
  const groupsLoading = userLoading || (!!currentUser && groupsQuery.isPending);
  const myGroups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const hasGroups = myGroups.length > 0;
  /**
   * YOUR SUB-GROUPS UNDER THEIR PARENT (OSO-1309, spec D16), when you are in
   * the parent; each parent's chevron folds them in, remembered in this
   * browser (`menuFolds`). Display only: changing the order unfolds every group
   * and keeps the indent; the saved order is one list, in the order the tree
   * draws them (`treeOrder`), so ⇅ does not reshuffle the list.
   */
  const tree = useMemo(() => buildGroupTree(myGroups), [myGroups]);
  const folds = useMenuFolds();
  const treeRows = useMemo(() => visibleRows(tree, folds), [tree, folds]);
  const noGroups = groupsQuery.isSuccess && !hasGroups;

  const eventsLoading = userLoading || (!!currentUser && eventsQuery.isPending);
  const events = flatEvents(eventsQuery.data);
  // Read to the end: the menu shows them all (a page is 50; few people have more).
  // A page that failed stops the reading — otherwise it would be asked for again at once, forever.
  useEffect(() => {
    if (eventsQuery.hasNextPage && !eventsQuery.isFetchingNextPage && !eventsQuery.isFetchNextPageError) void eventsQuery.fetchNextPage();
  }, [eventsQuery.hasNextPage, eventsQuery.isFetchingNextPage, eventsQuery.isFetchNextPageError, eventsQuery]);
  const noEvents = eventsQuery.isSuccess && events.length === 0;

  const remembered = useRememberedRows();
  // Both lists read: what to draw next time, before they are read again.
  useEffect(() => {
    if (!groupsQuery.isSuccess || !eventsQuery.isSuccess) return;
    try {
      localStorage.setItem(ROWS_KEY, JSON.stringify({ groups: treeRows.length, events: events.length }));
    } catch {
      // No storage: the next load draws the defaults.
    }
  }, [groupsQuery.isSuccess, eventsQuery.isSuccess, treeRows.length, events.length]);
  // Lists that were still loading when the menu opened (a phone's drawer asks
  // for its events only then) fade in when they arrive, not pop; lists that
  // were already there are simply there.
  const [groupsArriveLate] = useState(groupsLoading);
  const [eventsArriveLate] = useState(eventsLoading);
  const activeSlug = activeGroupSlug(pathname);

  /**
   * ON A GROUP'S ADMIN PAGES THE MENU FOLDS to a strip of pictures and icons,
   * and that group's admin menu takes the room beside it — the same width in
   * total, so the page does not move. It is the address that decides, not a
   * click: the "Admin" button goes to the admin pages, and the arrow (or the
   * group's own picture) goes back to the group, which unfolds it again.
   *
   * Folded from the first paint of an admin address, before the group has
   * loaded — whoever is here came through the button — and unfolded again
   * only if the group turns out not to be theirs to moderate.
   */
  // THE PAGE YOU ARE ON, not the one a tap is heading for: folding is played
  // on arrival. Folding at the tap told the next page's menu (a new one, in
  // another section's layout) that it had already happened, so it never
  // played — and the old menu was gone before it finished.
  const pagePath = usePathname();
  const adminPageSlug = /^\/grupper\/[^/]+\/admin(\/|$)/.test(pagePath) ? activeGroupSlug(pagePath) : null;
  const adminSlug = inDrawer ? null : adminPageSlug;
  const { data: adminGroup } = useV1Group(adminSlug ?? "");
  const folded = !!adminSlug && (adminGroup ? adminGroup.can.moderate : true);

  /**
   * ANIMATED ONLY WHEN IT CHANGES. Folding and unfolding move things, and a
   * change that moves things should show where they went; an ordinary page
   * load must not replay it. The feed and a group's admin pages are different
   * layouts, so the menu that folds is often a NEW one — hence the module-level
   * memory of what the last one showed, and not only this instance's state.
   */
  const [shown, setShown] = useState(() => ({
    folded,
    slug: adminSlug,
    animate: lastShownFolded !== null && lastShownFolded !== folded && !lastFolded?.peeking,
  }));
  /**
   * AND THE ADMIN MENU FOLDS BACK IN before the menu opens out again: for a
   * moment after leaving, the folded menu stays on screen with the admin menu
   * sliding back into the strip (`closing` holds whose it was, since the
   * address no longer says). Not for someone who asked for less motion —
   * there it would only be a pause.
   */
  const reducedMotion = usePrefersReducedMotion();
  // A NEW menu, opening out where the last one was folded — leaving a group's
  // admin pages for Begivenheder or the feed, another section's layout —
  // starts by folding that admin menu back in, exactly as the same menu does
  // when you leave for another group.
  const [closing, setClosing] = useState<string | null>(() =>
    !inDrawer &&
    !folded &&
    lastFolded &&
    !lastFolded.peeking &&
    (lastFolded.leftAt === null || performance.now() - lastFolded.leftAt < REPLACED_WITHIN_MS)
      ? lastFolded.slug
      : null,
  );
  /**
   * THE FOLDED STRIP OPENS OUT WHILE YOU POINT AT IT (OSO-1169). Folded, a
   * group is only its picture, and a picture does not say which group it is.
   * So the strip widens back over the admin menu while the pointer rests on it,
   * names and all, and folds again when the pointer leaves — after a moment's
   * rest, so a pointer crossing it on its way to the admin menu opens nothing.
   * A keyboard reaching it does the same, until focus leaves it; a click's
   * focus does not, or the strip would stay open under a pointer that left.
   *
   * `peeked`: once it has opened, the fold's own animation is off for good.
   * That animation holds the strip at its folded width when it ends (`both`),
   * and taking it away and back would play it again.
   */
  const [peek, setPeek] = useState({ pointer: false, keys: false, peeked: false });
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  if (shown.folded !== folded) {
    // Left from an open strip (a name clicked): the menu is already as wide as
    // it unfolds to, so it simply stays open; folding it shut first only to
    // open it again would be a flicker.
    const wasPeeking = peek.pointer || peek.keys;
    // A pending peek must not reopen the strip this fold just reset. Clearing a
    // timer is idempotent, so a repeated or discarded render does no harm.
    // eslint-disable-next-line react-hooks/refs -- see above
    clearTimeout(peekTimer.current);
    setPeek({ pointer: false, keys: false, peeked: false });
    setShown({ folded, slug: adminSlug, animate: !wasPeeking });
    if (shown.folded && !folded && shown.slug && !reducedMotion && !wasPeeking) setClosing(shown.slug);
    if (folded) setClosing(null);
  } else if (folded && shown.slug !== adminSlug) {
    setShown({ ...shown, slug: adminSlug });
  }
  useEffect(() => {
    if (inDrawer) return;
    lastShownFolded = folded;
    if (!folded || !adminSlug) {
      lastFolded = null;
      return;
    }
    const mine = { slug: adminSlug, leftAt: null as number | null, peeking: false };
    lastFolded = mine;
    // When this folded menu leaves the screen, the time it did.
    return () => {
      mine.leftAt = performance.now();
    };
  }, [folded, adminSlug, inDrawer]);
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(null), FOLD_IN_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  /**
   * NEVER PAST THE BOTTOM OF THE WINDOW. The column pins the menu at
   * `top-[4.5625rem]`, but anything above it — the MitID banner — pushes it
   * lower until the page scrolls, and a fixed height then ran Feedback and
   * Om Theta off the bottom. So its height is what is left below its own top,
   * measured on load, scroll and resize: a banner squeezes it, and scrolling the
   * banner away gives the room back. The CSS height is only the first guess
   * before this runs.
   */
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || inDrawer) return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      const room = window.innerHeight - nav.getBoundingClientRect().top - BOTTOM_GAP_PX;
      nav.style.height = `${Math.max(MIN_HEIGHT_PX, Math.round(room))}px`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    fit();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    // The banner arrives AFTER the menu has measured itself (it waits for the
    // session), and that moves the menu without any scroll or resize — so a
    // change in the page's own height is a reason to measure again too.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    ro?.observe(document.body);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [inDrawer]);

  /**
   * NO SCROLLBARS: a list longer than its room fades at the end that goes on
   * (`OverlayScrollArea`'s `fadeClassName`), into the ground it lies on — the
   * card on a computer, the page's grey in the phone drawer — and its edge
   * always cuts a row in half (`useCutLists`). The tab rows' way of saying
   * "there is more".
   */
  const listFade = inDrawer ? "from-ground" : "from-surface";

  const animate = shown.folded === folded && shown.animate;
  const railSlug = folded ? adminSlug : closing;
  const isFolded = !!railSlug;
  /**
   * THE GROUP YOU ARE IN IS NOT FOLDED AWAY (OSO-1309): arriving on it, every
   * group its row is drawn under is unfolded, so its row is marked and
   * scrolled to, and the strip, which has no chevrons, keeps its tile back to
   * it. Remembered, as a chevron's press is, so the chevron then folds it in
   * again.
   */
  const shownSlug = isFolded ? railSlug : activeSlug;
  const shownId = myGroups.find((g) => g.slug === shownSlug)?.id;
  // Only the groups its row is drawn under (`treePath`): an ancestor it is not
  // nested under, because a nearer one is, keeps its fold.
  const revealIds = shownId === undefined ? "" : treePath(tree, shownId).join(",");
  useLayoutEffect(() => {
    if (revealIds) unfoldGroups(revealIds.split(",").map(Number));
  }, [revealIds]);
  // The unfold draws the row a render later, after the scroll below has
  // looked for it: the scroll looks again once the row is there.
  const shownRowDrawn = shownId !== undefined && treeRows.some((r) => r.group.id === shownId);

  /**
   * THE GROUP OR EVENT YOU ARE IN IS SCROLLED INTO VIEW when its row is cut
   * off by the list's edge — the half row you clicked, or a row out of sight
   * when you arrived some other way (a link, a notification, the back
   * button). A row in full sight stays where it is, so nothing moves under the
   * pointer. Brought in, it comes clear of the faded end. Only the list
   * scrolls, never the page.
   *
   * It GLIDES there once the menu is on screen, as a tab glides to the middle
   * of its row, so you see the list move rather than find it moved. Where a
   * list first draws it is placed at once, and for someone who asked for less
   * motion, always.
   */
  const groupAreaRef = useRef<HTMLDivElement>(null);
  const groupViewportRef = useRef<HTMLDivElement | null>(null);
  const groupListRef = useRef<HTMLDivElement>(null);
  const eventAreaRef = useRef<HTMLDivElement>(null);
  const eventViewportRef = useRef<HTMLDivElement | null>(null);
  const eventListRef = useRef<HTMLDivElement>(null);
  const listsPlaced = useRef(new WeakSet<HTMLElement>());
  useEffect(() => {
    for (const [list, viewport] of [
      [groupListRef.current, groupViewportRef.current],
      [eventListRef.current, eventViewportRef.current],
    ]) {
      const row = list?.querySelector<HTMLElement>("[aria-current]");
      if (!row || !viewport) continue;
      const smooth = listsPlaced.current.has(viewport) && !reducedMotion;
      listsPlaced.current.add(viewport);
      const r = row.getBoundingClientRect();
      const v = viewport.getBoundingClientRect();
      let by = 0;
      if (r.top < v.top - 0.5) by = r.top - v.top - CLEAR_OF_FADE_PX;
      else if (r.bottom > v.bottom + 0.5) by = r.bottom - v.bottom + CLEAR_OF_FADE_PX;
      if (!by) continue;
      if (typeof viewport.scrollBy === "function") viewport.scrollBy({ top: by, behavior: smooth ? "smooth" : "auto" });
      else viewport.scrollTop += by;
    }
    // `reducedMotion` only decides how the next move looks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, groupsQuery.data, events.length, shownRowDrawn]);

  const canPeek = isFolded && !closing && !inDrawer;
  const peeking = canPeek && (peek.pointer || peek.keys);
  // Told to the menu that may replace this one (see `lastFolded`).
  useEffect(() => {
    if (lastFolded && lastFolded.slug === railSlug) lastFolded.peeking = peeking;
  }, [peeking, railSlug]);
  // Escape folds it again, wherever focus is (WCAG 1.4.13): open, it covers
  // the admin menu, and a pointer resting on it is no reason for focus to be
  // in it. Whatever else is open answers the same Escape (`useHoverEscape`).
  useHoverEscape(peeking, () => setPeek((p) => ({ ...p, pointer: false, keys: false })));
  const peekHandlers = canPeek
    ? {
        onMouseEnter: () => {
          clearTimeout(peekTimer.current);
          peekTimer.current = setTimeout(() => setPeek((p) => ({ ...p, pointer: true, peeked: true })), PEEK_DELAY_MS);
        },
        onMouseLeave: () => {
          clearTimeout(peekTimer.current);
          setPeek((p) => ({ ...p, pointer: false }));
        },
        onFocus: (e: React.FocusEvent) => {
          if (e.target.matches(":focus-visible")) setPeek((p) => ({ ...p, keys: true, peeked: true }));
        },
        onBlur: (e: React.FocusEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPeek((p) => ({ ...p, keys: false }));
        },
      }
    : {};

  /**
   * CHANGING THE ORDER IS A MODE, entered on purpose ("Ændr rækkefølgen") and
   * left with "Færdig" or Escape. Outside it a row is a way into its group and
   * nothing about it can be moved by accident; inside it the rows stop being
   * links and each grows a handle. Folding the menu leaves it.
   *
   * Every move is saved as it is made, so "Færdig" only ends the mode.
   */
  const [editing, setEditing] = useState(false);
  const isEditing = editing && !isFolded && hasGroups;
  /**
   * BOTH LISTS WHOLE, AND THE MENU SCROLLS — while the order is being changed,
   * and on a short screen (a phone on its side): there the two lists' shares of
   * the room came to nothing, and the groups were not there at all (Thea,
   * 2026-11-25; WCAG 1.3.4).
   */
  const short = useMediaQuery(SHORT);
  const whole = isEditing || short;
  // The drawer and the computer's menu can both be on the page: ids of their own.
  const rowIdPrefix = useId();
  const rowId = (id: number) => `${rowIdPrefix}group-${id}`;
  const spacerRef = useRef<HTMLDivElement>(null);
  useCutLists(
    navRef,
    spacerRef,
    [
      { area: groupAreaRef, rows: groupListRef },
      { area: eventAreaRef, rows: eventListRef },
    ],
    !whole,
    [groupsQuery.data, treeRows, events.length, groupsLoading, eventsLoading],
  );
  const saveOrder = useSaveGroupOrder();
  const [announcement, setAnnouncement] = useState("");
  const movedId = useRef<number | null>(null);
  const editOrder = useMemo(() => treeOrder(myGroups), [myGroups]);
  // A move the tree does not take (a sub-group above its parent) saves
  // nothing; the row goes back to its place. The menu's moves step past a
  // subtree (`moveInTree`), and are offered only where they change the list.
  const moveGroup = (from: number, to: number, stepPast = false) => {
    const moved = moveInTree(editOrder, from, to, stepPast);
    const group = editOrder[from];
    if (!moved || !group) return;
    movedId.current = group.id;
    saveOrder.mutate(moved.order.map((g) => g.id));
    // Where it lands as the list then draws it: a sub-group stays under its parent.
    setAnnouncement(t.moved(group.name, moved.at + 1, editOrder.length));
  };
  const groupMoves = useMemo(
    () =>
      isEditing
        ? editOrder.map((_, i) => [0, i - 1, i + 1, editOrder.length - 1].map((to) => moveInTree(editOrder, i, to, true) !== null))
        : [],
    [isEditing, editOrder],
  );
  const reorder = useDragReorder({ count: myGroups.length, stepRem: ROW_STEP_REM, onMove: moveGroup });
  // A moved row is a moved DOM node, and moving a node can drop the focus it
  // held: the handle that was used keeps it.
  useEffect(() => {
    const id = movedId.current;
    movedId.current = null;
    if (id === null) return;
    const handle = document.querySelector(`[data-move-handle="${id}"]`)?.closest("button");
    if (handle && document.activeElement !== handle && document.activeElement === document.body) {
      handle.focus();
    }
  }, [groupsQuery.data]);
  /** Focus follows the switch: onto "Færdig" going in, back onto "Ændr rækkefølgen" coming out. */
  const doneRef = useRef<HTMLButtonElement>(null);
  const reorderRef = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    (isEditing ? doneRef : reorderRef).current?.focus();
  }, [isEditing]);
  const setEditMode = (on: boolean) => {
    toggled.current = true;
    setEditing(on);
  };

  /**
   * ONE MENU, ROLLED IN — NOT A SECOND MENU SWAPPED IN. Folding narrows the
   * column to the pictures and icons it already shows, at the same places:
   * every row keeps its height and every picture its spot, and only what lies
   * to the right of the pictures is rolled out of sight. The eye keeps hold of
   * every group while it happens (object constancy), and the folded strip is
   * where each one already was. Headings fade but keep their room; the "+"
   * buttons and the Admin buttons are simply not there while folded.
   */
  // While the admin menu slides back (`closing`) the column holds still at its
  // folded width; it widens only once the admin menu is behind it.
  const roll =
    animate && !closing && !peek.peeked ? (isFolded ? "animate-side-menu-roll-in" : "animate-side-menu-roll-out") : undefined;

  // While the order changes every group shows, unfolded, at its own indent: a
  // sub-group is drawn under its parent there too, so a drop between them is
  // seen to be one the tree does not take. No chevrons then.
  const editRows = useMemo(() => visibleRows(tree, NONE_FOLDED).map((r) => ({ ...r, childIds: [] })), [tree]);
  const shownRows = isEditing ? editRows : treeRows;
  const groupList = (
    <div ref={groupListRef} className="flex flex-col gap-1 py-0.5">
      {shownRows.map(({ group, level, childIds, collapsed }, index) => {
        const href = `/grupper/${group.slug}`;
        const isActive = group.slug === (isFolded ? railSlug : activeSlug);
        const markTile = isActive && isFolded;
        const unread = isActive ? 0 : group.unreadCount;
        const rowClass = cn(
          ROW,
          "group/row shrink-0 pr-6",
          // Folded to its pictures, the strip has no room to indent in.
          !isFolded && INDENT[level],
          // Folded, the row's own highlight would be cut square
          // at the strip's edge; the tile carries it instead.
          markTile ? "font-semibold text-foreground" : isActive ? ROW_ACTIVE : cn(ROW_IDLE, tone.hover),
        );
        const content = (
          <>
            {/* No bold name to carry "you are here" once it is
                rolled away, so a ring does: a shape, told apart
                without colour. Ring and backdrop are concentric
                with the picture — each corner radius is the one
                inside it plus the gap between them (8px picture,
                ring 4px out at 12px, backdrop 6px out at 14px). */}
            <span
              className={cn(
                "relative isolate flex rounded-lg",
                markTile &&
                  "outline-2 outline-offset-2 outline-primary before:absolute before:-inset-1.5 before:-z-10 before:rounded-[14px] before:bg-primary-muted forced-colors:before:bg-[color:Highlight]",
                // A link back to the group now (2026-10-23): its ring says so
                // on hover, and draws the keyboard's focus inside the strip,
                // where the row's own outline would be cut off.
                markTile &&
                  "group-hover/row:outline-foreground group-focus-visible/row:outline-[3px] group-focus-visible/row:outline-foreground forced-colors:group-focus-visible/row:outline-[color:Highlight]",
              )}
            >
              {/* A group's colour fades, as its card in Udforsk and its page's header draw it; an event's stays flat. */}
              <GroupPicture id={group.id} src={group.coverSquareUrl2x ?? group.coverImageUrl} name={group.name} fade />
              {unread > 0 && (
                <UnreadBadge
                  count={unread}
                  ringClass={isEditing ? tone.fillRing : tone.badgeRing}
                />
              )}
            </span>
            {/* Two lines, not one (OSO-1529): sub-groups that all begin "Arbejdsgruppe for …" are told apart by the rest. */}
            <span data-side-label className="flex-1 min-w-0 line-clamp-2 leading-4.5 break-words">
              {group.name}
            </span>
            {unread > 0 && (
              <>
                {" "}
                <span className="sr-only">{t.unread(unread)}</span>
              </>
            )}
            {isEditing ? (
              <MoveHandle
                group={group}
                index={index}
                count={myGroups.length}
                canMove={groupMoves[index] ?? []}
                onMove={moveGroup}
                dragProps={reorder.handleProps(index)}
              />
            ) : (
              // Not in the phone drawer: there "Administration ›" above the
              // group card is the way in.
              !isFolded && !inDrawer && group.can.moderate && <AdminButton group={group} active={isActive} />
            )}
          </>
        );
        if (isEditing) {
          const dy = reorder.offset(index);
          const held = reorder.dragging === index;
          return (
            <div
              key={group.id}
              className={cn(
                ROW,
                "shrink-0 pr-2.5 font-medium text-foreground",
                INDENT[level],
                tone.fill,
                reorder.dragging !== null && !held && "transition-transform duration-150",
                held && "relative z-10 shadow-lg",
              )}
              style={dy ? { transform: `translateY(${dy}px)` } : undefined}
            >
              {content}
            </div>
          );
        }
        // Not while folded to pictures: the chevron would be cut off with the names.
        const foldable = !isFolded && childIds.length > 0;
        // Folded, the group whose admin pages these are is a way back to its
        // own page too, as the arrow beside its admin menu is (2026-10-23):
        // leaving the admin pages unfolds the menu again.
        const link = (
          <Link
            key={group.id}
            id={rowId(group.id)}
            href={href}
            // No viewport prefetch: the list is as long as the
            // viewer's memberships and one row of it gets clicked.
            prefetch={false}
            title={isFolded ? group.name : undefined}
            /** `page` only when the row IS the page — see `GroupAdminSidebar`. */
            aria-current={isActive ? (pathname === href ? "page" : true) : undefined}
            // The right padding keeps the Admin button clear of the scroll
            // handle, and of the chevron that lies over the row's end.
            className={cn(rowClass, foldable && "pr-[68px]")}
          >
            {content}
          </Link>
        );
        if (childIds.length === 0) return link;
        // The chevron BESIDE the link, not in it: a link's name is read from
        // what is in it, and "Fold … ind" is not the group's name. The wrapper
        // stays while folded to the strip, so the link is the same element
        // when the menu unfolds and keeps the focus it holds.
        return (
          <div key={group.id} className="relative shrink-0">
            {link}
            {foldable && (
              <FoldButton
                name={group.name}
                collapsed={collapsed}
                controls={collapsed ? undefined : childIds.map(rowId).join(" ")}
                active={isActive}
                onToggle={() => toggleFold(group.id)}
              />
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <nav
      ref={navRef}
      aria-label={t.mainMenu}
      // Folded, the admin menu has a width of its own and is revealed as the
      // column narrows — not squeezed into whatever room the column has left.
      className={cn(
        inDrawer
          ? "flex-1 min-h-0 flex py-4 px-3.5"
          : // A row's own 10px inset plus these 6px and the border: its picture
            // stands 17px in, as a post's text does in its card.
            // 288px, then 320px from `roomy` — its column's widths (`MENU_COLUMN`, OSO-1008).
            // Its height: the screen less the 57px header (56 and its edge line) and 16px above and below.
            "w-72 roomy:w-80 h-[calc(100vh-5.5625rem)] flex gap-2 pt-2.5 pb-1.5 px-1.5 bg-surface border border-border rounded-card",
        !inDrawer && isFolded && "overflow-hidden",
      )}
    >
      {/* Folded, the column lies ON TOP of the admin menu, on the card's own
          ground: the admin menu slides out from behind it, and back under it. */}
      <div
        {...peekHandlers}
        className={cn(
          // Cut, not squeezed, while it folds — and the drawer never folds,
          // so there it does not clip (its scrollbar sits in the margin).
          "shrink-0",
          !inDrawer && "overflow-hidden",
          isFolded
            ? cn(
                "relative z-10 bg-surface transition-[width] duration-200 ease-out motion-reduce:transition-none",
                peeking ? "w-(--side-menu-inner)" : "w-14",
              )
            : "w-full",
          roll,
        )}
      >
        {/* A fixed inner width, so nothing reflows while the column narrows: it is cut, not squeezed. */}
        {/* Folded, the names fade as they roll in: cutting alone left the
            first letter of each peeking out beside its picture. */}
        <div
          className={cn(
            "h-full flex flex-col gap-4 [&_[data-side-label]]:transition-opacity [&_[data-side-label]]:duration-150",
            inDrawer ? "w-full" : "w-(--side-menu-inner)",
            isFolded && !peeking && "[&_[data-side-label]]:opacity-0",
          )}
        >
          {/* In the drawer the handle sits in the right margin, halfway
              between the "+" (4px in from the content's edge) and the
              drawer's own edge (14px out): its centre 9px from that edge. */}
          {/* TWO SCROLLS, NOT ONE: the group list and the event list share the
              room by length and each scrolls inside its share — the menu
              itself does not scroll. While the order is being changed
              the whole group list is out (see below), so then the menu scrolls. */}
          <MenuColumnScroll scrolls={whole} thumbClassName={inDrawer ? "-right-[11px]" : undefined}>
            <div className={cn("flex flex-col", !whole && "h-full")}>
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape bubbling up from the reorder controls inside ends the edit mode; it is not a control itself */}
              <section
                aria-labelledby="side-menu-groups"
                // Shrinks with its list — but not while the order is being
                // changed: then the whole list is out and the menu scrolls.
                className={cn("flex flex-col", !whole && "min-h-0")}
                onKeyDown={(e) => {
                  // An open move menu answers Escape itself and marks it spent.
                  if (e.key === "Escape" && isEditing && !e.defaultPrevented) setEditMode(false);
                }}
              >
                <SectionHead
                  id="side-menu-groups"
                  title={tg.groups}
                  folded={isFolded}
                  action={
                    isEditing ? (
                      <button
                        ref={doneRef}
                        type="button"
                        onClick={() => setEditMode(false)}
                        className="h-6 px-2.5 inline-flex items-center rounded-full border border-transparent bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover text-xs font-semibold transition-colors"
                      >
                        {t.reorderDone}
                      </button>
                    ) : (
                      (currentUser || userLoading) && (
                        <div className="flex items-center gap-1">
                          {/* Drawn while the list loads, like the "+", so
                              nothing arrives late; gone once there is
                              nothing to order. */}
                          {(groupsLoading || myGroups.length > 1) && (
                            <button
                              ref={reorderRef}
                              type="button"
                              aria-label={t.reorder}
                              title={t.reorder}
                              disabled={groupsLoading}
                              onClick={() => setEditMode(true)}
                              className={cn(
                                "w-7 h-7 flex items-center justify-center rounded-lg border border-transparent text-foreground",
                                READY_TRANSITION_CLASS,
                                groupsLoading ? NOT_READY_CLASS : tone.hover,
                              )}
                            >
                              <Icon size={18}>{REORDER}</Icon>
                            </button>
                          )}
                          <CreateLink href="/grupper/opret" label={tg.createGroup} ready={!!currentUser} tone={tone} />
                        </div>
                      )
                    )
                  }
                />

                {groupsLoading ? (
                  <div className="min-h-0 overflow-hidden flex flex-col gap-1 py-0.5">
                    {Array.from({ length: remembered.groups }, (_, i) => (
                      <RowRoom key={i} />
                    ))}
                  </div>
                ) : hasGroups ? (
                  // Its share of the room (see the events' section), and it
                  // scrolls inside that share. Folded, the handle moves to the edge
                  // of the strip, clear of the pictures. While the order is being
                  // changed the whole list is out — a drag across one list, not
                  // inside a small window of it, and room for a row's move menu,
                  // which the list's own scroll box would cut off.
                  isEditing ? (
                    groupList
                  ) : (
                    <OverlayScrollArea
                      className={cn("min-h-0", groupsArriveLate && "animate-side-menu-fade-in")}
                      areaRef={groupAreaRef}
                      viewportRef={(el) => {
                        groupViewportRef.current = el;
                      }}
                      fadeClassName={listFade}
                      chain
                    >
                      {groupList}
                    </OverlayScrollArea>
                  )
                ) : noGroups && !isFolded ? (
                  <div className="pb-1">
                    <EmptyLine>{th.noGroups}</EmptyLine>
                    <Button asChild fullWidth className="mt-3">
                      <Link href="/grupper">
                        <Icon>{COMPASS}</Icon>
                        {t.allGroups}
                      </Link>
                    </Button>
                  </div>
                ) : null}

                {/* OSO-1505: open invitations stay at the bottom of the groups,
                    outside the list's scroll, above "Udforsk grupper". */}
                {invitations.length > 0 && !isFolded && !isEditing && (
                  <div className="mt-1 shrink-0 flex flex-col gap-1">
                    {invitations.map((group) => (
                      <InvitationRow key={group.id} group={group} hover={tone.hover} />
                    ))}
                  </div>
                )}

                {/* OSO-1524: Følger, under Mine grupper and the invitations. */}
                {followed.length > 0 && !isFolded && !isEditing && (
                  <section aria-labelledby="side-menu-following" className="mt-3 shrink-0 flex flex-col gap-1">
                    <SectionHead id="side-menu-following" title={tf.following} />
                    {followed.map((group) => (
                      <FollowedRow key={group.id} group={group} active={group.slug === activeSlug} hover={tone.hover} ring={tone.badgeRing} />
                    ))}
                  </section>
                )}

                {(!noGroups || isFolded) && !isEditing && (
                  <div className="mt-1 shrink-0">
                    <MenuRow
                      href="/grupper"
                      icon={COMPASS}
                      label={t.allGroups}
                      current={pathname === "/grupper"}
                      folded={isFolded}
                      hover={tone.hover}
                    />
                  </div>
                )}
              </section>

              {/* Between Grupper and Begivenheder: 3rem while there is room, and
                  the first thing to give way when there is not — down to 1rem,
                  before the group list does. Computer and drawer alike. */}
              <div ref={spacerRef} aria-hidden className="relative basis-12 shrink-[1000] min-h-4">
                {/* Folded, the headings are gone; a short line keeps the two
                    lists apart. It fades in as the column narrows, and out
                    while the admin menu slides back. */}
                {isFolded && (
                  <div
                    className={cn(
                      "absolute top-1/2 left-2.5 w-8 border-t",
                      tone.rule,
                      closing ? "animate-side-menu-fade-out" : roll && "animate-side-menu-fade-in",
                    )}
                  />
                )}
              </div>
              <section
                aria-labelledby="side-menu-events"
                // Shares the room with the groups by length: when both do not
                // fit, each gives way in proportion to its own height (the
                // flex default), so the longer list scrolls more. One group and
                // ten events: the events get most of it.
                className={cn("relative", !whole && "min-h-0 flex flex-col")}
              >
                <p aria-live="polite" className="sr-only">
                  {announcement}
                </p>
                <SectionHead
                  id="side-menu-events"
                  title={tg.events}
                  folded={isFolded}
                  // Open to somebody in no group too: theirs is an event with
                  // no group (OSO-1643). The page asks for verification first.
                  // Not drawn signed out, as Grupper's "+" is not.
                  action={
                    (currentUser || userLoading) && (
                      <CreateLink href="/begivenheder/opret" label={te.createEvent} ready={!!currentUser} tone={tone} />
                    )
                  }
                />

                {eventsLoading ? (
                  remembered.events > 0 ? (
                    <div className="flex flex-col gap-1">
                      {Array.from({ length: remembered.events }, (_, i) => (
                        <RowRoom key={i} tall />
                      ))}
                    </div>
                  ) : (
                    // None last time: the room of the "none coming up" line (EmptyLine: 2px + one 19px line), unsaid until it is known.
                    <div aria-hidden className="h-[21px]" />
                  )
                ) : events.length > 0 ? (
                  <OverlayScrollArea
                    className={cn("min-h-0", eventsArriveLate && "animate-side-menu-fade-in")}
                    areaRef={eventAreaRef}
                    viewportRef={(el) => {
                      eventViewportRef.current = el;
                    }}
                    fadeClassName={listFade}
                    chain
                  >
                  <div ref={eventListRef} className="flex flex-col gap-1 py-0.5">
                    {events.map((event) => {
                      const href = `/begivenheder/${event.id}`;
                      const isActive = pathname === href || pathname.startsWith(`${href}/`);
                      const when = formatCompactDateTime(event.startsAt, locale);
                      // A series is listed by its next date (the server's, OSO-1490); the rest are a count, as on the group's
                      // list. "+7" on the date line, so the row keeps its height; "+7 flere datoer" is its name and its tooltip.
                      const later = event.series?.laterCount ?? 0;
                      const more = later > 0 ? tce.moreDates(later) : null;
                      return (
                        <Link
                          key={event.id}
                          href={href}
                          title={isFolded ? [event.title, when, more].filter(Boolean).join(", ") : undefined}
                          aria-current={isActive ? (pathname === href ? "page" : true) : undefined}
                          className={cn(ROW, "h-12", isActive ? ROW_ACTIVE : cn(ROW_IDLE, tone.hover))}
                        >
                          <GroupPicture id={event.id} src={event.coverSquareUrl2x ?? event.coverUrl} name={event.title} />
                          <span data-side-label className="flex-1 min-w-0 flex flex-col gap-px">
                            <span className="truncate">{event.title}</span>{" "}
                            <span className={cn("truncate text-xs font-normal", !isActive && "text-subtle-foreground")}>
                              {when}
                              {more && (
                                <>
                                  {" · "}
                                  <span aria-hidden title={more}>
                                    +{later}
                                  </span>
                                  <span className="sr-only">{more}</span>
                                </>
                              )}
                            </span>
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                  </OverlayScrollArea>
                ) : noEvents && !isFolded ? (
                  <div className={cn(eventsArriveLate && "animate-side-menu-fade-in")}>
                    <EmptyLine>{te.noUpcomingHeading}.</EmptyLine>
                  </div>
                ) : null}

                {/* The way to every event: the same quiet row whether or not
                    you have any coming up — as "Udforsk grupper" above. */}
                <div className="mt-1 shrink-0">
                  <MenuRow
                    href="/begivenheder"
                    icon={CALENDAR}
                    label={t.allEvents}
                    current={pathname === "/begivenheder"}
                    folded={isFolded}
                    hover={tone.hover}
                  />
                </div>
              </section>
            </div>
          </MenuColumnScroll>

          {/* Its line stays put through the fold and only changes length with the column. */}
          <div className={cn("shrink-0 flex flex-col gap-0.5 pt-2.5 border-t", tone.rule)}>
            <MenuRow
              href="/om"
              icon={INFO}
              label={th.aboutTheta}
              current={pathname.startsWith("/om")}
              folded={isFolded}
              hover={tone.hover}
            />
          </div>
        </div>
      </div>

      {/* Clipped at its own left edge: sliding, the admin menu is otherwise
          drawn past the column into the menu's left margin, where the
          column's ground does not cover it. The line between the two is this
          frame's, not the admin menu's, so it stays where it is and fades —
          fully in once the admin menu has slid into place — instead of
          sliding across with it. */}
      {railSlug && (
        <div
          className={cn(
            "flex-1 min-w-0 flex overflow-hidden border-l",
            tone.rule,
            closing ? "animate-side-menu-rule-out" : animate && "animate-side-menu-rule-in",
          )}
        >
          <AdminMenu
            slug={railSlug}
            fallbackName={myGroups.find((g) => g.slug === railSlug)?.name}
            animate={closing ? "out" : animate ? "in" : null}
          />
        </div>
      )}
    </nav>
  );
}
