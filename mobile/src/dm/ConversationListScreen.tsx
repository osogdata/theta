import * as Haptics from "../ui/haptics";
import { useIsFocused, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, FlatList, Pressable, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector, Pressable as GesturePressable } from "react-native-gesture-handler";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, { ReduceMotion, interpolate, makeMutable, runOnJS, useAnimatedReaction, useAnimatedStyle, withTiming, type SharedValue } from "react-native-reanimated";

import { ConversationAvatar } from "../ui/Avatar";
import { conversationTitle, firstName, isMuted, systemLine, timeAgo, unmuteLabel } from "./format";
import { useMuteConversation } from "./mute";
import { isSignedOut, useApi, useConversations, useLeaveGroupChat, useMessageSearch, usePatchConversation } from "./hooks";
import { useTheme, type Theme } from "../ui/theme";
import type { Conversation, MessageSearchHit } from "./types";
import { markExcerpt, rememberFoundWords, searchWords } from "../../../next-app/lib/messageSearch";
import { searchMarkStyle } from "./searchMark";
import { Button } from "../ui/Button";
import { useOffline } from "../auth/AuthProvider";
import { useConfirm } from "../ui/confirm";
import { Ionicons, MessagesIcon } from "../ui/icons";
import { ATTACHMENT_ICONS } from "./AttachmentKind";
import { ContextMenu, measureTarget, type ContextAction, type ContextTarget } from "../ui/ContextMenu";
import { useDebounced, useOnReturn } from "../group/ui";
import { SearchField } from "../ui/SearchField";
import { useShell } from "../shell/Shell";
import { callsOn } from "../experiments/calls/available";
import { CallHealthCard } from "../experiments/calls/CallHealthCard";
import { HeaderIconButton } from "../ui/HeaderButtons";
import { HeaderSpace, HidingHeader, PullRefresh, type Scroll } from "../ui/HidingHeader";
import { PAGE_HEADER_H, PageHeader } from "../ui/PageHeader";
import { Text } from "../ui/Text";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { UnreadDot } from "../ui/UnreadDot";
import { useMinute } from "../ui/useMinute";
import { UnreadSwitch } from "../ui/UnreadSwitch";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import common from "../i18n/messages/common";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { LoadFailed } from "../ui/LoadFailed";
import { useAuthMaybe } from "../auth/AuthProvider";
import { gateBlocks } from "../verification/gate";
import { ROW_MENU_ROOM, RowMenu } from "../ui/RowMenu";

