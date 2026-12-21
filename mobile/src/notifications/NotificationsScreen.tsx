import * as Haptics from "../ui/haptics";
import { useIsFocused, useScrollToTop } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, FlatList, Pressable, StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { GroupAvatar } from "../ui/Avatar";
import { GroupTile } from "../groups/GroupTile";
import { Emoji } from "../post/Emoji";
import { FullSwipeWatch, SwipeAction, useFullSwipe } from "../dm/ConversationListScreen";
import { separatorLabel, timeAgo } from "../dm/format";
import { useTheme, type Theme } from "../ui/theme";
import { useShell } from "../shell/Shell";
import { ContextMenu, measureTarget, type ContextAction, type ContextTarget } from "../ui/ContextMenu";
import { HeaderIconButton } from "../ui/HeaderButtons";
import { HeaderSpace, HidingHeader, PullRefresh, type Scroll } from "../ui/HidingHeader";
import { PAGE_HEADER_H, PageHeader } from "../ui/PageHeader";
import { Text } from "../ui/Text";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { UnreadDot } from "../ui/UnreadDot";
import { useMinute } from "../ui/useMinute";
import { UnreadSwitch } from "../ui/UnreadSwitch";
import { notificationsOf, useDeleteNotification, useMarkAllNotificationsRead, useMarkNotification, useNotifications } from "./hooks";
import { actorRuns, sectioned, type Notification, type Row } from "./rows";
import { ShowLessSheet } from "./ShowLessSheet";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/notifications";
import common from "../i18n/messages/common";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Feather, Ionicons } from "../ui/icons";
import { LoadFailed } from "../ui/LoadFailed";
import { ROW_MENU_ROOM, RowMenu } from "../ui/RowMenu";
import { RequestAnswer } from "../contacts/RequestAnswer";

/** Notification settings — native (src/settings/NotificationSettings.tsx), pushed on this tab. */
const SETTINGS_PATH = "/indstillinger/notifikationer";

/**
 * The Notifikationer tab's root (OSO-803): the web's /notifikationer, native.
 * One row per (collapsed) notification — faces, the server's sentence, time
 * and quote, an unread tint and dot — in "I dag" / "Tidligere"
 * sections. A tap marks the row read and opens its `href` through the route
 * table: posts, groups and event discussions natively, the rest as web pages
 * pushed on this tab. Swipe right toggles read/unread, as in the DM inbox.
 */
