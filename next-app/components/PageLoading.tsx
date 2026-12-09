"use client";

import { MessagesIcon } from "@/components/HeaderIcons";
import { Input } from "./ui/Input";
import { Loader } from "./ui/Loading";
import { PageHeader, PAGE_HEADER_ACTION_CLASS } from "./ui/PageHeader";
import { NOT_READY_CLASS } from "./ui/notReady";
import { useT } from "@/lib/i18n/client";
import dmsInbox from "@/lib/i18n/messages/dms";
import { Segmented } from "./ui/Segmented";
import { BackLink } from "./BackLink";
import { UnreadSwitch } from "./UnreadSwitch";
import search from "@/lib/i18n/messages/search";

/**
 * A PAGE ON ITS WAY, DRAWN FROM ONE PLACE (2026-10-23): its frame — the
 * title, the fixed controls drawn not ready — at once, and the loader
 * (`ui/Loading`) where its content will be. Each page draws the same while
 * its data loads, and a tapped link to it (`NavigationPending`) draws it the
 * moment it is taken, so the page looks the same whether it is reloaded or
 * reached by a tap.
 */

/**
 * Beskeder's frame, shared with `MessengerLayout`: as wide as every other
 * page's content (the header's 1400px less its 16px sides, so on a screen of
 * 1400px or more its edges line up with the logo and the feed; below that it
 * fills the screen, as it always has), on a `bg-ground` wrapper — the grey page beyond
 * that (OSO-984). The frame is white itself, so wherever it fills the width — a
 * phone, beside channel mode's sidebar — nothing changes; the grey only shows
 * where the cap leaves room. Edged left and right from `lg`, where the panes
 * sit side by side. `relative`: the details open over the thread. Its height
 * is the screen under the header: 56px and the header's 1px edge line, or the
 * page is a pixel too tall and shows a scrollbar while it loads.
 */
export const MESSENGER_FRAME_CLASS = "relative flex overflow-hidden h-[calc(100dvh-3.5rem-1px)] max-w-[1368px] mx-auto bg-background lg:border-x border-border";

/**
 * The open conversation's details on a wide screen (`MessengerLayout`'s
 * `DetailsPane`): a slim rail of faces, which "«" opens into the full details
 * over the thread. Part of the frame: its edge is there while the
 * conversation loads, and its content comes with it.
 */
export const DETAILS_PANE_CLASS = "hidden xl:flex w-16 shrink-0 flex-col border-l border-border bg-surface overflow-y-auto";

/**
 * Beskeder as `MessengerLayout` draws it: the list beside "pick a
 * conversation" — or, with `open`, beside the conversation loading (on a
 * phone the conversation alone, as the page shows it).
 */
export function MessengerPageLoading({ open = false }: { open?: boolean }) {
  const t = useT(dmsInbox);
  return (
    <div className="bg-ground">
      <div className={MESSENGER_FRAME_CLASS}>
        <aside className={`${open ? "hidden lg:flex" : "flex"} w-full lg:w-96 xl:w-[26rem] shrink-0 flex-col lg:border-r border-border lg:bg-surface`}>
          <div className="px-4 pt-4 shrink-0">
            <PageHeader title={t.heading}>
              <span aria-hidden className={PAGE_HEADER_ACTION_CLASS}>{t.newMessage}</span>
            </PageHeader>
            <MessengerInboxControls />
          </div>
          {/* Beside an open conversation, that one's loader is the page's. */}
          {!open && <Loader />}
        </aside>
        <div className={`${open ? "flex" : "hidden lg:flex"} flex-1 min-w-0 flex-col bg-surface`}>
          {open ? (
            <div className="flex-1 min-h-0 flex flex-col">
              <ConversationThreadLoading />
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
              <MessagesIcon size={40} strokeWidth={1.5} className="text-subtle-foreground" />
              <p className="mt-3 text-sm text-subtle-foreground">{t.pickConversation}</p>
            </div>
          )}
        </div>
        {open && <aside aria-hidden className={DETAILS_PANE_CLASS} />}
      </div>
    </div>
  );
}

/**
 * Beskeder's name search and Alle / Ulæste (OSO-1280), shared by the page and
 * its loading views so they cannot drift. The field has the whole width and
 * the switch its own line under it (OSO-1339: the placeholder stays whole,
 * also with your own text spacing); side by side only where the list is a
 * whole tablet's width (md), never in the 384px sidebar. Always there, so the
 * list never moves down when something turns unread. Without `onSearch` it is
 * drawn not ready (`NOT_READY_CLASS`): empty, "Alle" chosen, not pressable.
 */
