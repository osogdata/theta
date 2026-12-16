import * as Clipboard from "expo-clipboard";
import verificationMessages from "../i18n/messages/verification";
import { gateBlocks } from "../verification/gate";
import { ReadOnlyReplyBar } from "../verification/GatedField";
import { JoinGroupChatBar } from "./JoinGroupChatBar";
import { LeaveGroupChatButton, showsLeaveGroupChat } from "./LeaveGroupChatButton";
import { useVerificationGate } from "../verification/useVerificationGate";
import * as Haptics from "../ui/haptics";
import { useAnnounceArrivals } from "../ui/LiveText";
import { useIsFocused, useNavigation, useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NativeStackNavigationOptions } from "expo-router/native-stack";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { FlatList, Platform, Pressable, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import Animated, { FadeIn, FadeOut, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ConversationAvatar } from "../ui/Avatar";
import { Composer, type ComposerHandle } from "./Composer";
import { EmojiPickerSheet } from "./EmojiPickerSheet";
import { authorLabel, buildRows, conversationTitle, firstName, isOwn, messageText, separatorLabel, systemLine, titleUsers, type ClusterPos, type Row } from "./format";
import { useApi, useConversation, useOnScreen, usePatchConversation, useThread, type PendingMessage } from "./hooks";
import { ChatScroll, StickyComposer, useKeyboardLift, useRideKeyboard } from "./keyboard";
import { MORE_BUTTON, MORE_SLOT, MessageBubble, bubbleCorners, type BubbleRect } from "./MessageBubble";
import { MessageMenu, type MenuAction, type MessageMenuProps } from "./MessageMenu";
import { useShell } from "../shell/Shell";
import { dismissConversationNotifications } from "../push";
import type { BarFrame, Pill } from "../post/Reactions";
import { useReaction } from "../post/hooks";
import { postShareUrl } from "../post/PostCard";
import type { CardPost } from "../post/types";
import { postPath } from "../screens/useCardActions";
import { THETA_URL } from "../config";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { scrollToIndexIfThere } from "../ui/scrollToIndex";
import { ReactionSheet } from "./ReactionSheet";
import { useOpenReport } from "../report/openReport";
import { QUICK_REACTIONS, useTheme, type Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import type { AttachmentInput, Draft } from "./attachments";
import type { Attachment, Conversation, Message } from "./types";
import { Lightbox } from "../post/Lightbox";
import { MediaStack, sentFromHere } from "./MediaStack";
import { splitMedia } from "../post/Media";
import { canSaveMedia, mediaKind, saveMedia, type SaveItem } from "./saveMedia";
import { useAuthMaybe, useOffline } from "../auth/AuthProvider";
import { OfflineState } from "../ui/OfflineState";
import { Text } from "../ui/Text";
import { Arrive, Loader, useLoadGate, ListLoader } from "../ui/Loading";
import { holdUntil } from "../loadClock";
import { useConfirm } from "../ui/confirm";
import { groupDmBots } from "../../../next-app/lib/botAddress";
import { normalizeAltText } from "../../../next-app/lib/altText";
import { isOwnAnonymousPost } from "../../../next-app/lib/ownAnonymousPost";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import strangerMessages from "../../../next-app/lib/i18n/messages/strangerDms";
import dmsWeb from "../../../next-app/lib/i18n/messages/dms";
import profileCardMessages from "../../../next-app/lib/i18n/messages/cProfile";
import { formatMonthYear } from "../../../next-app/lib/dates";
import common from "../i18n/messages/common";
import postMessages from "../i18n/messages/post";
import { Ionicons } from "../ui/icons";
import { callsAvailable, callsOn } from "../experiments/calls/available";
import { CallItem } from "../experiments/calls/CallItem";
import { HeaderCallButtons } from "../experiments/calls/HeaderCallButtons";
import { HEADER_END_ICON, HeaderEnd } from "../ui/HeaderButtons";
import { MoreButton } from "../ui/MoreButton";
import { useActionSheet } from "../ui/ActionSheet";
import { usePageColor } from "../shell/sides";
import { markChatSeen } from "../group/chatSeen";

type ListItem = Row | { kind: "pending"; key: string; pending: PendingMessage };

/**
 * One conversation. `embedded`: drawn inside another screen — Ny besked under
 * the "Til:" field (OSO-1113), or a group page's Chat tab (group chat opt-in)
 * — so the header stays that screen's. `inGroupTab`: the group's Chat tab,
 * which stays put when the conversation goes away (declined, reported); Ny
 * besked is closed then, as the thread's own screen is.
 * `bottomInset`: what is under the composer while the keyboard is down — the
 * safe area, or the dock on a page that keeps it (the group's Chat tab).
 */
export function ThreadScreen({
  id,
  focusComposer = false,
  embedded = false,
  find,
  inGroupTab = false,
  bottomInset,
}: {
  id: number;
  focusComposer?: boolean;
  embedded?: boolean;
  /** A search result (OSO-815): open at this message, its words marked. */
  find?: { messageId: number; words: string };
  inGroupTab?: boolean;
  bottomInset?: number;
}) {
  const router = useRouter();
  const navigation = useNavigation<{ setOptions: (o: Partial<NativeStackNavigationOptions>) => void }>();
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const { confirm, sayFailed } = useConfirm();
  const openReport = useOpenReport();
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  const toast = useToast();
  const tpost = useT(postMessages);
  // The web's words for what is said aloud, one wording on both.
  const tdm = useT(dmsWeb);
  const insets = useSafeAreaInsets();
  const bottom = bottomInset ?? insets.bottom;
  const focused = useIsFocused();
  // Mark-read only when the reader can actually see the thread.
  const onScreen = useOnScreen(focused);
  const api = useApi();
  const queryClient = useQueryClient();
  const { openPath, me } = useShell();
  // Calls (OSO-1657): call rows with the experiment on; their buttons and the header's only with the native module too.
  const callRows = callsOn(me);
  const callButtons = callsAvailable(me);
  const { readOnly } = useVerificationGate();
  const tv = useT(verificationMessages);
  const patchConversation = usePatchConversation();
  const { data: conversation } = useConversation(id);
  const thread = useThread(id, focused, find?.messageId);
  const offline = useOffline();
  const list = useRef<FlatList<ListItem>>(null);
  const composer = useRef<ComposerHandle>(null);

  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [menu, setMenu] = useState<MessageMenuProps["target"]>(null);
  const [emojiFor, setEmojiFor] = useState<Message | null>(null);
  /** Who reacted to a message, open on a tapped pill's emoji. */
  const [reactionsFor, setReactionsFor] = useState<{ message: Message; emoji: string } | null>(null);
  /**
   * Reported and blocked, or a request declined: the conversation is gone for
   * the reader — left once the Anmeld page over it has gone too, as going back
   * any sooner would close that page instead.
   */
  const [reportedAway, setReportedAway] = useState(false);
  const report = (userId?: number) =>
    openReport({ kind: "user", conversationId: id, userId }, (outcome) => {
      if (outcome?.blocked || outcome?.declined) setReportedAway(true);
    });
  useEffect(() => {
    if (!reportedAway || !focused) return;
    patchConversation(id, null);
    // The group's Chat tab is the group's page, not this conversation's: it stays.
    if (!inGroupTab) router.back();
  }, [reportedAway, focused, patchConversation, id, router, inGroupTab]);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [newBelow, setNewBelow] = useState(0);

  const selfId = conversation?.participants.find((p) => p.isSelf)?.user.id ?? null;
  // A GROUP DM's bots answer only "Kære <navn>" — the composer lights it up.
  const participants = conversation?.participants;
  const bots = useMemo(() => groupDmBots(participants), [participants]);
  // OSO-1577: the other half of a 1:1 is read-only until verified; said above the field (as on the web).
  const others = participants?.filter((p) => !p.isSelf) ?? [];
  const other = conversation && !conversation.isGroup && others.length === 1 && !others[0].user.isBot ? others[0].user : null;
  const otherId = other?.id;
  const { data: otherMessaging } = useQuery({
    queryKey: ["dm", "messaging", otherId],
    queryFn: async () => (await api.messaging(otherId!)).data,
    enabled: otherId != null,
    staleTime: 60_000,
  });

  // The divider stays where the reader's marker was when they opened the thread.
  const frozenLastRead = useRef<number | null | undefined>(undefined);
  if (frozenLastRead.current === undefined && conversation) frozenLastRead.current = conversation.lastReadMessageId;

  useLayoutEffect(() => {
    if (embedded) return;
    // Before the conversation: no title yet, and the "…"'s room kept —
    // nothing moves when they come (as the web's bar).
    if (!conversation) {
      navigation.setOptions({
        headerTitle: () => null,
        headerRight: () => (
          <HeaderEnd>
            <View style={styles.menuRoom} />
          </HeaderEnd>
        ),
      });
      return;
    }
    navigation.setOptions({
      headerTitle: () => (
        // Its label starts with the name it shows, so "Hans Jørgen" is what a voice user can say (WCAG 2.5.3).
        <Pressable onPress={() => router.push(`/beskeder/om/${id}`)} accessibilityRole="button" accessibilityLabel={`${conversationTitle(conversation, locale)}, ${tm.aboutConversation}`}>
          <HeaderTitle c={conversation} t={t} />
        </Pressable>
      ),
      headerRight: () => {
        const about = (
          <Pressable onPress={() => router.push(`/beskeder/om/${id}`)} hitSlop={10} accessibilityRole="button" accessibilityLabel={tm.aboutConversation} style={HEADER_END_ICON}>
            <Ionicons name="ellipsis-horizontal-circle" size={26} color={t.primary} />
          </Pressable>
        );
        // Without calls or "Forlad chatten", exactly the header there was before them.
        return (
          <HeaderEnd>
            {callButtons || showsLeaveGroupChat(conversation) ? (
              <View style={styles.headerButtons}>
                {callButtons && <HeaderCallButtons conversation={conversation} />}
                {/* A group's own chat, once joined: leaving in view, not only in Om samtalen. */}
                <LeaveGroupChatButton conversation={conversation} iconOnly />
                {about}
              </View>
            ) : (
              about
            )}
          </HeaderEnd>
        );
      },
    });
  }, [navigation, conversation, t, tm, locale, embedded, callButtons]);

  // Mark read as messages arrive while the thread is open and in front — once
  // the server has answered: kept messages (OSO-1068) may be behind its marker.
  const newest = thread.loaded && !thread.error ? thread.messages[thread.messages.length - 1] : undefined;
  // "1 ny besked" for a screen reader, when somebody else writes (WCAG 4.1.3).
  useAnnounceArrivals(thread.loaded && !thread.error ? thread.messages : undefined, (x) => !isOwn(x, selfId) && (x.kind === "regular" || x.kind === "post_card"), tdm.newMessagesArrived, (x) => x.createdAt);
  // Set by "Markér som ulæst herfra": a thread on its way out must not read itself again.
  const leaving = useRef(false);
  const refreshMe = useAuthMaybe()?.refreshMe;
  useEffect(() => {
    // Opened at a found message, with newer ones not yet read: what is held is not the
    // newest, and a read mark tells the server it was all seen (and stops its e-mail).
    if (leaving.current || !onScreen || !newest || thread.hasNewer || !conversation?.can.markRead) return;
    if (conversation.lastReadMessageId !== null && conversation.lastReadMessageId >= newest.id && conversation.unreadCount === 0 && !conversation.hasUnseenActivity) return;
    patchConversation(id, { unreadCount: 0, hasUnseenActivity: false, lastReadMessageId: newest.id });
    // The dock's badge is /me's: read it once the server has the mark (OSO-1441).
    api.markRead(id, newest.id).then(() => refreshMe?.(), () => {});
  }, [onScreen, newest?.id, thread.hasNewer, conversation?.lastReadMessageId, conversation?.unreadCount, conversation?.hasUnseenActivity, conversation?.can.markRead, id, api, patchConversation, refreshMe]);

  // A preview is seen where a seat is read: a member reading a group's chat
  // along has no read marker, so the newest message they had in front goes to
  // the phone's mark (group/chatSeen.ts), which takes the Chat tab's dot away
  // until somebody writes again.
  const preview = conversation?.preview === true;
  useEffect(() => {
    if (preview && onScreen && newest && !thread.hasNewer) markChatSeen(id, newest.createdAt);
  }, [preview, onScreen, newest?.createdAt, thread.hasNewer, id]);

  // In front, the thread is read: its notifications leave the shade and
  // Notification Center (OSO-951) — on opening it, and on coming back to it.
  useEffect(() => {
    if (onScreen) dismissConversationNotifications(id);
  }, [onScreen, id]);

  // New messages from others while scrolled up count toward the ↓ button.
  // Not the newer messages loaded on the way down from a found message: they were always there.
  const lastSeenNewest = useRef<number | null>(null);
  const wasAway = useRef(false);
  useEffect(() => {
    if (!newest) return;
    const away = wasAway.current || thread.hasNewer;
    wasAway.current = thread.hasNewer;
    if (!away && lastSeenNewest.current !== null && newest.id > lastSeenNewest.current && scrolledUp && !isOwn(newest, selfId)) setNewBelow((n) => n + 1);
    lastSeenNewest.current = newest.id;
  }, [newest?.id, scrolledUp, thread.hasNewer]);

  const items: ListItem[] = useMemo(() => {
    const rows = buildRows(thread.messages, { isGroup: !!conversation?.isGroup, lastReadId: frozenLastRead.current ?? null, locale, selfId, calls: callRows });
    const pending: ListItem[] = thread.pending.map((p) => ({ kind: "pending", key: p.tempId, pending: p }));
    return [...pending.reverse(), ...rows.reverse()];
  }, [thread.messages, thread.pending, conversation?.isGroup, locale, selfId, callRows]);

  // iOS: while the keyboard is open the list carries it as contentInset.top
  // (keyboard minus ChatScroll's offset), and the newest message sits at offset
  // -inset (an index is no help: FlatList clamps it to 0, a keyboard short).
  // Scrolling there reads the keyboard live: a throttled scroll event may be
  // stale. Android lifts the list otherwise, so 0 there, as before.
  const lift = useKeyboardLift();
  // The arrow to the newest stands above the composer, so it goes up with it.
  const rideKeyboard = useRideKeyboard(bottom);
  const keyboardInset = () => (Platform.OS === "ios" ? Math.max(0, -lift.value - bottom) : 0);
  const scrollToBottom = () => {
    setNewBelow(0);
    // Opened at a found message: the newest are read first, in place of these.
    thread.toNewest();
    list.current?.scrollToOffset({ offset: -keyboardInset(), animated: true });
  };

  const itemsRef = useRef(items);
  itemsRef.current = items;
  // A quoted message outside the rows drawn (three screens either side) fails
  // the first jump: it goes near by an estimate, then again, a few times at most.
  const jumpTries = useRef(0);
  const jumpTo = useCallback((messageId: number) => {
    const index = itemsRef.current.findIndex((it) => it.kind === "message" && it.message.id === messageId);
    if (index < 0) return;
    jumpTries.current = 0;
    scrollToIndexIfThere(list.current, { index, animated: true, viewPosition: 0.5 });
    setHighlight(messageId);
    setTimeout(() => setHighlight(null), 900);
  }, []);

  /**
   * OPENED FROM A SEARCH RESULT (OSO-815): the thread is read around the
   * message (`useThread`'s `around`) — however old it is, only the messages
   * either side of it — the list goes to it, and its words stay marked while
   * the thread is open. A message deleted since the search is said, once.
   */
  // Nothing for a second, then the loader; the messages fade in (`ui/Loading`).
  const gate = useLoadGate(thread.loaded || thread.messages.length > 0);
  const [sought, setSought] = useState(!find);
  // Until the list stands at the found message it is covered by the loading
  // view, so it opens there instead of jumping from the newest messages.
  const [placed, setPlaced] = useState(!find);
  const indexFailed = useRef(false);
  const { loaded, error: threadError } = thread;
  useEffect(() => {
    if (placed) return;
    // Never covered for long, whatever happens on the way.
    const giveUp = setTimeout(() => setPlaced(true), 8000);
    return () => clearTimeout(giveUp);
  }, [placed]);
  // The cover goes once the list stands there, but a circle that came up keeps
  // its half second first, as every loader does (`holdUntil`): gone sooner, it
  // only flashes, a blink.
  const [covered, setCovered] = useState(!placed);
  useEffect(() => {
    if (!placed || !covered) return;
    const timer = setTimeout(() => setCovered(false), Math.max(0, holdUntil(true) - Date.now()));
    return () => clearTimeout(timer);
  }, [placed, covered]);
  // While it is covered, the list is not built until the found message is
  // loaded; then it is built with every row down to that message drawn and
  // measured at once, so the scroll to it is exact on the first try (an
  // unmeasured row only lands near it, or not at all).
  const findIndex = find && !placed ? items.findIndex((it) => it.kind === "message" && it.message.id === find.messageId) : -1;
  const buildList = placed || !find || findIndex >= 0 || sought;
  useEffect(() => {
    // The list is drawn only once the load gate opens: before, a jump goes nowhere.
    if (sought || !find || !loaded || !gate.show) return;
    const at = (id: number) => itemsRef.current.findIndex((it) => it.kind === "message" && it.message.id === id);
    if (at(find.messageId) >= 0) {
      setSought(true);
      let tries = 0;
      // The index is looked up at each try: a message arriving meanwhile moves
      // every row of the inverted list by one. A row not yet measured fails
      // (`onScrollToIndexFailed` goes near it); the next try is exact. And a
      // jump made before the list has measured its rows aims by an average row
      // and lands short: it is made again, under the loading view, as the rows
      // are measured, a few times over.
      const go = () => {
        const index = at(find.messageId);
        if (index < 0) return setPlaced(true);
        indexFailed.current = false;
        scrollToIndexIfThere(list.current, { index, animated: false, viewPosition: 0.5 });
        setTimeout(() => {
          const settled = tries >= 3;
          if ((indexFailed.current || !settled) && ++tries < 10) go();
          else requestAnimationFrame(() => setPlaced(true));
        }, 80);
      };
      requestAnimationFrame(go);
      return;
    }
    // The read failed: it says so itself (the thread's own error view), and
    // the read is tried again; the jump waits for it, uncovered.
    if (threadError) return setPlaced(true);
    // Read around it and not there: deleted since the search.
    setSought(true);
    setPlaced(true);
    toast(tm.messageGone);
  }, [sought, find, loaded, gate.show, threadError, toast, tm.messageGone]);

  /**
   * A picture or video opens Theta's lightbox over EVERY picture and video in
   * the loaded conversation, oldest first, at the one tapped (OSO-1445): a
   * video plays at once, full screen, with sound, and a swipe goes on to the
   * next. Frozen at the tap, as a post's: a poll that re-signs a URL must not
   * restart the video or move the index.
   */
  const [gallery, setGallery] = useState<{ items: Attachment[]; index: number; from: Message[] } | null>(null);
  const messagesRef = useRef(thread.messages);
  messagesRef.current = thread.messages;
  const openMedia = useCallback((a: Attachment) => {
    // Each picture's message beside it: the lightbox says who sent it, and when.
    const pairs = messagesRef.current.flatMap((m) => {
      const { grid, videos } = splitMedia(m.attachments);
      return [...grid, ...videos.filter((v) => v.status === "ready" && !!(v.hlsUrl ?? v.url))].map((x) => [x, m] as const);
    });
    const items = pairs.map(([x]) => x);
    const index = items.findIndex((x) => x.id === a.id);
    if (index >= 0) setGallery({ items, index, from: pairs.map(([, m]) => m) });
  }, []);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    // Android: a sliding keyboard's scroll steps never reach here (`ChatScroll`
    // holds them), so the arrow stays as it was.
    // The event's own inset, not the live keyboard: the library moves the inset
    // and the offset in one step as the keyboard starts to move, so only the
    // pair from the same event agrees.
    const inset = Platform.OS === "ios" ? (e.nativeEvent.contentInset?.top ?? 0) : 0;
    const up = e.nativeEvent.contentOffset.y + inset > 240;
    if (up !== scrolledUp) {
      setScrolledUp(up);
      if (!up) setNewBelow(0);
    }
  };

  // Stable callbacks, so the memoised bubbles skip re-rendering.
  const { toggleReaction: toggleMessageReaction } = thread;
  /**
   * A POST'S CARD (OSO-1610) HAS NO REACTIONS OF ITS OWN: a face picked from
   * its bar or the picker goes on the POST, through the write its row holds
   * (`CardRow`, which leaves it here by the post's id).
   */
  const postToggles = useRef(new Map<number, (emoji: string, url?: string | null) => void>());
  const toggleReaction = useCallback(
    (m: Message, emoji: string, url: string | null = null) => (m.post ? postToggles.current.get(m.post.id)?.(emoji, url) : toggleMessageReaction(m, emoji, url)),
    [toggleMessageReaction],
  );
  const react = useCallback((m: Message, emoji: string) => toggleReaction(m, emoji), [toggleReaction]);
  // The picker's marks, kept the same between renders (its list's `extraData`) until the reactions change.
  const emojiForNow = emojiFor ? (thread.messages.find((m) => m.id === emojiFor.id) ?? emojiFor) : null;
  const emojiForReactions: Pill[] | null = emojiForNow ? (emojiForNow.post?.reactions.counts ?? emojiForNow.reactions) : null;
  const emojiForMine = useMemo(() => emojiForReactions?.filter((r) => r.mine).map((r) => r.emoji), [emojiForReactions]);
  /** A card's post, opened over the thread: back returns here. */
  const openPost = useCallback((post: CardPost, focusComposer = false) => openPath(postPath(post, { focusComposer })), [openPath]);
  const toggleMine = useCallback((m: Message, emoji: string, url: string | null) => toggleReaction(m, emoji, url), [toggleReaction]);
  const showReactions = useCallback((message: Message, emoji: string) => setReactionsFor({ message, emoji }), []);
  const startReply = useCallback((m: Message) => {
    // A reply to a card is a comment on its post (OSO-1610): the post, with the comment field up.
    if (m.post) return openPost(m.post, true);
    if (gateBlocks()) return;
    setEditing(null);
    setReplyTo(m);
  }, [openPost]);
  /**
   * iOS puts the keyboard away before a held message's menu opens
   * (MessageBubble): the list under the bubble needs the room. It stays away
   * when the menu closes (Niels, 2026-11-25: it came back by itself, a second
   * jump after the menu's own). Svar and Redigér bring it, as they do anywhere.
   */
  const openMenu = useCallback((message: Message, rect: BubbleRect, pos: ClusterPos, noBar: boolean) => {
    setBarHover(null);
    setMenu({ message, rect, pos, noBar });
  }, []);
  const closeMenu = () => setMenu(null);

  /**
   * "MARKÉR SOM ULÆST HERFRA" (OSO-1135; iOS's menu only since OSO-1180,
   * Android's row has no room): this message and everything after it are
   * unread again, and the reader is back in the inbox, where the row now says
   * so. LEAVING IS THE POINT: an open thread marks read whatever it shows (the
   * effect above), so staying would take the marker straight back. `leaving`
   * holds that effect off for the frames the screen is still mounted.
   */
  const markUnreadFrom = (message: Message) => {
    const before = conversation?.unreadCount ?? 0;
    // The server's count (`unreadRows`), worked out here so the inbox row is
    // unread before it answers: someone else's message, or a leave/rejoin line
    // (backend NEWS_SYSTEM_CODES, OSO-1124).
    // A card too (OSO-1610), unless it is of the reader's own post; the server's answer below is the final word.
    const counts = (x: Message) => !isOwn(x, selfId) && (x.kind === "regular" || x.kind === "post_card" || x.actionCode === "user_left" || x.actionCode === "user_rejoined");
    const unreadCount = thread.messages.slice(thread.messages.findIndex((x) => x.id === message.id)).filter(counts).length;
    leaving.current = true;
    patchConversation(id, { unreadCount });
    if (router.canGoBack()) router.back();
    else router.replace("/beskeder");
    api.markUnread(id, message.id).then(
      ({ data }) => {
        patchConversation(id, { unreadCount: data.unreadCount });
        // The dock's badge is /me's, as on a read (OSO-1441).
        refreshMe?.();
        // The marker is the server's to say (the divider on reopening is drawn from it).
        queryClient.invalidateQueries({ queryKey: ["dm", "conversation", id], refetchType: "all" });
      },
      () => {
        patchConversation(id, { unreadCount: before });
        sayFailed(tm.markUnreadFailed);
      },
    );
  };
  // A held message's bar: where MessageMenu placed it, and the face the
  // finger still on the message is on — drag and let go, as on a post.
  const barFrame = useSharedValue<BarFrame | null>(null);
  const [barHover, setBarHover] = useState<number | null>(null);
  const pickFromBar = (i: number) => {
    const target = menu?.message;
    const face = i < QUICK_REACTIONS.length;
    closeMenu();
    if (!target) return;
    if (face) react(target, QUICK_REACTIONS[i]);
    else if (!gateBlocks()) setEmojiFor(target);
  };
  const pickNow = useRef(pickFromBar);
  pickNow.current = pickFromBar;
  const releaseHold = useCallback((i: number | null) => {
    setBarHover(null);
    if (i !== null) pickNow.current(i);
  }, []);

  const onSend = (text: string, attachments: AttachmentInput[], drafts: Draft[]) => {
    if (editing) {
      if (text && text !== messageText(editing)) thread.edit(editing, text);
      setEditing(null);
      return;
    }
    const pictures = drafts.filter((d) => d.isImage && d.uploadId !== null);
    pictures.forEach((d) => sentFromHere.set(d.uploadId!, d.uri));
    thread.send(text, replyTo, { attachments, previews: pictures.map(localPicture) });
    setReplyTo(null);
    // An inverted list already stays pinned at the newest message; only a
    // reader who had scrolled up needs bringing back down.
    if (scrolledUp) scrollToBottom();
  };

  // The held message's pictures and videos, for "Gem billede", "Gem video" or "Gem" (both).
  const menuMedia: SaveItem[] = menu
    ? (() => {
        const { grid, videos } = splitMedia(menu.message.attachments);
        return [...grid, ...videos]
          .filter((a) => (a.kind === "image" || a.kind === "video") && a.status === "ready" && a.url)
          .map((a) => ({ url: a.url!, kind: a.kind as SaveItem["kind"] }));
      })()
    : [];
  const menuMediaKind = mediaKind(menuMedia);
  // A card's menu (OSO-1610): react, Kommenter, copy link. Deleting, reporting and quoting act on the post, from the post.
  const menuPost = menu?.message.post;
  const menuActions: MenuAction[] = menu && menuPost
    ? [
        ...(menu.noBar && menuPost.can.react ? [{ key: "react", label: tpost.react, icon: "happy-outline" as const, onPress: () => setMenu({ ...menu, noBar: false }) }] : []),
        ...(menuPost.can.comment ? [{ key: "comment", label: tpost.comment, icon: "chatbubble-outline" as const, onPress: () => { closeMenu(); openPost(menuPost, true); } }] : []),
        {
          key: "copy",
          label: tpost.copyLink,
          icon: "link-outline" as const,
          onPress: () => {
            Clipboard.setStringAsync(menuPost.event ? `${THETA_URL}/begivenheder/${menuPost.event.id}` : postShareUrl(menuPost)).catch(() => {});
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            if (!SYSTEM_SAYS_COPIED) toast(tpost.copied);
            closeMenu();
          },
        },
      ]
    : menu
    ? [
        // From the ⋮ the actions come alone; Reagér brings up the bar a hold opens with them (Thea, 2026-11-22).
        ...(menu.noBar && menu.message.can.react ? [{ key: "react", label: tpost.react, icon: "happy-outline" as const, onPress: () => setMenu({ ...menu, noBar: false }) }] : []),
        // Svar and Ret ask for the keyboard themselves: the composer's own effect does not run for a message already being answered or edited.
        ...(menu.message.can.quote ? [{ key: "reply", label: tc.reply, icon: "arrow-undo-outline" as const, onPress: () => { startReply(menu.message); closeMenu(); composer.current?.focus(); } }] : []),
        // A message of pictures or videos alone is saved, not copied (Thea, 2026-11-23/24): there is no text to copy.
        canSaveMedia && menuMedia.length > 0 && !messageText(menu.message).trim()
          ? {
              key: "save",
              label: tm.saveMedia(menuMediaKind, menuMedia.length),
              icon: "download-outline" as const,
              onPress: () => {
                const items = menuMedia;
                const kind = menuMediaKind;
                closeMenu();
                void saveMedia(items).then((ok) => {
                  Haptics.notificationAsync(ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error).catch(() => {});
                  toast(ok ? tm.mediaSaved(kind, items.length) : tm.mediaNotSaved(kind));
                });
              },
            }
          : {
              key: "copy",
              label: tc.copy,
              icon: "copy-outline" as const,
              onPress: () => {
                Clipboard.setStringAsync(messageText(menu.message)).catch(() => {});
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
                closeMenu();
              },
            },
        ...(menu.message.can.edit ? [{ key: "edit", label: tc.edit, icon: "pencil-outline" as const, onPress: () => { const may = !gateBlocks(); if (may) { setReplyTo(null); setEditing(menu.message); } closeMenu(); if (may) composer.current?.focus(); } }] : []),
        // Not on my own messages: they are never unread for me (the server refuses them too).
        ...(Platform.OS === "ios" && !menu.message.isMine && conversation?.can.markUnread
          ? [{ key: "unread", label: tm.markUnreadFromHere, icon: "mail-unread-outline" as const, onPress: () => { const from = menu.message; closeMenu(); markUnreadFrom(from); } }]
          : []),
        ...(!menu.message.isMine && conversation?.can.report
          ? [{ key: "report", label: tc.report, icon: "flag-outline" as const, onPress: () => { const author = menu.message.author; closeMenu(); report(author?.id); } }]
          : []),
        ...(menu.message.can.delete
          ? [
              {
                key: "delete",
                label: tc.delete,
                icon: "trash-outline" as const,
                destructive: true,
                onPress: () => {
                  const target = menu.message;
                  closeMenu();
                  confirm(tm.deleteMessageTitle, tm.deleteMessageBody, tc.delete, () => thread.remove(target));
                },
              },
            ]
          : []),
      ]
    : [];

  const bubbleHandlers = {
    t,
    onReply: startReply,
    onLongPress: openMenu,
    barFrame,
    onBarHover: setBarHover,
    onBarRelease: releaseHold,
    onReactionsPress: showReactions,
    onToggleReaction: toggleMine,
    onQuotePress: jumpTo,
    onOpenPath: openPath,
    onOpenMedia: openMedia,
  };
  const renderItem = ({ item }: { item: ListItem }) => {
    switch (item.kind) {
      case "time":
        return <Text style={[styles.time, { color: t.subtle }]}>{item.label}</Text>;
      case "unread":
        return (
          <View style={styles.unreadRow}>
            <View style={[styles.unreadLine, { backgroundColor: t.primary }]} />
            <Text style={[styles.unreadText, { color: t.primary }]}>{tm.newMessages}</Text>
            <View style={[styles.unreadLine, { backgroundColor: t.primary }]} />
          </View>
        );
      case "system":
        return <Text style={[styles.system, { color: t.muted }]}>{item.text}</Text>;
      case "call":
        // Without a conversation there is no one to name or call: the old line.
        return conversation ? <CallItem message={item.message} conversation={conversation} buttons={callButtons} /> : <Text style={[styles.system, { color: t.muted }]}>{systemLine(item.message, locale)}</Text>;
      case "pending":
        return <PendingBubble p={item.pending} t={t} onRetry={() => thread.retry(item.pending)} onDiscard={() => thread.discard(item.pending.tempId)} />;
      case "card":
        return <CardRow message={item.message} post={item.message.post!} toggles={postToggles} {...bubbleHandlers} />;
      case "message":
        return (
          <MessageBubble
            message={item.message}
            pos={item.pos}
            showName={item.showName}
            showAvatar={item.showAvatar}
            highlighted={highlight === item.message.id}
            marked={find?.messageId === item.message.id ? find.words : undefined}
            preview={conversation?.preview === true}
            {...bubbleHandlers}
          />
        );
    }
  };

  const composerVisible = conversation && !conversation.isRequest && conversation.can.reply;

  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      {offline && thread.messages.length === 0 && thread.pending.length === 0 && (!thread.loaded || !!thread.error) ? (
        <View style={{ flex: 1, justifyContent: "center" }}>
          <OfflineState onRetry={thread.reload} />
        </View>
      ) : !gate.show ? (
        <ThreadLoading t={t} label={tm.loadingConversation} composer={!conversation} bottomInset={bottom} />
      ) : (
        <View style={styles.root}>
          <Arrive fade={gate.fade} style={styles.root}>
            {buildList && (
              <FlatList
                ref={list}
                data={items}
                inverted
                keyExtractor={(it) => it.key}
                renderItem={renderItem}
                // Three screens either side drawn ahead, not ten: a long thread opened
                // and closed drew all of its loaded messages, most never seen.
                windowSize={7}
                // Read once, when the list is built: down to a found message (see `buildList`).
                initialNumToRender={findIndex >= 0 ? findIndex + 10 : undefined}
                renderScrollComponent={(props) => <ChatScroll {...props} bottomOffset={bottom} />}
                onEndReached={thread.hasOlder ? thread.loadOlder : undefined}
                // Opened at a found message: newer ones load as the reader scrolls
                // down, and the list stays where it is as they come in below.
                onStartReached={placed && thread.hasNewer ? thread.loadNewer : undefined}
                onStartReachedThreshold={0.1}
                // Both only once it stands at the found message: the list starts at
                // its bottom, which counts as reached, and newer messages loaded
                // below it then pushed the view away from the found one.
                maintainVisibleContentPosition={placed && (thread.hasNewer || thread.loadingNewer) ? { minIndexForVisible: 0 } : undefined}
                ListHeaderComponent={thread.hasNewer ? <ListLoader /> : null}
                // At the very end, not before it (Thea, 2026-12-03): the reader's
                // scroll stops at the circle there, and the next stretch takes its
                // place, instead of coming in under a scroll still moving.
                onEndReachedThreshold={0.1}
                onScroll={onScroll}
                scrollEventThrottle={32}
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingTop: 10, paddingBottom: 8 }}
                onScrollToIndexFailed={(info) => {
                  indexFailed.current = true;
                  list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
                  // A quote's jump (the found message's has its own tries, under the cover).
                  if (placed && jumpTries.current++ < 3) setTimeout(() => scrollToIndexIfThere(list.current, { index: info.index, animated: true, viewPosition: 0.5 }), 100);
                }}
                ListFooterComponent={
                  thread.olderFailed && !thread.loadingOlder ? (
                    <View style={styles.olderFailed}>
                      <Button label={tc.tryAgain} variant="outline" size="small" onPress={thread.loadOlder} />
                    </View>
                  ) : thread.hasOlder ? (
                    <ListLoader />
                  ) : conversation ? (
                    <ConversationStart c={conversation} t={t} />
                  ) : null
                }
              />
            )}
          </Arrive>
          {/* Outside the fade-in, so it is whole from the first frame: inside it,
              Android fades each child on its own, and the list showed through a
              half-faded cover, jumping, before the cover went solid. */}
          {covered && (
            <Animated.View exiting={FadeOut.duration(150)} style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]}>
              <Loader label={tm.loadingConversation} fill={false} style={{ flex: 1, justifyContent: "center" }} />
            </Animated.View>
          )}
        </View>
      )}

      {/* Not over the cover: only once the list stands at the found message. */}
      <Animated.View style={[styles.fabWrap, { bottom: (composerVisible || conversation?.can.join ? 64 : 16) + bottom }, rideKeyboard]}>
        {(scrolledUp || (!covered && thread.hasNewer)) && (
          <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)}>
            <Pressable onPress={scrollToBottom} style={[styles.fab, { backgroundColor: t.menu }]} accessibilityRole="button" accessibilityLabel={tm.toNewest}>
              <Ionicons name="arrow-down" size={20} color={t.text} />
              {newBelow > 0 && (
                <View style={[styles.fabBadge, { backgroundColor: t.primary }]}>
                  <Text style={{ color: t.primaryText, fontSize: 11, fontWeight: "700" }}>{newBelow}</Text>
                </View>
              )}
            </Pressable>
          </Animated.View>
        )}
      </Animated.View>

      {conversation?.isRequest ? (
        <RequestBanner
          c={conversation}
          t={t}
          bottomInset={bottom}
          onOpenPath={openPath}
          onAccept={async () => {
            // Accepting is answering: read-only until verified (OSO-1577). Afvis stays theirs.
            if (gateBlocks()) return;
            patchConversation(id, { isRequest: false, state: "accepted" });
            await api.accept(id).catch(() => patchConversation(id, { isRequest: true, state: "pending" }));
          }}
          onDecline={() =>
            confirm(tm.declineTitle, tm.declineBody(conversationTitle(conversation, locale)), tm.decline, async () => {
              await api.decline(id).catch(() => {});
              patchConversation(id, null);
              if (!inGroupTab) router.back();
            })
          }
        />
      ) : conversation?.can.join ? (
        // A group's own chat, read along (group chat opt-in): the way in, where the composer will be.
        <JoinGroupChatBar conversation={conversation} bottomInset={bottom} />
      ) : composerVisible && readOnly ? (
        // Read-only until verified (OSO-1577): the messages stay readable, and the bar says why there is no field.
        <ReadOnlyReplyBar bottomInset={bottom} />
      ) : composerVisible ? (
        <StickyComposer bottomInset={bottom}>
          {other && otherMessaging?.recipientReadOnly ? (
            <Text accessibilityRole="text" style={[styles.recipientReadOnly, { color: t.muted, backgroundColor: t.bg }]}>
              {tv.recipientReadOnly(firstName(other, locale))}
            </Text>
          ) : null}
          <Composer
            ref={composer}
            t={t}
            bottomInset={bottom}
            autoFocus={focusComposer}
            replyTo={replyTo}
            editing={editing}
            onCancel={() => {
              setReplyTo(null);
              setEditing(null);
            }}
            onSend={onSend}
            // Cleared as the send is queued: a failed one keeps its text in the pending bubble.
            draftKey={`message:${id}`}
            shareKey={`dm:${id}`}
            shareFocused={focused}
            bots={bots}
            onUpload={async (d, onProgress, signal) =>
              (d.isVideo && (await api.goesOverTus(d.name)) ? await api.uploadVideo(id, d, onProgress, signal) : await api.upload(id, d, onProgress, signal)).id
            }
          />
        </StickyComposer>
      ) : null}

      <MessageMenu
        target={menu}
        t={t}
        actions={menuActions}
        hover={barHover}
        frame={barFrame}
        onPick={pickFromBar}
        onClose={closeMenu}
      />
      <EmojiPickerSheet
        open={!!emojiFor}
        t={t}
        conversation={conversation}
        noto
        selected={emojiForMine}
        onClose={() => setEmojiFor(null)}
        onPick={({ emoji, url }) => {
          if (emojiFor) toggleReaction(emojiFor, emoji, url);
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          setEmojiFor(null);
        }}
      />
      <ReactionSheet
        subject={reactionsFor ? { kind: "message", id: reactionsFor.message.id, reactions: (thread.messages.find((m) => m.id === reactionsFor.message.id) ?? reactionsFor.message).reactions } : null}
        startOn={reactionsFor?.emoji}
        canReact={reactionsFor?.message.can.react}
        selfId={selfId}
        t={t}
        onClose={() => setReactionsFor(null)}
        onToggleMine={(emoji, url) => reactionsFor && toggleReaction(reactionsFor.message, emoji, url)}
      />
      {gallery && (
        <Lightbox
          images={gallery.items}
          index={gallery.index}
          counter={false}
          caption={(i) => (gallery.from[i] ? { name: authorLabel(gallery.from[i], locale), when: separatorLabel(gallery.from[i].createdAt, locale) } : null)}
          onClose={() => setGallery(null)}
        />
      )}
    </View>
  );
}