/** The inbox (`/beskeder`), or only message requests (`/beskeder/anmodninger`). */
export function ConversationListScreen({ requestsOnly = false }: { requestsOnly?: boolean }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const focused = useIsFocused();
  // The rows' "5m", "2t": moved on each minute, as Notifikationer's.
  const now = useMinute(focused);
  const router = useRouter();
  // Stable, so a row is drawn again only when its own conversation changes:
  // the list re-renders on every poll and every flip of the hiding header,
  // and drawing all its rows each time stalled the app ~150 ms (Thea, 2026-12-03).
  const openConversation = useCallback((id: number) => router.push(`/beskeder/${id}`), [router]);
  const { dockSpace } = useShell();
  const [query, setQuery] = useState("");
  // OSO-1280: the search (names only: message text is sealed at rest, OSO-935)
  // and Alle / Ulæste are the server's, so the list still pages under them.
  const q = useDebounced(query.trim(), 300);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const filtered = q !== "" || unreadOnly;
  const { data, isLoading, isPlaceholderData, error, refetch, loadMore, loadingMore, hasMore } = useConversations(focused, {
    q,
    unreadOnly: unreadOnly && !requestsOnly,
  });
  // Signed out, the search and Alle / Ulæste can find nothing: not drawn. A
  // network or server failure keeps them, for when the list comes back.
  const signedOut = isSignedOut(error);
  // OSO-815: the words in the messages themselves, beside the names above; the inbox's only (a request's text is hidden).
  // Not under "Ulæste": the server searches read and unread alike.
  const search = useMessageSearch(q, !requestsOnly && !signedOut && !unreadOnly);
  // The message search speaks for the empty list while it is looking, or found something.
  const messagesSpeak = search.on && (search.loading || search.hits.length > 0 || search.hasMore || !!search.error);
  // Back on the list, it reads at once instead of at the poll's next turn (OSO-986).
  useOnReturn(() => void refetch());
  // The spinner is the person's pull, not every background read.
  const [pulling, setPulling] = useState(false);
  // The search stands at the top of the list, in view when Beskeder opens
  // (Thea, 2026-12-03: it now finds words in messages too, OSO-815).
  const list = useRef<FlatList<Conversation>>(null);

  // Beskeder's page title, the web's (PageHeader), as every tab's — with
  // "Ny besked" beside it: Messenger's compose, its "Til:" field (OSO-1563).
  // Anmodninger is a pushed page under its own header.
  const pageHeader = requestsOnly ? null : (
    <PageHeader title={tm.messages}>
      <HeaderIconButton icon="create-outline" label={tm.newMessage} onPress={() => !gateBlocks() && router.push("/beskeder/ny")} />
    </PageHeader>
  );

  const { inbox, requests } = useMemo(() => {
    const all = data ?? [];
    return { inbox: all.filter((c) => !c.isRequest), requests: all.filter((c) => c.isRequest) };
  }, [data]);

  const rows = requestsOnly ? requests : inbox;

  // Under the inbox's page title, which slides away while scrolling down
  // (HidingHeader); Anmodninger is a pushed page under the system's bar.
  const frame = (body: (scroll?: Scroll) => ReactNode) =>
    requestsOnly ? (
      <View style={{ flex: 1, backgroundColor: t.ground }}>{body()}</View>
    ) : (
      <HidingHeader height={PAGE_HEADER_H} header={pageHeader} scrollRef={list}>
        {(scroll) => body(scroll)}
      </HidingHeader>
    );

  // The page and its search field at once; the rows after nothing for a
  // second, then the loader, and they fade in (`ui/Loading`).
  const gate = useLoadGate(!isLoading);
  // What a search or the filter found, read out once as it settles: not again
  // for every further page or changed poll, nor after a failed read recovers,
  // so the effect watches the search and filter, not the text.
  const settled = filtered && gate.show && !isPlaceholderData && !error && !search.loading ? `${unreadOnly}:${q}` : null;
  const conversationsFound = rows.length ? tm.conversationCount(rows.length, hasMore) : q ? tm.noMatches : tm.noUnread;
  const found = search.on && search.hits.length ? `${rows.length ? `${conversationsFound}, ` : ""}${tm.messageHits(search.hits.length, search.hasMore)}` : conversationsFound;
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!filtered) announced.current = null;
    else if (settled && settled !== announced.current) {
      announced.current = settled;
      AccessibilityInfo.announceForAccessibility(found);
    }
  }, [filtered, settled]);
  const renderRow = useCallback(
    ({ item }: { item: Conversation }) => (
      <Arrive fade={gate.fade}>
        <ConversationRow conversation={item} now={now} onOpen={openConversation} />
      </Arrive>
    ),
    [gate.fade, now, openConversation],
  );
  return frame((scroll) => (
      <FlatList
        ref={list}
        onScroll={scroll?.onScroll}
        scrollEventThrottle={scroll?.scrollEventThrottle}
        // A tap on the field's ✕ or a result does its job, not only closes the keyboard.
        keyboardShouldPersistTaps="handled"
        style={{ backgroundColor: t.ground }}
        contentInsetAdjustmentBehavior="automatic"
        data={gate.show ? rows : []}
        extraData={now}
        keyExtractor={(c) => String(c.id)}
        refreshControl={
          <PullRefresh
            refreshing={pulling}
            onRefresh={() => {
              setPulling(true);
              void refetch().finally(() => setPulling(false));
            }}
          />
        }
        // The dock lies over the bottom of the list.
        contentContainerStyle={{ paddingBottom: dockSpace + 8 }}
        ListHeaderComponent={
          <>
            <HeaderSpace />
            {/* Udforsk grupper's field (SearchField). */}
            {!signedOut && (
              <SearchField value={query} onChangeText={setQuery} placeholder={requestsOnly ? tm.searchNameHint : tm.searchHint} maxLength={100} style={{ marginHorizontal: CARD_INSET }} />
            )}
            {/* F13: why a call would not ring (Android, calls on), on the inbox only; nothing otherwise. */}
            {!requestsOnly && !signedOut && <CallHealthCard />}
            {/* Alle / Ulæste, on its own line under the search (`ui/UnreadSwitch`). */}
            {!requestsOnly && !signedOut && <UnreadSwitch unreadOnly={unreadOnly} onChange={setUnreadOnly} label={tm.showLabel} />}
            {search.on && gate.show && rows.length > 0 && <SectionLabel text={tm.searchPeople} />}
            {gate.show && !requestsOnly && requests.length > 0 && (
              <Pressable onPress={() => router.push("/beskeder/anmodninger")} accessibilityRole="link" style={({ pressed }) => [styles.requestsRow, styles.box, { borderColor: t.cardBorder, backgroundColor: pressed ? t.surface : t.card }]}>
                <View style={[styles.requestsIcon, { backgroundColor: t.primaryMuted }]}>
                  <Ionicons name="mail-unread-outline" size={20} color={t.primary} />
                </View>
                <Text style={[styles.name, { color: t.text, flex: 1 }]}>{tm.messageRequests}</Text>
                <View style={[styles.countPill, { backgroundColor: t.primary }]}>
                  <Text style={{ color: t.primaryText, fontWeight: "700", fontSize: 12 }}>{requests.length}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={t.subtle} />
              </Pressable>
            )}
          </>
        }
        ListEmptyComponent={
          // A failed read with nothing to show, in the list's own place, so the
          // search and Alle / Ulæste stay where they are; a failed poll over a
          // list (offline, OSO-1068) keeps the list.
          error && !data ? (
            <LoadFailed
              error={error}
              onRetry={() => refetch()}
              // Signed out still offers "Prøv igen": it works once the session is renewed.
              failed={isSignedOut(error) ? { title: tm.signInToSee, icon: "lock-closed-outline" } : { title: tm.loadFailed }}
              style={styles.empty}
            />
          ) : !gate.show ? <Loader /> : messagesSpeak ? null : (
            <View style={styles.empty}>
              {requestsOnly ? (
                <Ionicons name="mail-open-outline" size={44} color={t.subtle} />
              ) : (
                <MessagesIcon size={44} color={t.subtle} />
              )}
              <Text style={[styles.emptyTitle, { color: t.text }]}>{q ? tm.noMatches : unreadOnly && !requestsOnly ? tm.noUnread : requestsOnly ? tm.noRequests : tm.noMessagesYet}</Text>
              {!filtered && !requestsOnly && <Text style={{ color: t.muted, textAlign: "center" }}>{tm.noMessagesHint}</Text>}
            </View>
          )
        }
        // The next page, as the list nears its end (OSO-1280).
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        ListFooterComponent={
          <>
            {loadingMore && <Loader fill={false} />}
            {search.on && gate.show && <MessageResults search={search} words={searchWords(q)} now={now} />}
          </>
        }
        renderItem={renderRow}
      />
  ));
}