export function MessengerInboxControls({
  search = "",
  onSearch,
  unreadOnly = false,
  onUnreadOnly,
}: {
  search?: string;
  onSearch?: (text: string) => void;
  unreadOnly?: boolean;
  onUnreadOnly?: (unreadOnly: boolean) => void;
}) {
  const t = useT(dmsInbox);
  const ready = onSearch != null;
  return (
    <div
      inert={!ready || undefined}
      aria-hidden={!ready || undefined}
      className={`flex flex-col gap-2 pb-3 md:flex-row md:items-center lg:flex-col lg:items-stretch${ready ? "" : ` ${NOT_READY_CLASS}`}`}
    >
      <Input
        type="search"
        value={search}
        onChange={(e) => onSearch?.(e.target.value)}
        readOnly={!ready}
        tabIndex={ready ? undefined : -1}
        placeholder={t.searchLabel}
        aria-label={t.searchLabel}
        maxLength={100}
        className="md:flex-1 lg:flex-none"
      />
      <UnreadSwitch
        label={t.showLabel}
        unreadOnly={unreadOnly}
        onUnreadOnly={onUnreadOnly}
        className="md:self-auto lg:self-start"
      />
    </div>
  );
}

/** The search field as Mine grupper draws it, with its magnifier. */
export function MyGroupsSearchField({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle-foreground" aria-hidden="true">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
      {children}
    </div>
  );
}

/**
 * Søg as it opens: the field, empty, at the top of the screen under the
 * header, and the filters under it with "Alle" chosen — the page's own frame,
 * so nothing appears or moves when it takes over.
 */
export function SearchPageLoading() {
  const t = useT(search);
  return (
    <div className="h-below-header flex flex-col overflow-hidden bg-ground">
      <div className="w-full max-w-2xl mx-auto px-4 py-4 flex-1 min-h-0 flex flex-col gap-4">
        <PageHeader title={t.title} className="mb-0 shrink-0" />
        <div className="shrink-0 flex items-center gap-3">
          <Input
            readOnly
            tabIndex={-1}
            aria-hidden
            placeholder={t.fieldLabel}
            className="flex-1 pl-4 pr-3 py-2.5 text-sm bg-surface rounded-full border border-border"
          />
        </div>
        <div inert aria-hidden className="shrink-0 self-start">
          <Segmented
            label={t.filterLabel}
            options={[
              { value: "all", label: t.filterAll },
              { value: "groups", label: t.filterGroups },
              { value: "posts", label: t.filterPosts },
              { value: "events", label: t.filterEvents },
            ]}
            value="all"
            onChange={() => {}}
            wrap
          />
        </div>
      </div>
    </div>
  );
}

/**
 * AN OPEN CONVERSATION BEFORE IT ARRIVES — the thread's own loading view
 * (`ConversationThread`) and what a tap on a conversation draws at once: the
 * header bar (where the view has one), the loader where the messages will
 * be, and the message field at the bottom, not ready — so the conversation
 * fills the frame it is already sitting in.
 */
export function ConversationThreadLoading({
  header = true,
  compact = false,
}: {
  /** The bar's frame (`true`), none, or the conversation's own bar when it is known. */
  header?: boolean | React.ReactNode;
  compact?: boolean;
}) {
  const t = useT(dmsInbox);
  return (
    <>
      {header === true ? <ConversationHeaderLoading /> : header}
      {/* In the middle of the messages' room, between the bar and the
          composer already there — not of the window below the bar. */}
      <div className={`flex-1 flex flex-col overflow-hidden ${compact ? "px-3 py-2" : "px-4 py-3"}`}>
        <Loader label={t.loadingConversation} fill={false} className="flex-1" />
      </div>
      <div aria-hidden className={`border-t border-border bg-surface ${compact ? "px-2 pt-2 pb-4" : "px-4 py-3"}`}>
        <div className={`h-[38px] rounded-[18px] bg-muted ${NOT_READY_CLASS}`} />
      </div>
    </>
  );
}

/**
 * THE BAR BEFORE ITS CONVERSATION ARRIVES — `ConversationHeader`'s own frame:
 * on a phone the "<" (a real link, it goes to the inbox either way), and the
 * room of the face and name and the two action buttons, left empty until
 * they come. The same heights, so the thread below does not move when the
 * real bar replaces it.
 */
function ConversationHeaderLoading() {
  const t = useT(dmsInbox);
  return (
    <div className="shrink-0 bg-surface border-b border-border">
      <div className="flex items-center gap-3 px-4 py-3 max-lg:min-h-16">
        <div className="lg:hidden shrink-0">
          <BackLink href="/beskeder" iconOnly>
            <span className="sr-only">{t.backToInbox}</span>
          </BackLink>
        </div>
        <div aria-hidden className="flex-1 h-8" />
        <div aria-hidden className="flex items-center shrink-0">
          <div className="xl:hidden w-[34px] h-[34px]" />
          <div className="w-[34px] h-[34px]" />
        </div>
      </div>
    </div>
  );
}