/**
 * A POST'S CARD IN THE THREAD (OSO-1610): a row like a message's, so the hold,
 * the double tap, the swipe and the ⋮ are the same hands, but on the POST. Its
 * reactions are the post's (`useReaction`): the card's pills show and write
 * them, and the write is left in `toggles` for the thread's bar and picker.
 */
const CardRow = memo(function CardRow({
  post,
  toggles,
  ...row
}: Omit<ComponentProps<typeof MessageBubble>, "pos" | "showName" | "showAvatar" | "highlighted" | "reaction"> & {
  post: CardPost;
  toggles: { current: Map<number, (emoji: string, url?: string | null) => void> };
}) {
  // OSO-1663: the anonymous author is asked before a reaction names them, here as on the post.
  const reaction = useReaction(post.id, post.reactions, isOwnAnonymousPost(post) ? post.id : null);
  toggles.current.set(post.id, reaction.toggle);
  return <MessageBubble {...row} pos="single" showName={false} showAvatar={false} highlighted={false} reaction={reaction} />;
});

/**
 * THE THREAD BEFORE IT ARRIVES: nothing for a second, then the loader where
 * the messages will be (`ui/Loading`); and, with `composer`, the message
 * field's bar below until the real composer comes with the conversation
 * (OSO-1151: not both at once).
 */
