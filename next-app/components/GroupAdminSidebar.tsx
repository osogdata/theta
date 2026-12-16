"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import { memberCountLabel } from "@/lib/counts";
import { groupDocumentKey, useV1Group } from "@/lib/hooks/useGroupPage";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useGroupBot } from "@/lib/hooks/useGroupBot";
import { useMessengerNavAvailable } from "@/experiments/messenger-import/groupChat";
import { useQueryClient } from "@tanstack/react-query";
import type { Group } from "@theta/api-client";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cGroupAdmin";
import groupMessages from "@/lib/i18n/messages/cGroup";
import { Card } from "@/components/ui/Card";
import { GroupInitial } from "@/components/GroupInitial";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";

const MAX_GROUPS = 10;

/**
 * EVERY ADMIN LINK CARRIES THE CAPABILITY ITS PAGE DEMANDS
 *
 * Both menus were gated once, on `can.moderate`, and then listed pages this
 * batch moved to `can.administer` — Statistik, Invitationer, Massepost,
 * Gruppeindstillinger, Undergrupper and Faner. A group MODERATOR was shown all
 * six; clicking one ran the page's own `router.replace(`/grupper/${slug}`)`
 * and threw them out of the admin area with no message, and the sidebar then
 * collapsed out of admin mode behind them. Four of those pages accepted
 * moderators BEFORE this batch, so it is a regression rather than a
 * tightening — and the affordance was simply not moved with the gate.
 *
 * `requires` is that gate, spelled once per item, read from `group.can` — the
 * same predicate the page enforces and the route behind it enforces (D11).
 * Inherited parent-group admins are unaffected in either direction:
 * `canModerate`/`canAdminister` already answer for them. Platform staff hold
 * no group role by being staff (OSO-517), so a site admin sees this panel
 * only in groups they actually administer or moderate.
 */
type Capability = "moderate" | "administer";

type Messages = (typeof m)["da"];

export type NavItem = {
  /** A key into `cGroupAdmin`. */
  label: keyof Messages & `nav${string}`;
  /** The line under it on the overview page, also a key into `cGroupAdmin`. */
  description: keyof Messages & `desc${string}`;
  path: string;
  /** The `group.can` key the page behind this link demands. */
  requires: Capability;
  icon: React.ReactNode;
  count?: number;
};

export type AdminSection = {
  /** A key into `cGroupAdmin`. */
  title: keyof Messages & `section${string}`;
  items: NavItem[];
};

function icon(children: React.ReactNode) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

/**
 * THE GROUP'S ADMIN PAGES, IN FOUR SECTIONS (OSO-1167) — one list that the
 * side menu, the channel-mode sidebar and the overview page at
 * `/grupper/<slug>/admin` all read, so the three cannot drift apart. The
 * app's own list (`mobile/src/admin/`) keeps the same order.
 *
 * Four items are drawn on a condition besides the capability: Massepost only
 * for a group with sub-groups, Undergrupper only for a group that is not
 * itself one, Bot and Messenger-import only for a group in those experiments
 * (`adminSectionsFor`).
 */
