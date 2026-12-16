import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import type { NewsChip, NewsItem, NewsSource } from "@theta/api-client";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import type { Me } from "../../auth/AuthProvider";
import { readStored, writeStored } from "../../cache";
import { openComposer } from "../../compose/openComposer";
import { mediaUrl } from "../../ui/Avatar";
import { timeAgo, updatedTime } from "../../dm/format";
import { useApi } from "../../dm/hooks";
import { useTheme } from "../../ui/theme";
import { Button } from "../../ui/Button";
import { useLocale, useT, type Locale } from "../../i18n";
import common from "../../i18n/messages/common";
import m from "../../i18n/messages/news";
import post from "../../i18n/messages/post";
import { openLink } from "../../post/blocks";
import { clearOf } from "../../post/Fold";
import { CHROME_SCALE } from "../../post/Media";
import { GroupPickSheet } from "../../post/PostMenu";
import { useSettingsPush } from "../../settings/hooks";
import { useShell } from "../../shell/Shell";
import { Empty } from "../../ui/Empty";
import { HeaderSpace, PullRefresh, type Scroll } from "../../ui/HidingHeader";
import { FeedList, type FeedListRef } from "../../ui/FeedList";
import { Ionicons } from "../../ui/icons";
import { CARD_INSET, GUTTER } from "../../ui/layout";
import { TabRow } from "../../ui/TabRow";
import { Text } from "../../ui/Text";
import { Loader } from "../../ui/Loading";
import { LoadFailed } from "../../ui/LoadFailed";
import { useKommuneName, useNewsPrefs, useNewsPrefsSaving, useNewsSources, useSaveNewsPrefs, useSavingNewsPrefs } from "./hooks";

/** The news experiment is on for this person: granted and switched on (Indstillinger → Konto → Eksperimentelt). */
export const newsOn = (me: Me | null) => !!me?.enabledExperiments?.includes("news");

export type FeedTab = "grupper" | "nyheder";
/** TabRow's own height at the normal text size, so the feed's header starts at its full size; a larger text size measures more (`onHeight`). */
export const FEED_TABS_HEIGHT = 40;
export const NEWS_SETTINGS = "/nyheder/indstillinger";

/** What the phone remembers of a chip, the web's key too (contract amendment): "local:kommune:0740,kommune:0657", "national:", "all:". */
const chipKey = (chip: NewsChip) => `${chip.kind}:${chip.kommuner.join(",")}`;

/** The chip last open on this phone if it is still there, else the first local one, else Alle. */
const pickChip = (chips: NewsChip[], remembered: string | undefined) =>
  chips.find((c) => chipKey(c) === remembered) ?? chips.find((c) => c.kind === "local") ?? chips.find((c) => c.kind === "all");

