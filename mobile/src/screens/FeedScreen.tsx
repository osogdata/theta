import type { ViewToken } from "@shopify/flash-list";
import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PixelRatio, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp, useReducedMotion } from "react-native-reanimated";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { isSignedOut, useApi, useOnScreen } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { feedKey } from "../cachePolicy";
import { useOrder } from "../post/useOrder";
import { FEED_SORTS, feedSortLabel, type FeedSort } from "../../../next-app/lib/feedSort";
import { SortButton } from "../ui/SortButton";
import { freezeInstant, newPostCount } from "../feedOrder";
import { PostCard, type CardMemory, type OpenPostOptions } from "../post/PostCard";
import { carryBaseline } from "../../../next-app/lib/unreadBaseline";
import type { CardPost, FeedEntry } from "../post/types";
import { useShell } from "../shell/Shell";
import { Ionicons, SearchIcon } from "../ui/icons";
import { useOffline } from "../auth/AuthProvider";
import { Empty } from "../ui/Empty";
import { HiddenHeading, Text } from "../ui/Text";
import { useAnnounce } from "../ui/LiveText";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";

const wordmark = require("../../assets/wordmark.png");
import { ProfileNudge, UpdateCard, useAppUpdate, useFeedPrompts, WelcomeCard } from "./FeedPrompts";
import { WelcomePosts } from "./WelcomePosts";
import { useCardActions } from "./useCardActions";
import { useT } from "../i18n";
import m from "../i18n/messages/feed";
import groupsWeb from "../../../next-app/lib/i18n/messages/groups";
import search from "../i18n/messages/search";
import shellMessages from "../i18n/messages/shell";
import { EDGE } from "../ui/layout";
import { BAR_MID, GLYPH_INSET, HeaderRoundButton } from "../ui/HeaderButtons";
import { FeedbackBulb, FeedbackIntro, useIntroPending } from "../ui/FeedbackBulb";
import { HeaderSpace, HidingHeader, PullRefresh, type Scroll } from "../ui/HidingHeader";
import { FeedList, type FeedListRef } from "../ui/FeedList";
import { KeptPages, visit as visitTab } from "../ui/KeptPages";
import { LoadFailed } from "../ui/LoadFailed";
import { FEED_TABS_HEIGHT, FeedTabs, NewsTab, newsOn, type FeedTab } from "../experiments/news/NewsTab";
import { DOCK_GAP } from "../Dock";
import { ThetaNewsFeedCard } from "../thetaNews/FeedCard";
import { useThetaNewsTop } from "../thetaNews/hooks";


/** `fetchedAt`: when a network read delivered it, the poll's too. `readAt`: when the list itself was read (a first read, a refresh, the pill). */
type FeedPage = { entries: FeedEntry[]; nextCursor: string | null; fetchedAt: number; readAt?: number };
type Feed = InfiniteData<FeedPage, string | null>;

const DEFAULT_POLL_MS = 10_000;
/** How near its top (pt) a list counts as at it: a bounce or a nudge is not "scrolled". */
const AT_TOP = 4;
/** A card counts as on screen when it fills this much of the viewport, or all of it is in view. */
const VIEWABILITY = { viewAreaCoveragePercentThreshold: 40 };

/**
 * THE FEED TAB (spec 2026-09-24 §1): `GET /feed` as native cards, a page at a
 * time. Polled with `ifChanged` while in front — and what the poll finds does
 * NOT move the list: posts already on screen are refreshed in place, new ones
 * wait behind a "N nye opslag" pill that swaps the fresh first page in and
 * scrolls to the top (the web's frozen order, OSO-622). Pull to
 * refresh does the same at once. A second tap on the tab scrolls to the top
 * (on Nyheder already there, it switches to Grupper).
 *
 * The first page is kept across a cold start (src/cache.ts): the list draws
 * from it at once and the mount's refetch replaces it.
 */