const ADMIN_SECTIONS: AdminSection[] = [
  {
    title: "sectionMembers",
    items: [
      // FIRST, because it is what the pending badges point at most often.
      {
        label: "navRequests",
        description: "descRequests",
        path: "anmodninger",
        requires: "moderate",
        icon: icon(
          <>
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </>,
        ),
      },
      {
        label: "navMembers",
        description: "descMembers",
        path: "medlemmer",
        requires: "moderate",
        icon: icon(
          <>
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </>,
        ),
      },
      {
        label: "navInvitations",
        description: "descInvitations",
        path: "invitationer",
        requires: "administer",
        icon: icon(
          <>
            <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
            <polyline points="22,6 12,13 2,6" />
          </>,
        ),
      },
    ],
  },
  {
    title: "sectionContent",
    items: [
      {
        label: "navModeration",
        description: "descModeration",
        path: "moderering",
        requires: "moderate",
        icon: icon(<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />),
      },
      {
        label: "navSpam",
        description: "descSpam",
        path: "spam",
        requires: "moderate",
        icon: icon(
          <>
            <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
            <line x1="4" y1="22" x2="4" y2="15" />
          </>,
        ),
      },
      {
        // Only a parent group (one with sub-groups): one post into all of them at once.
        label: "navBroadcast",
        description: "descBroadcast",
        path: "massepost",
        requires: "administer",
        icon: icon(
          <>
            <path d="m3 11 18-5v12L3 14v-3z" />
            <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
          </>,
        ),
      },
    ],
  },
  {
    title: "sectionGroup",
    items: [
      {
        label: "navSettings",
        description: "descSettings",
        path: "indstillinger",
        requires: "administer",
        icon: icon(
          <>
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </>,
        ),
      },
      {
        label: "navTabs",
        description: "descTabs",
        path: "faner",
        requires: "administer",
        icon: icon(
          <>
            <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
            <line x1="8" y1="21" x2="16" y2="21" />
            <line x1="12" y1="17" x2="12" y2="21" />
          </>,
        ),
      },
      {
        // OSO-1634: the chat, and what is shared in it, on a page of its own.
        label: "navGroupChat",
        description: "descGroupChat",
        path: "gruppechat",
        requires: "administer",
        // Two bubbles: Messenger-import below has the one.
        icon: icon(
          <>
            <path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z" />
            <path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1" />
          </>,
        ),
      },
      {
        label: "navSubgroups",
        description: "descSubgroups",
        path: "undergrupper",
        requires: "administer",
        icon: icon(
          <>
            <rect x="2" y="3" width="6" height="4" rx="1" />
            <rect x="9" y="11" width="6" height="4" rx="1" />
            <rect x="16" y="17" width="6" height="4" rx="1" />
            <line x1="5" y1="7" x2="5" y2="13" />
            <line x1="5" y1="13" x2="12" y2="13" />
            <line x1="12" y1="15" x2="12" y2="19" />
            <line x1="12" y1="19" x2="16" y2="19" />
          </>,
        ),
      },
    ],
  },
  {
    title: "sectionTools",
    items: [
      {
        label: "navStats",
        description: "descStats",
        path: "statistik",
        requires: "administer",
        icon: icon(
          <>
            <line x1="18" y1="20" x2="18" y2="10" />
            <line x1="12" y1="20" x2="12" y2="4" />
            <line x1="6" y1="20" x2="6" y2="14" />
          </>,
        ),
      },
      {
        label: "navBot",
        description: "descBot",
        path: "bot",
        requires: "administer",
        icon: icon(
          <>
            <rect x="3" y="11" width="18" height="10" rx="2" />
            <circle cx="12" cy="5" r="2" />
            <path d="M12 7v4" />
            <line x1="8" y1="16" x2="8" y2="16" />
            <line x1="16" y1="16" x2="16" y2="16" />
          </>,
        ),
      },
      {
        // OSO-1016 — the group chat's Messenger import, an experiment like the bot.
        label: "navMessenger",
        description: "descMessenger",
        path: "messenger",
        requires: "administer",
        icon: icon(
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />,
        ),
      },
    ],
  },
];

/** The overview's own link at the top of the menu: four squares. */
export const OVERVIEW_ICON = icon(
  <>
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
  </>,
);

/** Any admin page by its path segment, whoever is asking: for a title known before the page is. */
export function adminNavItem(path: string): NavItem | undefined {
  return ADMIN_SECTIONS.flatMap((section) => section.items).find((item) => item.path === path);
}

/**
 * Pending-item badges, keyed by the nav path they belong on.
 *
 * `pendingCounts` is ONE nullable stanza on the group document instead of
 * three optional top-level numbers, and it is `null` for a viewer who may not
 * work those queues — so a moderator's badges are the server's answer to "what
 * is waiting for YOU", not three fields that happened to be serialized.
 */