export function NotificationsScreen() {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const shell = useShell();
  const focused = useIsFocused();
  // Alle / Ulæste (OSO-1280): the server's filter, so the list still pages.
  const [unreadOnly, setUnreadOnly] = useState(false);
  const query = useNotifications(focused, unreadOnly);
  const mark = useMarkNotification();
  const remove = useDeleteNotification();
  const markAll = useMarkAllNotificationsRead();
  const { openPath } = shell;
  // The long-press menu (OSO-822): one for the list, opened on a row.
  const [menu, setMenu] = useState<{ n: Notification; target: ContextTarget } | null>(null);
  const onMenu = useCallback((n: Notification, view: View | null) => measureTarget(view, (target) => setMenu({ n, target }), styles.box.borderRadius), []);
  // "Vis mig mindre som dette" (OSO-1640): the row its drawer is about.
  const [less, setLess] = useState<Notification | null>(null);
  // Once, here: a row that read the shell or auth contexts itself would
  // re-render the whole list on every /me poll.
  const onOpen = useCallback(
    (n: Notification) => {
      if (!n.isRead && n.can.markRead) mark(n, true);
      openPath(n.href);
    },
    [mark, openPath],
  );
  const now = useMinute(focused);
  const list = useRef<FlatList<Row>>(null);
  // A re-tap on the tab at its root scrolls to the top (a deeper stack pops first).
  useScrollToTop(list);
  // Its own flag: `isRefetching` is also every poll tick, and the spinner must not blink with it.
  const [pulling, setPulling] = useState(false);

  const notifications = useMemo(() => notificationsOf(query.data), [query.data]);
  const rows = useMemo(() => sectioned(notifications, new Date(now), { today: tm.today, earlier: tm.earlier }), [notifications, now, tm]);

  // The tab's page title, the web's (PageHeader), alike on every tab: fixed at
  // the top, it slides away while scrolling down and back on the way up (HidingHeader).
  const header = (
    <PageHeader title={tm.title}>
      {/* The web's "Marker alle som læst", there as on the web: while /me counts something unread. */}
      {!!shell.me?.badges.unreadNotificationCount && <HeaderIconButton icon="checkmark-done-outline" label={tm.markAllRead} onPress={markAll} />}
      {/* The profile card's gear (Feather "settings"): one gear in the app. */}
      <HeaderIconButton label={tm.settings} onPress={() => shell.openPath(SETTINGS_PATH)}>
        <Feather name="settings" size={21} color={t.primary} />
      </HeaderIconButton>
    </PageHeader>
  );

  // Nothing for a second, then the loader; the first rows fade in (`ui/Loading`).
  const gate = useLoadGate(!query.isLoading);
  // Alle / Ulæste, Beskeder's (`ui/UnreadSwitch`): over the loader, offline and a failed load too.
  const filter = <UnreadSwitch unreadOnly={unreadOnly} onChange={setUnreadOnly} label={tm.showLabel} />;
  const noneUnread = unreadOnly && gate.show && !query.isPlaceholderData && !!query.data && notifications.length === 0;
  useEffect(() => {
    if (noneUnread) AccessibilityInfo.announceForAccessibility(tm.noUnread);
  }, [noneUnread, tm]);
  const renderBody = (scroll: Scroll) => {
  let body;
  if (!gate.show) {
    body = (
      <>
        <HeaderSpace />
        {filter}
        <Loader label={tm.loading} />
      </>
    );
  } else if (query.error && !query.data) {
    // Only with nothing to show: a failed poll keeps the list it has. Offline
    // too (LoadFailed's OfflineState), in the empty list's place, as Beskeder.
    body = (
      <>
        <HeaderSpace />
        {filter}
        <LoadFailed error={query.error} onRetry={() => query.refetch()} failed={{ title: tm.loadFailed }} style={styles.center} />
      </>
    );
  } else {
    body = (
      <FlatList
        keyboardShouldPersistTaps="handled"
        ref={list}
        onScroll={scroll.onScroll}
        scrollEventThrottle={scroll.scrollEventThrottle}
        ListHeaderComponent={
          <>
            <HeaderSpace />
            {filter}
          </>
        }
        data={rows}
        keyExtractor={(r) => (r.kind === "header" ? `h-${r.title}` : String(r.n.id))}
        refreshControl={
          <PullRefresh
            refreshing={pulling}
            onRefresh={async () => {
              setPulling(true);
              await query.refetch();
              setPulling(false);
            }}
          />
        }
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) query.fetchNextPage();
        }}
        onEndReachedThreshold={0.5}
        // The shell's floating dock lies over the bottom of the list.
        contentContainerStyle={{ paddingBottom: shell.dockSpace }}
        ListEmptyComponent={
          <View style={styles.center}>
            <Ionicons name="notifications-outline" size={44} color={t.muted} />
            {/* Read out too, under Ulæste: it is the answer to pressing it (`noneUnread`). */}
            <Text style={[styles.emptyTitle, { color: t.text }]}>{unreadOnly ? tm.noUnread : tm.empty}</Text>
          </View>
        }
        ListFooterComponent={
          query.isFetchingNextPage ? <Loader fill={false} label={tm.loadingMore} /> : null
        }
        renderItem={({ item }) => (
          <Arrive fade={gate.fade}>
            {item.kind === "header" ? (
              <Text accessibilityRole="header" style={[styles.section, { color: t.text }]}>
                {item.title}
              </Text>
            ) : (
              <NotificationRow n={item.n} t={t} now={now} onOpen={onOpen} onMark={mark} onMenu={onMenu} />
            )}
          </Arrive>
        )}
      />
    );
  }
  return body;
  };

  return (
    <View style={[styles.root, { backgroundColor: t.ground }]}>
      <HidingHeader height={PAGE_HEADER_H} header={header} scrollRef={list}>
        {(scroll) => renderBody(scroll)}
      </HidingHeader>
      <ContextMenu
        target={menu?.target ?? null}
        actions={menu ? menuActions(menu.n, tm, tc) : []}
        onAction={(key) => {
          if (!menu) return;
          setMenu(null);
          if (key === "toggle") mark(menu.n, !menu.n.isRead);
          else if (key === "less") setLess(menu.n);
          else if (key === "delete") remove(menu.n);
        }}
        onClose={() => setMenu(null)}
      />
      {less && <ShowLessSheet key={less.id} n={less} onClose={() => setLess(null)} onSeeAll={() => openPath(SETTINGS_PATH)} />}
    </View>
  );
}

