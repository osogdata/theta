"use client";

import { MessagesIcon } from "@/components/HeaderIcons";
import { useEffect, useRef, useState } from "react";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/hooks/useEscapeLayer";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { conversationsKey, useConversations } from "@/lib/hooks/useConversations";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { knownConversation } from "@/lib/hooks/useConversation";
import { ConversationRow } from "./ConversationRow";
import { MessageSearchResults, SearchSectionLabel } from "./MessageSearchResults";
import { useMessageSearch } from "@/lib/hooks/useMessageSearch";
import { ConversationThread } from "./ConversationThread";
import { ConversationHeader } from "./ConversationHeader";
import { NewConversation } from "./NewConversation";
import { BlockedUsers } from "./BlockedUsers";
import {
  ConversationDetailsContent,
  ConversationDetailsRail,
  ConversationInfoDialog,
  conversationAboutHref,
} from "./ConversationDetails";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";
import { PageHeader, PAGE_HEADER_ACTION_CLASS } from "@/components/ui/PageHeader";
import {
  ConversationThreadLoading,
  DETAILS_PANE_CLASS,
  MESSENGER_FRAME_CLASS,
  MessengerInboxControls,
  MessengerPageLoading,
} from "@/components/PageLoading";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { useT } from "@/lib/i18n/client";
import { useChannelMode } from "@/experiments/channels/mode";
import m from "@/lib/i18n/messages/dms";

/**
 * /beskeder in its full-page form: conversation list on the left, the open
 * thread in the middle, details on the right.
 *
 * Below `lg` the three panes collapse to one — the list when nothing is
 * selected, the thread when something is. A phone gets the same two screens it
 * had before this layout existed.
 */