/** A heading over one of the search's two lists. */
function SectionLabel({ text }: { text: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={[styles.sectionLabel, { color: t.muted }]}>
      {text}
    </Text>
  );
}

/**
 * THE MESSAGES THAT HOLD THE SEARCHED WORDS (OSO-815), under the conversations
 * found by name: each its conversation, who wrote it, when, and the words
 * marked in a cut of its text. A tap opens the conversation at the message.
 * The server looks through a stretch of history per ask; "Søg længere
 * tilbage" asks for the next.
 */
function MessageResults({ search, words, now }: { search: ReturnType<typeof useMessageSearch>; words: string; now: number }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const offline = useOffline();
  if (search.loading) {
    return (
      // The loader alone, as every wait in the app: its words are for screen readers.
      <View style={styles.searchNote}>
        <Loader fill={false} label={tm.searchingMessages} />
      </View>
    );
  }
  if (search.error && !search.hits.length) {
    return (
      <View style={styles.searchNote}>
        <Text style={{ color: t.muted, textAlign: "center" }}>{offline ? tm.searchOffline : tm.searchFailed}</Text>
        <Button label={tc.tryAgain} variant="outline" size="small" onPress={search.retry} />
      </View>
    );
  }
  if (!search.hits.length && !search.hasMore) return null;
  return (
    <View>
      <SectionLabel text={tm.searchMessages} />
      {search.hits.map((hit) => (
        <MessageHitRow key={hit.messageId} hit={hit} words={words} now={now} />
      ))}
      {search.furtherFailed && !search.searchingFurther && (
        <Text accessibilityLiveRegion="polite" style={{ color: t.muted, textAlign: "center", marginTop: 8, marginHorizontal: CARD_INSET }}>
          {offline ? tm.searchOffline : tm.searchFailed}
        </Text>
      )}
      {search.hasMore && (
        <Button
          label={tm.searchFurther}
          variant="outline"
          busy={search.searchingFurther}
          onPress={search.searchFurther}
          style={{ marginHorizontal: CARD_INSET, marginTop: 4 }}
        />
      )}
    </View>
  );
}

