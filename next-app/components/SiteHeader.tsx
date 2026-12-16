"use client";

import { cn } from "@/components/ui/cn";
import { useState, useRef, useEffect } from "react";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { useHideOnScroll } from "@/lib/hooks/useHideOnScroll";
import { useLiveAnnouncer } from "@/lib/hooks/useLiveAnnouncer";
import { useModalSurface } from "@/lib/hooks/useModalSurface";
import { useBodyScrollLock } from "@/lib/hooks/useBodyScrollLock";
import { usePresence } from "@/lib/hooks/usePresence";
import { useSiteSearch } from "@/lib/hooks/useSiteSearch";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCurrentUser, useMe } from "@/lib/hooks/useCurrentUser";
import { canHandleReports } from "@/lib/api/session";
import { useFeedback } from "@/components/FeedbackButton";
import { useUnreadNotificationCount, useMarkNotificationRead, useMarkAllNotificationsRead } from "@/lib/hooks/useNotifications";
import { useBellNotifications } from "@/lib/hooks/useBellNotifications";
import { CountBadge, Dot, UNREAD_ROW_BG, UnreadSlot } from "@/components/UnreadMarker";
import mu from "@/lib/i18n/messages/cUnread";
import { useUnreadMessageCount } from "@/lib/hooks/useConversations";
import { DmBadge } from "@/components/DmSignal";
import { MessagesDropdown } from "@/components/MessagesDropdown";
import { TimeAgo } from "./TimeAgo";
import { useLogout } from "@/lib/hooks/useLogout";
import { Avatar } from "./ui/Avatar";
import { OrganisationAvatarCorner } from "./OrganisationBadge";
import { OverlayScrollArea, PANEL_INSET } from "./ui/OverlayScrollArea";
import { DropdownHeader } from "./ui/DropdownHeader";
import { HEADER_ICON_BUTTON, HEADER_ICON_NOT_READY_CLASS, HEADER_ICON_PLACEHOLDER, headerAvatarButtonClass, headerAvatarRingClass, headerIconClass } from "./ui/headerIcon";
import { ADMIN_PATH, BOOKMARK_PATH, BellIcon, BulbIcon, CONTACTS_PATHS, FAQ_GLYPH, INVITE_PATHS, MenuIcon, SearchIcon, MessagesIcon } from "./HeaderIcons";
import { useShownPathname } from "./NavigationPendingContext";
import { NOT_READY_CLASS, READY_IN_CLASS, READY_TRANSITION_CLASS } from "./ui/notReady";
import { NotificationFace } from "./NotificationFace";
import { NotificationRowMenu } from "./NotificationRowMenu";
import { ContactRequestActions } from "./ContactRequestActions";
import { NotificationMuteDialog } from "./NotificationMuteDialog";
import { Input } from "./ui/Input";
import { SearchResultRow } from "./SearchResultRow";
import { activeGroupSlug, isComposerRoute } from "@/lib/groupSlug";
import { useCachedGroup } from "@/lib/hooks/useKnownGroup";
import { SearchScopePill } from "./SearchScopePill";
import { isStandalonePage } from "@/lib/standalonePages";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cSiteHeader";
import common from "@/lib/i18n/messages/common";
import authMessages from "@/lib/i18n/messages/auth";
import { loginHref, signUpHref } from "@/lib/loginHref";
import { Button } from "@/components/ui/Button";
import feedbackFaqMessages from "@/lib/i18n/messages/feedbackFaq";
import { FEEDBACK_FAQ_PATH } from "@/lib/feedbackFaq";
import inviterMessages from "@/lib/i18n/messages/inviter";
import bookmarkMessages from "@/lib/i18n/messages/bookmarks";
import contactsMessages from "@/lib/i18n/messages/contacts";
import { SideMenu } from "@/components/SideMenu";
import { Loader } from "@/components/ui/Loading";
import searchMessages from "@/lib/i18n/messages/search";
import { errorText } from "@/lib/errors";
import { isThetaError } from "@theta/api-client";
import { ThetaMark } from "./ThetaMark";
import { SETUP_PATH } from "@/lib/twoStep";

/**
 * Routes that carry their OWN Theta mark and must not get the bar's as well.
 *
 * These are the standalone token-landing screens: an invitation, an open
 * invite link, an activation link. Each is a page somebody arrives at from an
 * e-mail with one thing to do, and each renders the ident through
 * `CenteredCard` — so the bar's small mark above it was the same logo twice.
 * The bar's "Log ind" is no loss either: `InviteLinkClient` already handles
 * the signed-in and the has-an-account reader inside the card.
 *
 * EXCEPT AN INVITATION (2026-12-02): with open sign-up, a personal group
 * invitation, an open group link and a member's personal link stand under the bar, which says who you
 * are signed in as, or offers "Opret konto" and "Log ind" (`InvitationLanding`).
 *
 * And turning two-step on (`SETUP_PATH`), drawn as the sign-in steps are.
 */
const HIDDEN_PATHS = ["/login", "/adgang", "/tilmelding", "/invitationer", "/u/activate-account", "/u/password-reset", SETUP_PATH];

/**
 * `/invitationer/{token}`, `/invitationer/link/{token}`, a group conversation's
 * `/invitationer/samtale/{token}` (OSO-1713) and, since "Inviter en ven"
 * (2026-12-04), a member's personal link `/invitationer/personlig/{token}`:
 * an invitation, with the bar.
 */
const GROUP_INVITATION = /^\/invitationer\/(?:link\/|samtale\/|personlig\/)?(?!personlig\/|messenger\/|link\/?$|samtale\/?$)[^/]+\/?$/;

/** A guest's "Opret konto" and "Log ind": back to this page, and an invitation's own sign-up on one (`lib/loginHref`). */
function guestHrefs(pathname: string): { signIn: string; signUp: string } {
  return { signIn: loginHref(pathname), signUp: signUpHref(pathname) };
}

/** A row of the avatar menu, and its 16px line icon. */
const MENU_ROW = "flex items-center gap-3 px-4 py-2.5 text-sm text-foreground hover:bg-muted transition-colors";
function MenuRowIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-subtle-foreground">
      {children}
    </svg>
  );
}

/**
 * THE FEEDBACK PILL (Figma "New header", 2026-12-09): the bulb with its word,
 * on the icons' muted fill. 36px tall with 12px text in the header, as tall as
 * the search field; floating on a phone it is 40px with 14px text and a
 * shadow, so it reads as lifted off the page beneath it.
 */