export function MessengerLayout({
  selectedId,
  compose,
  standIn = false,
  find,
}: {
  selectedId?: number;
  /** A search result (OSO-815): the open conversation goes to this message, its words marked. */
  find?: { messageId: number; words: string };
  /**
   * Ny besked (OSO-1310, OSO-1563): its query (`""`, `til-id=7`, `opslag=5`,
   * `gruppe=haven`, …), drawn in the middle as a thread.
   */
  compose?: string;
  /**
   * Drawn ahead of the route (`MessengerStandIn`): from memory only — nothing
   * asked for, no next page, no details or blocked list; the page that
   * arrives does that, once.
   */
  standIn?: boolean;
}) {
  // OSO-1280: Alle / Ulæste and the name search, both the server's filters.
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [searchText, setSearchText] = useState("");
  const search = useDebounced(searchText.trim(), 300);
  const filtered = unreadOnly || search !== "";
  const {
    data,
    isLoading,
    isError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    isPlaceholderData,
  } = useConversations({ enabled: !standIn, unreadOnly, search });
  const t = useT(m);
  // OSO-815: the words in the messages themselves, beside the names. Not
  // under "Ulæste": the server searches read and unread alike.
  const messageSearch = useMessageSearch(search, !standIn && !unreadOnly);
  // The message search speaks for an empty list while it looks, or found something.
  const messagesSpeak = messageSearch.on && (messageSearch.loading || messageSearch.failed || messageSearch.hits.length > 0 || messageSearch.hasMore);

  const observerRef = useInfiniteScrollRef(
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage
  );

  const conversations = data?.pages.flatMap((page) => page.items) ?? [];
  const gate = useLoadGate(!isLoading, { once: true });
  // What a search or the filter found, said ONCE as it settles: not again for
  // every further page or changed poll ("Over 100 samtaler" ...), nor after a
  // failed read recovers: kept per search and filter, set while rendering.
  const settled = filtered && gate.show && !isPlaceholderData && !isError && !messageSearch.loading ? `${unreadOnly}:${search}` : null;
  const [found, setFound] = useState<{ key: string | null; text: string }>({ key: null, text: "" });
  if (!filtered && found.key !== null) {
    setFound({ key: null, text: "" });
  } else if (settled !== null && settled !== found.key) {
    setFound({
      key: settled,
      text: [
        conversations.length === 0
          ? messageSearch.hits.length ? "" : search ? t.noMatches : t.noUnread
          : t.conversationCount(conversations.length, !!hasNextPage),
        messageSearch.hits.length ? t.messageHits(messageSearch.hits.length, messageSearch.hasMore) : "",
      ].filter(Boolean).join(", "),
    });
  }
  const hasSelection = selectedId != null || compose != null;
  // In channel mode the sidebar is the list, so an open conversation gets the room.
  const channelMode = useChannelMode();
  const shellRef = useFillViewport();
  // On a phone "Om samtalen" is a page of its own (OSO-1532); a dialog up to `xl`.
  const details = usePageOrDialog(conversationAboutHref);
  // The wide screen's details, unfolded over the thread. Folded again on ANY
  // change of conversation (a list row by keyboard, a notification, Back), so
  // coming back to one never finds them open.
  const [unfolded, setUnfolded] = useState(false);
  const [unfoldedOn, setUnfoldedOn] = useState(selectedId);
  if (unfoldedOn !== selectedId) {
    setUnfoldedOn(selectedId);
    setUnfolded(false);
  }

  return (
    // As wide as every other page's content, on the grey page beyond that (OSO-984).
    <div className="bg-ground">
      {/* `h-[calc(100dvh-3.5rem-1px)]`: the screen under the 57px header, as a
          starting height for the first paint — `useFillViewport` measures the
          exact one once the script runs. Without it the view was only as tall
          as its placeholders until then. */}
      <div ref={shellRef} className={MESSENGER_FRAME_CLASS}>
        {/* Left: conversation list */}
        <aside
          className={`${
            hasSelection ? (channelMode ? "hidden" : "hidden lg:flex") : "flex"
          } w-full lg:w-96 xl:w-[26rem] shrink-0 flex-col lg:border-r border-border lg:bg-surface`}
        >
          {/* The same page top as Notifikationer. On a phone the list IS the
              page, so it sits on the page background like every other page;
              the panel colour is for the desktop's three-pane layout only. */}
          <div className="px-4 pt-4 shrink-0">
            <PageHeader title={t.heading}>
              <Link href="/beskeder/ny" className={PAGE_HEADER_ACTION_CLASS}>
                {t.newMessage}
              </Link>
            </PageHeader>
            {/* The name search and Alle / Ulæste (OSO-1280). Names only:
                message text is sealed at rest (OSO-935), so the server never
                searches it. Ahead of the route, drawn not ready. */}
            {standIn ? (
              <MessengerInboxControls />
            ) : (
              <MessengerInboxControls
                search={searchText}
                onSearch={setSearchText}
                unreadOnly={unreadOnly}
                onUnreadOnly={setUnreadOnly}
              />
            )}
            {/* What a search or the filter found, read out (the list itself is silent). */}
            <p role="status" className="sr-only">
              {found.text}
            </p>
          </div>

          {/* Where focus goes after the last row's "Forlad chatten" (`ConversationRowMenu`). */}
          <div
            data-conversation-list
            tabIndex={-1}
            className={`flex-1 overflow-y-auto px-4 pb-2 space-y-1 outline-none${gate.fade ? " animate-arrive" : ""}`}
          >
            {/* The loader (`PageLoading`, which a tapped link to this page
                draws too). */}
            {!gate.show && <Loader />}

            {isError && gate.show && (
              <p className="text-center text-destructive text-sm py-12">
                {t.inboxFailed}
              </p>
            )}

            {gate.show && !isPlaceholderData && !isError && conversations.length === 0 && !messagesSpeak && (
              <p className="text-center text-subtle-foreground text-sm py-12">
                {search ? t.noMatches : unreadOnly ? t.noUnread : t.noMessagesYet}
              </p>
            )}

            {gate.show && messageSearch.on && conversations.length > 0 && (
              <SearchSectionLabel>{t.searchPeople}</SearchSectionLabel>
            )}

            {gate.show && conversations.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                selected={conversation.id === selectedId}
              />
            ))}

            {/* During a search the message results follow straight on: no gap. */}
            <div ref={standIn ? undefined : observerRef} className={messageSearch.on ? "h-px" : "h-8"} />

            {isFetchingNextPage && <Loader fill={false} className="py-4" />}

            {gate.show && messageSearch.on && (
              <MessageSearchResults search={messageSearch} selectedMessageId={selectedId != null ? find?.messageId : undefined} />
            )}

            {!standIn && <BlockedUsers />}
          </div>
        </aside>

        {/* Middle: the open thread.

            A `div`, not a `main`: `app/layout.tsx` wraps every route in the
            app's single `main` landmark (OSO-635), and this pane — which was
            the only `main` in the tree — would now nest inside it. */}
        <div
          className={`${
            hasSelection ? "flex" : "hidden lg:flex"
          } flex-1 min-w-0 flex-col bg-surface`}
        >
          <div className="flex-1 min-h-0 flex flex-col">
          {compose != null ? (
            standIn ? (
              <ConversationThreadLoading />
            ) : (
              // A new address is a new conversation: nothing picked for the last one carries over.
              <NewConversation key={compose} search={compose} />
            )
          ) : selectedId == null ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
              <MessagesIcon size={40} strokeWidth={1.5} className="text-subtle-foreground" />
              <p className="mt-3 text-sm text-subtle-foreground">
                {t.pickConversation}
              </p>
            </div>
          ) : standIn ? (
            <ThreadStandIn conversationId={selectedId} />
          ) : (
            <ConversationThread
              key={selectedId}
              conversationId={selectedId}
              find={find}
              // A conversation reads like a channel in channel mode (OSO-871).
              row={channelMode}
              renderHeader={(conversation) => (
                <ConversationHeader
                  conversation={conversation}
                  onShowDetails={() => details.start(conversation.id)}
                  detailsUnfolded={unfolded}
                />
              )}
            />
          )}
          </div>
        </div>

        {/* Right: details (desktop) / dialog (mobile, OSO-368) */}
        {selectedId != null && standIn && <aside aria-hidden className={DETAILS_PANE_CLASS} />}
        {selectedId != null && !standIn && (
          <>
            <DetailsPane
              conversationId={selectedId}
              open={unfolded}
              setOpen={setUnfolded}
            />
            <ConversationInfoDialog
              conversationId={selectedId}
              open={details.open != null}
              onClose={details.close}
            />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * BESKEDER FROM ELSEWHERE, BEFORE ITS ROUTE ARRIVES (2026-10-23) — the
 * header's messages, a notification, any link to a conversation: with the
 * inbox in memory, the page as it will be — the list as it is, the tapped
 * conversation marked, its bar from the inbox — and only the messages
 * waiting, in the middle. Drawn from memory alone: it asks for nothing, so
 * the arriving page asks once. Not live until it has (`inert`). With no inbox
 * in memory, the page's frame (`MessengerPageLoading`).
 */
export function MessengerStandIn({ selectedId, compose }: { selectedId?: number; compose?: string }) {
  const queryClient = useQueryClient();
  const [inbox] = useState(() => queryClient.getQueryData(conversationsKey) !== undefined);
  if (!inbox) return <MessengerPageLoading open={selectedId != null || compose != null} />;
  return (
    <div aria-hidden inert>
      <MessengerLayout selectedId={selectedId} compose={compose} standIn />
    </div>
  );
}

/**
 * A conversation's middle before its route: its bar, from the inbox, and the
 * loader where the messages will be — `ConversationThread`'s own picture while
 * its messages load, without asking for anything (nor marking anything read).
 */
function ThreadStandIn({ conversationId }: { conversationId: number }) {
  const queryClient = useQueryClient();
  const [conversation] = useState(() => knownConversation(queryClient, conversationId));
  return (
    <ConversationThreadLoading
      header={conversation ? <ConversationHeader conversation={conversation} onShowDetails={() => {}} /> : true}
    />
  );
}

/**
 * Size the shell to whatever vertical space is actually left below it.
 *
 * A fixed `100vh - 3.5rem` is wrong the moment anything else sits above the
 * layout — the MitID verification banner does, and it pushed the composer off
 * the bottom of the screen. Measuring instead survives that banner appearing,
 * being dismissed, and any future header change.
 *
 * ABOVE THE KEYBOARD (Thea, 2026-11-24, as Messenger): the space is what is
 * SEEN, the visual viewport, which a phone's keyboard shortens and `100dvh`
 * does not. Sized to the screen, the shell ran on under the keyboard, and a
 * message growing to a few lines took the send button down under it. Its
 * bottom is where the visible part ends (`offsetTop + height`, in the same
 * coordinates as the shell's top).
 *
 * Writes the height straight to the node rather than through state: this is a
 * measurement, and a setState here would re-render the whole thread on every
 * resize tick.
 */
export function useFillViewport() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vv = window.visualViewport;
    const measure = () => {
      const top = Math.round(el.getBoundingClientRect().top);
      // Not while pinch-zoomed: the visual viewport is then a magnified piece
      // of the page, and sizing to it would shrink the frame under a reader
      // who zoomed in to read it.
      const followVisual = vv && Math.abs(vv.scale - 1) < 0.01;
      el.style.height = followVisual
        ? `${Math.max(0, Math.round(vv.offsetTop + vv.height) - top)}px`
        : `calc(100dvh - ${top}px)`;
    };
    measure();
    window.addEventListener("resize", measure);
    // The top it measures from moves when the page scrolls.
    window.addEventListener("scroll", measure, { passive: true });
    vv?.addEventListener("resize", measure);
    vv?.addEventListener("scroll", measure);
    // Catches the banner mounting or being dismissed after we measured.
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    // And the site header leaving on a phone on its side (a conversation): the
    // body keeps its screen-high minimum, so only the header itself reports it,
    // and the shell kept a header's height of empty space under the composer.
    const header = document.querySelector("header");
    if (header) observer.observe(header);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
      vv?.removeEventListener("resize", measure);
      vv?.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);

  return ref;
}

