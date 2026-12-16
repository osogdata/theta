"use client";

import { ConversationAvatar } from "@/components/ConversationAvatar";
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { OverlayScrollArea } from "@/components/ui/OverlayScrollArea";
import { DropdownHeader } from "@/components/ui/DropdownHeader";
import { HEADER_ICON_BUTTON, headerIconClass } from "@/components/ui/headerIcon";
import { MessagesIcon, SearchIcon } from "@/components/HeaderIcons";
import { Input } from "@/components/ui/Input";
import { TimeAgo } from "@/components/TimeAgo";
import { conversationsKey, useConversations } from "@/lib/hooks/useConversations";
import { useTrimPagesOnClose } from "@/lib/hooks/useTrimPagesOnClose";
import { useChatDock } from "@/components/ChatDock";
import {
  conversationTitle,
} from "@/app/beskeder/participants";
import { LastMessagePreview } from "@/app/beskeder/LastMessagePreview";
import { ConversationRowMenu } from "@/app/beskeder/ConversationRowMenu";
import { MutedMark } from "@/app/beskeder/MutedMark";
import { isMuted } from "@/lib/conversationMute";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { ConversationMark, DmBadge } from "@/components/DmSignal";
import { UNREAD_ROW_BG, UnreadSlot } from "@/components/UnreadMarker";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cMessages";
import dms from "@/lib/i18n/messages/dms";

/**
 * The mail-icon popup, a sibling of the notifications dropdown it deliberately
 * mirrors: same width, same rows, same "Se alle" footer.
 *
 * Picking a conversation opens it in a corner window rather than navigating,
 * so reading a message never costs you the page you were on.
 */
export function MessagesDropdown({ unreadMessages, label }: { unreadMessages: number; label: string }) {
  const t = useT(m);
  const [open, setOpen] = useState(false);
  /**
   * A row's ⋯ is asking "Forlad samtalen?" (OSO-1640): the dialog is drawn
   * outside this panel, so a press in it would count as outside and its
   * Escape would be this panel's. The panel stays as it is until it is answered.
   */
  const [held, setHeld] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setHeld(false);
  };
  const ref = useDismissable<HTMLDivElement>(open, close, { returnFocus: triggerRef, paused: held });

  return (
    <div className="hidden lg:block native:hidden relative" ref={ref}>
      <button
        ref={triggerRef}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className={`${HEADER_ICON_BUTTON} ${headerIconClass(open)}`}
        title={t.messages}
        aria-label={label}
      >
        <MessagesIcon />
        <DmBadge count={unreadMessages} className="absolute -top-0.5 -right-0.5 ring-2 ring-surface" />
      </button>

      {open && <MessagesPanel close={close} held={held} onHold={setHeld} />}
    </div>
  );
}

const HEADER_ICON_CLASS =
  "p-1.5 text-subtle-foreground hover:text-primary hover:bg-muted rounded-lg transition-colors";

/**
 * THE OPEN PANEL, mounted only while open: the list is asked for the first
 * time it is opened (the header is on every page, and the badge comes from
 * `/me`), and a search started here ends when the panel closes.
 *
 * The list pages as it is scrolled (OSO-1448), where it used to stop at ten.
 * The search icon (OSO-1448) swaps the title row for the inbox's own name
 * search (`?q=`, OSO-1280): participants and a group chat's name, never
 * message text. Escape or the × gives the list back; the next Escape closes
 * the panel.
 */