function ThreadLoading({ t, label, composer, bottomInset }: { t: Theme; label: string; composer: boolean; bottomInset: number }) {
  return (
    <View style={styles.root}>
      {/* In the middle of the messages' room, between the bar and the
          composer already there — not of the screen below the bar. */}
      <View style={styles.loadingMessages}>
        <Loader label={label} fill={false} style={{ flex: 1, justifyContent: "center" }} />
      </View>
      {composer && (
        <View style={[styles.skelComposer, { borderTopColor: t.border, paddingBottom: bottomInset + 6 }]}>
          <View style={[styles.skelField, { backgroundColor: t.surface }]} />
        </View>
      )}
    </View>
  );
}

function HeaderTitle({ c, t }: { c: Conversation; t: Theme }) {
  const locale = useLocale();
  const tm = useT(m);
  const { allLeft } = titleUsers(c);
  return (
    <View style={styles.headerTitle}>
      <ConversationAvatar c={c} size={30} />
      <View style={{ flexShrink: 1 }}>
        <Text style={[styles.headerName, { color: t.text }]} numberOfLines={1}>
          {conversationTitle(c, locale)}
        </Text>
        {allLeft && !c.name ? (
          <Text style={{ color: t.muted, fontSize: 12 }}>{tm.allLeft}</Text>
        ) : (
          c.isGroup && <Text style={{ color: t.muted, fontSize: 12 }}>{tm.people(c.participantCount)}</Text>
        )}
      </View>
    </View>
  );
}