type PendingCounts = NonNullable<Group["pendingCounts"]>;
const PENDING_COUNT_KEYS: Record<string, keyof PendingCounts> = {
  anmodninger: "requests",
  moderering: "flags",
  spam: "spamReports",
};

/** The items this viewer may actually open, badged with what is waiting. */
function permitted(items: NavItem[], group: Group): NavItem[] {
  return items
    .filter((item) => group.can[item.requires])
    .map((item) => {
      const countKey = PENDING_COUNT_KEYS[item.path];
      const count = countKey ? group.pendingCounts?.[countKey] : undefined;
      return count ? { ...item, count } : item;
    });
}

/**
 * The sections this viewer may open, each with only the pages they may open,
 * and none left empty: a moderator gets Medlemmer and Indhold and nothing
 * else. `botAvailable` and `messengerAvailable` are the two experiments'
 * reads (`useBotNavAvailable`, `useMessengerNavAvailable`), which
 * `useAdminSections` asks.
 */
export function adminSectionsFor(
  group: Group | null | undefined,
  botAvailable = false,
  messengerAvailable = false,
): AdminSection[] {
  if (!group) return [];
  // Groups nest three levels (OSO-1375, D2): Undergrupper is there while the
  // group may have sub-groups of its own or has some, so a group at the
  // bottom level gets no empty box (Thea, 2026-10-27). Massepost is the top
  // level's, over its whole tree (D14).
  const shown = (item: NavItem) =>
    (item.path !== "massepost" || (group.depth === 1 && group.subGroupCount > 0)) &&
    (item.path !== "undergrupper" || group.can.createSubGroup || group.subGroupCount > 0) &&
    (item.path !== "bot" || botAvailable) &&
    (item.path !== "messenger" || messengerAvailable);
  return ADMIN_SECTIONS.map((section) => ({
    title: section.title,
    items: permitted(section.items.filter(shown), group),
  })).filter((section) => section.items.length > 0);
}

/**
 * WHAT IS WAITING, ADDED UP: requests, flags and spam reports on the pages
 * this viewer may open, so the number on "Administration ›" and on the side
 * menu's Admin button never promises a page they cannot reach. The two
 * experiments carry no count, so they are not asked.
 */
export function adminWaitingFor(group: Group | null | undefined): number {
  return adminSectionsFor(group)
    .flatMap((section) => section.items)
    .reduce((sum, item) => sum + (item.count ?? 0), 0);
}

/**
 * ONE ITEM IS NOT DECIDED BY A CAPABILITY AT ALL
 *
 * Group bots are an EXPERIMENT, off for every group until an operator turns
 * them on, and `group.can` says nothing about it — so "Bot" was drawn for
 * every group administrator on the platform. Following it opened a page that
 * offered to create a bot and then failed the save with a bare "Kunne ikke
 * gemme", because all six bot routes answer 404 for a group outside the
 * experiment. That is precisely the discovery the 404-not-403 gate was chosen
 * to prevent, undone by the affordance in front of it.
 *
 * `GET /groups/{ref}/bot` IS the test, and there is no cheaper one: the flag
 * is not on the group document, and putting it there would publish the list of
 * who is in the experiment to every reader of every group. So the item is
 * drawn only once that read has SUCCEEDED — asked at all only for a viewer who
 * administers, since nobody else can see the item anyway.
 */
export function useBotNavAvailable(slug: string | null, group?: Group | null): boolean {
  const canAdminister = group?.can.administer ?? false;
  const { isSuccess } = useGroupBot(slug ?? "", canAdminister);
  return canAdminister && isSuccess;
}

/** The same rule for the Messenger import (OSO-1016): drawn once `GET /groups/{ref}/chat` says so. */
export { useMessengerNavAvailable };

/** `adminSectionsFor`, with the two experiments asked. */
export function useAdminSections(slug: string | null, group: Group | null | undefined): AdminSection[] {
  const botAvailable = useBotNavAvailable(slug, group);
  const messengerAvailable = useMessengerNavAvailable(slug, group);
  return adminSectionsFor(group, botAvailable, messengerAvailable);
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="px-4 pt-4 pb-1 text-xs font-semibold uppercase tracking-wider text-subtle-foreground">
      {children}
    </h3>
  );
}

