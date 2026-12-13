import { useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useIsFocused, useNavigation, useRouter } from "expo-router";
import { createElement, isValidElement, Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";

import { openComposer } from "../compose/openComposer";
import { DocumentsTab } from "../documents/DocumentsTab";
import { GroupEventsTab } from "../events/EventList";
import { Avatar } from "../ui/Avatar";
import { useApi, useConversation } from "../dm/hooks";
import { isMuted } from "../dm/format";
import { useTheme, type Theme } from "../ui/theme";
import { EmojisTab } from "../group/EmojisTab";
import { GalleryTab } from "../group/GalleryTab";
import { GroupAbout } from "../group/GroupAbout";
import { GroupHeader } from "../group/GroupHeader";
import { groupPostsKey, useGroup, useGroupChat, useGroupPosts, useVisibleCards, VIEWABILITY } from "../group/hooks";
import { followedGroupsKey } from "../groups/hooks";
import { FEED_SORTS, feedSortLabel } from "../../../next-app/lib/feedSort";
import { useOrder } from "../post/useOrder";
import groupsWeb from "../../../next-app/lib/i18n/messages/groups";
import { SortButton } from "../ui/SortButton";
import { MembersTab } from "../group/MembersTab";
import { SubGroupsTab } from "../group/SubGroupsTab";
import { SuspensionNotice } from "../group/SuspensionNotice";
import { rowTabs, tabsFor, type GroupTab } from "../group/tabs";
import { useChatSeen } from "../group/chatSeen";
import { groupChatMark } from "../../../next-app/lib/groupChatMark";
import { TabList, TabListHost, useRefresh, type TabListSpec, type TabProps } from "../group/ui";
import { PostCard } from "../post/PostCard";
import type { Group, UserSummary } from "../post/types";
import { useShell } from "../shell/Shell";
import { useCardActions } from "./useCardActions";
import { Ionicons } from "../ui/icons";
import { ThreadScreen } from "../dm/ThreadScreen";
import { LeaveGroupChatButton } from "../dm/LeaveGroupChatButton";
import dm from "../i18n/messages/dm";
import dmsWeb from "../../../next-app/lib/i18n/messages/dms";
import { stackHref } from "../shell/routes";
import { StackTabContext } from "../shell/WebScreen";
import { TabRow, type RowMemory } from "../ui/TabRow";
import { markTap } from "../loadClock";
import { HidingHeader, useHidingScroll } from "../ui/HidingHeader";
import { GroupTile, ROW_TILE_SIZE } from "../groups/GroupTile";
import { PAGE_HEADER_H, PageHeader } from "../ui/PageHeader";
import { useOffline } from "../auth/AuthProvider";
import { Text } from "../ui/Text";
import { useT } from "../i18n";
import m from "../i18n/messages/group";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { LoadFailed } from "../ui/LoadFailed";

/**
 * The tabs that are a list of their own under the header (Opslag and Om are
 * drawn here). Not Chat: a thread is a list of its own, upside down, with its
 * composer under it — drawn by the page beside the one list (`ChatBody`).
 */
// Memoised: a tab hands its list to the page, which draws again — the tab
// must not draw again for that, or it would hand it over again, endlessly.
const TAB_BODIES: Record<Exclude<GroupTab, "chat">, ComponentType<TabProps>> = {
  opslag: memo((p: TabProps) => <PostsBody {...p} />),
  om: memo((p: TabProps) => <AboutBody {...p} />),
  begivenheder: memo(GroupEventsTab),
  medlemmer: memo(MembersTab),
  medier: memo(GalleryTab),
  dokumenter: memo(DocumentsTab),
  undergrupper: memo(SubGroupsTab),
  emojis: memo(EmojisTab),
};

/**
 * THE NATIVE GROUP PAGE (spec 2026-09-24 §1 Group page, 2026-09-25 §2.5):
 * header, a row of tab chips, then the tab — Opslag (native cards, pinned
 * first with "Fastgjort"), Om, or one of the others, each a list whose header
 * is this same header. `tab` is where it opened (`/grupper/{slug}/{tab}`);
 * the chips switch in place.
 *
 * No header above it: the card names the group, and the header said it a
 * second time (Thea, 2026-10-07). The page keeps clear of the phone's clock
 * itself, as a tab's root does. The way back is the round "‹" over the cover,
 * and the pop-in header's (OSO-1552), besides the swipe and Android's back.
 */
export function GroupScreen(props: { slug: string; tab: GroupTab }) {
  const navigation = useNavigation();
  const { data: group } = useGroup(props.slug);
  // Until the group is there (loading, failed, not found), the stack's bar
  // and its "‹" stay: there is no cover to carry one (OSO-1552).
  const loaded = !!group;
  useLayoutEffect(() => {
    navigation.setOptions({ headerShown: !loaded });
  }, [navigation, loaded]);
  // No top bar: on the way back up a header with the "‹" and the group's name (Thea, 2026-10-14).
  return (
    <HidingHeader popIn height={PAGE_HEADER_H} header={<PageHeader back title={group?.name} />}>
      <GroupPage {...props} />
    </HidingHeader>
  );
}

function GroupPage({ slug, tab: initialTab }: { slug: string; tab: GroupTab }) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const { dockSpace } = useShell();
  const scroll = useHidingScroll();
  const query = useGroup(slug);
  const offline = useOffline();
  const group = query.data;
  const [picked, setPicked] = useState<GroupTab>(initialTab);
  // ONE CLOCK FROM THE TAP: opening the group and taking a tab start the wait
  // that every loader on the screen counts from (`loadClock`), so the group's
  // loader and its posts' are one.
  useState(() => markTap());
  const pick = (key: GroupTab) => {
    markTap();
    setPicked(key);
  };
  /**
   * THE GROUP'S OWN CHAT, A TAB RIGHT AFTER OPSLAG (group chat opt-in): the
   * thread itself, drawn here under the group's header. Being in the group
   * never seats you in it: a member who has not joined reads along, with
   * "Deltag i chatten" where the composer would be. The tab says what waits
   * there (`groupChatMark`, as the web's): the unread count for a member who
   * JOINED and listens, a quiet dot for one who reads along or muted it.
   */
  const member = group?.viewerMembership?.status === "active";
  const groupChat = useGroupChat(slug, member);
  const chatId = groupChat.data?.conversationId ?? 0;
  // Polled while the group is in front only: a screen kept under another, or
  // on another tab's stack, would otherwise ask once a minute for good.
  const focused = useIsFocused();
  const chatQuery = useConversation(chatId, { refetchMs: focused ? 60_000 : undefined });
  const chatConversation = chatQuery.data;
  const chatSeen = useChatSeen(chatId);
  const chatMark = chatConversation ? groupChatMark(chatConversation, isMuted(chatConversation), chatSeen) : { unread: 0, fresh: false };
  // Only an offered tab shows: a link to a hidden one (or to Undergrupper on a
  // sub-group) lands on the first — Opslag, or Om for a reader who may not see
  // the content.
  const offered = group ? rowTabs(tabsFor(group), chatId > 0) : [];
  // A link to the Chat tab (the opt-in notice) waits for the chat's own read
  // before it falls back to the first tab.
  const chatComing = picked === "chat" && member && groupChat.isLoading;
  const tab: GroupTab = !group || chatComing || offered.some((x) => x.key === picked) ? picked : offered[0].key;
  // ...and stays there: a tab offered later (a setting changed, a refetch)
  // must not pull the reader away on its own. Not while the content is closed
  // to them — joining is what should bring them to the posts. Nor on a STALE
  // cached document: the fresh one may offer the tab a link asked for.
  if ((query.isFetchedAfterMount || !query.isStale) && group?.can.readContent && tab !== picked) setPicked(tab);
  const rowMemory = useRef<RowMemory>({ scroll: 0, bar: null });
  const showPosts = !!group && tab === "opslag";

  // The unread badge clears by an ACT (the web's GroupLayoutClient): once per
  // mount, for an active member with something unread, when the posts show.
  // Not an admin of a group above, who has no membership here (OSO-1528).
  const stamped = useRef(false);
  const canStamp =
    showPosts &&
    group?.viewerMembership?.status === "active" &&
    !group.viewerMembership.isInherited &&
    group.unreadCount > 0;
  useEffect(() => {
    if (!canStamp || stamped.current) return;
    stamped.current = true;
    api.updateMembership(slug, { hasVisited: true }).catch(() => {});
  }, [canStamp, api, slug]);
  // OSO-1524: a follower's own count under Følger clears the same way.
  const qc = useQueryClient();
  const followStamped = useRef(false);
  const canStampFollow = showPosts && !!group?.isFollowing && group.unreadCount > 0;
  useEffect(() => {
    if (!canStampFollow || followStamped.current) return;
    followStamped.current = true;
    // Its row under Følger drops its count once the stamp is in.
    api.followVisited(slug).then(() => qc.invalidateQueries({ queryKey: followedGroupsKey }), () => {});
  }, [canStampFollow, api, slug, qc]);

  // Back from a web page pushed from here (Administrer, a tab's web action):
  // what it changed — the header, the badge, the tabs — shows.
  const returned = useRef(false);
  const latest = useRef(query);
  latest.current = query;
  // The chat's tab too: its poll stops out of sight, and a new interval only
  // starts a timer, so the dot or count would be a minute late on return.
  const latestChat = useRef({ id: chatId, query: chatQuery });
  latestChat.current = { id: chatId, query: chatQuery };
  useFocusEffect(
    useCallback(() => {
      if (!returned.current) {
        returned.current = true;
        return;
      }
      void latest.current.refetch();
      if (latestChat.current.id) void latestChat.current.query.refetch();
    }, []),
  );

  // The shown tab's list, as it describes it (TabList); one list draws them all.
  const [spec, setSpec] = useState<TabListSpec | null>(null);
  // A list's viewability callback cannot change while it runs: one that asks the tab's.
  const viewable = useRef(spec?.onViewableItemsChanged);
  viewable.current = spec?.onViewableItemsChanged;
  const onViewableItemsChanged = useCallback<NonNullable<TabListSpec["onViewableItemsChanged"]>>((info) => viewable.current?.(info), []);

  // The Chat tab has no list under the page's pop-in bar: the bar goes, as at
  // the top, or one popped in on Opslag would stay over the compact header.
  const { atTop } = scroll;
  useEffect(() => {
    if (tab === "chat") atTop?.();
  }, [tab, atTop]);

  if (!group) {
    // Nothing for a second, then the loader, where the group will start.
    if (query.isLoading && !offline) {
      return (
        <View style={{ flex: 1, backgroundColor: t.bg }}>
          <Loader />
        </View>
      );
    }
    return (
      <LoadFailed
        error={query.error}
        onRetry={() => query.refetch()}
        failed={{ title: tm.loadFailed, text: tm.checkInternet }}
        answers={{ 404: { title: tm.notFound, text: tm.linkOutdated } }}
        background={t.bg}
      />
    );
  }

  // The tab row keeps its sideways scroll between the two headers (`rowMemory`).
  const tabRow = (
    <View style={styles.tabRow}>
      <TabRow<GroupTab>
        tabs={offered.map(({ key }) => ({ key, label: tm.tab(key), ...(key === "chat" ? { badge: chatMark.unread, dot: chatMark.fresh, dotLabel: tm.chatNew } : {}) }))}
        active={tab}
        onPick={pick}
        memory={rowMemory}
        ground={t.ground}
      />
    </View>
  );

  if (tab === "chat") {
    // A COMPACT HEADER OVER THE CHAT: the thread does not scroll the page, so
    // the cover and the card stood over it for good, nearly half the phone,
    // and with the keyboard up little of the thread was left. Here the bar
    // the page pops in on the way up elsewhere — "‹", the group's picture and
    // name, the page's heading — then the tabs; a suspension still says why
    // there is no composer. Not animated: a tab switch is too frequent for it.
    return (
      <View style={{ flex: 1, backgroundColor: t.ground }}>
        <PageHeader
          back
          title={group.name}
          leading={<GroupTile id={group.id} name={group.name} cover={group.coverSquareUrl2x ?? group.coverImageUrl} size={ROW_TILE_SIZE} fade />}
        />
        <SuspensionNotice group={group} />
        {tabRow}
        {chatId ? <ChatBody slug={slug} id={chatId} /> : <Loader />}
      </View>
    );
  }

  // The group card and the tab row: the top of the one list, drawn once.
  const header = (
    <View style={{ backgroundColor: t.ground }}>
      <GroupHeader
        group={group}
        routeRef={slug}
        onOpenMembers={offered.some((x) => x.key === "medlemmer") ? () => pick("medlemmer") : undefined}
        back
      />
      <SuspensionNotice group={group} />
      {tabRow}
    </View>
  );

  const Body = TAB_BODIES[tab]!;
  // A grid (Galleri) is drawn as rows of its columns: the one list cannot change its column count.
  const columns = spec?.numColumns ?? 1;
  const data: readonly unknown[] = spec?.data ? (columns > 1 ? chunk(Array.from(spec.data as ArrayLike<unknown>), columns) : (spec.data as readonly unknown[])) : [];
  const extra = spec?.ListHeaderComponent;
  return (
    <TabListHost.Provider value={setSpec}>
      {/* The shown tab: it describes its list and draws what is not in it (a lightbox, a sheet). */}
      <Body key={tab} group={group} header={null} refreshGroup={query.refetch} />
      <FlatList
        style={{ flex: 1, backgroundColor: t.ground }}
        ref={scroll.ref}
        onScroll={scroll.onScroll}
        scrollEventThrottle={scroll.scrollEventThrottle}
        // A tap in a sheet opened from the page (Send som besked) acts on the first tap, not only closes the keyboard (OSO-1468).
        keyboardShouldPersistTaps="handled"
        // A tab that searches (Medlemmer, Undergrupper, Emojis, Dokumenter) closes the keyboard on a drag (OSO-1472).
        keyboardDismissMode={spec?.keyboardDismissMode}
        // The floating dock covers the bottom; the last row scrolls clear of it.
        contentContainerStyle={{ paddingBottom: dockSpace }}
        data={data}
        extraData={spec}
        keyExtractor={(item, index) =>
          columns > 1 ? `row-${index}` : spec?.keyExtractor ? spec.keyExtractor(item as never, index) : String(index)
        }
        renderItem={(info) =>
          !spec?.renderItem ? null : columns > 1 ? (
            <View style={[styles.gridRow, spec.columnWrapperStyle]}>
              {(info.item as unknown[]).map((cell, i) => (
                <Fragment key={i}>{spec.renderItem!({ ...info, item: cell, index: info.index * columns + i })}</Fragment>
              ))}
            </View>
          ) : (
            spec.renderItem(info as never)
          )
        }
        ListHeaderComponent={
          <>
            {header}
            {isValidElement(extra) ? extra : extra ? createElement(extra as ComponentType) : null}
          </>
        }
        ListFooterComponent={spec?.ListFooterComponent}
        ListEmptyComponent={spec?.ListEmptyComponent}
        ItemSeparatorComponent={spec?.ItemSeparatorComponent}
        onEndReached={spec?.onEndReached}
        onEndReachedThreshold={spec?.onEndReachedThreshold}
        refreshControl={spec?.refreshControl}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
      />
    </TabListHost.Provider>
  );
}