/** Messenger opens the top of a thread with who it is with. */
function ConversationStart({ c, t }: { c: Conversation; t: Theme }) {
  const locale = useLocale();
  const tm = useT(m);
  const others = titleUsers(c).users;
  return (
    <View style={styles.start}>
      <ConversationAvatar c={c} size={84} />
      <Text style={[styles.startName, { color: t.text }]}>{conversationTitle(c, locale)}</Text>
      <Text style={{ color: t.muted, textAlign: "center" }}>
        {c.isGroup ? others.map((u) => firstName(u, locale)).join(", ") : c.isSelfConversation ? tm.notesToSelf : tm.conversationStart}
      </Text>
    </View>
  );
}

/** A picture from the phone as the sent message's attachment, for its message while it sends. */
function localPicture(d: Draft, position: number): Attachment {
  return {
    id: -(position + 1) as Attachment["id"],
    uploadId: d.uploadId as Attachment["uploadId"],
    kind: "image",
    position,
    status: "ready",
    url: d.uri,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    filename: d.name,
    contentType: d.type,
    filesize: 0,
    width: d.size?.width ?? null,
    height: d.size?.height ?? null,
    altText: normalizeAltText(d.altText),
  };
}

/**
 * A message on its way, laid out as it will be once sent (OSO-1447): its
 * pictures over the words, one whole and several as the stack, at the size
 * the server's copy takes, so nothing moves when that copy replaces it.
 */
