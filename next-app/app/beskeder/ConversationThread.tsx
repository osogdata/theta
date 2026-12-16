"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import {
  conversationKey,
  useConversation,
  useConversationThread,
  useMarkConversationRead,
  useSendMessage,
} from "@/lib/hooks/useConversation";
import type { Attachment, Conversation, Message } from "@/lib/api/messages";
import { mediaAttachments, readyAttachments, type Ready } from "@/lib/attachments";
import { ImageLightbox } from "@/components/ImageLightbox";
import { MessageBubble, MessageLightboxSidebar } from "./MessageBubble";
import { MessageComposer, type ComposedMessage } from "./MessageComposer";
import { groupDmBots } from "@/lib/botAddress";
import { ReplyComposerBar } from "./MessageQuote";
import { RequestBanner } from "./RequestBanner";
import { JoinGroupChatBar } from "./JoinGroupChatBar";
import { NewArrivalsAnnouncer } from "@/components/NewArrivalsAnnouncer";
import { useLiveAnnouncer } from "@/lib/hooks/useLiveAnnouncer";
import { ConversationThreadLoading } from "@/components/PageLoading";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { useLocale, useT } from "@/lib/i18n/client";
import verificationGate from "@/lib/i18n/messages/verificationGate";
import { useUserMessaging } from "@/lib/hooks/useUserMessaging";
import { firstName, personName } from "./participants";
import { useIsDesktop } from "@/lib/hooks/useIsDesktop";
import m from "@/lib/i18n/messages/dms";
import { markGroupChatSeen } from "@/lib/groupChatSeen";

const TIMESTAMP_STALE_MS = 5 * 60 * 1000;

/**
 * Which messages should render a timestamp, by index.
 *
 * A stamp appears at the start of every run, and again once the one on screen
 * has gone stale. Staleness is measured against the last stamp actually SHOWN,
 * not against the previous message: comparing neighbours lets a steady trickle
 * of sub-threshold gaps drift arbitrarily far from the visible time — four
 * messages four minutes apart span twelve minutes under one 10:00 stamp, and
 * the newest one carries no time at all.
 */
function timestampFlags(messages: Message[]): boolean[] {
  let lastShown = 0;
  return messages.map((message, i) => {
    const at = new Date(message.createdAt).getTime();
    if (startsRun(messages[i - 1], message) || at - lastShown > TIMESTAMP_STALE_MS) {
      lastShown = at;
      return true;
    }
    return false;
  });
}

/** First message of a run: a new author, or anything after a system line. */
function startsRun(prev: Message | undefined, message: Message): boolean {
  return (
    !prev ||
    prev.author?.id !== message.author?.id ||
    // Two people not on Theta are both authorless: their Messenger names tell them apart (OSO-1016).
    prev.importedAuthorName !== message.importedAuthorName ||
    prev.kind === "system"
  );
}

/**
 * What is announced as new: other people's messages. A post's card has no
 * `isMine` (it is the post's, not a message), so the reader's own post's card
 * is told by the post's author (OSO-1612).
 */
export function isNewsFor(message: Pick<Message, "kind" | "isMine" | "post">, selfId: number | undefined): boolean {
  if (message.isMine || message.kind === "system") return false;
  return !(message.post && selfId !== undefined && message.post.author?.id === selfId);
}

/**
 * Whether the thread is scrolled close enough to the bottom to keep following
 * new content. Deliberately loose (100px) so a reader who is only a line or
 * two off the bottom still gets the next message pulled into view — but at
 * most a quarter of what shows: a phone on its side shows ~100px of thread,
 * and a reaction a screen up pulled the reader to the bottom (WCAG 1.3.4).
 *
 * Note it is trivially true of a thread that barely scrolls — including at the
 * very TOP of one, where the bottom is less than 100px away — so it answers
 * "may we pull the view down", never "is the reader done with what's above".
 */
function isAtBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < Math.max(1, Math.min(100, el.clientHeight / 4));
}

/**
 * One conversation's messages, gate and composer — everything between the
 * header and the bottom edge.
 *
 * Deliberately shell-less: it renders no outer box and no header of its own, so
 * the same carefully-tuned thread logic (scroll anchoring, the bottom pin,
 * mark-read-on-visible) serves all three hosts — the full page, the middle
 * pane of /beskeder, and a docked chat window — instead of being reimplemented
 * per host. The host supplies the frame and, via `renderHeader`, whatever
 * chrome belongs to it.
 */