const chunk = <T,>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

/**
 * Chat: the group's own chat under the tab row (group chat opt-in) — the
 * thread as Beskeder draws it, its composer (or "Deltag i chatten") above the
 * dock, which this page keeps. Over it one bar, the same in both states so
 * the thread does not move: how many are in it (the web's words), and once
 * seated "Forlad chatten" in view and a "…" to Om samtalen on this stack —
 * mute, "Forlad chatten" too — and back here. The group's page has no
 * navigation bar to put the "…" in.
 */
function ChatBody({ slug, id }: { slug: string; id: number }) {
  const t = useTheme();
  const tdm = useT(dm);
  const tdw = useT(dmsWeb);
  const router = useRouter();
  const stack = useContext(StackTabContext);
  const { dockSpace } = useShell();
  const { data: conversation } = useConversation(id);
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[styles.chatBar, { borderBottomColor: t.border }]}>
        <Text style={[styles.chatCount, { color: t.muted }]}>
          {conversation ? tdw.participantCount(conversation.participantCount) : ""}
        </Text>
        {conversation && !conversation.preview && (
          <View style={styles.chatEnd}>
            <LeaveGroupChatButton conversation={conversation} />
            <Pressable
              onPress={() => router.push(stackHref(stack, `/grupper/${encodeURIComponent(slug)}/om-chatten`) as never)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={tdm.aboutConversation}
              style={styles.chatMenu}
            >
              <Ionicons name="ellipsis-horizontal-circle" size={26} color={t.primary} />
            </Pressable>
          </View>
        )}
      </View>
      <ThreadScreen id={id} embedded inGroupTab bottomInset={dockSpace} />
    </View>
  );
}