function PendingBubble({ p, t, onRetry, onDiscard }: { p: PendingMessage; t: Theme; onRetry: () => void; onDiscard: () => void }) {
  const tm = useT(m);
  const tc = useT(common);
  const sheet = useActionSheet();
  const others = p.attachments.length - p.previews.length;
  const hasBubble = !!p.body || others > 0;
  /**
   * Its ⋮, as every message's (OSO-1339, WCAG 2.5.1): one tap for what used
   * to need a hold, and a hold opens the same menu, as on a sent message. A
   * failed one: Prøv igen, Kopiér, Kassér; one still sending: Kopiér. A tap
   * on the bubble still retries a failed one. The ⋮'s room is kept even with
   * nothing in it, so the message stays put when it fails or arrives.
   */
  const actions = [
    ...(p.failed ? [{ text: tc.tryAgain, icon: "refresh-outline" as const, onPress: onRetry }] : []),
    ...(p.body ? [{ text: tc.copy, icon: "copy-outline" as const, onPress: () => void Clipboard.setStringAsync(p.body).catch(() => {}) }] : []),
    ...(p.failed ? [{ text: tm.discardMessage, icon: "trash-outline" as const, destructive: true, onPress: onDiscard }] : []),
  ];
  const openMenu = actions.length ? () => sheet(tm.messageActions, actions) : undefined;
  return (
    <View style={styles.pendingWrap}>
      <View style={styles.pendingLine}>
        <View style={MORE_SLOT}>{openMenu && <MoreButton label={tm.messageActions} onPress={openMenu} style={MORE_BUTTON} />}</View>
        <Pressable
          onPress={p.failed ? onRetry : undefined}
          onLongPress={openMenu}
          style={[styles.pendingColumn, { opacity: p.failed ? 1 : 0.6 }]}
          // A failed message is a button that sends it again; one still sending is only its words.
          accessibilityRole={p.failed ? "button" : "text"}
          accessibilityLabel={p.failed ? [tm.notSent, p.body].filter(Boolean).join(". ") : undefined}
          accessibilityHint={p.failed ? tc.tryAgain : undefined}
        >
          {p.previews.length > 0 && (
            // Not a button while it sends: a tap on a failed one retries, as on its words.
            <View pointerEvents="none">
              <MediaStack items={p.previews} t={t} onOpen={() => {}} />
            </View>
          )}
          {hasBubble && (
            <View style={[styles.pendingBubble, bubbleCorners(true, "single"), { backgroundColor: t.mineBubble }, t.solidEdge ? { borderWidth: 1, borderColor: t.solidEdge } : null, p.failed && { borderWidth: 1.5, borderColor: t.danger }]}>
              {others > 0 && <Text style={{ color: t.mineText }}>📎 {tm.attachedCount(others)}</Text>}
              {!!p.body && <Text style={{ color: t.mineText, fontSize: 16, lineHeight: 21 }}>{p.body}</Text>}
            </View>
          )}
        </Pressable>
      </View>
      <Text style={[styles.pendingMeta, { color: p.failed ? t.danger : t.subtle }]}>
        {p.failed ? tm.notSent : tc.sending}
      </Text>
    </View>
  );
}