export function FeedScreen() {
  const t = useTheme();
  const tm = useT(m);
  const tg = useT(groupsWeb);
  const offline = useOffline();
  const ts = useT(search);
  const tsh = useT(shellMessages);
  const insets = useSafeAreaInsets();
  const api = useApi();
  const qc = useQueryClient();
  const shell = useShell();
  const actions = useCardActions();
  const focused = useIsFocused();
  // The Giv feedback intro hangs from the header only until it is seen.
  const introPending = useIntroPending();
  const onScreen = useOnScreen(focused);
  const reducedMotion = useReducedMotion();
  const list = useRef<FeedListRef>(null);
  // THE NEWS EXPERIMENT (OSO-1075): Grupper | Nyheder over the feed, for
  // whoever switched it on; opening on Grupper, or on Nyheder for a link to
  // the web's `/feed/nyheder` (OSO-1119: `?tab=nyheder`, routes.ts `rootHref`).
  // Both pages are kept once visited, so a switch back finds the feed where it
  // was. Without it, the feed is exactly what it was: no tabs, no news requests.
  const news = newsOn(shell.me);
  const [tab, setTab] = useState<FeedTab>("grupper");
  // The tab row's measured height: more than FEED_TABS_HEIGHT at a large text size.
  // Started from an estimate of the label's height at this text size, so a
  // large text size does not lay the header out short and then jump.
  const [tabsH, setTabsH] = useState(() => Math.max(FEED_TABS_HEIGHT, Math.ceil(14 * 1.3 * Math.min(PixelRatio.getFontScale(), 2) + 12)));
  // Switched off (Konto, or another device): back to Grupper, where switching on again starts too.
  if (!news && tab !== "grupper") setTab("grupper");
  // The link's business, once per arrival: cleared, so the next `/feed/nyheder` is an arrival too.
  // Kept until the reader has the tab: a launch opens on the /me kept on the phone, which may be from
  // before they switched it on, and the fresh one that says so comes a moment later.
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ tab?: string }>();
  useEffect(() => {
    if (params.tab !== "nyheder" || !news) return;
    setTab("nyheder");
    navigation.setParams({ tab: undefined } as never);
  }, [params.tab, news]); // eslint-disable-line react-hooks/exhaustive-deps
  const visited = visitTab(useRef(new Set<FeedTab>()).current, tab);
  const newsList = useRef<FeedListRef>(null);
  // Nyheder's own scroll offset (NewsTab's onScroll): FlashList's getter counts the header in.
  const newsY = useRef(0);
  const shownList = tab === "nyheder" ? newsList : list;

  // A tap on the dock's θ with the feed in front (DockBar): to the top, as every tab's
  // useScrollToTop, minding reduced motion as the wordmark does. On Nyheder already at its
  // top, it goes home to Grupper instead (OSO-1133).
  useEffect(
    () =>
      navigation.getParent()?.addListener("tabPress" as never, () => {
        if (!navigation.isFocused()) return;
        if (tab === "nyheder" && newsY.current <= AT_TOP) setTab("grupper");
        else shownList.current?.scrollToTop({ animated: !reducedMotion });
      }),
    [navigation, tab, shownList, reducedMotion],
  );
  // The poll's `ifChanged`, per order: an answer for the order just left,
  // landing late, must not become what the order on screen asks with.
  const poll = useRef<{ states: Partial<Record<FeedSort, string>>; ms: number }>({ states: {}, ms: DEFAULT_POLL_MS }).current;

  const [mountedAt] = useState(() => Date.now());

  // THE ORDER (the web's sort menu, `useOrder`): another one is read afresh,
  // behind the loader, from the top, with its own poll; "newest" keeps the feed's key.
  const order = useOrder(feedKey);
  const sort = order.sort;
  const key = feedKey(sort);
  const sorted = sort === "newest" ? {} : { sort };

  const q = useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam }): Promise<FeedPage> => {
      const res = await api.feed(pageParam ? { cursor: pageParam, ...sorted } : sorted);
      if (!pageParam) {
        poll.states[sort] = res.meta.state;
        if (res.meta.pollAfterMs) poll.ms = res.meta.pollAfterMs;
      }
      const now = Date.now();
      return { entries: res.data ?? [], nextCursor: res.page?.nextCursor ?? null, fetchedAt: now, readAt: now };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    // A refetch of every loaded page would reorder what is being read; the poll below refreshes in place.
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: (n, e) => !isSignedOut(e) && n < 2,
  });
  // NYHEDER FRA THETA (OSO-2326, D8): the team's newest post above everything, the welcome posts too, until seen.
  const thetaTop = useThetaNewsTop();

  /**
   * The rows, and which of them may set a card's unread baseline (PostCard.tsx
   * header): those whose page a network read delivered since the screen
   * mounted. Every page carries its `fetchedAt`, stamped by the read and
   * landing in the cache with it — so a persisted page, or one a refetch
   * failed to replace, is never taken for fresh, and a `setQueryData` (a
   * reaction, a trim) changes nothing. A cursor page can repeat a post the
   * page before it had (it was bumped in between): first wins.
   */
  const { entries, fresh, shown } = useMemo(() => {
    const seen = new Set<number>();
    const fresh = new Set<number>();
    const entries: FeedEntry[] = [];
    for (const page of q.data?.pages ?? []) {
      for (const e of page.entries) {
        if (seen.has(e.post.id)) continue;
        seen.add(e.post.id);
        entries.push(e);
        if (page.fetchedAt >= mountedAt) fresh.add(e.post.id);
      }
    }
    return { entries, fresh, shown: seen as ReadonlySet<number> };
  }, [q.data, mountedAt]);
  // When the list was taken, for "nye opslag" (src/feedOrder.ts).
  // In another order the newest of its first page can be days old: no earlier
  // than when the list was read, so an old post climbing into it is not "new" (the web's `freezeInstantOf`).
  const firstPage = q.data?.pages[0];
  const frozenAt = sort === "newest" ? freezeInstant(firstPage?.entries ?? []) : Math.max(freezeInstant(firstPage?.entries ?? []), firstPage?.readAt ?? 0);

  // --- the poll ---------------------------------------------------------------
  const [incoming, setIncoming] = useState<FeedPage | null>(null);
  // Having a list, not the last read's status: a failed refetch over a list
  // (offline for a moment) must not stop the poll, which is what brings it back.
  const loaded = !!q.data;
  // Not while another order's first read is due: a tick would patch the kept copy and end the wait early.
  const waitingForOrder = order.waiting(q);
  useEffect(() => {
    if (!onScreen || !loaded || waitingForOrder) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const state = poll.states[sort];
        const res = await api.feed(state ? { ifChanged: state, ...sorted } : sorted);
        if (res.meta.pollAfterMs) poll.ms = res.meta.pollAfterMs;
        if (stopped) return;
        const now = Date.now();
        const changed = !res.meta.unchanged && res.data ? { entries: res.data, nextCursor: res.page?.nextCursor ?? null, fetchedAt: now, readAt: now } : null;
        if (changed) poll.states[sort] = res.meta.state;
        // What is on screen takes the fresh copy where it stands (new comments,
        // reactions, edits; nothing moves), and page 1 counts as read now,
        // changed or not — so a cold start whose refetch failed recovers here.
        const byId = new Map((changed?.entries ?? []).map((e) => [e.post.id as number, e]));
        qc.setQueryData<Feed>(key, (d) => d && { ...d, pages: d.pages.map((p, i) => ({ ...p, entries: p.entries.map((e) => byId.get(e.post.id) ?? e), fetchedAt: i === 0 ? now : p.fetchedAt })) });
        if (changed) setIncoming(changed);
      } catch {
        // The next tick tries again.
      }
      if (!stopped) timer = setTimeout(tick, poll.ms);
    };
    timer = setTimeout(tick, poll.ms);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [onScreen, loaded, waitingForOrder, api, qc, poll, sort]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` and `sorted` follow `sort`

  // Genuinely new only: an old post bumped up by a comment waits for the next visit (A6).
  const newCount = incoming ? newPostCount(incoming.entries, shown, frozenAt) : 0;
  // The pill's live region below is Android's alone: VoiceOver is told.
  // Only while the feed is in front: its cache moves under other screens too.
  useAnnounce(onScreen && newCount > 0 && tab === "grupper" && tm.newPosts(newCount));

  /**
   * THE CARDS' MEMORY (PostCard `memory`): the frozen unread baseline and the
   * fold, per post, for as long as this visit lasts — a card keyed per post
   * remounts when it scrolls back in. The pill and pull-to-refresh start a new
   * visit: memory cleared, every card mounted afresh (`visit` in its key).
   */
  const memory = useRef<CardMemory>(new Map()).current;
  const [visit, setVisit] = useState(0);
  const newVisit = () => {
    memory.clear();
    setVisit((v) => v + 1);
  };

  /** The pill: the fresh first page replaces the list, from the top. */
  const reveal = () => {
    if (!incoming) return;
    // A new visit, as the web's reveal: the live order, bumped threads in their new places.
    qc.setQueryData<Feed>(key, { pages: [incoming], pageParams: [null] });
    setIncoming(null);
    newVisit();
    list.current?.scrollToTop({ animated: !reducedMotion });
  };

  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    qc.setQueryData<Feed>(key, (d) => d && { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) });
    // Nyheder fra Theta's card too: gone once seen (OSO-2326, D8).
    void thetaTop.refetch();
    // A new visit only if the fresh list is really there.
    if (!(await q.refetch()).isError) {
      setIncoming(null);
      newVisit();
    }
    setRefreshing(false);
  };

  const chooseSort = (next: FeedSort) => {
    delete poll.states[next];
    setIncoming(null);
    newVisit();
    order.choose(next);
  };

  // THE FEED'S TOP: "Theta", the wordmark as the app's login has it, in a
  // header that slides away while scrolling down and back on the way up, as
  // every tab's (HidingHeader; Thea, 2026-10-13). A tap takes the feed
  // smoothly to its top.
  // Search is the magnifier at its right end (OSO-990),
  // which pushes the search screen (OSO-973).
  const top = (
    <View style={styles.logoRow}>
      {/* The page's heading, for a screen reader only (WCAG 1.3.1): what the tab is called. */}
      <HiddenHeading>{tsh.tab("feed")}</HiddenHeading>
      <Pressable
        onPress={() => shownList.current?.scrollToTop({ animated: !reducedMotion })}
        accessibilityRole="button"
        accessibilityLabel={tm.toTop}
        hitSlop={8}
      >
        <Image accessibilityIgnoresInvertColors source={wordmark} style={styles.logo} contentFit="contain" />
      </Pressable>
      {/* The feed's order, left of search and drawn as it (Thea, 2026-11-05); on Nyheder there is none. */}
      <View style={styles.pushRight}>
        {tab === "grupper" && <SortButton look="header" sort={sort} options={FEED_SORTS} onChange={chooseSort} label={(s) => feedSortLabel(tg, s)} name={tg.sortPostsBy} />}
      </View>
      <HeaderRoundButton onPress={() => shell.openPath("/soeg")} label={ts.pill} hint={ts.pillHint}>
        {/* Purple, as every header's buttons are. */}
        <SearchIcon size={24} color={t.primary} />
      </HeaderRoundButton>
      {/* Giv feedback, on the feed only: the same round button (FeedbackBulb). */}
      <FeedbackBulb />
    </View>
  );

  // --- which cards are on screen (media pause, dwell read marks) ----------------
  const [visible, setVisible] = useState<ReadonlySet<number>>(new Set());
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken<FeedRow>[] }) => {
    setVisible(new Set(viewableItems.flatMap((v) => ("post" in v.item ? [v.item.post.id as number] : "thetaNews" in v.item ? [v.item.thetaNews.id as number] : []))));
  }, []);

  /**
   * Opening a post from the feed reads its thread: its remembered "N nye" is
   * over. The card takes a new baseline when it is on screen again, from the
   * read state the post screen patched into the cache (PostCard header).
   */
  const cardActions = useMemo(
    () => ({
      ...actions,
      onOpenPost: (post: CardPost, o?: OpenPostOptions) => {
        // What the card lit stays lit on the post (OSO-633).
        const since = memory.get(post.id)?.frozen?.since;
        if (since) carryBaseline(post.id, since);
        memory.set(post.id, { expanded: memory.get(post.id)?.expanded });
        actions.onOpenPost(post, o);
      },
    }),
    [actions, memory],
  );
  // Nothing for a second, then the loader; the first cards fade in (`ui/Loading`).
  const gate = useLoadGate(!!q.data || !q.isLoading);
  const renderItem = ({ item }: { item: FeedRow }) =>
    "thetaNews" in item ? (
      <Arrive fade={gate.fade}>
        <ThetaNewsFeedCard post={item.thetaNews} askPush={item.askPush} active={onScreen && visible.has(item.thetaNews.id)} actions={cardActions} />
      </Arrive>
    ) : "prompts" in item ? (
      <>
        {update && <UpdateCard t={t} stores={update.stores} onDismiss={update.dismiss} />}
        {prompts.nudge && <ProfileNudge t={t} profile={prompts.nudge} verified={prompts.verified} onDismiss={() => prompts.dismiss("profileCard")} />}
      </>
    ) : !("post" in item) ? (
      <Arrive fade={gate.fade}>
        {prompts.profile && prompts.welcomeAt ? <WelcomePosts t={t} profile={prompts.profile} at={prompts.welcomeAt} /> : null}
      </Arrive>
    ) : (
    <Arrive fade={gate.fade}>
      <View style={[styles.cardWrap, { backgroundColor: t.ground }]}>
        {/* Keyed: FlashList recycles the cell, and a card (and its media,
            poll, reaction bar) holds per-post state — hidden, the unread
            baseline, "Vis mere", a started video — that must not pass to the
            next post in it. The price is a mount per card, FlatList's; kept simple:
            useRecyclingState through the card's tree if scrolling ever stutters. */}
        <PostCard
          key={`${visit}:${item.post.id}`}
          memory={memory}
          post={item.post}
          showGroup
          highlightUnread
          baselineReady={fresh.has(item.post.id)}
          active={onScreen && visible.has(item.post.id)}
          {...cardActions}
        />
      </View>
    </Arrive>
  );

  // The web's banner and one-card slot (FeedPrompts.tsx).
  const prompts = useFeedPrompts(focused, q.data ? entries.length === 0 : undefined);
  const update = useAppUpdate();
  const newsPost = thetaTop.data?.post ?? null;
  const askPush = thetaTop.data?.askPush ?? false;
  const newsRow = useMemo<NewsRow | null>(() => (newsPost ? { thetaNews: newsPost, askPush } : null), [newsPost, askPush]);
  // Where the feed has no list (empty, or a newcomer's welcome alone), the card heads what is there; on screen with the feed.
  const newsCard = newsRow ? <ThetaNewsFeedCard post={newsRow.thetaNews} askPush={newsRow.askPush} active={onScreen} actions={cardActions} /> : null;
  // The prompts' row draws what these say (`useAppUpdate`'s answer is a new object each time: whether it is there).
  const nudge = prompts.nudge;
  const verified = prompts.verified;
  const updateShown = !!update;
  const extraData = useMemo(() => ({ visible, fresh, onScreen, visit, updateShown, nudge, verified }), [visible, fresh, onScreen, visit, updateShown, nudge, verified]);
  // The app's update card and the profile nudge come right under it: a row, not the list's header, so the
  // card above them is a row whose time on screen the list can tell (D8's "seen").
  const hasPrompts = updateShown || !!nudge;
  /**
   * A NEW MEMBER'S WELCOME POSTS stand among the posts at their sign-up (the
   * web's FeedClient): before the first post older than it, by the time the
   * feed sorted on. All the posts read so far newer and more to read: not
   * yet. None older and none to read: last.
   */
  const rows = useMemo<FeedRow[]>(() => {
    const head = [...(newsRow ? [newsRow] : []), ...(hasPrompts ? [PROMPTS_ROW] : [])];
    if (!prompts.welcomeAt || !prompts.profile) return [...head, ...entries];
    const signedUp = Date.parse(prompts.welcomeAt);
    const older = entries.findIndex((e) => Date.parse(e.sortedAt) < signedUp);
    const at = older >= 0 ? older : q.hasNextPage ? -1 : entries.length;
    return [...head, ...(at < 0 ? entries : [...entries.slice(0, at), WELCOME_ROW, ...entries.slice(at)])];
  }, [entries, prompts.welcomeAt, prompts.profile, q.hasNextPage, newsRow, hasPrompts]);

  const renderBody = (scroll: Scroll) => {
  let body: ReactNode;
  let isList = false;
  // Offline with nothing kept: said at once, not after the loader.
  if (!q.data && (offline || gate.show)) {
    body = <LoadFailed style={styles.state} error={q.error} onRetry={() => q.refetch()} failed={{ title: tm.feedFailed }} />;
  } else if (!gate.show || waitingForOrder) {
    body = <Loader label={tm.loadingFeed} />;
  } else if (entries.length === 0) {
    body = prompts.asking ? null : prompts.welcomeAt && prompts.profile ? (
      // The cards' gap above the dock too, however tall the screen: Anbefalede grupper never ends on it.
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: shell.dockSpace + DOCK_GAP }}>
        {newsCard}
        <WelcomePosts t={t} profile={prompts.profile} at={prompts.welcomeAt} />
      </ScrollView>
    ) : prompts.welcome ? (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: shell.dockSpace + DOCK_GAP }}>
        {newsCard}
        <WelcomeCard t={t} onDismiss={() => prompts.dismiss("welcome")} />
      </ScrollView>
    ) : newsCard ? (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, paddingBottom: shell.dockSpace + DOCK_GAP }}>
        {newsCard}
        <Empty
          style={styles.state}
          icon="people-outline"
          title={tm.emptyTitle}
          text={tm.emptyText}
          action={{ label: tm.explore, onPress: () => actions.onOpenPath("/grupper/mine") }}
        />
      </ScrollView>
    ) : (
      <Empty
        style={styles.state}
        icon="people-outline"
        title={tm.emptyTitle}
        text={tm.emptyText}
        action={{ label: tm.explore, onPress: () => actions.onOpenPath("/grupper/mine") }}
      />
    );
  } else {
    isList = true;
    body = (
      <FeedList
        ref={list}
        data={rows}
        keyExtractor={(e) => ("post" in e ? String(e.post.id) : "thetaNews" in e ? "theta-news" : "prompts" in e ? "prompts" : "welcome-posts")}
        getItemType={(e) => ("post" in e ? "post" : "thetaNews" in e ? "theta-news" : "prompts" in e ? "prompts" : "welcome")}
        renderItem={renderItem}
        extraData={extraData}
        // A tap in a post's sheet (Send som besked) acts on the first tap, not only closes the keyboard (OSO-1468).
        keyboardShouldPersistTaps="handled"
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        onScroll={scroll.onScroll}
        scrollEventThrottle={scroll.scrollEventThrottle}
        ListHeaderComponent={<HeaderSpace />}
        onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()}
        onEndReachedThreshold={1.5}
        refreshControl={<PullRefresh refreshing={refreshing} onRefresh={refresh} tintColor={t.muted} />}
        contentContainerStyle={{ paddingBottom: shell.dockSpace + DOCK_GAP }}
        ListFooterComponent={
          q.isFetchingNextPage ? (
            <Loader fill={false} label={tm.loadingMore} />
          ) : q.isFetchNextPageError ? (
            <Pressable onPress={() => q.fetchNextPage()} style={styles.moreButton} accessibilityRole="button">
              <Text style={[styles.more, { color: t.muted }]}>{tm.moreFailed}</Text>
            </Pressable>
          ) : null
        }
      />
    );
  }
  return isList ? body : <View style={{ flex: 1 }}><HeaderSpace />{body}</View>;
  };

  return (
    <View style={[styles.root, { backgroundColor: t.ground }]}>
      <HidingHeader
        height={news ? LOGO_ROW + tabsH : LOGO_ROW}
        under={focused && introPending ? (headerHidden) => <FeedbackIntro headerShown={!headerHidden} /> : undefined}
        header={
          news ? (
            <>
              {top}
              <FeedTabs active={tab} onPick={setTab} onHeight={(h) => h > 0 && h !== tabsH && setTabsH(h)} />
            </>
          ) : (
            top
          )
        }
      >
        {(scroll) =>
          news ? (
            <KeptPages active={tab} visited={visited} render={(key) => (key === "nyheder" ? <NewsTab scroll={scroll} listRef={newsList} scrollY={newsY} /> : renderBody(scroll))} />
          ) : (
            renderBody(scroll)
          )
        }
      </HidingHeader>
      {/* The pill stays on Grupper: Nyheder has no counts (OSO-1075). */}
      {/* A live region that is always there, so the pill's arrival is announced (the web's aria-live). */}
      <View style={[styles.pillWrap, { top: insets.top + 8 }]} pointerEvents="box-none" accessibilityLiveRegion="polite">
        {newCount > 0 && tab === "grupper" && (
          <Animated.View entering={reducedMotion ? undefined : FadeInUp.duration(180)} exiting={reducedMotion ? undefined : FadeOutUp.duration(150)}>
            <Pressable onPress={reveal} style={[styles.pill, { backgroundColor: t.primarySolid }]} accessibilityRole="button" hitSlop={8}>
              <Ionicons name="arrow-up" size={15} color={t.onPrimarySolid} />
              <Text style={{ color: t.onPrimarySolid, fontWeight: "600", fontSize: 14 }}>{tm.newPosts(newCount)}</Text>
            </Pressable>
          </Animated.View>
        )}
      </View>
    </View>
  );
}

/** A row of the feed's list: a post, the place a new member's welcome posts stand (`rows`), Nyheder fra Theta's card on top, or the prompts under it. */
type FeedRow = FeedEntry | { welcome: true } | { prompts: true } | NewsRow;
type NewsRow = { thetaNews: CardPost; askPush: boolean };
const WELCOME_ROW: FeedRow = { welcome: true };
const PROMPTS_ROW: FeedRow = { prompts: true };

/** The row's buttons centred at a top bar's middle (BAR_MID), as on every page. */
const LOGO_TOP = BAR_MID - 22;
const LOGO_ROW = LOGO_TOP + 44 + 4;

const styles = StyleSheet.create({
  root: { flex: 1 },
  cardWrap: { paddingTop: 8 },
  // The empty and failed feed: in the middle of the page.
  state: { flex: 1, justifyContent: "center" },
  more: { textAlign: "center", fontSize: 14, paddingVertical: 16 },
  moreButton: { minHeight: 44 },
  pillWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  // 44 inside (the search target); the wordmark's 32 still starts 14 from the top, where it always did.
  // Order, search and the bulb: HeaderRoundButton's 36pt circles 4 apart, as every tab's header buttons
  // (HeaderButtons), so the three stand as far apart as Grupper's; the row's padding puts the bulb's glyph at the header's EDGE.
  logoRow: { height: LOGO_ROW, paddingTop: LOGO_TOP, paddingBottom: 4, paddingLeft: EDGE, paddingRight: EDGE - GLYPH_INSET, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 4 },
  // "Theta" in the login's gradient wordmark (Thea, 2026-10-07), its own proportions (147×72).
  logo: { height: 32, width: (32 * 147) / 72 },
  pushRight: { marginLeft: "auto" },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 999, paddingHorizontal: 16, minHeight: 36, shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 6 },
});