/** Opslag: the group's posts, newest activity first, with the write row on top. */
const PostsBody = memo(function PostsBody({ group, refreshGroup }: TabProps) {
  const t = useTheme();
  const tm = useT(m);
  const tg = useT(groupsWeb);
  const order = useOrder((s) => groupPostsKey(group.slug, s));
  const posts = useGroupPosts(group.slug, true, order.sort);
  // A post bumped between two page reads can be on both; it shows once.
  const rows = [...new Map((posts.data?.pages.flatMap((p) => p.rows) ?? []).map((p) => [p.id, p])).values()];
  const cards = useVisibleCards();
  const nav = useCardActions();
  const refreshControl = useRefresh(refreshGroup, posts.refetch);
  // Nothing for a second, then the loader; the posts fade in when they come.
  const gate = useLoadGate(!posts.isLoading && !order.waiting(posts));
  // Back from a web page: the posts too, while only their first page is loaded (as the polling).
  const returned = useRef(false);
  const latest = useRef(posts);
  latest.current = posts;
  useFocusEffect(
    useCallback(() => {
      if (!returned.current) {
        returned.current = true;
        return;
      }
      if (latest.current.data?.pages.length === 1) void latest.current.refetch();
    }, []),
  );
  return (
    <TabList
      data={gate.show ? rows : []}
      keyExtractor={(p) => String(p.id)}
      ListHeaderComponent={
        <View style={[styles.listHead, { backgroundColor: t.ground }]}>
          {group.can.createPost && <WriteRow t={t} onPress={() => openComposer({ mode: "create", slug: group.slug })} />}
          {/* The order: 4 below the write row's box and 4 above the first post (as the web). */}
          <View style={[styles.sortRow, !group.can.createPost && styles.sortRowAlone]}>
            <SortButton look="plain" sort={order.sort} options={FEED_SORTS} onChange={order.choose} label={(s) => feedSortLabel(tg, s)} name={tg.sortPostsBy} />
          </View>
        </View>
      }
      renderItem={({ item }) => (
        <Arrive fade={gate.fade}>
          <PostCard post={item} showPinned active={cards.isActive(item.id)} {...nav} />
        </Arrive>
      )}
      ItemSeparatorComponent={PostGap}
      ListFooterComponent={
        !gate.show ? (
          <Loader />
        ) : posts.isFetchingNextPage ? (
          <Loader fill={false} label={tm.loadingMorePosts} />
        ) : posts.isError && rows.length === 0 ? (
          <Text style={[styles.muted, styles.footer, { color: t.muted }]}>{tm.postsLoadFailed}</Text>
        ) : !posts.hasNextPage ? (
          <WelcomeCard group={group} t={t} />
        ) : null
      }
      onEndReached={() => posts.hasNextPage && !posts.isFetchingNextPage && posts.fetchNextPage()}
      onEndReachedThreshold={1.5}
      refreshControl={refreshControl}
      {...cards.listProps}
    />
  );
});