function RequestBanner({ c, t, bottomInset, onAccept, onDecline, onOpenPath }: { c: Conversation; t: Theme; bottomInset: number; onAccept: () => void; onDecline: () => void; onOpenPath: (path: string) => void }) {
  const locale = useLocale();
  const tm = useT(m);
  return (
    <View style={[styles.request, { backgroundColor: t.bg, borderTopColor: t.border, paddingBottom: bottomInset + 10 }]}>
      <Text style={[styles.requestTitle, { color: t.text }]}>{tm.wantsToMessageYou(conversationTitle(c, locale))}</Text>
      {c.senderContext && <SenderFacts context={c.senderContext} t={t} onOpenPath={onOpenPath} />}
      <Text style={{ color: t.muted, textAlign: "center", marginBottom: 12 }}>{tm.requestPrivacy}</Text>
      <View style={styles.requestButtons}>
        <Button label={tm.decline} variant="secondary" onPress={onDecline} style={styles.requestBtn} />
        <Button label={tm.accept} onPress={onAccept} style={styles.requestBtn} />
      </View>
    </View>
  );
}

/**
 * WHO THE STRANGER IS (OSO-1341; the web's RequestBanner): on a request from
 * somebody you share no group with, MitID or not, "I deler ingen grupper",
 * member since, and the event the two of you have in common. The server sends
 * `senderContext` only then.
 */