const FEEDBACK_PILL = "flex shrink-0 items-center justify-center gap-1 h-9 px-2 rounded-full text-xs font-medium [&>svg]:size-4";
const FEEDBACK_PILL_FLOATING =
  "flex items-center justify-center gap-1 h-10 px-3 rounded-full text-sm font-medium [&>svg]:size-4 shadow-[0_2px_3px_rgb(0_0_0/0.3),0_6px_10px_4px_rgb(0_0_0/0.15)] forced-colors:border forced-colors:border-[color:ButtonText]";

/**
 * FEEDBACK'S MENU OF TWO: Ofte stillede spørgsmål, the answers to what is
 * written most often, first, so they are seen before Giv feedback (the dialog) writes
 * the same once more. In the header on a computer; `floating` on a phone,
 * where it opens upwards from the bottom of the screen.
 */
function FeedbackMenu({
  floating = false,
  className,
  "data-floating-feedback": floatingMarker,
}: {
  floating?: boolean;
  className?: string;
  /** Marks the phone's floating one, so the page leaves room for it (globals.css). */
  "data-floating-feedback"?: boolean;
}) {
  const tff = useT(feedbackFaqMessages);
  const { openFeedback } = useFeedback();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const ref = useDismissable<HTMLDivElement>(open, () => setOpen(false), { returnFocus: buttonRef });
  const menuId = floating ? "feedbackmenu-flydende" : "feedbackmenu";
  return (
    <div className={cn("relative", className)} ref={ref} data-floating-feedback={floatingMarker || undefined}>
      <button
        type="button"
        ref={buttonRef}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        className={cn(floating ? FEEDBACK_PILL_FLOATING : FEEDBACK_PILL, headerIconClass(open))}
      >
        <BulbIcon />
        {tff.menu}
      </button>
      {open && (
        <div
          id={menuId}
          role="group"
          aria-label={tff.menu}
          className={cn(
            "absolute right-0 w-max max-w-[min(20rem,calc(100vw-6rem))] bg-surface rounded-xl border border-border shadow-lg overflow-hidden z-50",
            floating ? "bottom-full mb-2" : "top-full mt-1",
          )}
        >
          <Link
            href={FEEDBACK_FAQ_PATH}
            onClick={() => setOpen(false)}
            aria-current={pathname === FEEDBACK_FAQ_PATH ? "page" : undefined}
            className={MENU_ROW}
          >
            <MenuRowIcon>{FAQ_GLYPH}</MenuRowIcon>
            {tff.title}
          </Link>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              openFeedback();
            }}
            className={`w-full text-left ${MENU_ROW}`}
          >
            <MenuRowIcon>
              <path d="M12 5v14M5 12h14" />
            </MenuRowIcon>
            {tff.add}
          </button>
        </div>
      )}
    </div>
  );
}

/** How long the drawer stays on screen sliding out — `.animate-slide-out-left`. */
const DRAWER_EXIT_MS = 200;

/** The header dropdown's preview: up to this many groups, posts and events each. */
const HEADER_RESULTS_PER_TYPE = 4;

/** The link at the foot of a header dropdown: "Se alle", "Vis alle resultater". */
const DROPDOWN_FOOTER_LINK =
  "block px-4 py-2.5 text-sm text-center text-primary hover:bg-muted transition-colors";