/** A row's long-press menu: read ↔ unread where the server allows it, "Vis mig mindre som dette" where it has options (OSO-1640), and delete. */
function menuActions(n: Notification, tm: (typeof m)["da"], tc: (typeof common)["da"]): ContextAction[] {
  return [
    ...(n.isRead || n.can.markRead
      ? [{ key: "toggle", label: n.isRead ? tc.markUnread : tc.markRead, icon: n.isRead ? "mail-unread-outline" : "mail-open-outline" } as const]
      : []),
    ...(n.can.muteOptions ? [{ key: "less", label: tm.showLess, icon: "remove-circle-outline" } as const] : []),
    ...(n.can.delete ? [{ key: "delete", label: tm.delete, icon: "trash-outline", destructive: true } as const] : []),
  ];
}

type RowProps = {
  n: Notification;
  t: Theme;
  now: number;
  onOpen: (n: Notification) => void;
  onMark: (n: Notification, read: boolean) => void;
  onMenu: (n: Notification, view: View | null) => void;
};

const NotificationRow = memo(function NotificationRow({ n, t, now, onOpen, onMark, onMenu }: RowProps) {
  const locale = useLocale();
  const tc = useT(common);
  const swipe = useRef<SwipeableMethods>(null);
  const row = useRef<View>(null);
  const unread = !n.isRead;
  // Read → unread is always offered (as the web's envelope button); unread →
  // read only where the server's own predicate allows the write.
  const canToggle = unread ? n.can.markRead : true;
  // Anything in the menu: read ↔ unread, Vis mig mindre som dette (OSO-1640), delete.
  const hasMenu = canToggle || n.can.delete || !!n.can.muteOptions;
  // "{navn} vil gerne være din kontakt": answered here, Accepter / Afvis under the sentence (D6). Not on
  // several rolled into one row (R17): one pair of buttons cannot answer them all; the row opens Kontakter.
  const requestId = n.notificationType === "contact_request" && n.uniqueActorCount <= 1 ? n.template.params.contactRequestId : undefined;

  const toggle = (fullSwipe = false) => {
    if (!fullSwipe) {
      swipe.current?.close();
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
    onMark(n, unread);
  };
  // The full swipe, as Beskeder's (OSO-1191, Niels 2026-10-27: the two behave alike).
  const full = useFullSwipe(() => toggle(true), canToggle);

  return (
    <GestureDetector gesture={full.gesture}>
      {/* The full swipe's own pan needs a view of its own: the swipeable's root is a detector already. */}
      <View>
        <ReanimatedSwipeable
          ref={swipe}
          simultaneousWithExternalGesture={full.gesture}
          friction={1.6}
          // Past the button the row follows the finger one to one, so the full swipe is within reach.
          overshootFriction={1 / 1.6}
          leftThreshold={60}
          rightThreshold={60}
          // Each notification a white box on the grey page, as Beskeder and Mine
          // grupper (Thea, 2026-10-08); a swipe shows its action behind the box.
          containerStyle={[styles.box, { borderColor: t.cardBorder }]}
          // Read ↔ unread on both sides, as there is nothing else to swipe to (Niels, OSO-1624);
          // one watcher, beside the left action, sees the full swipe either way.
          renderLeftActions={
            canToggle
              ? (p, x, methods) => (
                  <><SwipeAction t={t} progress={p} side="left" tone="primary" icon={unread ? "mail-open-outline" : "mail-unread-outline"} label={unread ? tc.read : tc.unread} onPress={() => toggle()} grow={full.s.grow} /><FullSwipeWatch s={full.s} x={x} methods={methods} both /></>
                )
              : undefined
          }
          renderRightActions={
            canToggle
              ? (p) => <SwipeAction t={t} progress={p} side="right" tone="primary" icon={unread ? "mail-open-outline" : "mail-unread-outline"} label={unread ? tc.read : tc.unread} onPress={() => toggle()} grow={full.s.grow} />
              : undefined
          }
        >
          {/* One box: the row's press, and beside it the ⋮ (a press in a press is none). */}
          <View>
          <Pressable
            ref={row}
            onLayout={full.onLayout}
            onPress={() => onOpen(n)}
            onLongPress={hasMenu ? () => onMenu(n, row.current) : undefined}
            android_ripple={{ color: t.surface2 }}
            accessibilityRole="link"
            accessibilityLabel={[unread ? tc.unread : null, n.text, n.excerpt ? `“${n.excerpt}”` : null, separatorLabel(n.createdAt, locale, new Date(now))].filter(Boolean).join(". ")}
            accessibilityActions={[
              ...(canToggle ? [{ name: "toggle", label: unread ? tc.markRead : tc.markUnread }] : []),
              ...(hasMenu ? [{ name: "longpress", label: tc.moreActions }] : []),
            ]}
            onAccessibilityAction={(e) => (e.nativeEvent.actionName === "toggle" ? toggle() : e.nativeEvent.actionName === "longpress" && onMenu(n, row.current))}
            // Høj kontrast: unread is a bar too, not the ground alone (OSO-1245);
            // its room kept on every row, so a row does not shift when read.
            style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : unread ? t.unreadRow : t.card }, t.contrast && { borderLeftWidth: 4, borderLeftColor: unread ? t.primary : "transparent" }]}
          >
            <Faces n={n} t={t} />
            <View style={styles.rowText}>
              {/* The name bold, the rest regular, read or not (OSO-968): unread is the ground, the dot and the time. */}
              {/* A closed report may carry Theta's reply, which is read here and nowhere else: shown whole. */}
              <Text numberOfLines={n.notificationType === "content_report_resolved" || n.notificationType === "group_report_resolved" ? undefined : 4} style={[styles.sentence, { color: t.text, fontWeight: "400" }]}>
                {actorRuns(n).map((r, i) =>
                  r.bold ? (
                    <Text key={i} style={{ fontWeight: "600" }}>
                      {r.text}
                    </Text>
                  ) : (
                    r.text
                  ),
                )}
              </Text>
              <View style={styles.meta}>
                <Text style={[styles.time, { color: unread ? (t.contrast ? t.text : t.primary) : t.muted, fontWeight: unread ? "600" : "400" }]}>{timeAgo(n.createdAt, locale, now)}</Text>
                {!!n.excerpt && (
                  <Text numberOfLines={1} style={[styles.excerpt, { color: t.muted }]}>
                    “{n.excerpt}”
                  </Text>
                )}
              </View>
            </View>
            {/* The dot's room is kept when read: marking read or unread changes the
                dot, the ground and the weight — never the row's size. Read ↔ unread
                is the swipe and the long-press menu; no envelope (OSO-960). */}
            <UnreadDot unread={unread} color={t.unreadDot} />
          </Pressable>
          {/* The ⋮ (OSO-1339, WCAG 2.5.1): one tap opens what the swipe and the
              hold offer — read ↔ unread, Vis mig mindre som dette, delete. Its room
              is kept on every row (`styles.row`'s right padding), with or without anything in it. */}
          {hasMenu && (
            <RowMenu label={`${tc.moreActions}: ${n.text}`} onPress={() => onMenu(n, row.current)} />
          )}
          </View>
          {typeof requestId === "number" && n.actor && (
            <RequestAnswer
              requestId={requestId}
              userId={n.actor.id}
              name={n.actor.name ?? tc.unknown}
              style={[styles.answer, { backgroundColor: unread ? t.unreadRow : t.card }, t.contrast && { borderLeftWidth: 4, borderLeftColor: unread ? t.primary : "transparent" }]}
            />
          )}
        </ReanimatedSwipeable>
      </View>
    </GestureDetector>
  );
});