/** "A", "A og B", "A, B og C". */
const joinAnd = (names: string[], and: string) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`);

/** Grupper | Nyheder under the feed's wordmark, sharing the width (Bluesky's). */
export function FeedTabs({ active, onPick, onHeight }: { active: FeedTab; onPick: (tab: FeedTab) => void; onHeight?: (height: number) => void }) {
  const t = useTheme();
  const tm = useT(m);
  return (
    // Its height, told: tabs grow with a large text size (WCAG 1.4.4), and the header must make room.
    <View style={{ paddingHorizontal: CARD_INSET }} onLayout={(e) => onHeight?.(Math.ceil(e.nativeEvent.layout.height))}>
      <TabRow
        fill
        ground={t.ground}
        active={active}
        onPick={onPick}
        tabs={[
          { key: "grupper", label: tm.tabGroups },
          { key: "nyheder", label: tm.tabNews },
        ]}
      />
    </View>
  );
}

type Page = { items: NewsItem[]; next: string | null };
/** `category` is what an OSO-1119 build kept (its four categories, since taken out): never read now. */
type Kept = { chip?: string; pickerClosed?: true };

/**
 * THE NYHEDER TAB (OSO-1075): the reader's chips from `GET /news/prefs` —
 * their areas, Danmark, Alle — over `GET /news` for the open chip's sources.
 * Pull to refresh; nothing polls, nothing counts (no badge, no pill, ever).
 * The open chip and a closed "Vælg din kommune" are remembered on the phone,
 * per member (src/cache.ts), as the feed's own cards are.
 */
/** `scrollY`: the list's offset as its last scroll left it, for the feed's θ (OSO-1133). */
export function NewsTab({ scroll, listRef, scrollY }: { scroll: Scroll; listRef: RefObject<FeedListRef | null>; scrollY: RefObject<number> }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const api = useApi();
  // A new list starts at its top (the experiment switched off and on again remounts it).
  useEffect(() => {
    scrollY.current = 0;
  }, [scrollY]);
  const { me, dockSpace, openPath } = useShell();
  const push = useSettingsPush();
  const prefs = useNewsPrefs();
  const sources = useNewsSources();
  const save = useSaveNewsPrefs();
  const kommuneName = useKommuneName();

  const stored = `news-${me?.id}`;
  const [kept, setKept] = useState<Kept>(() => readStored<Kept>(stored) ?? {});
  const remember = (patch: Kept) =>
    setKept((k) => {
      const next = { ...k, ...patch };
      writeStored(stored, next);
      return next;
    });

  const chips = prefs.data?.chips ?? [];
  const chip = pickChip(chips, kept.chip);
  const ids = chip?.sourceIds ?? [];
  const open = chip ? chipKey(chip) : "";
  const q = useInfiniteQuery({
    queryKey: ["news", "items", open, ids.join(",")],
    // The same chip with an outlet fewer ("Færre fra") keeps its list, the muted items filtered out below,
    // until the new one is in; another chip starts empty, never under the last chip's items.
    placeholderData: (last: InfiniteData<Page, string | null> | undefined, lastQuery) => (lastQuery?.queryKey[2] === open ? last : undefined),
    queryFn: async ({ pageParam }): Promise<Page> => {
      const res = await api.news(ids, pageParam ?? undefined);
      return { items: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    // A chip with no sources (all muted) asks nothing: an empty `sources` is EVERY source to the server.
    enabled: ids.length > 0,
  });
  // A case updated between two pages can come twice, and a story two outlets carry is a row under
  // each (a DR regional desk and DR Nyheder, both on Alle since OSO-1118): one card, first wins,
  // as the feed's. A muted outlet goes at once ("Færre fra"), before the chip's new sources
  // come back from the save.
  const muted = prefs.data?.mutedSourceIds;
  const items = useMemo(() => {
    const seen = new Set<number | string>();
    const out: NewsItem[] = [];
    for (const i of (q.data?.pages ?? []).flatMap((p) => p.items)) {
      if (seen.has(i.id) || seen.has(i.url) || muted?.includes(i.sourceId)) continue;
      seen.add(i.id).add(i.url);
      out.push(i);
    }
    return out;
  }, [q.data, muted]);
  const byId = useMemo(() => new Map((sources.data ?? []).map((s) => [s.id, s])), [sources.data]);

  const saving = useSavingNewsPrefs();
  const savingNow = useNewsPrefsSaving();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    // A save on its way brings the prefs itself; a read beside it could land with the older ones.
    await Promise.all([saving() ? null : prefs.refetch(), ids.length ? q.refetch() : null]);
    setRefreshing(false);
  };

  // "Del i en gruppe" (articles; a police message is not shared, as on the web): the group picker, then
  // that group's composer with the link in its draft (openComposer). Mounted at the first share, as
  // PostCard's: the picker reads every group of the reader's.
  const [share, setShare] = useState<{ item: NewsItem; open: boolean } | null>(null);
  const mute = (id: string) => save((p) => ({ mutedSourceIds: p.mutedSourceIds.includes(id) ? p.mutedSourceIds : [...p.mutedSourceIds, id] }));

  const chipLabel = (c: NewsChip) => (c.kind === "local" ? joinAnd(c.kommuner.map(kommuneName), tm.and) : c.kind === "national" ? tm.national : tm.all);
  // The chips' row fades out on the right while a chip is cut off there (OSO-1129).
  const chipsSize = useRef({ width: 0, content: 0, x: 0 });
  const [cutOff, setCutOff] = useState(false);
  const measureChips = (patch: Partial<typeof chipsSize.current>) => {
    const c = Object.assign(chipsSize.current, patch);
    setCutOff(c.content - c.x > c.width + 1);
  };

  const header = (
    <>
      <HeaderSpace />
      <View style={styles.chipRow}>
        <View style={styles.chipsClip}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
            onLayout={(e) => measureChips({ width: e.nativeEvent.layout.width })}
            onContentSizeChange={(content) => measureChips({ content })}
            onScroll={(e) => measureChips({ x: e.nativeEvent.contentOffset.x })}
            scrollEventThrottle={32}
          >
            {chips.map((c) => {
              const on = !!chip && chipKey(c) === chipKey(chip);
              return (
                <Pressable
                  key={chipKey(c)}
                  onPress={() => remember({ chip: chipKey(c) })}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={[styles.chip, { backgroundColor: on ? t.primary : t.card, borderColor: on ? t.primary : t.fieldBorder }]}
                >
                  <Text maxFontSizeMultiplier={CHROME_SCALE} style={{ color: on ? t.primaryText : t.text, fontWeight: on ? "600" : "500", fontSize: 14 }}>
                    {chipLabel(c)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {cutOff && <LinearGradient pointerEvents="none" colors={[clearOf(t.ground), t.ground]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.chipsFade} />}
        </View>
        <Pressable
          onPress={() => push(NEWS_SETTINGS)}
          accessibilityRole="button"
          accessibilityLabel={tm.settings}
          hitSlop={4}
          style={({ pressed }) => [styles.settings, pressed && { backgroundColor: t.surface2 }]}
        >
          <Ionicons name="options-outline" size={22} color={t.primary} />
        </Pressable>
      </View>
      {prefs.data && prefs.data.kommuner.length === 0 && !kept.pickerClosed && (
        <View style={[styles.card, styles.picker, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
          <Text style={[styles.pickerText, { color: t.text }]}>{tm.pickKommune}</Text>
          <Pressable onPress={() => remember({ pickerClosed: true })} accessibilityRole="button" accessibilityLabel={`${tc.close}: ${tm.pickKommune}`} hitSlop={8} style={styles.close}>
            <Ionicons name="close" size={20} color={t.muted} />
          </Pressable>
          <Button label={tm.pickKommuneButton} onPress={() => push(NEWS_SETTINGS)} style={styles.pickerButton} />
        </View>
      )}
    </>
  );

  const state = !prefs.data ? (
    prefs.isLoading ? (
      <Loader label={tm.loading} />
    ) : (
      <LoadFailed style={styles.state} error={prefs.error} onRetry={() => prefs.refetch()} failed={{ title: tm.failed }} />
    )
  ) : ids.length === 0 && savingNow ? (
    // A first kommune is in the cache before the server has worked out its outlets: not "no outlets" yet.
    <Loader label={tm.loading} />
  ) : ids.length === 0 ? (
    <Empty style={styles.state} icon="newspaper-outline" title={tm.noSources} action={{ label: tm.chooseOutlets, onPress: () => push(NEWS_SETTINGS) }} />
  ) : !q.data || sources.isPending ? (
    q.isError ? (
      <LoadFailed style={styles.state} error={q.error} onRetry={() => q.refetch()} failed={{ title: tm.failed }} />
    ) : (
      <Loader label={tm.loading} />
    )
  ) : (
    <Empty style={styles.state} icon="newspaper-outline" title={tm.empty} />
  );

  return (
    <>
      <FeedList
        keyboardShouldPersistTaps="handled"
        ref={listRef}
        // Nothing to show while the chip has no sources, whatever the last chip's list was, nor
        // before the outlets are in (a card's kind, police or article, comes from them).
        data={ids.length && !sources.isPending ? items : []}
        keyExtractor={(i) => String(i.id)}
        extraData={byId}
        renderItem={({ item }) => (
          <NewsCard
            item={item}
            source={byId.get(item.sourceId)}
            locale={locale}
            onOpen={() => openLink(item.url, openPath)}
            onShare={() => setShare({ item, open: true })}
            onFewer={() => mute(item.sourceId)}
          />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={state}
        // The list swapped (a screen reader on or off) and stands at its top again.
        onReset={() => (scrollY.current = 0)}
        onScroll={(e) => {
          scrollY.current = e.nativeEvent.contentOffset.y;
          scroll.onScroll?.(e);
        }}
        scrollEventThrottle={scroll.scrollEventThrottle}
        onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()}
        onEndReachedThreshold={1.5}
        refreshControl={<PullRefresh refreshing={refreshing} onRefresh={refresh} tintColor={t.muted} />}
        contentContainerStyle={{ paddingBottom: dockSpace + 8 }}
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
      {share && (
        <GroupPickSheet
          open={share.open}
          ownSlug=""
          t={t}
          onClose={() => setShare({ ...share, open: false })}
          onPick={(slug) => {
            setShare({ ...share, open: false });
            openComposer({ mode: "create", slug, text: share.item.url });
          }}
        />
      )}
    </>
  );
}

/**
 * One item. An article: outlet and age, its picture, headline, a teaser of up
 * to three lines. A police message is slim: "Politi", the district, the
 * title, and "Opdateret 14.05" once the case has been updated. A tap opens it
 * in the in-app browser; the buttons under it (OSO-1116, as the web's card;
 * VoiceOver's actions for a screen reader) share it or mute the outlet. ONE
 * VoiceOver element, as the feed's cards are.
 */
function NewsCard({
  item,
  source,
  locale,
  onOpen,
  onShare,
  onFewer,
}: {
  item: NewsItem;
  source: NewsSource | undefined;
  locale: Locale;
  onOpen: () => void;
  onShare: () => void;
  onFewer: () => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const tp = useT(post);
  const name = source?.name ?? item.sourceId;
  const police = source?.kind === "police";
  // An updated case's first message can be older than the window: its age is the update's (contract amendment).
  const age = timeAgo(item.updatedAt ?? item.publishedAt, locale);
  const updated = police && item.updatedAt ? tm.updated(updatedTime(item.updatedAt, locale)) : null;
  const summary = police ? null : item.summary?.trim();
  // The outlet's icon, through our proxy like the picture. Dropped if it fails: kept as the
  // failed address, not a flag, because FlashList hands this card's state on to the next item.
  const [failedIcon, setFailedIcon] = useState<string | null>(null);
  const iconUrl = mediaUrl(source?.iconUrl);
  const icon = iconUrl && iconUrl !== failedIcon ? iconUrl : null;
  return (
    <View style={styles.cardWrap}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="link"
        accessibilityLabel={[police ? `${tm.police}, ${name}` : name, item.title, summary, age, updated].filter(Boolean).join(". ")}
        accessibilityHint={tm.opensArticle}
        accessibilityActions={[{ name: "activate" }, ...(police ? [] : [{ name: "share", label: tp.shareToGroup }]), { name: "fewer", label: tm.fewerFrom(name) }]}
        onAccessibilityAction={(e) => {
          const n = e.nativeEvent.actionName;
          if (n === "activate") onOpen();
          else if (n === "share") onShare();
          else if (n === "fewer") onFewer();
        }}
        style={({ pressed }) => [styles.card, { backgroundColor: pressed ? t.surface : t.card, borderColor: t.cardBorder }]}
      >
        <View style={styles.top}>
          {police && (
            <View style={[styles.badge, { backgroundColor: t.primaryMuted }]}>
              <Ionicons name="shield-outline" size={12} color={t.primary} />
              <Text maxFontSizeMultiplier={CHROME_SCALE} style={[styles.badgeText, { color: t.primary }]}>
                {tm.police}
              </Text>
            </View>
          )}
          {/* On a white tile in both themes: several icons are dark on transparent. */}
          {icon && (
            <View style={[styles.icon, { borderColor: t.cardBorder }]}>
              <Image
                accessibilityIgnoresInvertColors
                source={{ uri: icon }}
                recyclingKey={icon}
                contentFit="contain"
                accessible={false}
                onError={() => setFailedIcon(icon)}
                style={[StyleSheet.absoluteFill, styles.iconTile]}
              />
            </View>
          )}
          <Text maxFontSizeMultiplier={CHROME_SCALE} numberOfLines={1} style={[styles.meta, { color: t.muted }]}>
            {`${name} · ${age}`}
          </Text>
        </View>
        {!police && item.imageUrl && (
          <View style={[styles.image, { backgroundColor: t.fill }]}>
            <Image accessibilityIgnoresInvertColors source={{ uri: mediaUrl(item.imageUrl)! }} style={StyleSheet.absoluteFill} contentFit="cover" />
          </View>
        )}
        <Text style={[police ? styles.policeTitle : styles.title, { color: t.text }]}>{item.title}</Text>
        {!!summary && (
          <Text numberOfLines={3} style={[styles.summary, { color: t.muted }]}>
            {summary}
          </Text>
        )}
        {updated && (
          <Text maxFontSizeMultiplier={CHROME_SCALE} style={[styles.meta, { color: t.muted }]}>
            {updated}
          </Text>
        )}
        {/* The web card's pair: "Del i en gruppe" outlined (a grey fill reads as disabled), "Færre fra" plain. */}
        <View style={styles.actions}>
          {!police && (
            <Pressable
              onPress={onShare}
              accessibilityRole="button"
              hitSlop={4}
              style={({ pressed }) => [styles.action, styles.outlined, { backgroundColor: pressed ? t.fill : t.card, borderColor: t.fieldBorder }]}
            >
              <Text maxFontSizeMultiplier={CHROME_SCALE} style={[styles.actionText, { color: t.text }]}>
                {tp.shareToGroup}
              </Text>
            </Pressable>
          )}
          <Pressable onPress={onFewer} accessibilityRole="button" hitSlop={4} style={({ pressed }) => [styles.action, pressed && { backgroundColor: t.fill }]}>
            <Text maxFontSizeMultiplier={CHROME_SCALE} style={[styles.actionText, { color: t.text }]}>
              {tm.fewerFrom(name)}
            </Text>
          </Pressable>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  chipRow: { flexDirection: "row", alignItems: "center", paddingTop: 8, paddingRight: CARD_INSET },
  chipsClip: { flex: 1 },
  chipsFade: { position: "absolute", top: 0, bottom: 0, right: 0, width: 32 },
  chips: { gap: 8, paddingHorizontal: CARD_INSET + GUTTER, paddingVertical: 4 },
  chip: { minHeight: 36, paddingHorizontal: 14, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth * 2, alignItems: "center", justifyContent: "center" },
  settings: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  cardWrap: { paddingTop: 8 },
  card: { marginHorizontal: CARD_INSET, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: GUTTER + 4, paddingVertical: 12, gap: 6 },
  picker: { marginTop: 8, paddingRight: 40 },
  pickerText: { fontSize: 15, fontWeight: "600" },
  pickerButton: { alignSelf: "flex-start", marginTop: 4 },
  close: { position: "absolute", top: 8, right: 8, width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  top: { flexDirection: "row", alignItems: "center", gap: 8 },
  meta: { flex: 1, fontSize: 13 },
  // The border is the theme's; the white tile is part of the kept logo.
  icon: { width: 16, height: 16, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  iconTile: { backgroundColor: "#ffffff" },
  // 36 tall plus hitSlop 4 is the 44pt target; wraps on a narrow phone or with large text.
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  action: { minHeight: 36, paddingHorizontal: 12, borderRadius: 18, justifyContent: "center" },
  outlined: { borderWidth: StyleSheet.hairlineWidth * 2 },
  actionText: { fontSize: 14, fontWeight: "500" },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  badgeText: { fontSize: 12, fontWeight: "600" },
  image: { width: "100%", aspectRatio: 16 / 9, borderRadius: 8, overflow: "hidden" },
  title: { fontSize: 17, fontWeight: "600", lineHeight: 23 },
  policeTitle: { fontSize: 15, fontWeight: "500", lineHeight: 21 },
  summary: { fontSize: 15, lineHeight: 21 },
  state: { paddingVertical: 48 },
  more: { textAlign: "center", fontSize: 14, paddingVertical: 16 },
  moreButton: { minHeight: 44 },
});