/** Om: the group's own page (or, closed to the reader, why). */
const AboutBody = memo(function AboutBody({ group, refreshGroup }: TabProps) {
  const t = useTheme();
  const refreshControl = useRefresh(refreshGroup);
  return (
    <TabList
      data={[]}
      renderItem={() => null}
      refreshControl={refreshControl}
      ListHeaderComponent={
        <>
          {!group.can.readContent && <PrivateNotice group={group} t={t} />}
          <GroupAbout group={group} />
        </>
      }
    />
  );
});



const NO_AVATAR = { small: "", medium: "", large: "" };

/** "Lav et nyt opslag i gruppen" above the posts — the only way to post in the app (spec: no composer in the home feed). */
function WriteRow({ t, onPress }: { t: Theme; onPress: () => void }) {
  const { me } = useShell();
  const tm = useT(m);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={tm.newPostInGroup} style={styles.write}>
      <Avatar user={me ? { id: me.id as UserSummary["id"], name: me.name, avatar: me.avatar ?? NO_AVATAR, isBot: false, nameVerified: !!me.verifiedName } : null} size={36} />
      <View style={[styles.writeField, { borderColor: t.border, backgroundColor: t.card }]}>
        {/* "Write new", as Beskeder's new-message button. */}
        <Ionicons name="create-outline" size={18} color={t.muted} />
        <Text style={{ flex: 1, color: t.muted, fontSize: 15, fontWeight: "400", paddingVertical: 8 }}>
          {tm.newPostInGroup}
        </Text>
      </View>
    </Pressable>
  );
}