function SenderFacts({ context, t, onOpenPath }: { context: NonNullable<Conversation["senderContext"]>; t: Theme; onOpenPath: (path: string) => void }) {
  const locale = useLocale();
  const ts = useT(strangerMessages);
  const tp = useT(profileCardMessages);
  const tv = useT(verificationMessages);
  const { event } = context;
  // MitID wins where both are held; verified by Theta (OSO-1577) is verified too.
  const verified = context.mitIdVerified || !!context.thetaVerified;
  return (
    <View style={styles.senderFacts}>
      <Text style={{ color: verified ? t.green : t.muted, fontSize: 14, fontWeight: verified ? "600" : "400" }}>
        {context.mitIdVerified ? ts.mitIdVerified : verified ? tv.dmThetaVerified : ts.notMitIdVerified}
      </Text>
      <Text style={{ color: t.muted, fontSize: 14 }}>{ts.noGroupsInCommon}</Text>
      {context.memberSince && !isNaN(Date.parse(context.memberSince)) && (
        <Text style={{ color: t.muted, fontSize: 14 }}>{tp.memberSince(formatMonthYear(context.memberSince, locale))}</Text>
      )}
      {event && (
        <Pressable
          accessibilityRole="link"
          onPress={() => onOpenPath(`/begivenheder/${event.id}`)}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ color: t.primary, fontSize: 14, textAlign: "center" }}>
            {event.relation === "organizer" ? ts.organizerOf(event.title) : ts.askedToJoin(event.title)}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  recipientReadOnly: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 2 },
  root: { flex: 1 },
  loadingMessages: { flex: 1, justifyContent: "center" },
  skelComposer: { paddingHorizontal: 10, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  skelField: { height: 38, borderRadius: 20 },
  // The ⋯ button's own room (HEADER_END_ICON), so the title does not move as it arrives.
  menuRoom: { width: 36, height: 36 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  time: { textAlign: "center", fontSize: 12, fontWeight: "500", marginTop: 16, marginBottom: 4 },
  headerButtons: { flexDirection: "row", alignItems: "center" },
  system: { textAlign: "center", fontSize: 13, marginVertical: 10, paddingHorizontal: 32 },
  unreadRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, marginVertical: 10 },
  unreadLine: { flex: 1, height: StyleSheet.hairlineWidth * 2, opacity: 0.4 },
  unreadText: { fontSize: 12, fontWeight: "600" },
  headerTitle: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: 240 },
  headerName: { fontSize: 16, fontWeight: "600" },
  start: { alignItems: "center", gap: 6, paddingTop: 32, paddingBottom: 24, paddingHorizontal: 40 },
  startName: { fontSize: 20, fontWeight: "700", marginTop: 6, textAlign: "center" },
  pendingWrap: { alignItems: "flex-end", paddingHorizontal: 12, paddingTop: 8 },
  // As a sent message of mine: the ⋮'s room, then the bubble at most 78% of the line (OSO-1447).
  pendingLine: { flexDirection: "row", justifyContent: "flex-end", alignItems: "flex-end", alignSelf: "stretch" },
  // MessageBubble's wrap and BubbleBody's column: the pictures 4 over the bubble.
  pendingColumn: { maxWidth: "78%", flexShrink: 1, alignItems: "flex-end", gap: 4 },
  pendingBubble: { paddingHorizontal: 13, paddingVertical: 8 },
  pendingMeta: { fontSize: 11, marginTop: 3, marginRight: 4 },
  olderFailed: { alignItems: "center", paddingVertical: 20 },
  // Centred over the thread (Thea, 2026-12-03); only the button takes touches.
  fabWrap: { position: "absolute", left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" },
  fab: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 6 },
  fabBadge: { position: "absolute", top: -4, right: -4, minWidth: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  request: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14, paddingHorizontal: 20, alignItems: "center" },
  requestTitle: { fontSize: 16, fontWeight: "600", marginBottom: 4, textAlign: "center" },
  senderFacts: { alignItems: "center", gap: 2, marginBottom: 8 },
  requestButtons: { flexDirection: "row", gap: 12, alignSelf: "stretch" },
  requestBtn: { flex: 1 },
});