function MessagesPanel({
  close,
  held,
  onHold,
}: {
  close: () => void;
  held: boolean;
  onHold: (held: boolean) => void;
}) {
  const t = useT(m);
  const router = useRouter();
  const td = useT(dms);
  const locale = useLocale();
  const { openChat } = useChatDock();
  const [searching, setSearching] = useState(false);
  const [searchText, setSearchText] = useState("");
  const debounced = useDebounced(searchText.trim(), 300);
  // An ended search asks for the whole list at once, not 300ms later.
  const search = searching ? debounced : "";
  const { data, isLoading, isPlaceholderData, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useConversations({ search });
  const conversations = data?.pages.flatMap((p) => p.items) ?? [];
  const sentinelRef = useInfiniteScrollRef(hasNextPage, isFetchingNextPage, fetchNextPage);
  // Mounted only while open: unmounting gives /beskeder its polling back.
  useTrimPagesOnClose(true, conversationsKey);

  // Back on the search icon when the search ends, as Escape puts a closed
  // panel's focus back on its trigger. The icon is not drawn while searching,
  // so it takes the focus as it mounts again.
  const refocusSearchIcon = useRef(false);
  const endSearch = () => {
    refocusSearchIcon.current = true;
    setSearching(false);
    setSearchText("");
  };
  // Registered after the panel's own, so this one answers Escape first; not
  // while a row's "Forlad samtalen?" is open, whose Escape it is.
  useDismissable(searching, endSearch, { outside: false, paused: held });

  // What a search found, read out. From the first page, so a further page does not say it again.
  const first = data?.pages[0];
  const found =
    search && first && !isPlaceholderData
      ? first.items.length === 0
        ? td.noMatches
        : td.conversationCount(first.items.length, first.hasMore)
      : "";

  return (
    /* Same size rules as the bell's panel in SiteHeader: `w-96` wide, so
       the two dropdowns side by side in the header match, and as tall as
       the window allows, ending 24px above "Giv feedback". Only the list
       scrolls, under the same overlay handle. */
    <div className="absolute right-0 top-full mt-1 w-96 max-h-[calc(100dvh-146px)] flex flex-col bg-surface rounded-xl border border-border shadow-lg z-50 overflow-hidden">
      {searching ? (
        <div className="h-13 px-3 shrink-0 flex items-center gap-2 border-b border-border">
          <Input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={td.searchNamesLabel}
            aria-label={td.searchNamesLabel}
            maxLength={100}
            autoFocus
            // The × beside it ends the search; the browser's own would only empty it.
            className="flex-1 [&::-webkit-search-cancel-button]:hidden"
          />
          <button
            type="button"
            onClick={endSearch}
            aria-label={t.closeSearch}
            title={t.closeSearch}
            className={`shrink-0 ${HEADER_ICON_CLASS}`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ) : (
        <DropdownHeader title={t.messages}>
          <div className="flex items-center gap-1 -mr-1.5">
            <button
              type="button"
              ref={(el) => {
                if (el && refocusSearchIcon.current) {
                  refocusSearchIcon.current = false;
                  el.focus();
                }
              }}
              onClick={() => setSearching(true)}
              aria-label={t.searchMessages}
              title={t.searchMessages}
              className={HEADER_ICON_CLASS}
            >
              <SearchIcon size={16} />
            </button>
            <Link
              href="/beskeder/ny"
              onClick={close}
              aria-label={t.newMessage}
              title={t.newMessage}
              className={HEADER_ICON_CLASS}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </Link>
          </div>
        </DropdownHeader>
      )}
      <p role="status" className="sr-only">
        {found}
      </p>

      <OverlayScrollArea className="min-h-0 flex-1">
        {isLoading && (
          <p className="px-4 py-6 text-sm text-muted-foreground text-center">
            {t.fetching}
          </p>
        )}

        {!isLoading && !isPlaceholderData && conversations.length === 0 && (
          <p className="px-4 py-6 text-sm text-muted-foreground text-center">
            {search ? td.noMatches : t.noMessagesYet}
          </p>
        )}

        {/* Where focus goes after the last row's "Forlad chatten" (`ConversationRowMenu`). */}
        <div data-conversation-list tabIndex={-1} className="outline-none">
        {conversations.map((c) => {
          const unread = c.unreadCount > 0 || c.hasUnseenActivity;
          // Never the message text before it has been accepted.
          const preview = c.isRequest
            ? t.requestPreview
            : c.lastMessage
              ? <LastMessagePreview last={c.lastMessage} isGroup={c.isGroup} reaction={c.lastReaction} />
              : t.noMessages;

          return (
            /* The ⋯ (OSO-1640) acts in place and the panel stays open; only
               "Åbn i fuld visning", its first row, leaves it. */
            <div
              key={c.id}
              className={`flex items-center gap-1 pr-2 hover:bg-muted transition-colors ${
                unread ? UNREAD_ROW_BG : ""
              }`}
            >
            <button
              type="button"
              onClick={() => {
                close();
                openChat(c.id);
              }}
              className="flex-1 min-w-0 text-left flex items-center gap-3 pl-4 py-3"
            >
              <ConversationAvatar conversation={c} name={conversationTitle(c, { locale })} />
              <div className="flex-1 min-w-0">
                {/* Muted: the inbox row's crossed-out bell (OSO-1640). */}
                <div className="flex items-center gap-1.5">
                  <p
                    className={`text-sm truncate text-foreground ${
                      unread ? "font-semibold" : ""
                    }`}
                  >
                    {conversationTitle(c, { locale })}
                  </p>
                  {isMuted(c) && <MutedMark />}
                </div>
                <p
                  className={`text-xs truncate mt-0.5 ${
                    c.isRequest
                      ? "text-primary"
                      : "text-subtle-foreground"
                  } ${unread ? "font-semibold" : ""}`}
                >
                  {preview}
                </p>
                <TimeAgo date={c.lastMessageAt} />
              </div>
              <UnreadSlot>
                <ConversationMark unread={unread} />
              </UnreadSlot>
            </button>

            <ConversationRowMenu
              conversation={c}
              title={conversationTitle(c, { locale })}
              onOpenFull={() => {
                close();
                router.push(`/beskeder/${c.id}`);
              }}
              onHold={onHold}
              inDropdown
            />
            </div>
          );
        })}
        </div>

        <div ref={sentinelRef} className="h-px" />
        {isFetchingNextPage && (
          <p className="px-4 py-3 text-sm text-muted-foreground text-center">{t.fetching}</p>
        )}
      </OverlayScrollArea>

      <div className="border-t border-border shrink-0">
        <Link
          href="/beskeder"
          onClick={close}
          className="block px-4 py-2.5 text-sm text-center text-primary hover:bg-muted transition-colors"
        >
          {t.seeAll}
        </Link>
      </div>
    </div>
  );
}