/**
 * The right-hand pane: who you are talking to, and what you have in common.
 * Desktop only — below `xl` the header's (i) opens ConversationInfoDialog
 * instead (OSO-368).
 *
 * FOLDED TO A RAIL (2026-11-30): the faces only, so the thread keeps the
 * room; a click anywhere on the rail slides the full details in OVER the
 * thread, and "»", Escape or a click anywhere else folds them away. The layout
 * holds `open` (the thread's header makes room for it) and folds it again for
 * the next conversation.
 */
function DetailsPane({
  conversationId,
  open,
  setOpen,
}: {
  conversationId: number;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const t = useT(m);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);

  // Escape answers only when nothing is drawn over the panel: a dialog from
  // the "⋯" menu, the lightbox, a docked chat window (registered even
  // minimized, so it answers first, as it does over every page). A menu's own
  // Escape is marked handled (`useDismissable`), so it closes the menu only.
  const isTopmost = useEscapeLayer(open, ESCAPE_LAYER.detailsPanel, panel);
  // Whether focus was in the panel when it last moved. Then folding it, however
  // it folds (», Escape, another conversation), hands focus back to the rail
  // rather than dropping it on the page.
  const focusInside = useRef(false);

  useEffect(() => {
    if (open) {
      // Without scrolling: mid-slide the button is still off the frame's edge,
      // and a plain focus scrolled the whole (overflow-hidden) frame 320px
      // sideways to show it, then back as the panel came in.
      closer.current?.focus({ preventScroll: true });
      focusInside.current = true;
      return;
    }
    if (!focusInside.current) return;
    focusInside.current = false;
    const at = document.activeElement;
    if (!at || at === document.body) opener.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // A click, or focus, anywhere else on Beskeder folds it: what the panel
    // covers is never where focus is. Not on the thread's header (its "⋯"
    // stays usable beside the details), nor in a menu, dialog or docked chat
    // drawn outside the frame. Focus stays where the reader put it.
    const foldsOn = (target: EventTarget | null) => {
      const frame = panel.current?.parentElement;
      if (!(target instanceof Element) || !panel.current || !frame?.contains(target)) return false;
      return !panel.current.contains(target) && !target.closest("[data-conversation-header]");
    };
    const fold = () => {
      focusInside.current = false;
      setOpen(false);
    };
    const onFocus = (e: FocusEvent) => {
      if (foldsOn(e.target)) fold();
      else focusInside.current = !!panel.current?.contains(e.target as Node);
    };
    const onPointer = (e: PointerEvent) => {
      if (foldsOn(e.target)) fold();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && isTopmost()) setOpen(false);
    };
    // Below `xl` the panel is hidden and the header's (i) is the details: a
    // window narrowed with it open folds it, rather than keep it open unseen.
    const wide = window.matchMedia("(min-width: 80rem)");
    const onWidth = () => {
      if (!wide.matches) setOpen(false);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    wide.addEventListener("change", onWidth);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      wide.removeEventListener("change", onWidth);
    };
  }, [open, setOpen, isTopmost]);

  return (
    <>
      {/* The whole rail is the one button: "«" and the faces alike open it. */}
      {/* Covered by the panel while it is open: out of reach then. */}
      <aside className={DETAILS_PANE_CLASS} inert={open}>
        <button
          ref={opener}
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t.aboutConversation}
          aria-expanded={open}
          title={t.aboutConversation}
          className="group flex-1 w-full flex flex-col items-center gap-2 py-3 cursor-pointer hover:bg-muted/60 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="size-10 shrink-0 grid place-items-center mb-1 rounded-lg text-muted-foreground group-hover:text-foreground transition-colors">
            <ChevronsIcon direction="left" />
          </span>
          <ConversationDetailsRail conversationId={conversationId} />
        </button>
      </aside>
      {open && (
        <div
          ref={panel}
          role="region"
          aria-label={t.aboutConversation}
          className="hidden xl:flex absolute inset-y-0 right-0 z-20 w-80 2xl:w-96 flex-col border-l border-border bg-surface shadow-xl motion-safe:animate-[slide-in-right_0.25s_cubic-bezier(0.32,0.72,0,1)]"
        >
          <div className="flex items-center gap-2 px-3 pt-3 shrink-0">
            <button
              ref={closer}
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t.closeAboutConversation}
              title={t.closeAboutConversation}
              className="size-10 shrink-0 grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors"
            >
              <ChevronsIcon direction="right" />
            </button>
            <h2 className="text-sm font-semibold text-foreground">{t.aboutConversation}</h2>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">
            <ConversationDetailsContent conversationId={conversationId} />
          </div>
        </div>
      )}
    </>
  );
}

/** "«" / "»": the details' way in and out. */
function ChevronsIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {direction === "left" ? (
        <path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />
      ) : (
        <path d="M13 17l5-5-5-5M6 17l5-5-5-5" />
      )}
    </svg>
  );
}