/** The web's "Privat gruppe" card, over Om, for a reader who may not see the posts. */
function PrivateNotice({ group, t }: { group: Group; t: Theme }) {
  const pending = group.viewerMembership?.status === "pending";
  const tm = useT(m);
  return (
    // Not one merged element: that would lose the title's heading role (WCAG 1.3.1). The lock is decoration.
    <View style={[styles.notice, { backgroundColor: t.surface }]}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Ionicons name="lock-closed-outline" size={28} color={t.subtle} />
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
        {tm.privateNoticeTitle}
      </Text>
      <Text style={[styles.muted, { color: t.muted }]}>{pending ? tm.requestReceived : tm.requestAccess}</Text>
    </View>
  );
}

/** The web's GroupWelcomeCard: under the oldest post, and all there is in a group nobody has posted in. */
function WelcomeCard({ group, t }: { group: Group; t: Theme }) {
  const tm = useT(m);
  return (
    <View style={[styles.welcome, { borderColor: t.cardBorder, backgroundColor: t.card }]} accessible accessibilityLabel={tm.welcomeFrom(group.name)}>
      <Text style={{ color: t.muted, fontSize: 12, fontWeight: "500" }}>{tm.welcomeLabel}</Text>
      <Text style={[styles.title, { color: t.text, textAlign: "left" }]}>{tm.welcomeTo(group.name)}</Text>
      <Text style={[styles.muted, { color: t.text, textAlign: "left" }]}>{group.welcomeGreeting ?? tm.welcomeDefault}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 17, fontWeight: "600", textAlign: "center" },
  muted: { fontSize: 14, fontWeight: "400", textAlign: "center", lineHeight: 20 },
  tabRow: { paddingHorizontal: CARD_INSET, marginTop: 8 },
  gap: { height: 8 },
  gridRow: { flexDirection: "row" },
  listHead: { marginBottom: 4 },
  // Right under the write row (its 4 below its box) and the list head's 4 below: the same gap either side.
  sortRow: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: CARD_INSET },
  sortRowAlone: { marginTop: 12 },
  footer: { paddingVertical: 24 },
  // As tall with the "…" as without it: the thread under it stays where it is.
  chatBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48, paddingLeft: CARD_INSET + GUTTER, paddingRight: CARD_INSET, paddingVertical: 2, borderBottomWidth: StyleSheet.hairlineWidth },
  chatCount: { fontSize: 13 },
  chatEnd: { flexDirection: "row", alignItems: "center", gap: 4 },
  chatMenu: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  write: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 12, paddingBottom: 4, minHeight: 52 },
  writeField: { flex: 1, minHeight: 40, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 8 },
  notice: { marginTop: 16, marginHorizontal: CARD_INSET, padding: 20, borderRadius: 12, alignItems: "center", gap: 6 },
  welcome: { marginVertical: 12, marginHorizontal: CARD_INSET, paddingVertical: 16, paddingHorizontal: GUTTER, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, gap: 6 },
});

// A component of its own, not an arrow in the list's props: a new arrow each
// render is a new component, and the list rebuilt every gap on every render
// (seen switching group tabs, 2026-10-07).
function PostGap() {
  return <View style={styles.gap} />;
}