/**
 * The actor and one other, overlapped (the DM inbox's group face). Where no
 * person is named, the group's own square (a suspension, a rejected post: the
 * moderator never is, OSO-1152); a bell with no group either.
 */
function Faces({ n, t }: { n: Notification; t: Theme }) {
  if (!n.actor && n.otherActors.length === 0 && n.group) return <GroupTile id={n.group.id} name={n.group.name} cover={n.groupCoverImageUrl} size={FACE} />;
  if (!n.actor) {
    return (
      <View style={[styles.face, { backgroundColor: t.primaryMuted }]}>
        <Ionicons name="notifications" size={24} color={t.primary} />
      </View>
    );
  }
  const faces = <GroupAvatar users={[n.actor, ...n.otherActors]} size={FACE} />;
  if (!n.reactionEmojis?.length) return faces;
  return (
    <View>
      {faces}
      <Reactions emojis={n.reactionEmojis.slice(0, 3)} ground={n.isRead ? t.card : t.unreadRow} />
    </View>
  );
}

/**
 * What was reacted with, at the faces' lower corner (OSO-1590, the web's
 * `ReactionCluster`): newest first and on top, each on a disc of the row's
 * ground so it reads over a face. A custom emoji whose picture does not load
 * is left out.
 */
function Reactions({ emojis, ground }: { emojis: NonNullable<Notification["reactionEmojis"]>; ground: string }) {
  // The addresses that failed, not the emojis: a fresh signed address gets its chance.
  const [failed, setFailed] = useState<readonly string[]>([]);
  const shown = emojis.filter((e) => !e.url || !failed.includes(e.url));
  return (
    <View style={styles.reactions}>
      {shown.map((e, i) => (
        <View key={e.emoji} style={[styles.reaction, { backgroundColor: ground, zIndex: shown.length - i, marginLeft: i === 0 ? 0 : -6 }]}>
          <Emoji emoji={e.emoji} url={e.url} size={15} onError={e.url ? () => setFailed((f) => [...f, e.url!]) : undefined} />
        </View>
      ))}
    </View>
  );
}