function MessageHitRow({ hit, words, now }: { hit: MessageSearchHit; words: string; now: number }) {
  const t = useTheme();
  const tm = useT(m);
  const locale = useLocale();
  const router = useRouter();
  const c = hit.conversation;
  const who = hit.isMine ? tm.previewMine : c.isGroup && hit.author ? `${firstName(hit.author, locale)}: ` : c.isGroup && hit.importedAuthorName ? `${hit.importedAuthorName}: ` : "";
  return (
    <Pressable
      onPress={() => {
        // The words go in memory, not the route (`rememberFoundWords`).
        rememberFoundWords(hit.messageId, words);
        router.push(`/beskeder/${c.id}?besked=${hit.messageId}`);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${conversationTitle(c, locale)}, ${timeAgo(hit.createdAt, locale, now)}: ${who}${hit.excerpt}`}
      android_ripple={{ color: t.surface2 }}
      style={({ pressed }) => [styles.box, styles.row, { borderColor: t.cardBorder, backgroundColor: pressed ? t.surface : t.card }]}
    >
      <ConversationAvatar c={c} size={44} />
      <View style={styles.rowText}>
        <View style={styles.rowLine}>
          <Text numberOfLines={1} style={[styles.name, { color: t.text, flex: 1 }]}>
            {conversationTitle(c, locale)}
          </Text>
          <Text style={[styles.time, { color: t.muted }]}>{timeAgo(hit.createdAt, locale, now)}</Text>
        </View>
        <Text numberOfLines={2} style={[styles.preview, { color: t.muted }]}>
          {who ? <Text style={{ color: t.text, fontWeight: "700" }}>{who}</Text> : null}
          {markExcerpt(hit).map((p, i) =>
            p.marked ? (
              <Text key={i} style={searchMarkStyle(t)}>
                {p.text}
              </Text>
            ) : (
              p.text
            ),
          )}
        </Text>
      </View>
    </Pressable>
  );
}


const ConversationRow = memo(function ConversationRow({ conversation: c, now, onOpen }: { conversation: Conversation; now: number; onOpen: (id: number) => void }) {
  const onPress = useCallback(() => onOpen(c.id), [onOpen, c.id]);
  const t = useTheme();
  const { confirm, sayFailed } = useConfirm();
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const patch = usePatchConversation();
  const refreshMe = useAuthMaybe()?.refreshMe;
  const { me } = useShell();
  const swipe = useRef<SwipeableMethods>(null);
  const row = useRef<View>(null);
  const [menu, setMenu] = useState<ContextTarget | null>(null);
  const unread = c.unreadCount > 0 || c.hasUnseenActivity;
  const last = c.lastMessage;
  // Someone left or came back: the thread's own sentence, nobody's name in front (the web's LastMessagePreview).
  // A missed call reads "📞 Mistet opkald" with the calls experiment on (the caller's own: "Ubesvaret").
  const line = last?.actionCode ? systemLine({ actionCode: last.actionCode, actionText: null, author: last.author }, locale, { calls: callsOn(me), mine: last.isMine }) : null;
  // A reaction newer than the last message is the line (drizzle/0214): "Mette: ❤️ → Eye of Sauron",
  // named in a 1:1 too, as the web's row. Never before a request is accepted.
  const rx = c.isRequest ? null : (c.lastReaction ?? null);
  const who = rx
    ? rx.isMine ? tm.previewMine : `${firstName(rx.author, locale)}: `
    : last && !line ? (last.isMine ? tm.previewMine : c.isGroup && last.author ? `${firstName(last.author, locale)}: ` : "") : "";
  const rxLead = rx ? `${rx.emoji}${rx.excerpt || rx.attachmentKind ? " → " : ""}` : "";
  const shown = rx ?? last;
  // An attachment: its icon, and the caption or the kind's name (OSO-708).
  // A kind this build does not know (a newer server) reads as a file.
  const kind = shown?.attachmentKind ? (shown.attachmentKind in ATTACHMENT_ICONS ? shown.attachmentKind : "file") : null;
  const kindName = kind ? tm.attachmentKind(kind) : "";

  // `fullSwipe`: the row is closing already (from the UI thread), and it ticked on crossing its line, not on letting go.
  const toggleRead = async (fullSwipe = false) => {
    if (!fullSwipe) {
      swipe.current?.close();
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
    if (unread) {
      patch(c.id, { unreadCount: 0, hasUnseenActivity: false });
      await api.markRead(c.id, c.lastMessage?.id ?? null).catch(() => patch(c.id, { unreadCount: c.unreadCount }));
    } else {
      patch(c.id, { unreadCount: 1 });
      // A thread nobody else has written in answers 0 and is flagged instead.
      await api.markUnread(c.id).then(
        ({ data: { unreadCount } }) => patch(c.id, unreadCount > 0 ? { unreadCount } : { unreadCount, hasUnseenActivity: true }),
        () => patch(c.id, { unreadCount: 0 }),
      );
    }
    // The dock's badge is /me's, and the server has the mark now (OSO-1441).
    refreshMe?.();
  };
  // A timed mute past its end is over, though the inbox is not sent again for it (OSO-1640).
  const muted = isMuted(c, now);
  const mute = useMuteConversation();
  // Muted, one tap turns it back on; otherwise the drawer asks for how long.
  const toggleMute = () => {
    swipe.current?.close();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    mute(c);
  };
  const canToggle = unread ? c.can.markRead : c.can.markUnread;
  const full = useFullSwipe(() => void toggleRead(true), canToggle);
  // The thread's "Forlad samtalen", from the list (OSO-823).
  const leaveGroupChat = useLeaveGroupChat();
  const leavingChat = useRef(false);
  const leave = () => {
    // A group's own chat is left as Om samtalen leaves it: one press, no question, through the
    // hook that also refreshes the group's Chat tab (group chat opt-in). Back to its preview, the
    // row is gone from the list; joining again is one press on the group's Chat tab.
    if (c.group) {
      if (leavingChat.current) return;
      leavingChat.current = true;
      return void leaveGroupChat(c.id)
        .catch(() => sayFailed(tm.leaveFailed))
        .finally(() => (leavingChat.current = false));
    }
    confirm(tm.leaveTitle, c.isGroup ? tm.leaveBody : tm.leaveBodyDirect, tm.leave, async () => {
      // Gone from the list only once the server agrees: still a member otherwise.
      const left = await api.leave(c.id).then(() => true, () => false);
      if (left) patch(c.id, null);
      else sayFailed(tm.leaveFailed);
    });
  };

  // The long-press menu: what the swipes do, and leaving (OSO-823).
  const actions: ContextAction[] = [
    ...(canToggle
      ? [{ key: "read", label: unread ? tc.markRead : tc.markUnread, icon: unread ? "mail-open-outline" : "mail-unread-outline" } as const]
      : []),
    ...(c.can.mute ? [{ key: "mute", label: muted ? unmuteLabel(c, locale, new Date(now)) : tc.mute, icon: muted ? "notifications-outline" : "notifications-off-outline" } as const] : []),
    ...(c.can.leave ? [{ key: "leave", label: c.group ? tm.leaveGroupChat : tm.leaveConversation, icon: "exit-outline", destructive: true } as const] : []),
  ];
  const onAction = (key: string) => {
    setMenu(null);
    if (key === "read") toggleRead();
    else if (key === "mute") toggleMute();
    else if (key === "leave") leave();
  };

  return (
    <GestureDetector gesture={full.gesture}>
      {/* The full swipe's own pan needs a view of its own: the swipeable's root is a detector already. */}
      <View>
        <ReanimatedSwipeable
          ref={swipe}
          simultaneousWithExternalGesture={full.gesture}
          friction={1.6}
          // Past the button the row follows the finger one to one, so a full
          // swipe (OSO-1191) is within reach; "Slå lyd fra" stops at its button.
          overshootFriction={1 / 1.6}
          overshootRight={false}
          leftThreshold={60}
          rightThreshold={60}
          // Each conversation a white box on the grey page, as the web's cards
          // (Thea, 2026-10-07); a swipe shows its action behind the box.
          containerStyle={[styles.box, { borderColor: t.cardBorder }]}
          renderLeftActions={canToggle ? (p, x, methods) => (
            <><SwipeAction t={t} progress={p} side="left" tone="primary" icon={unread ? "mail-open-outline" : "mail-unread-outline"} label={unread ? tc.read : tc.unread} onPress={() => toggleRead()} grow={full.s.grow} /><FullSwipeWatch s={full.s} x={x} methods={methods} /></>
          ) : undefined}
          renderRightActions={c.can.mute ? (p) => <SwipeAction t={t} progress={p} side="right" tone="neutral" icon={muted ? "notifications-outline" : "notifications-off-outline"} label={muted ? tm.unmuteShort : tm.mute} onPress={toggleMute} /> : undefined}
        >
          {/* One box: the row's press, and beside it the ⋮ (a press in a press is none). */}
          <View>
          <Pressable
            ref={row}
            onLayout={full.onLayout}
            onPress={onPress}
            // A row opens its conversation, as Notifikationer's rows open theirs.
            accessibilityRole="link"
            onLongPress={actions.length ? () => measureTarget(row.current, setMenu, styles.box.borderRadius) : undefined}
            // Read ↔ unread in one step, as Notifikationer's rows; the rest through the menu.
            accessibilityActions={[...actions.filter((a) => a.key === "read").map((a) => ({ name: "toggle", label: a.label })), ...(actions.length ? [{ name: "longpress", label: tc.moreActions }] : [])]}
            onAccessibilityAction={(e) => (e.nativeEvent.actionName === "toggle" ? toggleRead() : e.nativeEvent.actionName === "longpress" && measureTarget(row.current, setMenu, styles.box.borderRadius))}
            android_ripple={{ color: t.surface2 }}
            // Høj kontrast: unread is a bar too, not the ground alone (OSO-1245);
            // its room kept on every row, so a row does not shift when read.
            style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : unread ? t.unreadRow : t.card }, t.contrast && { borderLeftWidth: 4, borderLeftColor: unread ? t.primary : "transparent" }]}
          >
            <ConversationAvatar c={c} size={52} />
            {/* As the web's Beskeder menu and Notifikationer (Thea, 2026-11-18): the
                name, the latest message under it — its sender's first name in
                bold — and under that how long ago; the unread dot at the side,
                in the row's middle. Read ↔ unread is the swipe and the menu; no
                envelope (OSO-960). */}
            <View style={styles.rowText}>
              <View style={styles.rowLine}>
                <Text numberOfLines={1} style={[styles.name, { color: t.text }]}>
                  {conversationTitle(c, locale)}
                </Text>
                {muted && <Ionicons name="notifications-off" size={13} color={t.subtle} accessibilityLabel={tc.muted} />}
              </View>
              <Text
                numberOfLines={2}
                // Unread is 500, so the sender's 700 (SemiBold since OSO-969, as 600 is) still stands out.
                style={[styles.preview, { color: unread && last ? t.text : t.muted, fontWeight: unread && last ? "500" : "400" }]}
                // The icon says nothing to a screen reader; the kind's name does.
                accessibilityLabel={kind ? `${c.isRequest ? tm.wantsToMessage : ""}${who}${rxLead}${kindName}${shown?.excerpt ? `: ${shown.excerpt}` : ""}` : undefined}
              >
                {c.isRequest ? tm.wantsToMessage : ""}
                {who ? <Text style={{ color: t.text, fontWeight: "700" }}>{who}</Text> : null}
                {rxLead}
                {kind && <Ionicons name={ATTACHMENT_ICONS[kind]} size={14} />}
                {rx ? (kind ? ` ${rx.excerpt || kindName}` : rx.excerpt) : line ?? (kind ? ` ${last?.excerpt || kindName}` : last?.excerpt)}
                {/* Nothing written yet (a new group's chat): said, as the web's row, not a blank line (OSO-1467). */}
                {!last && !c.isRequest ? tm.noMessages : null}
              </Text>
              {c.lastMessage && (
                <Text style={[styles.time, { color: unread ? (t.contrast ? t.text : t.primary) : t.muted, fontWeight: unread ? "600" : "400" }]}>
                  {timeAgo(rx?.createdAt ?? c.lastMessage.createdAt, locale, now)}
                </Text>
              )}
            </View>
            {/* Its label is what a screen reader hears of "unread" in this row. */}
            <UnreadDot unread={unread} color={muted ? t.subtle : t.unreadDot} label={tc.unread} />
          </Pressable>
          {/* The ⋮ (OSO-1339, WCAG 2.5.1): one tap opens what the swipes and the
              hold offer — read ↔ unread, mute, leave. Its room is kept on every
              row (`styles.row`'s right padding), with or without it. */}
          {actions.length > 0 && (
            <RowMenu label={`${tc.moreActions}: ${conversationTitle(c, locale)}`} onPress={() => measureTarget(row.current, setMenu, styles.box.borderRadius)} />
          )}
          </View>
          <ContextMenu target={menu} actions={actions} onAction={onAction} onClose={() => setMenu(null)} />
        </ReanimatedSwipeable>
      </View>
    </GestureDetector>
  );
});

/** How far a full swipe reaches, as a share of the row's width (Niels, 2026-10-26: "omkring 50-60 %"). */
const FULL_SWIPE = 0.55;

/**
 * A FULL SWIPE (OSO-1191), as iOS Mail's and Gmail's, in Beskeder and Notifikationer alike: once the ROW (not the
 * finger) is past FULL_SWIPE of its width to the right (or, with `both`, to the
 * left too: Notifikationer's two sides are one action, OSO-1624), the action's icon
 * moves to ride the row's edge (`grow`) and letting go does it, no tap,
 * closing the row from where it is. Crossing the line ticks once, either way;
 * letting go short of it leaves the ordinary open button, so dragging back is
 * the undo. Under "reduce motion" the icon jumps; the tick and the action stay.
 *
 * The row's own position, so dragging an open "Slå lyd fra" closed never
 * counts, and from an open "Ulæst" the line is where it is from closed. Read
 * on the UI thread (FullSwipeWatch), with this pan only saying when a finger
 * is down: the swipeable tells JS about a release only after its spring has
 * started back toward the button, which can cross the line first.
 * Kept simple: no setting to turn the tick off yet; OSO-1188 brings one.
 */
export function useFullSwipe(run: () => void, enabled: boolean) {
  // The latest `run` (it reads the row's unread) behind state that stays the same object.
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  const [s] = useState(() => ({ width: makeMutable(0), down: makeMutable(false), past: makeMutable(false), grow: makeMutable(0), run: () => latest.current() }));
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetX([-10, 10])
        .onStart(() => {
          s.down.value = true;
        })
        .onFinalize((_e, done) => {
          // A cancelled drag (the list took the touch) does nothing, and shows nothing grown.
          if (!done) s.past.value = false;
          if (!done) s.grow.value = 0;
          s.down.value = false;
        }),
    [enabled, s],
  );
  return { gesture, s, onLayout: (e: LayoutChangeEvent) => (s.width.value = e.nativeEvent.layout.width) };
}

const tick = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

/** The full swipe's eye on the row (useFullSwipe), beside the left action of Beskeder and Notifikationer.
 *  One per row even with `both`: the two sides share `s`, and two watchers would undo each other's line. */
export function FullSwipeWatch({ s, x, methods, both = false }: { s: ReturnType<typeof useFullSwipe>["s"]; x: SharedValue<number>; methods: SwipeableMethods; both?: boolean }) {
  // The action, and the close once more from JS (OSO-1289). The two pans end
  // in events of their own and this reaction runs in the microtask after
  // ours, so it can close the row BEFORE the swipeable's own release, which
  // then opens it at the button, now showing the flipped action ("Ulæst" on
  // a row just read). A close sent from JS always lands after both releases.
  const done = useCallback(() => {
    s.run();
    methods.close();
  }, [s, methods]);
  useAnimatedReaction(
    () => ({ down: s.down.value, over: s.width.value > 0 && (both ? Math.abs(x.value) : x.value) > s.width.value * FULL_SWIPE }),
    (now, was) => {
      if (now.down) {
        if (!was?.down) s.grow.value = 0;
        if (now.over === s.past.value) return;
        s.past.value = now.over;
        s.grow.value = withTiming(now.over ? 1 : 0, { duration: 150, reduceMotion: ReduceMotion.System });
        runOnJS(tick)();
      } else if (s.past.value) {
        // Let go past the line: the row closes from here, in one motion, not
        // first back to the button (the swipeable's own release, just before).
        s.past.value = false;
        methods.close();
        runOnJS(done)();
      }
    },
    [s, x, methods, done, both],
  );
  return null;
}

/** A swipe row's action, revealed as the row slides — the inbox's, and the notification list's.
    Gesture handler's Pressable, not React Native's: on Android the swipeable's
    hidden right-hand panel (opacity 0, on top) still takes React Native's
    touches, so a tap on a left action ("Ulæst") never arrived (OSO-1044).
    Gesture handler skips a see-through view.
    THE COLOUR SPANS THE OPEN SIDE AND NO MORE (OSO-1191): nothing is drawn
    under the row, so a see-through row never shows the action through it, as
    it did while the close's spring settled. `progress` × the action's width
    is the row's translation (the swipeable drives both, alike), past the
    button too. `grow` (the full swipe of Beskeder and Notifikationer): the icon rides the row's edge, on either side. */
type SwipeTone = "primary" | "danger" | "neutral";
/** Each swipe's fill and the ink it carries, as Button's looks: dark mode's
 *  primary is a light fill that white text failed on (2–3:1). */
const SWIPE_LOOK: Record<SwipeTone, (t: Theme) => { fill: string; ink: string }> = {
  primary: (t) => ({ fill: t.primarySolid, ink: t.onPrimarySolid }),
  danger: (t) => ({ fill: t.dangerSolid, ink: t.onDanger }),
  neutral: () => ({ fill: "#4b5563", ink: "#ffffff" }), // gray-600: white on it 7.6:1
};

export function SwipeAction({ t, progress, side, tone, icon, label, onPress, grow }: { t: Theme; progress: SharedValue<number>; side: "left" | "right"; tone: SwipeTone; icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; grow?: SharedValue<number> }) {
  const { fill: color, ink } = SWIPE_LOOK[tone](t);
  const open = useAnimatedStyle(() => ({ width: Math.max(0, progress.value) * ACTION_W }));
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.6, 1], [0, 0.8, 1]),
    transform: [{ translateX: grow ? (side === "left" ? 1 : -1) * grow.value * Math.max(0, progress.value - 1) * ACTION_W : 0 }, { scale: interpolate(progress.value, [0, 1], [0.7, 1], "clamp") }],
  }));
  return (
    <GesturePressable onPress={onPress} style={styles.action}>
      <Animated.View style={[styles.open, side === "left" ? { left: 0, alignItems: "flex-start" } : { right: 0, alignItems: "flex-end" }, { backgroundColor: color }, open]}>
        <Animated.View style={[styles.actionInner, style]}>
          <Ionicons name={icon} size={22} color={ink} />
          <Text style={[styles.actionLabel, { color: ink }]}>{label}</Text>
        </Animated.View>
      </Animated.View>
    </GesturePressable>
  );
}

const ACTION_W = 96;

const styles = StyleSheet.create({
  requestsRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: GUTTER, paddingVertical: 12 },
  requestsIcon: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  countPill: { minWidth: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  // `paddingRight`: the ⋮'s room on every row (`RowMenu`).
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: GUTTER, paddingRight: ROW_MENU_ROOM, paddingVertical: 10 },
  box: { marginHorizontal: CARD_INSET, marginBottom: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  rowText: { flex: 1, gap: 2 },
  rowLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  name: { fontSize: 16, fontWeight: "700", flexShrink: 1 },
  time: { fontSize: 13 },
  preview: { fontSize: 14.5, lineHeight: 19 },
  empty: { alignItems: "center", gap: 10, paddingHorizontal: 40, paddingTop: 80 },
  emptyTitle: { fontSize: 17, fontWeight: "600", textAlign: "center" },
  sectionLabel: { fontSize: 13, fontWeight: "700", letterSpacing: 0.4, textTransform: "uppercase", marginHorizontal: CARD_INSET + 4, marginTop: 12, marginBottom: 6 },
  searchNote: { alignItems: "center", gap: 10, paddingHorizontal: 40, paddingVertical: 24 },
  action: { justifyContent: "center", width: ACTION_W },
  actionInner: { alignItems: "center", width: ACTION_W, gap: 3 },
  open: { position: "absolute", top: 0, bottom: 0, justifyContent: "center", overflow: "hidden" },
  actionLabel: { fontSize: 12, fontWeight: "600" },
});