/**
 * A link in the admin menu. The overview's own link (`path` empty) is current
 * only on the overview itself; any other is current on its page and below it.
 */
function NavLink({
  slug,
  path,
  label,
  icon,
  count,
}: {
  slug: string;
  path: string;
  label: string;
  icon: React.ReactNode;
  count?: number;
}) {
  const t = useT(m);
  const pathname = usePathname();
  const href = path ? `/grupper/${slug}/admin/${path}` : `/grupper/${slug}/admin`;
  const isActive = pathname === href || (!!path && pathname.startsWith(`${href}/`));

  return (
    <Link
      href={href}
      aria-current={isActive ? "page" : undefined}
      className={`w-full flex items-center gap-3 px-4 py-2.5 text-sm transition-colors ${
        isActive
          ? "bg-violet-50 dark:bg-violet-900/30 text-primary-muted-foreground font-semibold"
          : "text-foreground hover:bg-surface-2"
      }`}
    >
      <span className={`shrink-0 ${isActive ? "text-primary" : "text-subtle-foreground"}`}>
        {icon}
      </span>
      <span className="flex-1 truncate">{label}</span>
      {/* Read out as words; the bubble is for the eye. */}
      {!!count && (
        <>
          <span aria-hidden="true" className="shrink-0 min-w-[1.25rem] h-5 px-1.5 flex items-center justify-center rounded-full bg-primary-solid text-primary-solid-foreground text-xs font-medium">
            {count}
          </span>
          <span className="sr-only">, {t.waiting(count)}</span>
        </>
      )}
    </Link>
  );
}