const FACE = 52;

const styles = StyleSheet.create({
  root: { flex: 1 },
  section: { fontSize: 17, fontWeight: "600", paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 14, paddingBottom: 8 },
  // `paddingRight`: the ⋮'s room on every row (`RowMenu`).
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: GUTTER, paddingRight: ROW_MENU_ROOM, paddingVertical: 10, minHeight: 72 },
  box: { marginHorizontal: CARD_INSET, marginBottom: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  rowText: { flex: 1, gap: 3 },
  // Under the sentence, lined up with it (the face and the gap).
  answer: { paddingLeft: GUTTER + FACE + 12, paddingRight: ROW_MENU_ROOM, paddingBottom: 10 },
  sentence: { fontSize: 15, lineHeight: 20 },
  meta: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  time: { fontSize: 13 },
  excerpt: { fontSize: 13, flex: 1 },
  face: { width: FACE, height: FACE, borderRadius: FACE / 2, alignItems: "center", justifyContent: "center" },
  reactions: { position: "absolute", right: -6, bottom: -4, flexDirection: "row" },
  reaction: { width: 21, height: 21, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  center: { alignItems: "center", gap: 12, paddingHorizontal: 32, paddingTop: 80 },
  emptyTitle: { fontSize: 17, fontWeight: "600", textAlign: "center" },
});