export function SiteHeader() {
  const t = useT(m);
  const tu = useT(mu);
  const tc = useT(common);
  const ta = useT(authMessages);
  const pathname = usePathname();
  const guest = guestHrefs(pathname);
  const shownPathname = useShownPathname();
  const { data: user, isLoading } = useCurrentUser();
  const unreadCount = useUnreadNotificationCount();
  const unreadMessages = useUnreadMessageCount();
  /**
   * THE COUNTS, FOR A SCREEN READER (OSO-642): each icon is named with its
   * count, and a rise is said aloud: never the first load, at most every few
   * seconds. Both numbers ride on the same `/me` poll, so one rise is one
   * sentence.
   */
  const notificationsLabel = unreadCount > 0 ? t.notificationsUnread(unreadCount) : t.notifications;
  const messagesLabel = unreadMessages > 0 ? t.messagesUnread(unreadMessages) : t.messages;
  const { ref: countsRegion, announce } = useLiveAnnouncer();
  const lastCounts = useRef<[number, number] | null>(null);
  useEffect(() => {
    if (!user) {
      lastCounts.current = null;
      return;
    }
    const before = lastCounts.current;
    lastCounts.current = [unreadCount, unreadMessages];
    if (!before) return;
    const rose = [
      unreadCount > before[0] ? t.notificationsUnread(unreadCount) : null,
      unreadMessages > before[1] ? t.messagesUnread(unreadMessages) : null,
    ].filter(Boolean);
    if (rose.length) announce(rose.join(". "));
  }, [user, unreadCount, unreadMessages, t, announce]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  /**
   * Outside-click and Escape, like every dropdown. Escape PUTS FOCUS BACK ON
   * THE TRIGGER: without that a keyboard reader who dismisses the menu is
   * returned to the top of the document and has to tab the whole header
   * again — the same cost the skip link exists to remove.
   */
  const avatarButtonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useDismissable<HTMLDivElement>(dropdownOpen, () => setDropdownOpen(false), {
    returnFocus: avatarButtonRef,
  });

  const [notifOpen, setNotifOpen] = useState(false);
  const bellButtonRef = useRef<HTMLButtonElement>(null);
  const notifRef = useDismissable<HTMLDivElement>(notifOpen, () => setNotifOpen(false), {
    returnFocus: bellButtonRef,
  });
  // Signed out, there is no bell and no answer: the route 401s for an
  // anonymous caller, so polling it is five requests a minute that cannot
  // succeed (OSO-575).
  const {
    rows: notifications,
    waiting: findingUnread,
    hasMore: moreNotifications,
    fetchingMore: fetchingMoreNotifications,
    fetchMore: fetchMoreNotifications,
  } = useBellNotifications({ signedIn: !!user, open: notifOpen, unreadCount });
  // The bell's list pages as it is scrolled (OSO-1448), where it stopped at ten.
  const notifSentinelRef = useInfiniteScrollRef(
    moreNotifications,
    fetchingMoreNotifications,
    fetchMoreNotifications,
  );
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  /**
   * "Vis mig mindre som dette" from a row's ⋯ (OSO-1640) closes the dropdown
   * and opens the dialog, so the dialog lives here, outside it: the row is
   * gone with the dropdown. After the header, not in it: the header is
   * sticky and slides away on scroll, and a fixed dialog inside it would go
   * with it.
   */
  const [showLessFor, setShowLessFor] = useState<number | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const drawer = usePresence(sidebarOpen, DRAWER_EXIT_MS);
  /**
   * THE PRIMARY NAVIGATION ON A PHONE, AND IT WAS NOT A DIALOG (OSO-638).
   * Enter on the hamburger opened the drawer and left focus on the hamburger,
   * OUTSIDE it: Tab then walked into the page behind the backdrop — the Theta
   * logo, the header links — and never once into the drawer, and Escape did
   * nothing at all. The only dismissal was a tap on the backdrop `div`, which
   * has no keyboard equivalent.
   *
   * The hook supplies the whole contract, including returning focus to the
   * hamburger on close. It is the same one `ui/Dialog` uses; the drawer keeps
   * its own chrome because a full-height edge-anchored panel is not a centred
   * box with different padding.
   */
  const drawerRef = useModalSurface<HTMLElement>({
    open: sidebarOpen,
    onClose: () => setSidebarOpen(false),
  });
  /**
   * THE PAGE BEHIND HOLDS STILL while the drawer is open. A swipe in the menu
   * that reached the page scrolled it, and on a phone that slid the browser's
   * address bar away — the screen grew under the drawer and showed a band of
   * page beneath it until the drawer caught up.
   */
  useBodyScrollLock(sidebarOpen);

  /**
   * A DRAWER THAT IS NO LONGER DRAWN MUST NOT STILL HOLD THE KEYBOARD.
   *
   * The panel is `lg:hidden`, so widening the window past 1024px — a rotation,
   * a split-screen change, dragging a desktop window wider — leaves it
   * `display: none` while `sidebarOpen` is still true. The trap keeps running
   * over an invisible panel: focus is on `body`, so every Tab is swallowed and
   * redirected into a hidden element that cannot take it, and keyboard
   * navigation dies page-wide with nothing on screen to explain why. Only a
   * blind Escape recovers it.
   *
   * `matchMedia` and not a resize listener: this fires twice per crossing
   * rather than on every pixel of a drag. `lg` is Tailwind's 64rem, spelled
   * here because CSS is the only other place it exists.
   */
  useEffect(() => {
    if (!sidebarOpen) return;
    // `matchMedia` can be absent or throw in an old embedded WebView — the
    // same hazard `app/layout.tsx`'s boot script guards for. Losing this
    // cleanup there means the drawer behaves exactly as it did before this
    // effect existed, which is the right way to lose it.
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 64rem)");
    if (mq.matches) {
      // Already past the breakpoint when the effect runs — the drawer was
      // opened on a phone and the window was resized before this mounted, or
      // React re-ran the effect after one. Closing here is the whole point of
      // the effect rather than a state-sync smell: the alternative is a panel
      // that is not drawn and still eats every Tab.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSidebarOpen(false);
      return;
    }
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setSidebarOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [sidebarOpen]);
  // Inside the native app only (OSO-747). 56 = the bar's `h-14`.
  const scrolledAway = useHideOnScroll(56, {
    pinned: dropdownOpen || notifOpen || sidebarOpen,
    resetKey: pathname,
  });

  const logout = useLogout();
  const { data: me } = useMe();
  const { feedbackAvailable } = useFeedback();
  const tff = useT(feedbackFaqMessages);
  const tSearch = useT(searchMessages);
  const ti = useT(inviterMessages);
  const tb = useT(bookmarkMessages);
  const tk = useT(contactsMessages);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchDismissed, setSearchDismissed] = useState(false);
  /**
   * "SØG I {GRUPPE}" (OSO-1282). On a group's pages — its tabs and the posts
   * in it — the field searches that group, and a pill in front of it says so.
   * For a member only: posts are searched where you are a member, so to
   * anyone else the pill would promise posts it cannot find. Its × or
   * Backspace in the empty field makes the search global again, until the
   * reader goes to another group. The group is the page's own document, read
   * from the cache and never asked for here: the group page seeds that query
   * from the server's copy, and must stay the one that creates it.
   */
  const scopeSlug = activeGroupSlug(pathname);
  const scopeGroup = useCachedGroup(scopeSlug ?? "");
  const [unscopedSlug, setUnscopedSlug] = useState<string | null>(null);
  const searchScope =
    scopeSlug && scopeSlug !== unscopedSlug && scopeGroup?.viewerMembership?.status === "active" ? scopeGroup : null;
  const searchInputRef = useRef<HTMLInputElement>(null);
  function removeSearchScope() {
    setUnscopedSlug(scopeSlug);
    // The × goes with the pill; the field is where the reader was going.
    searchInputRef.current?.focus();
  }
  // `GET /search` through the same hook and row as `/soeg`, so the two cannot
  // disagree about what a result is or where it goes — but a few of EACH kind
  // rather than one ranked top twenty, which a group name always won. No
  // headings: every row says its own kind (`SearchResultRow`).
  const {
    results: searchResults,
    isSearching: searchRunning,
    isSlow: searchSlow,
    failure: searchFailure,
  } = useSiteSearch(searchQuery, undefined, {
    perType: HEADER_RESULTS_PER_TYPE,
    inGroup: searchScope?.id,
    // People ranked in among the rest (OSO-1427).
    people: true,
  });
  /** Still going after a second, with nothing to show yet: "Søger…" in the dropdown. */
  const searchWaiting = searchResults.length === 0 && searchSlow && !searchFailure;
  /** Finished, and nothing matched: said so, as /soeg says it. */
  const searchEmpty =
    searchQuery.trim().length > 0 && !searchRunning && searchFailure == null && searchResults.length === 0;
  const searchOpen =
    !searchDismissed && (searchResults.length > 0 || searchWaiting || searchFailure != null || searchEmpty);
  /**
   * THE ARROW KEYS' HIGHLIGHT (OSO-739), remembered together with the list it
   * was made in: a new list — a new term, or the debounced answer arriving —
   * starts with nothing highlighted rather than the same row number in
   * different results. Closing the list and typing also clear it, because a
   * term typed again comes back from the cache as the SAME list, and a
   * leftover highlight would turn an Enter meant to do nothing into a jump.
   */
  const router = useRouter();
  const listKey = searchResults.map((r) => `${r.resultType}-${r.id}`).join();
  const [highlight, setHighlight] = useState({ list: "", index: -1 });
  const activeIndex = highlight.list === listKey ? highlight.index : -1;
  const optionId = (i: number) => `soegeforslag-${i}`;
  const clearHighlight = () => setHighlight({ list: "", index: -1 });

  function dismissSearch() {
    setSearchDismissed(true);
    clearHighlight();
  }
  const searchRef = useDismissable<HTMLDivElement>(searchOpen, dismissSearch, {
    escape: false,
  });

  function closeSearch() {
    dismissSearch();
    setSearchQuery("");
  }

  function handleSearchKeyDown(e: React.KeyboardEvent) {
    // Safari ends an IME composition with isComposing already false.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Backspace" && searchScope && searchQuery === "") {
      e.preventDefault();
      removeSearchScope();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (searchResults.length === 0) return;
      e.preventDefault();
      if (!searchOpen) {
        setSearchDismissed(false);
        return;
      }
      const n = searchResults.length;
      // From nothing highlighted, Down takes the first row and Up the last.
      const next = e.key === "ArrowDown" ? (activeIndex + 1) % n : (activeIndex <= 0 ? n : activeIndex) - 1;
      setHighlight({ list: listKey, index: next });
      document.getElementById(optionId(next))?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter" && searchOpen && activeIndex >= 0) {
      e.preventDefault();
      const href = searchResults[activeIndex].permalink;
      if (e.metaKey || e.ctrlKey) window.open(href, "_blank");
      else router.push(href);
      closeSearch();
    } else if (e.key === "Escape" && searchOpen) {
      e.preventDefault();
      dismissSearch();
    }
  }

  // Close the sidebar on navigation. Adjusted during render rather than in an
  // effect so it's already closed in the commit that paints the new route —
  // an effect closes it one render later, briefly showing the new page with
  // the old sidebar still open.
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    setSidebarOpen(false);
    // Another group, or none: a removed "Søg i …" comes back next time.
    if (activeGroupSlug(prevPathname) !== scopeSlug) setUnscopedSlug(null);
  }

  function handleSearchChange(value: string) {
    setSearchQuery(value);
    setSearchDismissed(false);
    clearHighlight();
  }

  if ((HIDDEN_PATHS.some((p) => pathname.startsWith(p)) && !GROUP_INVITATION.test(pathname)) || isComposerRoute(pathname) || isStandalonePage(pathname)) return null;

  async function handleLogout() {
    setDropdownOpen(false);
    await logout();
  }

  const avatarUrl = user
    ? user.avatar_template.replace("{size}", "48")
    : undefined;
  /** On a phone the avatar is a link to your profile, so it is "the page you
   *  are on" there — marked like the other header links. */
  const onOwnProfile = !!user && pathname === `/profil/${user.id}`;

  // Ensure avatar URL is absolute or proxied
  const resolvedAvatar =
    avatarUrl && avatarUrl.startsWith("//")
      ? `http:${avatarUrl}`
      : avatarUrl ?? undefined;

  /** A conversation on a short screen (a phone on its side): no site header, so
   *  the thread and what is being written are not squeezed to a line or two —
   *  the conversation's own bar has the way back (Thea, 2026-11-25; WCAG 1.3.4). */
  // The page SHOWING, not the address: a tapped conversation shows a moment
  // before the address changes, and the header came and went with it.
  // Under `lg` only: wider, the conversation's bar has no way back or menu.
  const shortHides = /^\/beskeder\/\d+\/?$/.test(shownPathname) ? "max-lg:short:hidden" : "";

  return (
    <>
    <div ref={countsRegion} role="status" aria-live="polite" className="sr-only" />
    <header
      // Fully shown or fully hidden, and only the change between is animated
      // (`useHideOnScroll`) — in the app and in a phone's browser alike.
      className={`header-gutter-edge bg-surface border-b border-border sticky top-0 z-50 transition-transform duration-200 ease-out motion-reduce:transition-none native-pushed:hidden ${shortHides} ${scrolledAway ? "-translate-y-full" : ""}`}
    >
      {/* `gap-2` is only the least room between the two groups (`ml-auto`
          spreads them); at a larger text size (OSO-1243) a phone has no
          slack left, and gap-4 pushed the avatar past the edge. */}
      <div className="relative max-w-[1400px] mx-auto px-4 flex items-center h-14 gap-2">
        {/* Burger and logo share the right-hand icons' spacing, so on a phone
            the header reads as two evenly spaced groups of 40px buttons. */}
        <div className="flex items-center gap-1 sm:gap-3 shrink-0">
        {/* Also drawn while the session is loading, in its final place, so
            the header does not shift when it arrives — but not pressable
            until there is a user to open the menu for. */}
        {(user || isLoading) && (
          <button
            className={`lg:hidden p-2.5 -ml-2 rounded-lg ${READY_TRANSITION_CLASS} ${user ? "text-muted-foreground hover:text-foreground hover:bg-muted" : HEADER_ICON_NOT_READY_CLASS}`}
            onClick={() => setSidebarOpen(true)}
            disabled={!user}
            aria-label={t.menu}
          >
            <MenuIcon />
          </button>
        )}

        {/* Logo — icon always visible, "Theta" text slides in on hover, IN
            THE DESKTOP LAYOUT ONLY (`lg:group-hover`). Tailwind already limits
            hover to devices that have one, but a narrow window with a mouse —
            or Chrome's phone simulation — has one, and there the wordmark slid
            in beside the burger in the phone layout.
            Inside the native app there is no hover, so the wordmark is always
            there, in the brand violet (OSO-747).

            It is the only Home link, on a phone and a desktop alike — there is
            no house button in the header and no Hjem row in the menu. On a
            phone it is padded to the same 40px box as the icons beside it.
            A guest (the open invitation pages show the bar signed out) goes
            to the welcome screen, not into the feed (2026-12-03). */}
        <Link
          href={user || isLoading ? "/feed" : "/login"}
          className="shrink-0 group flex items-center gap-0 overflow-hidden p-1.5 lg:p-0 native:p-0"
        >
          <ThetaMark
            alt="Theta" // i18n-ignore: product name
            className="w-7 h-7 shrink-0"
          />
          <span
            className="text-2xl tracking-tight text-foreground max-w-0 lg:group-hover:max-w-[120px] overflow-hidden whitespace-nowrap transition-all duration-300 ease-in-out opacity-0 lg:group-hover:opacity-100 ml-0 lg:group-hover:ml-1.5 native:max-w-[120px] native:opacity-100 native:ml-1.5 native:text-primary"
            style={{ fontFamily: "Neureal, var(--font-inter), sans-serif" }}
          >
            Theta{/* i18n-ignore: product name */}
          </span>
        </Link>
        </div>

        {/* Search — desktop only.

            OUT OF THE FLEX FLOW, because the header's two sides are not the
            same width and never will be: `mx-auto` on a flex child centres it
            in the slack LEFT OVER in the row, not in the header, so the field
            sat off-centre — and the logo's wordmark animating
            `max-w-0 → max-w-[120px]` on hover widened the left block, sliding
            the field sideways while the pointer rested on the logo (OSO-488).
            Centring against the header itself is immune to both. Still the
            positioned ancestor the results dropdown below anchors to.

            SIGNED IN ONLY (OSO-498). `GET /search` answers for the viewer, so
            to a logged-out visitor the field promised a search it could not
            run. The mobile icon below was already inside the `user` branch;
            this one sat outside it, which is the whole bug. Drawn but
            disabled while the session loads, like the icons, so the header
            does not grow a field when it arrives. */}
        {(user || isLoading) && (
        <div
          className={`hidden lg:block absolute left-1/2 -translate-x-1/2 w-full max-w-md ${READY_TRANSITION_CLASS} ${user ? "" : NOT_READY_CLASS}`}
          ref={searchRef}
        >
          {/* The field is this row, so a "Søg i …" pill sits inside it, in
              front of what the reader types; the row shows the focus. */}
          <div className="flex items-center gap-1.5 h-9 pl-3 pr-1 rounded-full bg-muted border border-transparent has-[:focus-visible]:border-violet-300 dark:has-[:focus-visible]:border-violet-600 has-[:focus-visible]:bg-surface transition-colors">
            <svg
              className="shrink-0 text-subtle-foreground"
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
            {searchScope && <SearchScopePill name={searchScope.name} onRemove={removeSearchScope} />}
            <Input
              ref={searchInputRef}
              type="search"
              name="q"
              autoComplete="off"
              aria-label={searchScope ? tSearch.scopedTo(searchScope.name) : t.searchPlaceholder}
              placeholder={searchScope ? tSearch.scopedPlaceholder : t.searchPlaceholder}
              disabled={!user}
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              onFocus={() => setSearchDismissed(false)}
              onKeyDown={handleSearchKeyDown}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={searchOpen}
              aria-controls={searchOpen ? "soegeforslag" : undefined}
              aria-activedescendant={searchOpen && activeIndex >= 0 ? optionId(activeIndex) : undefined}
              className="flex-1 min-w-0 h-auto px-1 py-2 text-xs font-medium text-ellipsis bg-transparent dark:text-gray-100 border-0 focus-visible:ring-0 focus:outline-none"
            />
          </div>
          {searchOpen && (
            // The site's own scrollbar, as in every dropdown; the list itself
            // is the listbox the field points to.
            <div className="absolute top-full mt-1 left-0 right-0 bg-surface rounded-xl border border-border shadow-lg z-50 max-h-60 sm:max-h-80 flex flex-col overflow-hidden">
              <OverlayScrollArea className="min-h-0 flex-1" inset={PANEL_INSET} thumbClassName="right-0.5">
              {/* The search times its own second (`useSiteSearch`). */}
              {searchWaiting && <Loader fill={false} late label={tSearch.searching} className="py-6" />}
              {/* One status line, there from the start, so a screen reader
                  reads what lands in it (one that appears with its text often
                  is not). Did not answer — said as it is, never as "no
                  results" (OSO-1117). */}
              <p
                role="status"
                className={cn(
                  searchFailure == null && !searchEmpty ? "sr-only" : "px-4 py-3 text-sm",
                  searchFailure != null ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {searchFailure != null
                  ? isThetaError(searchFailure, "searchTimedOut")
                    ? errorText(searchFailure, tSearch.failed)
                    : tSearch.failed
                  : searchEmpty
                    ? tSearch.noResults(searchQuery.trim())
                    : null}
              </p>
              <div id="soegeforslag" role="listbox" aria-label={t.searchSuggestions}>
              {searchResults.map((result, i) => (
                <SearchResultRow
                  key={`${result.resultType}-${result.id}`}
                  result={result}
                  option={{
                    id: optionId(i),
                    selected: i === activeIndex,
                    onHover: () => setHighlight({ list: listKey, index: i }),
                  }}
                  onNavigate={closeSearch}
                />
              ))}
              </div>
              </OverlayScrollArea>
              {/* "Vis alle resultater" only where there are, or may be, some. */}
              {(searchResults.length > 0 || searchWaiting) && (
              <div className="border-t border-border shrink-0">
                <Link
                  href={`/soeg?q=${encodeURIComponent(searchQuery.trim())}${searchScope ? `&gruppe=${searchScope.id}` : ""}`}
                  onClick={closeSearch}
                  className={DROPDOWN_FOOTER_LINK}
                >
                  {t.searchShowAll}
                </Link>
              </div>
              )}
            </div>
          )}
        </div>
        )}

        {/* The live icons replace the dimmed placeholders below as different
            elements, so they fade up from the placeholders' 40% instead. */}
        {/* 36px circles 10px apart (Figma "New header", 2026-12-09). On a
            phone Feedback floats at the bottom instead (`FeedbackMenu`), so
            four fit a 320px screen with room to spare. */}
        <div className={`flex items-center gap-2.5 shrink-0 ml-auto ${isLoading ? "" : READY_IN_CLASS}`}>
          {isLoading ? (
            /* THE HEADER AS IT WILL BE, WHILE THE SESSION LOADS. Every icon
               in its final box — same element, padding and visibility classes
               as the live ones below — so nothing moves when they arrive; the
               profile picture is a grey pulsing circle. Not interactive, and
               hidden from screen readers: there is nothing to press yet. */
            <>
              <span aria-hidden className={`lg:hidden ${HEADER_ICON_BUTTON} ${HEADER_ICON_PLACEHOLDER}`}>
                <SearchIcon />
              </span>
              <span aria-hidden className={`lg:hidden native:hidden ${HEADER_ICON_BUTTON} ${HEADER_ICON_PLACEHOLDER}`}>
                <MessagesIcon />
              </span>
              <span aria-hidden className={`hidden lg:flex native:hidden ${FEEDBACK_PILL} ${HEADER_ICON_PLACEHOLDER}`}>
                <BulbIcon />
                {tff.menu}
              </span>
              <div aria-hidden className="hidden lg:block native:hidden relative">
                <span className={`${HEADER_ICON_BUTTON} ${HEADER_ICON_PLACEHOLDER}`}>
                  <MessagesIcon />
                </span>
              </div>
              <span aria-hidden className={`lg:hidden native:hidden ${HEADER_ICON_BUTTON} ${HEADER_ICON_PLACEHOLDER}`}>
                <BellIcon />
              </span>
              <div aria-hidden className="hidden lg:block native:hidden relative">
                <span className={`${HEADER_ICON_BUTTON} ${HEADER_ICON_PLACEHOLDER}`}>
                  <BellIcon />
                </span>
              </div>
              {/* The face's button, not ready: the same grey as the dimmed
                  icons beside it — their colour (`text-muted-foreground`) as a
                  fill, at their 40%. High contrast would drop the fill, so
                  there it is drawn in GrayText, the icons' "disabled" colour. */}
              <span aria-hidden className={`native:hidden rounded-full ${NOT_READY_CLASS}`}>
                <span className="block w-9 h-9 rounded-full bg-muted-foreground forced-color-adjust-none forced-colors:bg-[color:GrayText]" />
              </span>
            </>
          ) : user ? (
            <>
            <Link
              href={searchScope ? `/soeg?gruppe=${searchScope.id}` : "/soeg"}
              aria-current={pathname === "/soeg" ? "page" : undefined}
              className={`lg:hidden ${HEADER_ICON_BUTTON} ${headerIconClass(pathname === "/soeg")}`}
              title={searchScope ? tSearch.scopedTo(searchScope.name) : tc.search}
            >
              <SearchIcon />
            </Link>

            <Link
              href="/beskeder"
              aria-current={pathname.startsWith("/beskeder") ? "page" : undefined}
              className={`lg:hidden native:hidden ${HEADER_ICON_BUTTON} ${headerIconClass(pathname.startsWith("/beskeder"))}`}
              title={t.messages}
              aria-label={messagesLabel}
            >
              <MessagesIcon />
              <DmBadge count={unreadMessages} className="absolute -top-0.5 -right-0.5" />
            </Link>

            {/* FEEDBACK: a labelled pill first in the row on a computer; on a
                phone it floats at the bottom right instead (below). */}
            {feedbackAvailable && <FeedbackMenu className="hidden lg:block native:hidden" />}

            <MessagesDropdown unreadMessages={unreadMessages} label={messagesLabel} />

            {/* Notification bell — mobile: link, desktop: dropdown */}
            <Link
              href="/notifikationer"
              aria-current={pathname === "/notifikationer" ? "page" : undefined}
              className={`lg:hidden native:hidden ${HEADER_ICON_BUTTON} ${headerIconClass(pathname === "/notifikationer")}`}
              title={t.notifications}
              aria-label={notificationsLabel}
            >
              <BellIcon />
              <CountBadge count={unreadCount} className="absolute -top-0.5 -right-0.5 ring-2 ring-surface" />
            </Link>

            <div className="hidden lg:block native:hidden relative" ref={notifRef}>
              <button
                ref={bellButtonRef}
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-expanded={notifOpen}
                className={`${HEADER_ICON_BUTTON} ${headerIconClass(notifOpen)}`}
                title={t.notifications}
                aria-label={notificationsLabel}
              >
                <BellIcon />
                <CountBadge count={unreadCount} className="absolute -top-0.5 -right-0.5 ring-2 ring-surface" />
              </button>

              {notifOpen && (
                /* w-96, not w-80 (OSO-605). The panel only ever opens at `lg`
                   and up, and 64px of extra room is what takes the longest
                   sentences — the ones naming three people — from three
                   wrapped lines down to two. */
                /* AS TALL AS THE WINDOW ALLOWS, STOPPING ABOVE "GIV FEEDBACK".
                   The panel starts 60px down (the 56px header + `mt-1`) and
                   ends 86px from the bottom: the feedback pill sits 24px up
                   and is 38px tall, and 24px of air is left between them.
                   Only the list scrolls — the title row and "Se alle" hold
                   still — and a short list simply ends early. */
                <div className="absolute right-0 top-full mt-1 w-96 max-h-[calc(100dvh-146px)] flex flex-col bg-surface rounded-xl border border-border shadow-lg z-50 overflow-hidden">
                  {/* THE UNREAD TOTAL, SPELLED OUT (OSO-524, OSO-586).
                        It is a count of ROWS, and the unread rows come first
                        (`useBellNotifications`), so it is countable from the
                        top of the list. */}
                  <DropdownHeader
                    title={
                      <>
                        {t.notifications}
                        {unreadCount > 0 && (
                          <span className="ml-1.5 font-normal text-muted-foreground">
                            {t.unreadInHeading(unreadCount > 99 ? "99+" : unreadCount)}
                          </span>
                        )}
                      </>
                    }
                  >
                    {unreadCount > 0 && (
                      <button
                        onClick={() => markAllRead()}
                        className="shrink-0 whitespace-nowrap text-xs text-primary hover:text-violet-800 dark:hover:text-violet-300 transition-colors"
                      >
                        {t.markAllRead}
                      </button>
                    )}
                  </DropdownHeader>
                  <OverlayScrollArea className="min-h-0 flex-1">
                    {/* Where focus goes after the last row's Slet (`NotificationRowMenu`). */}
                    <div data-notification-list tabIndex={-1} className="outline-none">
                    {notifications.length === 0 && !findingUnread ? (
                      <p className="px-4 py-6 text-sm text-muted-foreground text-center">
                        {t.noNotifications}
                      </p>
                    ) : (
                      /* `n.text` and `n.href` are SERVER-RENDERED (§1.12) —
                         the formatter and the href cascade that used to build
                         them on the client are deleted. */
                      notifications.map((n) => (
                        /* UNREAD = THE DOT AND A BOLD TIME-AND-QUOTE LINE; read
                           = neither. The ⋯ acts in place and the dropdown
                           stays open (OSO-1640): its panel is inside this
                           one, so a press on it is not an outside click, and
                           its Escape is spent before this one's. */
                        <div
                          key={n.id}
                          className={`flex flex-wrap items-center gap-x-1 pr-3 hover:bg-muted transition-colors ${!n.isRead ? UNREAD_ROW_BG : ""}`}
                        >
                        <Link
                          href={n.href}
                          onClick={() => {
                            setNotifOpen(false);
                            if (!n.isRead && n.can.markRead) markRead(n.id, n.groupedIds);
                          }}
                          className="flex flex-1 min-w-0 items-center gap-3 pl-4 pr-1 py-3"
                        >
                          <NotificationFace n={n} />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-foreground">{n.text}</p>
                            {/* THE TIME SITS BESIDE THE QUOTE, NOT UNDER IT
                                (OSO-605). Two ornaments, three lines: the
                                sentence already wraps, and giving "13m" a line
                                of its own made every row with an excerpt five
                                lines tall. `min-w-0` on the quote so the
                                truncation still happens there and never eats
                                the timestamp. */}
                            <div className={`flex items-baseline gap-2 mt-0.5 ${!n.isRead ? "font-semibold" : ""}`}>
                              <TimeAgo date={n.createdAt} />
                              {n.excerpt && (
                                <p className="min-w-0 flex-1 text-xs text-subtle-foreground truncate">
                                  &ldquo;{n.excerpt}&rdquo;{/* i18n-ignore: quotation marks */}
                                </p>
                              )}
                            </div>
                          </div>
                        </Link>
                        <UnreadSlot>{!n.isRead && <Dot label={tu.unread} />}</UnreadSlot>
                        <NotificationRowMenu
                          n={n}
                          inDropdown
                          onShowLess={() => {
                            setNotifOpen(false);
                            setShowLessFor(n.id);
                          }}
                        />
                        {/* A contact request's Accepter / Afvis (OSO-2340), a line of their own
                            under the text: the link's padding, the face's 40px and the gap. */}
                        <ContactRequestActions n={n} className="w-full -mt-1 pb-3 pl-[68px]" />
                        </div>
                      ))
                    )}
                    </div>
                    <div ref={notifSentinelRef} className="h-px" />
                    {(fetchingMoreNotifications || findingUnread) && (
                      <p className="px-4 py-3 text-sm text-muted-foreground text-center">{t.fetching}</p>
                    )}
                  </OverlayScrollArea>
                  <div className="border-t border-border shrink-0">
                    <Link
                      href="/notifikationer"
                      onClick={() => setNotifOpen(false)}
                      className={DROPDOWN_FOOTER_LINK}
                    >
                      {t.seeAll}
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {/* Inside the app the dock's last tab is the avatar, so this one
                goes; what only its menu offered moves to the drawer's "Konto"
                section below (OSO-747). */}
            {/* On a phone the avatar goes straight to your profile, like the
                bell and messages icons beside it go straight to their pages.
                Log ud sits at the bottom of your own profile instead. */}
            <Link
              href={`/profil/${user.id}`}
              aria-label={t.myProfile}
              aria-current={onOwnProfile ? "page" : undefined}
              className={`lg:hidden native:hidden ${headerAvatarButtonClass(onOwnProfile)}`}
            >
              <span className={`relative ${headerAvatarRingClass(onOwnProfile)}`}>
                <Avatar
                  url={resolvedAvatar}
                  name={user.name || user.username}
                  size="header"
                />
                {user.isOrganisation && <OrganisationAvatarCorner />}
              </span>
            </Link>
            <div
              className="relative hidden lg:block native:hidden"
              ref={dropdownRef}
            >
              {/* A REAL DISCLOSURE, NOT A HOVER TARGET (OSO-637). Click opens
                  it, the same as messages and notifications — on a desktop this
                  menu is the only route to Profil, Inviter til Theta,
                  Indstillinger and Log ud, so it must work without a mouse.

                  The accessible name was "S", the letter avatar's initial, so
                  a screen reader announced "S, knap" and pressing it did
                  nothing. `aria-label` names what the button opens instead. */}
              <button
                type="button"
                ref={avatarButtonRef}
                onClick={() => setDropdownOpen((open) => !open)}
                aria-label={t.accountMenu}
                aria-haspopup="menu"
                aria-expanded={dropdownOpen}
                aria-controls="brugermenu"
                className={`flex items-center gap-2 ${headerAvatarButtonClass(dropdownOpen)}`}
              >
                <span className={`relative ${headerAvatarRingClass(dropdownOpen)}`}>
                  <Avatar
                    url={resolvedAvatar}
                    name={user.name || user.username}
                    size="header"
                  />
                  {user.isOrganisation && <OrganisationAvatarCorner />}
                </span>
              </button>

              {dropdownOpen && (
                <div id="brugermenu" className="absolute right-0 top-full mt-1 w-56 bg-surface rounded-xl border border-border shadow-lg overflow-hidden z-50">
                  <DropdownHeader title={user.name || user.username} />
                  <Link href={`/profil/${user.id}`} onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                    <MenuRowIcon>
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </MenuRowIcon>
                    {t.myProfile}
                  </Link>
                  <Link href="/gemte" onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                    <MenuRowIcon>{BOOKMARK_PATH}</MenuRowIcon>
                    {tb.title}
                  </Link>
                  <Link href="/kontakter" onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                    <MenuRowIcon>{CONTACTS_PATHS}</MenuRowIcon>
                    {tk.title}
                  </Link>
                  {me?.can.invite && (
                    <Link href="/inviter" onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                      <MenuRowIcon>{INVITE_PATHS}</MenuRowIcon>
                      {ti.title}
                    </Link>
                  )}
                  <Link href="/indstillinger/konto" onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                    <MenuRowIcon>
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                    </MenuRowIcon>
                    {t.settings}
                  </Link>
                  {/* Admin lives here and nowhere else on a computer — the
                      header's shield went (OSO-1014). Giv feedback is the
                      header's bulb, not a row here. */}
                  {/* Locked staff (OSO-2225) keep the row: /admin says how to unlock. */}
                  {(canHandleReports(me) || user.admin || me?.staffLocked) && (
                    // A site moderator has Reports and no dashboard.
                    <Link href={user.admin || me?.staffLocked ? "/admin" : "/admin/reports"} onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                      <MenuRowIcon>{ADMIN_PATH}</MenuRowIcon>
                      {t.admin}
                    </Link>
                  )}
                  <Link href="/om" onClick={() => setDropdownOpen(false)} className={MENU_ROW}>
                    <MenuRowIcon>
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="16" x2="12" y2="12" />
                      <line x1="12" y1="8" x2="12.01" y2="8" />
                    </MenuRowIcon>
                    {t.aboutTheta}
                  </Link>
                  <div className="border-t border-border">
                    <button
                      onClick={handleLogout}
                      className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-destructive hover:bg-red-50 dark:hover:bg-red-950 transition-colors"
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
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                        <polyline points="16 17 21 12 16 7" />
                        <line x1="21" y1="12" x2="9" y2="12" />
                      </svg>
                      {tc.signOut}
                    </button>
                  </div>
                </div>
              )}
            </div>
            </>
          ) : (
            // Not while the page itself is a login form (a private event's link).
            <div className="[body:has([data-login-form])_&]:hidden flex items-center gap-1">
              {/* Open sign-up (2026-12-02): a guest can make an account from the bar. */}
              <Button asChild size="sm" variant="secondary" className="min-h-8 text-sm">
                <Link href={guest.signUp}>{ta.createAccount}</Link>
              </Button>
              <Button asChild size="sm" className="min-h-8 text-sm">
                <Link href={guest.signIn}>{tc.signIn}</Link>
              </Button>
            </div>
          )}
        </div>
      </div>
    </header>

    {/* FEEDBACK ON A PHONE: floating at the bottom right, over the page, where
        the header had no room for its label. Outside the header, which slides
        away on scroll (a transform would carry a fixed child with it).
        It steps aside for a page's own bar at the bottom, marked
        `data-bottom-bar` (a conversation's message field, Gem ændringer, the
        event sign-up bar …), whose buttons sit right where it floats. */}
    {user && feedbackAvailable && (
      <FeedbackMenu floating data-floating-feedback className="[body:has([data-bottom-bar])_&]:hidden lg:hidden native:hidden fixed right-5 bottom-[calc(1.5rem+env(safe-area-inset-bottom))] z-40" />
    )}

    {drawer.mounted && (
      <>
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- backdrop; Escape closes the drawer (useModalSurface) */}
        <div
          // While it fades out it must not swallow the next tap on the page.
          className={`lg:hidden fixed inset-0 bg-black/40 z-[60] ${drawer.closing ? "animate-fade-out pointer-events-none" : "animate-fade-in"}`}
          onClick={() => setSidebarOpen(false)}
        />
        {/* ITS GROUND IS AS TALL AS THE SCREEN CAN GET (`lvh`, the address bar
            slid away) and ITS CONTENTS AS TALL AS THE SCREEN YOU SEE (`dvh`,
            the bottom padding is the difference). Sized to what you see, the
            panel left a band of page beneath it while Chrome slid its address
            bar away; sized to the largest, Feedback and Om Theta sat under the
            browser's own bar. The padding changes in one step when the
            address bar has finished sliding, so it is eased: Feedback and Om
            Theta glide to their place instead of jumping. And 1px past the
            bottom:
            When the viewport height is not a whole number of device pixels —
            a zoomed DevTools phone, a mobile browser bar sliding in or out —
            the panel's bottom edge rounds up and left a 1px strip of the page
            showing beneath it. The pixel hanging off-screen is never seen.

            While it slides out the drawer is still on screen but already
            closed: `inert` keeps it from taking taps and focus, and hides it
            from screen readers, for those last 200ms. */}
        <nav
          ref={drawerRef}
          role="dialog"
          aria-modal="true"
          aria-label={t.menu}
          tabIndex={-1}
          inert={drawer.closing}
          aria-hidden={drawer.closing || undefined}
          className={`lg:hidden fixed top-0 h-[calc(100lvh+1px)] left-0 w-76 max-w-[85vw] bg-ground z-[60] shadow-xl forced-colors:border-r forced-colors:border-[color:CanvasText] flex flex-col pb-[calc(100lvh-100dvh)] transition-[padding] duration-300 ease-out motion-reduce:transition-none outline-none ${drawer.closing ? "animate-slide-out-left" : "animate-slide-in-left"}`}
        >
          {/* ABOVE the page's own floating things (`z-[60]`, they are `z-50`):
              the "Installer Theta" banner covered Feedback and Om Theta at
              the bottom of the drawer.

              The title row, and its "<" — the same arrow that closes a
              group's admin menu on a computer. Only the arrow closes the
              menu (with the backdrop and Escape): the row itself is not a
              button any more. */}
          {/* 57px with its line INSIDE, so the line sits exactly on the
              header's: that is 56px with its line BELOW. "Theta" closes the
              menu too — a second, larger target for a thumb; the "<" is the
              one a screen reader and the keyboard get. */}
          <div className="flex items-center justify-between pl-4 pr-2.5 h-[3.5625rem] shrink-0 border-b border-border">
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={() => setSidebarOpen(false)}
              className="text-xl tracking-tight text-foreground"
              style={{ fontFamily: "Neureal, var(--font-inter), sans-serif" }}
            >
              Theta{/* i18n-ignore: product name */}
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label={t.closeMenu}
              title={t.closeMenu}
              className="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg border border-transparent text-foreground hover:bg-surface transition-colors"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 6-6 6 6 6" />
              </svg>
            </button>
          </div>
          {/* THE COMPUTER'S MENU, in the drawer — one menu, two places
              (`SideMenu`). Any link in it closes the drawer, the one to the
              page you are already on included; Feedback closes it before its
              dialog opens. */}
          <div
            className="min-h-0 flex-1 flex flex-col"
            onClickCapture={(e) => {
              // The NEAREST link or button decides: the Admin button sits inside
              // its group's row link, and opening its list must not close this.
              if ((e.target as Element).closest("a[href], button")?.tagName === "A") setSidebarOpen(false);
            }}
          >
            <SideMenu variant="drawer" onLeave={() => setSidebarOpen(false)} />
          </div>
        </nav>
      </>
    )}

    {showLessFor !== null && (
      <NotificationMuteDialog
        notificationId={showLessFor}
        onClose={() => {
          setShowLessFor(null);
          // The row's ⋯ went with the dropdown: back to the bell.
          bellButtonRef.current?.focus();
        }}
      />
    )}
    </>
  );
}