export function UnifiedGroupSidebar({ slug }: { slug: string | null }) {
  const locale = useLocale();
  const t = useT(m);
  const tg = useT(groupMessages);
  const queryClient = useQueryClient();
  // Read cache synchronously so initial state is correct on remount — prevents the admin
  // menu from animating in again when the component remounts with already-cached data.
  // The SAME key `useV1Group` writes, so the synchronous cache read still
  // works after the by-slug hook was deleted (D8: the slug IS the address).
  const cachedGroup = queryClient.getQueryData<Group>(groupDocumentKey(slug ?? ""));
  const isAdminAtMount = !!slug && (cachedGroup?.can.moderate ?? false);

  const { data: group, isLoading } = useV1Group(slug ?? "");
  const adminSections = useAdminSections(slug, group);
  const { data: groups } = useMyGroups();
  const { data: currentUser } = useCurrentUser();
  const pathname = usePathname();

  // `can.moderate`, from the predicate the routes enforce (D11) — a parent
  // group's admin moderates here without holding a row, which the old role
  // test missed.
  const isAdmin = !!slug && (group?.can.moderate ?? false);
  const [adminMode, setAdminMode] = useState(isAdminAtMount);
  const [listExpanded, setListExpanded] = useState(false);
  const [adminMenuVisible, setAdminMenuVisible] = useState(isAdminAtMount);
  const [ready, setReady] = useState(!!cachedGroup || !isLoading);

  useEffect(() => {
    if (isLoading) {
      // New slug being fetched — suppress transitions until data arrives
      // TODO: the ready/adminMenuVisible pair plus staggered timeouts is a small
      // state machine that would read better as a reducer. Left as-is deliberately:
      // it drives the sidebar enter/exit transitions and is easy to regress.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setReady(false);
      return;
    }

    // Data has arrived (or was already cached). Jump directly to final state without
    // staggered timeouts when we weren't ready yet (first visit to uncached group).
    if (!ready) {
      setReady(true);
      if (isAdmin) {
        setAdminMode(true);
        setListExpanded(false);
        setAdminMenuVisible(true);
      } else {
        setAdminMode(false);
        setListExpanded(false);
        setAdminMenuVisible(false);
      }
      return;
    }

    // Data was already cached — use the normal animated transitions for intentional
    // state changes (e.g. navigating between two already-visited groups).
    if (isAdmin) {
      setAdminMode(true);
      setListExpanded(true);
      const t1 = setTimeout(() => setListExpanded(false), 50);
      const t2 = setTimeout(() => setAdminMenuVisible(true), 300);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    } else {
      setAdminMenuVisible(false);
      const t = setTimeout(() => {
        setAdminMode(false);
        setListExpanded(false);
      }, 300);
      return () => clearTimeout(t);
    }
  }, [isAdmin, isLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Server-ordered (§1.4) — the viewer's own order. See the note in
  // `useMyGroups`: re-sorting the array here was only sound while the list
  // was guaranteed complete, which cursor paging ends.
  const myGroups = groups ?? [];
  const visibleGroups = myGroups.slice(0, MAX_GROUPS);

  /**
   * THE HEADER SLOT IS NEVER EMPTY WHILE THE NEXT GROUP LOADS (OSO-553).
   *
   * `group` is the group DOCUMENT, refetched on every slug change, and this
   * collapsed header is the only thing in that slot. Rendering nothing until
   * the document arrived collapsed the slot to zero height, and the list —
   * still open, because opening it is how you picked a group — slid up into
   * it: for the length of the request the TOP row of the list sat where the
   * switcher's title belongs, so it read as the group you had just chosen.
   *
   * The list already carries a full document for every group the viewer is an
   * ACTIVE MEMBER of, so for the ordinary switch — a group you are in, picked
   * from the list you picked it in — the name and the cover are in memory
   * before the request is sent.
   *
   * It is NOT every group that can be in this slot. `can.moderate` is what
   * puts the sidebar in admin mode, and an inherited parent-group admin holds
   * that over a sub-group WITHOUT a membership row (`groups/access.ts`), so
   * they are missing from `?member=me` and land here with nothing to render —
   * which is why the placeholder below is a floor under the slot rather than
   * a nicety: it holds the height for any case where neither source has the
   * group yet, including ones nobody has thought of.
   */
  const headerGroup = group ?? myGroups.find((g) => g.slug === slug);

  /**
   * FOLDED AWAY HAS TO MEAN OUT OF REACH (OSO-720).
   *
   * Each of the four panels below is hidden by animating `maxHeight` to zero
   * under `overflow: hidden`. That takes it off the screen and leaves every
   * link and button inside it exactly where it was in the tab order. On a
   * group page in admin mode the folded panel is the whole group list, so the
   * first Tab from the top of an `/opslag` page landed on a row the reader
   * could not see and could not find — which is what was reported, and the
   * same hazard the header drawer avoids by not rendering at all.
   *
   * `inert` on the container, not `tabIndex={-1}` per link: it is one decision
   * taken by the element that already knows whether the panel is open, it also
   * takes the panel out of the accessibility tree rather than only out of the
   * tab order, and it cannot be forgotten on the next control somebody puts
   * inside.
   *
   * It applies when the fold STARTS rather than when the 0.4s transition ends.
   * Deliberate: focus must not be able to land in something already leaving.
   * The reverse — opening — un-inerts immediately, which is what a reader
   * expanding the list with the switcher expects.
   */
  return (
    <div className="w-80 flex flex-col shrink-0">
      <Card className="overflow-hidden">

        {/* Normal header — "Grupper" — animates away in admin mode */}
        <div
          inert={adminMode}
          style={{
            maxHeight: adminMode ? "0px" : "80px",
            opacity: adminMode ? 0 : 1,
            overflow: "hidden",
            transition: ready ? "max-height 0.4s linear, opacity 0.3s ease" : "none",
          }}
        >
          <div className="p-4 border-b border-border">
            <Link href="/grupper">
              <h1 className="text-xl font-bold text-foreground">{tg.groups}</h1>
              <p className="text-xs text-subtle-foreground mt-0.5">{tg.yourCommunities}</p>
            </Link>
          </div>
        </div>

        {/* Admin collapsed header — animates in when adminMode */}
        <div
          inert={!adminMode}
          style={{
            maxHeight: adminMode ? "80px" : "0px",
            opacity: adminMode ? 1 : 0,
            overflow: "hidden",
            transition: ready ? "max-height 0.4s linear, opacity 0.3s ease" : "none",
          }}
        >
          {headerGroup ? (
            <button
              onClick={() => setListExpanded((v) => !v)}
              className="w-full flex items-center gap-3 px-4 py-3 hover:bg-surface-2 cursor-pointer transition-colors"
            >
              {headerGroup.coverImageUrl ? (
                <img
                  src={headerGroup.coverSquareUrl2x ?? headerGroup.coverImageUrl}
                  alt=""
                  className="w-10 h-10 rounded-xl object-cover shrink-0"
                />
              ) : (
                <GroupInitial id={headerGroup.id} name={headerGroup.name} className="w-10 h-10 rounded-xl font-bold text-sm" />
              )}
              <p className="flex-1 min-w-0 text-sm font-medium text-foreground truncate text-left">
                {headerGroup.name}
              </p>
              <span
                className="shrink-0 text-subtle-foreground"
                style={{
                  transform: listExpanded ? "rotate(180deg)" : "rotate(0deg)",
                  transition: "transform 0.4s linear",
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </span>
            </button>
          ) : (
            // The switcher's room, empty until its group comes (2026-10-23).
            <div className="h-10 box-content py-3" aria-hidden="true" data-testid="switcher-placeholder" />
          )}
        </div>

        {/* Group list — collapses when in admin mode (unless listExpanded).

            THE OPEN CEILING IS IN `rem`, AND THAT IS THE WHOLE POINT. Every
            part of what it has to clear — ten rows, the events row, the two
            footer buttons — is sized in rem, so at a 20px root font the
            content grows by a quarter and a ceiling written in px does not.
            `900px` already stood within ~80px of the content at maximum list
            size, and the "Vis alle N grupper" row added above spends a third
            of that; a reader on a larger root font would have lost "Opdag nye
            grupper" off the bottom with no scrollbar to say so, because the
            panel is `overflow: hidden` by construction. In rem the cap scales
            with the thing it is capping. It is a ceiling for the ANIMATION,
            not a layout constraint, so the headroom above costs nothing. */}
        <div
          inert={adminMode && !listExpanded}
          style={{
            maxHeight: !adminMode || listExpanded ? "60rem" : "0px",
            overflow: "hidden",
            transition: ready ? "max-height 0.4s linear" : "none",
          }}
        >
          <div className={adminMode ? "border-t border-border" : ""}>
            {visibleGroups.map((g) => {
              const href = `/grupper/${g.slug}`;
              const isActive = g.slug === slug;
              return (
                <Link
                  key={g.id}
                  href={href}
                  /**
                   * `page` only when this link IS the page. Deeper in the
                   * group — `/grupper/<slug>/opslag/7` — the row points at an
                   * ancestor section, and announcing "current page" for a link
                   * that navigates away is the wrong claim; `true` is the value
                   * for that.
                   */
                  aria-current={isActive ? (pathname === href ? "page" : true) : undefined}
                  className={`group w-full text-left px-4 py-3 flex items-center gap-3 transition-colors block ${
                    isActive
                      ? "bg-primary-muted"
                      : "hover:bg-surface-2"
                  }`}
                >
                  {g.coverImageUrl ? (
                    <img
                      src={g.coverSquareUrl2x ?? g.coverImageUrl}
                      alt=""
                      className="w-10 h-10 rounded-xl object-cover shrink-0"
                    />
                  ) : (
                    <GroupInitial id={g.id} name={g.name} className="w-10 h-10 rounded-xl font-bold text-sm" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p
                      className={`text-sm font-medium truncate ${
                        isActive ? "text-violet-900 dark:text-violet-100" : "text-foreground"
                      }`}
                    >
                      {g.name}
                    </p>
                    <p className="text-xs text-subtle-foreground">
                      {memberCountLabel(g.memberCount, locale)}
                    </p>
                  </div>
                </Link>
              );
            })}

            {/**
             * THE "VIS ALLE N GRUPPER" THE FEED'S GROUP CARD DREW (OSO-707).
             *
             * This list is capped at `MAX_GROUPS` exactly as that card's was
             * (it is `SideMenu` now, which lists every group and scrolls), but
             * only the card carried the link out to the full list. So
             * inside a group the eleventh group simply was not there, with
             * nothing on screen saying the list had been cut — and the column
             * that exists to list groups was the one place `/grupper/mine`
             * could not be reached from.
             *
             * NOT ON `/grupper/mine` ITSELF. This sidebar is mounted by
             * `app/grupper/layout.tsx` for every route under `/grupper`, and
             * `activeGroupSlug` answers null for the two reserved segments —
             * so on the full list the link pointed at the page the reader was
             * already on. The feed's card never had to ask, because it was only
             * ever mounted on `/feed` and `/begivenheder`.
             */}
            {myGroups.length > MAX_GROUPS && pathname !== "/grupper/mine" && (
              <Link
                href="/grupper/mine"
                className="block px-4 py-2 text-xs text-subtle-foreground hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
              >
                {tg.showAllGroups(myGroups.length)}
              </Link>
            )}

            <Link
              href="/begivenheder"
              className={`w-full text-left px-4 py-3 flex items-center gap-3 transition-colors block border-t border-border ${
                pathname.startsWith("/begivenheder")
                  ? "bg-primary-muted"
                  : "hover:bg-surface-2"
              }`}
            >
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                pathname.startsWith("/begivenheder")
                  ? "bg-primary-muted/50 text-primary"
                  : "bg-muted text-muted-foreground"
              }`}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
              </div>
              <div className="flex-1 min-w-0">
                <p className={`text-sm font-medium truncate ${
                  pathname.startsWith("/begivenheder") ? "text-violet-900 dark:text-violet-100" : "text-foreground"
                }`}>
                  {tg.events}
                </p>
                <p className="text-xs text-subtle-foreground">{tg.upcomingEvents}</p>
              </div>
            </Link>

            <div className="p-3 border-t border-border space-y-2">
              {currentUser && (
                <Link
                  href="/grupper/opret"
                  className={`flex items-center justify-center gap-2 w-full px-3 py-2.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} hover:bg-primary-solid-hover rounded-lg transition-colors`}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                  {tg.createGroup}
                </Link>
              )}
              <Link
                href="/grupper"
                className="flex items-center justify-center gap-2 w-full px-3 py-2.5 text-sm font-medium text-primary [.dark.high-contrast_&]:text-primary-muted-foreground bg-primary-muted hover:underline rounded-lg transition-colors"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                {tg.discoverGroups}
              </Link>
            </div>
          </div>
        </div>
      </Card>

      <div
        inert={!adminMenuVisible}
        style={{
          // In rem, like the group list above: four sections and the overview
          // are taller than the two sections were, and grow with the root font.
          maxHeight: adminMenuVisible ? "60rem" : "0px",
          opacity: adminMenuVisible ? 1 : 0,
          marginTop: adminMenuVisible ? "12px" : "0px",
          overflow: "hidden",
          transition: ready ? "max-height 0.4s linear, opacity 0.3s ease, margin-top 0.4s linear" : "none",
        }}
      >
        <Card>
          <div className="p-4 border-b border-border">
            <h2 className="text-base font-bold text-foreground">{t.administration}</h2>
          </div>

          <div className="pb-4">
            {slug && adminSections.length > 0 && (
              <div className="pt-2">
                <NavLink slug={slug} path="" label={t.overview} icon={OVERVIEW_ICON} />
              </div>
            )}
            {slug &&
              adminSections.map((section) => (
                <div key={section.title}>
                  <SectionLabel>{t[section.title]}</SectionLabel>
                  {section.items.map((item) => (
                    <NavLink
                      key={item.path}
                      slug={slug}
                      path={item.path}
                      label={t[item.label]}
                      icon={item.icon}
                      count={item.count}
                    />
                  ))}
                </div>
              ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