export function ConversationThread({
  conversationId,
  renderHeader,
  compact = false,
  row = false,
  autoFocus = true,
  find,
}: {
  /** A search result (OSO-815): go to this message once it is loaded, its words marked. */
  find?: { messageId: number; words: string };
  conversationId: number;
  /** Rendered above the message list once the conversation has loaded. */
  renderHeader?: (conversation: Conversation) => React.ReactNode;
  /** Tighter padding for the dock. */
  compact?: boolean;
  /** Channel mode (OSO-871): messages as Slack rows, like a group channel's. */
  row?: boolean;
  /**
   * False where the caret belongs to something else: Ny besked's "Til:" field,
   * over a conversation shown in place (OSO-1563) — the next name typed there
   * must not land in the message.
   */
  autoFocus?: boolean;
}) {
  const isDesktop = useIsDesktop();
  /**
   * Whether the composer opens with the caret, decided ONCE, when it first
   * appears. Read live, a window resized or zoomed across the desktop width
   * and back would flip it to true again and pull the caret out of whatever
   * the reader was typing in.
   */
  const [focusOnOpen, setFocusOnOpen] = useState<boolean | null>(null);
  // TWO documents, and only one of them is polled (§2.14): the conversation
  // carries the roster, the shared groups and `can`; the messages carry the
  // conditional read. `/details` is folded into the first, so the details
  // pane beside this costs no request of its own.
  //
  // The thread hook owns the message store — the anchored tiling, its
  // `?ifChanged=` tokens and the "Hent ældre beskeder" fetch — so what is left
  // in this component is presentation and the scroll bookkeeping that can only
  // be done where the DOM node is.
  const conversationQuery = useConversation(conversationId);
  // A search result's message (OSO-815): the thread is read around it.
  const thread = useConversationThread(conversationId, 50, find?.messageId ?? null);
  const conversation = conversationQuery.data;

  /**
   * A GROUP CHAT JOINED OR LEFT WHERE IT STANDS (group chat opt-in): the
   * button pressed goes with the change — "Deltag i chatten" for the
   * composer, "Forlad chatten" (beside the ⋯ or in it) for the join —
   * so focus goes to what took its place: the message field, or the join.
   * Derived during render, as `focusOnOpen` is, from the seat last seen.
   */
  const canJoin = conversation?.can.join;
  const [seatSeen, setSeatSeen] = useState<{ id: number; canJoin: boolean } | null>(null);
  const [seatMoved, setSeatMoved] = useState<"joined" | "left" | null>(null);
  if (canJoin !== undefined && (seatSeen?.id !== conversationId || seatSeen.canJoin !== canJoin)) {
    setSeatMoved(seatSeen?.id === conversationId ? (canJoin ? "left" : "joined") : null);
    setSeatSeen({ id: conversationId, canJoin });
  }

  const queryClient = useQueryClient();
  const send = useSendMessage(conversationId);
  const markRead = useMarkConversationRead(conversationId);
  const markReadMutate = markRead.mutate;

  const [loadingOlder, setLoadingOlder] = useState(false);
  const t = useT(m);
  // A seat that moved (above) is said, too: the focus lands on a field or a button, which tells nobody that
  // the seat moved (WCAG 4.1.3).
  const { ref: seatRegion, announce: announceSeat } = useLiveAnnouncer(0);
  useEffect(() => {
    if (seatMoved) announceSeat(seatMoved === "joined" ? t.joinedGroupChat : t.leftGroupChat);
  }, [seatMoved, announceSeat, t]);
  const tv = useT(verificationGate);
  const locale = useLocale();
  const [olderError, setOlderError] = useState<string | null>(null);
  // Bumped only when an older page is prepended, to drive the scroll anchor.
  const [prependTick, setPrependTick] = useState(0);
  // Reactive, so a mark-read skipped while the tab was hidden is retried on
  // focus. Starts true and is corrected on mount to avoid an SSR mismatch.
  const [isVisible, setIsVisible] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentResizeObserverRef = useRef<ResizeObserver | null>(null);
  const atBottomRef = useRef(true);
  /**
   * A message the view is held on, as the thread's content grows above and
   * around it, until the reader scrolls, taps or types: a found one in the
   * middle (OSO-815), or the one the reader was at when older messages came in
   * above it, where it was (Thea, 2026-12-03: the page must not jump).
   */
  const anchorRef = useRef<{ id: number; at: "middle" | number } | null>(null);
  const holdAnchor = useCallback(() => {
    const sc = scrollRef.current;
    const anchor = anchorRef.current;
    const el = anchor == null ? null : sc?.querySelector<HTMLElement>(`[data-message-id="${anchor.id}"]`);
    if (!sc || !el || !anchor) return;
    const a = el.getBoundingClientRect();
    const b = sc.getBoundingClientRect();
    const at = anchor.at === "middle" ? Math.max(0, (sc.clientHeight - a.height) / 2) : anchor.at;
    // Its own scroller only: scrollIntoView would move the page as well.
    sc.scrollTop += a.top - b.top - at;
  }, []);
  const releaseAnchor = useCallback(() => {
    anchorRef.current = null;
  }, []);
  // The reader takes over the scroll by any hand on it: wheel, touch, pointer, key.
  const setScroller = useCallback(
    (el: HTMLDivElement | null) => {
      scrollRef.current = el;
      if (!el) return;
      const takes = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
      for (const type of takes) el.addEventListener(type, releaseAnchor, { passive: true });
      return () => {
        for (const type of takes) el.removeEventListener(type, releaseAnchor);
      };
    },
    [releaseAnchor]
  );
  const didInitialScrollRef = useRef(false);
  const prevNewestRef = useRef(0);
  const lastMarkedRef = useRef(0);
  // Reactions on my own messages, as of the last mark-read. See below.
  const lastReactionTotalRef = useRef(0);
  const holdNextRef = useRef<{ id: number; at: number } | null>(null);
  const pendingScrollRef = useRef<{ prevHeight: number; prevTop: number } | null>(
    null
  );
  // The newest system line seen, so a NEW one re-reads the roster (below).
  const seenSystemRef = useRef<number | null>(null);

  // The message the composer is currently quoting a reply to, if any. Lives
  // here (not in MessageComposer) because it is set from a MessageBubble
  // click and cleared on send or on route change — both outside the
  // composer's own tree.
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);

  /**
   * A picture or video opens the lightbox over EVERY ready picture and video
   * in the loaded conversation, oldest first, at the one pressed (OSO-1447,
   * as the app's OSO-1445). Frozen at the press, with the message each came
   * from for the sidebar: a poll that re-signs a URL or brings a new message
   * must not move the index.
   */
  const [gallery, setGallery] = useState<{
    items: Ready<Attachment>[];
    from: Message[];
    index: number;
  } | null>(null);

  // Reset the per-conversation state when the route changes — during render,
  // React's pattern for state that follows a prop, so the new thread never
  // paints with the old one's error or quoted reply.
  const [stateFor, setStateFor] = useState(conversationId);
  if (stateFor !== conversationId) {
    setStateFor(conversationId);
    setOlderError(null);
    setReplyingTo(null);
  }

  // Reset the imperative scroll/read bookkeeping when the route changes.
  // (The message store resets itself inside `useConversationThread`.)
  useEffect(() => {
    atBottomRef.current = true;
    didInitialScrollRef.current = false;
    prevNewestRef.current = 0;
    lastMarkedRef.current = 0;
    lastReactionTotalRef.current = 0;
    pendingScrollRef.current = null;
    anchorRef.current = null;
    seenSystemRef.current = null;
  }, [conversationId]);

  const { messages, frontCursor, patchReactions, hasNewer } = thread;
  // Away from the newest, the bottom of what is held is not "the bottom": it is never pinned to.
  const hasNewerRef = useRef(hasNewer);
  useEffect(() => {
    hasNewerRef.current = hasNewer;
  });

  const openMedia = (a: Ready<Attachment>) => {
    const all = messages.flatMap((msg) => mediaAttachments(readyAttachments(msg.attachments)).map((x) => ({ x, msg })));
    const items = all.map((p) => p.x);
    const from = all.map((p) => p.msg);
    const index = items.findIndex((x) => x.id === a.id);
    if (index >= 0) setGallery({ items, from, index });
  };
  const newestId =
    messages.length > 0 ? messages[messages.length - 1].id : null;

  /**
   * A SYSTEM LINE IS THE ROSTER CHANGING.
   *
   * "… forlod samtalen" arrives on the message poll, but the roster, the
   * participant count and `can` live on the conversation document, which is
   * deliberately NOT pollable (§2.14). Re-reading it when — and only when — a
   * system line lands keeps the header honest for the price of one request per
   * event, instead of the 1 Hz poll of the whole document this replaced.
   */
  const newestSystemId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].kind === "system") return messages[i].id;
    }
    return null;
  }, [messages]);
  useEffect(() => {
    if (newestSystemId == null) return;
    const previous = seenSystemRef.current;
    seenSystemRef.current = newestSystemId;
    // The first window a thread loads is history, not an event.
    if (previous !== null && newestSystemId > previous) {
      queryClient.invalidateQueries({ queryKey: conversationKey(conversationId) });
    }
  }, [newestSystemId, conversationId, queryClient]);

  const fetchOlder = thread.loadOlder;
  const loadOlder = useCallback(async () => {
    if (!frontCursor || loadingOlder) return;
    const el = scrollRef.current;
    if (el) {
      pendingScrollRef.current = {
        prevHeight: el.scrollHeight,
        prevTop: el.scrollTop,
      };
      // The message at the top, where the reader is: held where it is once the
      // older page is in, and as that page's pictures load in above it.
      const first = messages[0];
      const node = first ? el.querySelector<HTMLElement>(`[data-message-id="${first.id}"]`) : null;
      holdNextRef.current = node && first ? { id: first.id, at: node.getBoundingClientRect().top - el.getBoundingClientRect().top } : null;
    }
    // Reading history is an explicit move away from the live tail, so stop
    // following it until the reader scrolls back down (onScroll re-arms this
    // the moment they do). Without it the bottom-pinning observer below fights
    // the anchor: `atBottomRef` is set from a 100px-of-the-bottom test, which
    // is ALSO true at the top of a thread that barely scrolls — the docked
    // view, or a thread showing little history — so a stale `true` survives
    // the click, and every resize the prepended page causes (this commit, and
    // each image inside it that finishes loading later) would drag the view
    // back down off the message the anchor just restored.
    atBottomRef.current = false;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      await fetchOlder();
      setPrependTick((n) => n + 1);
    } catch {
      pendingScrollRef.current = null;
      setOlderError(t.olderFailed);
    } finally {
      setLoadingOlder(false);
    }
  }, [fetchOlder, frontCursor, loadingOlder, t.olderFailed, messages]);

  /**
   * SCROLLING TO THE TOP LOADS THE NEXT PAGE, as the app's inverted list does
   * (`onEndReached`) — an imported Messenger chat is thousands of messages, a
   * click per fifty of them (OSO-1016). The anchor above keeps the reader's
   * place. Only a reader who has scrolled AWAY from the bottom: the thread is
   * at its top for a moment before it is pinned down. A thread too short to
   * scroll loads on by itself.
   */
  const loadOlderRef = useRef(loadOlder);
  useEffect(() => {
    loadOlderRef.current = loadOlder;
  });
  const [olderSentinel, setOlderSentinel] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = scrollRef.current;
    if (!olderSentinel || !root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // A reader scrolled up to it; or a thread too short to scroll, which
        // fills on by itself (its button is out of sight now).
        if (entry?.isIntersecting && (root.scrollHeight <= root.clientHeight || !atBottomRef.current)) {
          void loadOlderRef.current();
        }
      },
      // At the very top, not before it (Thea, 2026-12-03): the reader's
      // scroll has stopped there, at the circle, and the page comes in above
      // the message they were at instead of under a scroll still moving.
      { root },
    );
    observer.observe(olderSentinel);
    return () => observer.disconnect();
  }, [olderSentinel, messages.length]);

  /** Away from the newest (a found message): scrolling to the bottom loads the next page down. */
  const [loadingNewer, setLoadingNewer] = useState(false);
  const fetchNewer = thread.loadNewer;
  const loadNewer = useCallback(async () => {
    setLoadingNewer(true);
    try {
      await fetchNewer();
    } finally {
      setLoadingNewer(false);
    }
  }, [fetchNewer]);
  const loadNewerRef = useRef(loadNewer);
  useEffect(() => {
    loadNewerRef.current = loadNewer;
  });
  const [newerSentinel, setNewerSentinel] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = scrollRef.current;
    if (!newerSentinel || !root || typeof IntersectionObserver === "undefined") return;
    // Observed afresh for each page, so one still in sight asks for the next.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void loadNewerRef.current();
      },
      { root, rootMargin: "0px 0px 400px 0px" },
    );
    observer.observe(newerSentinel);
    return () => observer.disconnect();
  }, [newerSentinel, messages.length]);

  /**
   * OPENED FROM A SEARCH RESULT (OSO-815): the thread is read around the
   * message (`useConversationThread`'s `around`) — however old, only a page
   * from just before it — then it is scrolled to the middle and its words stay
   * marked; newer messages load as the reader scrolls down. A message deleted since the search is said instead. Keyed on the
   * id, so the next result in the same conversation goes there too.
   */
  const findId = find?.messageId ?? null;
  const [sought, setSought] = useState<number | null>(null);
  const [findGone, setFindGone] = useState(false);
  const seeking = findId != null && sought !== findId;

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = isAtBottom(el) && !hasNewerRef.current;
  }, []);

  // Jump to the bottom on open, and follow new messages only when the reader is
  // already at the bottom — never yank the view during the poll.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || messages.length === 0) return;
    if (!didInitialScrollRef.current) {
      // A found message holds the view (OSO-815): not the bottom then.
      if (anchorRef.current == null) el.scrollTop = el.scrollHeight;
      didInitialScrollRef.current = true;
      prevNewestRef.current = newestId ?? 0;
      return;
    }
    if (newestId != null && newestId > prevNewestRef.current) {
      prevNewestRef.current = newestId;
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    }
  }, [newestId, messages.length]);

  // Keep the view pinned to the bottom as the thread's own content grows —
  // images, link-preview cards, YouTube embeds and audio players all finish
  // loading/measuring AFTER the initial paint, and every one of them changes
  // scrollHeight once it does. The effect that jumps to the bottom above only
  // reacts to a NEW MESSAGE arriving; without this, a message that lands with
  // an image is left at the wrong scroll position once the image grows the
  // thread out from under an already-fired scrollTop = scrollHeight (OSO-384).
  //
  // A callback ref rather than a plain useRef + useEffect([]): the loading
  // skeleton renders in place of this content on the very first commit (see
  // the `isLoading` branch below), so a mount-once effect would see a null
  // node and never attach anything — this instead observes exactly when the
  // real content's DOM node appears, whichever render that happens to be.
  // atBottomRef and scrollRef are read fresh inside the callback, so one
  // observer serves every conversation the component is reused for.
  const setContentRef = useCallback((node: HTMLDivElement | null) => {
    contentResizeObserverRef.current?.disconnect();
    contentResizeObserverRef.current = null;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      const el = scrollRef.current;
      // A pending `pendingScrollRef` means the anchor below owns the scroll
      // position (an older page is on its way), so leave it alone. Belt and
      // braces next to the `atBottomRef` reset in loadOlder: observer
      // callbacks land after the layout effects of the same commit, which is
      // precisely when the anchor has just written a scrollTop, and nothing
      // here should depend on that ordering holding.
      if (!el || pendingScrollRef.current) return;
      if (anchorRef.current != null) holdAnchor();
      else if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(node);
    // The scroller itself, too: it shrinks when the composer under it grows
    // (a reply quoted, a picture added, the composer taking the join bar's
    // place), and the newest message must not end up behind it.
    if (node.parentElement) observer.observe(node.parentElement);
    contentResizeObserverRef.current = observer;
  }, [holdAnchor]);

  // Keep the reading position stable when an older page is prepended.
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending) return;
    pendingScrollRef.current = null;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight - pending.prevHeight + pending.prevTop;
    const hold = holdNextRef.current;
    holdNextRef.current = null;
    if (hold) {
      anchorRef.current = hold;
      holdAnchor();
    }
  }, [prependTick, holdAnchor]);

  // Track visibility reactively. A conversation opened in a background tab
  // (cmd-click from the inbox) resolves its first fetch while hidden; without
  // this the skipped mark-read was never retried, because the newest id does
  // not change on focus — the thread stayed unread and the delayed email was
  // never cancelled.
  useEffect(() => {
    const sync = () => setIsVisible(document.visibilityState !== "hidden");
    sync(); // catches a tab that was already hidden at mount
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  /**
   * A REACTION ON A MESSAGE OF MINE, counted — OSO-550.
   *
   * The 1 Hz `/messages` poll brings somebody else's reaction in and the pill
   * renders; nothing else about the thread moves. This total is what the
   * mark-read effect below watches, because the signal that reaction raised is
   * on the seat and only a read can lower it. Reactions on OTHER people's
   * messages are excluded: they raise no signal for this viewer, so counting
   * them would be a `POST /read` per pill anybody in the room stands.
   */
  const myReactionTotal = useMemo(
    () =>
      messages.reduce(
        (total, m) =>
          m.isMine
            ? total + m.reactions.reduce((n, r) => n + r.count, 0)
            : total,
        0,
      ),
    [messages],
  );

  /**
   * Mark read on open, whenever a newer message arrives while visible — and
   * whenever somebody reacts to one of my messages in the thread I am looking
   * at.
   *
   * The last clause is not a nicety. A reaction writes no message, so
   * `newestId` does not move and the guard returns on exactly the read that is
   * meant to clear the signal: with the thread open, the pill appeared while
   * the inbox ring and the header's "Nyt i dine beskeder" stayed lit until a
   * new message arrived or the reader navigated away and back. "Prikken
   * forsvinder, når du har åbnet samtalen" failed for the one case the feature
   * exists for. (A RENAME needs nothing here — it writes a system line, so
   * `newestId` moves on its own.)
   *
   * `POST /read` lowers the flag above its own marker-did-not-move return, so
   * one call still clears everything. Only an INCREASE counts: a withdrawn
   * reaction raises no signal, and re-reading on the way down would be a
   * request for nothing. Prepending an older page also increases it and sends
   * one extra read — the write is guarded on the flag actually being up, so it
   * costs a round trip and touches no row.
   */
  // A group chat's preview may not mark read (every write refuses one): `can.markRead` says so.
  const canMarkRead = conversation?.can.markRead === true;
  useEffect(() => {
    // Opened at a found message, with newer ones not yet read: what is held is
    // not the newest, and a read mark tells the server it was all seen (and
    // stops its e-mail about it). It is marked once the newest is reached.
    if (!canMarkRead || !newestId || !isVisible || hasNewer) return;
    const reacted = myReactionTotal > lastReactionTotalRef.current;
    if (newestId <= lastMarkedRef.current && !reacted) {
      lastReactionTotalRef.current = myReactionTotal;
      return;
    }
    lastMarkedRef.current = newestId;
    lastReactionTotalRef.current = myReactionTotal;
    markReadMutate(newestId);
  }, [canMarkRead, newestId, isVisible, hasNewer, myReactionTotal, markReadMutate]);

  /**
   * A PREVIEW IS SEEN WHERE A SEAT IS READ: a member reading a group's chat
   * along has no read marker, so the newest message they had in view goes to
   * this browser's mark (`groupChatSeen`), which takes the Chat tab's dot
   * away until somebody writes again. On the same terms as the read above:
   * in view, and the newest held is the newest there is.
   */
  const preview = conversation?.preview === true;
  const newestAt = messages.length > 0 ? messages[messages.length - 1].createdAt : null;
  useEffect(() => {
    if (preview && newestAt && isVisible && !hasNewer) markGroupChatSeen(conversationId, newestAt);
  }, [preview, newestAt, isVisible, hasNewer, conversationId]);

  /** Bots that only answer when greeted by name (lib/botAddress.ts). */
  const participants = conversation?.participants;
  const bots = useMemo(() => groupDmBots(participants), [participants]);
  /**
   * OSO-1577: the other half of a 1:1 is read-only until verified. Said above
   * the field, so a message that gets no answer is not a mystery. Not in a
   * group chat (somebody else may answer), and not about a bot.
   */
  const others = participants?.filter((p) => !p.isSelf) ?? [];
  const other = conversation && !conversation.isGroup && others.length === 1 && !others[0].user.isBot ? others[0].user : null;
  const { data: otherMessaging } = useUserMessaging(other?.id ?? null);
  // The messages are what the reader waits for: the conversation itself is
  // often there at once, from the inbox (`useConversation`).
  const gate = useLoadGate(!!conversation && (messages.length > 0 || !thread.isLoading));

  // OSO-815: the search result's seek (see `find` above).
  useEffect(() => {
    // The thread is drawn only once the load gate opens: `gate.show` is a
    // dependency so the seek runs again when the messages reach the page.
    if (!seeking || findId == null || messages.length === 0 || !gate.show) return;
    if (messages.some((msg) => msg.id === findId)) {
      if (!scrollRef.current?.querySelector(`[data-message-id="${findId}"]`)) return;
      setSought(findId);
      setFindGone(false);
      // Off the live tail: the bottom-pinning must not pull the view away
      // again, and the message is held in the middle while pictures and cards
      // above it finish loading, until the reader scrolls themselves.
      atBottomRef.current = false;
      anchorRef.current = { id: findId, at: "middle" };
      holdAnchor();
      return;
    }
    // Read around it and not there: deleted since the search. Only once the
    // read around it has landed: what was held before is no answer.
    if (thread.readAround === findId && !thread.isLoading) {
      // The read around it is an outside answer: the seek settles on it once.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSought(findId);
      setFindGone(true);
    }
  }, [seeking, findId, messages, thread.readAround, thread.isLoading, gate.show, holdAnchor]);

  const handleSend = useCallback(
    async (composed: ComposedMessage) => {
      // Sending goes to the newest message, off any found one.
      anchorRef.current = null;
      atBottomRef.current = true;
      thread.toNewest();
      await send.mutateAsync({
        bodyMarkdown: composed.text,
        ...(replyingTo ? { replyToMessageId: replyingTo.id } : {}),
        ...(composed.attachments.length > 0
          ? { attachments: composed.attachments }
          : {}),
      });
      setReplyingTo(null);
    },
    [send, replyingTo, thread]
  );

  const error = conversationQuery.error ?? thread.error;
  // A tick that failed is not a thread gone: what is on screen stays, and the
  // next tick tries again. Swapped for the failure line, the thread went
  // blank and took the focus with it (the join button, just after leaving a
  // group chat). A 404 is an answer, and is said, below.
  const held = !!conversation && messages.length > 0 && gate.show;
  if (error && (isThetaError(error, "notFound") || !held)) {
    // A 404 IS THE ANSWER, not a failure: a non-participant, a left seat and a
    // conversation that never existed are told the same thing on purpose (D7).
    const isNotFound = isThetaError(error, "notFound");
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-center">
        <p className={`text-sm ${isNotFound ? "text-subtle-foreground" : "text-destructive"}`}>
          {isNotFound ? t.notFound : t.threadFailed}
        </p>
      </div>
    );
  }

  // The thread's own frame while the conversation loads: the header bar
  // (where this view has one — the real one when the conversation is known),
  // the loader where the messages will be, and the message field at the
  // bottom — so the conversation fills the frame it is already sitting in.
  if (conversation && focusOnOpen === null) setFocusOnOpen(autoFocus && isDesktop && !compact);
  if (!conversation || !gate.show) {
    return (
      <ConversationThreadLoading
        header={renderHeader ? (conversation ? renderHeader(conversation) : true) : false}
        compact={compact}
      />
    );
  }

  // Not yet accepted: the server still sends the messages — withholding them
  // is a presentation rule in this view, not an access rule — so the gate
  // stands in front of them until the viewer decides.
  if (conversation.isRequest) {
    return (
      <>
        {renderHeader?.(conversation)}
        {/* `flex items-center` centres the gate vertically in the empty
            thread. It also makes the banner a flex item on the HORIZONTAL
            axis, where `min-width: auto` floors it at min-content — hence the
            `min-w-0` the banner carries. See the comment on its root. */}
        <div className="flex-1 min-h-0 overflow-y-auto flex items-center">
          <RequestBanner conversation={conversation} messages={messages} />
        </div>
      </>
    );
  }

  const isGroup = conversation.isGroup;
  const selfId = conversation.participants.find((p) => p.isSelf)?.user.id;
  const timestampShown = timestampFlags(messages);

  return (
    <>
      {renderHeader?.(conversation)}
      {/* Keyed: another conversation is a first look again, not news. */}
      <NewArrivalsAnnouncer
        key={conversationId}
        // No first look before this opening's own read: an empty list while it
        // loads, or a cached one from the last visit, would make what came in
        // meanwhile news.
        items={thread.isFetchedAfterMount && !thread.error ? messages : undefined}
        counts={(m) => isNewsFor(m, selfId)}
        at={(m) => m.createdAt}
        say={t.newMessagesArrived}
      />
      <div ref={seatRegion} role="status" aria-live="polite" className="sr-only" />

      <div
        ref={setScroller}
        onScroll={handleScroll}
        /* This scroller clips whatever a message bubble opens — the reaction
           picker's popover most visibly, and in the chat dock it is a great
           deal shorter than the window (OSO-560). */
        data-popover-bounds=""
        className={`flex-1 overflow-y-auto no-scrollbar ${compact ? "px-3 py-2" : "px-4 py-3"}${gate.fade ? " animate-arrive" : ""}`}
      >
        <div ref={setContentRef} className="space-y-2">
          {/* Where the thread goes on (Thea, 2026-12-03): the circle while the
              next page loads, at the top, where the reader's scroll stopped.
              The button stays for the keyboard, seen when it has focus. */}
          {frontCursor && (
            <div ref={setOlderSentinel} className="flex min-h-14 items-center justify-center">
              {loadingOlder ? (
                <Loader late fill={false} label={t.fetching} className="py-2" />
              ) : (
                <button
                  type="button"
                  onClick={loadOlder}
                  className="sr-only focus:not-sr-only px-4 py-2 text-sm font-medium text-foreground bg-muted rounded-xl"
                >
                  {t.loadOlder}
                </button>
              )}
            </div>
          )}

          {findGone && (
            <p role="status" className="text-center text-xs text-subtle-foreground">
              {t.messageGone}
            </p>
          )}

          {olderError && (
            <p className="text-center text-xs text-destructive">
              {olderError}
            </p>
          )}

          {messages.length === 0 && (
            <p className="text-center text-subtle-foreground text-sm py-12">
              {conversation.preview ? t.previewEmpty : t.noMessagesYet}
            </p>
          )}

          {messages.map((message, i) => (
            <MessageBubble
              key={message.id}
              message={message}
              showAuthor={isGroup ? true : startsRun(messages[i - 1], message)}
              showTimestamp={timestampShown[i]}
              conversationId={conversationId}
              canReport={conversation.can.report}
              onReply={setReplyingTo}
              onReacted={patchReactions}
              onOpenMedia={openMedia}
              row={row}
              marked={message.id === findId ? find?.words : undefined}
              selfId={selfId}
              preview={conversation.preview}
            />
          ))}

          {hasNewer && (
            <div ref={setNewerSentinel} className="flex min-h-14 items-center justify-center">
              {loadingNewer ? (
                <Loader late fill={false} label={t.fetching} className="py-2" />
              ) : (
                <button
                  type="button"
                  onClick={() => void loadNewer()}
                  className="sr-only focus:not-sr-only px-4 py-2 text-sm font-medium text-foreground bg-muted rounded-xl"
                >
                  {t.loadNewer}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* A group chat's preview (group chat opt-in): "Deltag i chatten"
          where the composer would be. */}
      {conversation.can.join && (
        <JoinGroupChatBar conversation={conversation} compact={compact} autoFocus={seatMoved === "left"} />
      )}

      {/* `can.reply` decides whether there is a composer at all — never
          "does the conversation exist". A seat that has been declined, or a
          conversation somebody left, reads fine and cannot be written to. */}
      {!conversation.can.join && conversation.can.reply && (
        // A phone on its side has ~300px: with pictures or a video added, the
        // field and its tray scroll in at most 60% of it, so "Beskriv" and ✕
        // under them are never off the screen, and the thread keeps a strip.
        <div className={`border-t border-border bg-surface short:max-h-[60dvh] short:overflow-y-auto short:overscroll-contain ${compact ? "px-2 pt-2 pb-4" : "px-4 py-3"}`}>
          {other && otherMessaging?.recipientReadOnly && (
            <p role="note" className="mb-2 text-xs text-muted-foreground">
              {tv.recipientReadOnly(firstName(personName(other, locale)))}
            </p>
          )}
          {replyingTo && (
            <ReplyComposerBar
              message={replyingTo}
              onCancel={() => setReplyingTo(null)}
            />
          )}
          <MessageComposer
            draftScope={`message:${conversationId}`}
            uploadScope={{ type: "conversation", id: conversationId }}
            onSend={handleSend}
            bots={bots}
            // Opened from the list on a computer: ready to type in. Not on a
            // phone, where focus throws the keyboard over the conversation,
            // and not in the chat dock, whose windows reopen on every page.
            autoFocus={focusOnOpen === true || seatMoved === "joined"}
          />
        </div>
      )}

      {gallery && (
        <ImageLightbox
          items={gallery.items}
          initialIndex={gallery.index}
          counter={false}
          onClose={() => setGallery(null)}
          sidebar={(i) => <MessageLightboxSidebar message={gallery.from[i]} />}
        />
      )}
    </>
  );
}
