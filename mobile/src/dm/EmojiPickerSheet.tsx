import { useQueries, useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DrawerPressable } from "../ui/SheetRow";

import { mediaUrl } from "../ui/Avatar";
import { EMOJI_CATEGORIES, emojiCatalog, type EmojiCategory } from "./emoji";
import { EmojiTabIcon, type EmojiTab } from "./EmojiTabIcon";
import { useApi } from "./hooks";
import { Emoji } from "../post/Emoji";
import { useMyGroups } from "../groups/hooks";
import { Sheet, sheetRatio } from "../ui/Sheet";
import { TAP_TARGET, type Theme } from "../ui/theme";
import type { Conversation, GroupSummary } from "./types";
import { Text } from "../ui/Text";
import { SearchField } from "../ui/SearchField";
import { scrollToIndexIfThere } from "../ui/scrollToIndex";
import { useT } from "../i18n";
import m from "../i18n/messages/dm";

/** What a pick hands back: a character, or a custom emoji's shortcode + image. */
export type PickedEmoji = { emoji: string; url: string | null };

type Cell = { key: string; char?: string; shortcode?: string; url?: string | null };
type Row = { kind: "header"; key: string; title: string } | { kind: "cells"; key: string; cells: Cell[] };

/**
 * TAP SIZE (OSO-1339): every emoji at least TAP_TARGET across, and no more
 * than BIG, so a wide screen gets more columns rather than huge glyphs (a
 * 360-wide phone: 7 of 49; a 430: 8 of 51).
 */
const BIG = 56;
/**
 * The category tabs: 52 tall, at least TAP_TARGET wide, with a 30 icon. When
 * all of them cannot fit, the strip scrolls, and a tab is as wide as leaves
 * half of one at the edge, which says there are more.
 */
const TAB_H = 52;
const TAB_ICON = 30;
const TABS_SHOWN = 6.5;
/** At most: Ofte brugt, the groups' own and the categories. */
const MAX_TABS = Object.keys(EMOJI_CATEGORIES).length + 2;
const HEADER_H = 30;
/** The sheet's body, of the screen: the same before and after the grid comes. */
const BODY_RATIO = 0.6;
/** The sheet's handle and bottom padding, which its 0.72 also holds. */
const SHEET_CHROME = 90;

/**
 * The "+" in the reaction bar: search (the web's Danish ranking), your most
 * used, the conversation's custom emoji, then the full catalog by category
 * with a tab strip to jump.
 *
 * Custom emoji come only from groups EVERY participant shares — the web's rule
 * (next-app/components/EmojiReactionPicker.tsx, OSO-513): an emoji from a group
 * only some of the room is in would be left literal by the server. A post
 * passes its own group as `groups` instead.
 */
export function EmojiPickerSheet({
  open,
  t,
  conversation,
  groups,
  noto = false,
  keepsCaret = false,
  refocus,
  selected,
  onPick,
  onClose,
}: {
  open: boolean;
  t: Theme;
  conversation?: Conversation;
  groups?: GroupSummary[];
  /** Reacting: the standard set as Noto Color Emoji, as the pill it becomes (OSO-1293). Text keeps the system's look. */
  noto?: boolean;
  /** Into a text being written: the keyboard comes back after a pick too. */
  keepsCaret?: boolean;
  /** How the keyboard comes back to that text (ui/Sheet.tsx `refocus`). */
  refocus?: () => void;
  /**
   * Reacting: the reader's own reactions (a character, or a group emoji's
   * name), marked wherever they are — Mest brugt, the catalog, a search —
   * as the reaction bar marks them. Picking one takes it off again.
   */
  selected?: readonly string[];
  onPick: (e: PickedEmoji) => void;
  onClose: () => void;
}) {
  const api = useApi();
  const tm = useT(m);
  const { width, height } = useWindowDimensions();
  // Taller sideways, where the screen is short (src/ui/Sheet.tsx `sheetRatio`).
  const ratio = sheetRatio(0.72, width, height);
  // The drawer's own width once it is laid out: sideways the phone's buttons take
  // a strip of the screen, and a grid sized to the whole width ran under them.
  const [bodyWidth, setBodyWidth] = useState<number | null>(null);
  // Until then the window less the phone's sides, so the first drawing is near the last.
  const safe = useSafeAreaInsets();
  const w = bodyWidth ?? width - safe.left - safe.right;
  const cols = Math.max(1, Math.min(Math.floor((w - 16) / TAP_TARGET), Math.ceil((w - 16) / BIG)));
  const cell = Math.floor((w - 16) / cols);
  const [query, setQuery] = useState("");
  const list = useRef<FlatList<Row>>(null);
  // The catalog comes once the sheet has slid up: built while it slid it made
  // the slide stutter (OSO-1180). What fits a screen without it — your most
  // used and the groups' own — is drawn from the first frame, so the drawer
  // never comes up empty; the catalog joins below it. The sheet keeps its height.
  const [settled, setSettled] = useState(false);
  const catalog = settled ? emojiCatalog() : null;

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSettled(false);
    }
  }, [open]);

  const others = conversation ? conversation.participants.filter((p) => !p.isSelf).length : 0;
  // A note to yourself has nobody to share with: every group of yours lends
  // its emoji, as the server renders them for a room of one.
  const toSelf = !groups && conversation?.isSelfConversation === true;
  const { data: myGroups } = useMyGroups({ enabled: open && toSelf });
  // A group's own chat (OSO-1016) shares exactly its group with everyone in
  // it — and carries no `sharedGroups` (OSO-1029).
  const commonGroups =
    groups ??
    (conversation?.group
      ? [conversation.group]
      : toSelf
        ? (myGroups ?? [])
        : (conversation?.sharedGroups ?? []).filter((g) => g.members.length === others).map((g) => g.group));

  const customQueries = useQueries({
    queries: commonGroups.map((g) => ({
      queryKey: ["dm", "groupEmojis", g.id],
      queryFn: async () => (await api.groupEmojis(g.id)).data,
      enabled: open,
      staleTime: 5 * 60_000,
    })),
  });
  const custom = commonGroups.flatMap((g, i) => (customQueries[i]?.data ?? []).map((e) => ({ ...e, groupName: g.name })));

  const { data: frequent } = useQuery({
    queryKey: ["dm", "emojiFrequencies", commonGroups.map((g) => g.id).join(",")],
    queryFn: async () => (await api.emojiFrequencies(commonGroups.map((g) => g.id))).data,
    enabled: open,
    staleTime: 60_000,
  });

  const toRows = (title: string, key: string, cells: Cell[]): Row[] => {
    const rows: Row[] = [{ kind: "header", key: `h-${key}`, title }];
    for (let i = 0; i < cells.length; i += cols) rows.push({ kind: "cells", key: `${key}-${i}`, cells: cells.slice(i, i + cols) });
    return rows;
  };

  const { rows, headerIndex } = useMemo(() => {
    const out: Row[] = [];
    const index = new Map<string, number>();
    const q = query.trim().toLowerCase();
    if (q) {
      const customHits = custom.filter((e) => e.shortcode.toLowerCase().includes(q)).map((e) => ({ key: `c${e.id}`, shortcode: e.shortcode, url: e.url }));
      const hits = (catalog?.search(q, 160) ?? []).map((e) => ({ key: e.shortcode, char: e.char }));
      const cells = [...customHits, ...hits];
      if (cells.length) out.push(...toRows(tm.emojiResults(query.trim()), "search", cells));
      return { rows: out, headerIndex: index };
    }
    if (frequent?.length) {
      index.set("frequent", out.length);
      out.push(...toRows(tm.frequentlyUsed, "frequent", frequent.map((f, i) => (f.url ? { key: `f${i}`, shortcode: f.emoji, url: f.url } : { key: `f${i}`, char: f.emoji }))));
    }
    if (custom.length) {
      index.set("custom", out.length);
      out.push(...toRows(tm.groupsOwn, "custom", custom.map((e) => ({ key: `c${e.id}`, shortcode: e.shortcode, url: e.url }))));
    }
    if (catalog) {
      for (const key of Object.keys(EMOJI_CATEGORIES) as EmojiCategory[]) {
        index.set(key, out.length);
        out.push(...toRows(tm.emojiCategory(key), key, (catalog.byCategory.get(key) ?? []).map((e) => ({ key: e.shortcode, char: e.char }))));
      }
    }
    return { rows: out, headerIndex: index };
    // `custom` is derived each render; its ids are what matter.
  }, [catalog, query, frequent, custom.map((e) => e.id).join(","), tm, cols]); // eslint-disable-line react-hooks/exhaustive-deps

  const tabs: { key: EmojiTab; label: string }[] = [
    ...(frequent?.length ? [{ key: "frequent" as const, label: tm.frequentlyUsed }] : []),
    // Held while the groups' own load, so the strip does not shift when they come.
    ...(custom.length || customQueries.some((q) => q.isLoading) ? [{ key: "custom" as const, label: tm.groupsOwn }] : []),
    ...(Object.keys(EMOJI_CATEGORIES) as EmojiCategory[]).map((key) => ({ key, label: tm.emojiCategory(key) })),
  ];

  // Sized for the most tabs there can be, not today's count: Ofte brugt and
  // the groups' own arrive after the sheet opens, and the tabs keep their
  // width. When they cannot all fit, a whole number and a half to the strip.
  const strip = w - 8;
  const tabsScroll = MAX_TABS * TAP_TARGET > strip;
  const tabW = tabsScroll ? strip / Math.min(TABS_SHOWN, Math.floor(strip / TAP_TARGET) - 0.5) : strip / MAX_TABS;
  // Fixed heights, so the tabs can jump straight to a category deep in 240 rows.
  const offsets = useMemo(() => {
    const out: number[] = [];
    let y = 0;
    for (const r of rows) {
      out.push(y);
      y += r.kind === "header" ? HEADER_H : cell;
    }
    return out;
  }, [rows, cell]);

  const jump = (key: string) => {
    const index = headerIndex.get(key);
    if (index !== undefined) scrollToIndexIfThere(list.current, { index, animated: false });
  };

  const pick = (c: Cell) => onPick(c.char ? { emoji: c.char, url: null } : { emoji: c.shortcode!, url: c.url ?? null });

  return (
    <Sheet open={open} onClose={onClose} onOpened={() => setSettled(true)} maxHeightRatio={ratio} keepsCaret={keepsCaret} refocus={refocus}>
      <View onLayout={(e) => setBodyWidth(Math.round(e.nativeEvent.layout.width))} style={{ height: Math.round(Math.min(height * Math.max(BODY_RATIO, ratio - 0.12), height * ratio - SHEET_CHROME)) }}>
        <SearchField value={query} onChangeText={setQuery} placeholder={tm.searchEmoji} style={styles.search} />
        {!query && (
          <ScrollView horizontal scrollEnabled={tabsScroll} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.tabs} contentContainerStyle={styles.tabsRow}>
            {tabs.map((tab) => (
              <Pressable key={tab.key} onPress={() => jump(tab.key)} style={[styles.tab, { width: tabW }]} accessibilityRole="button" accessibilityLabel={tab.label}>
                <EmojiTabIcon tab={tab.key} size={TAB_ICON} color={t.muted} />
              </Pressable>
            ))}
          </ScrollView>
        )}
        {(catalog || rows.length > 0) && (
          <FlatList
            ref={list}
            style={styles.list}
            data={rows}
            extraData={selected}
            keyExtractor={(r) => r.key}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            initialNumToRender={12}
            windowSize={7}
            getItemLayout={(_, index) => ({ length: rows[index]?.kind === "header" ? HEADER_H : cell, offset: offsets[index] ?? 0, index })}
            onScrollToIndexFailed={(info) => list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false })}
            ListEmptyComponent={query ? <Text style={[styles.empty, { color: t.muted }]}>{tm.noEmojiMatch(query.trim())}</Text> : null}
            renderItem={({ item }) =>
              item.kind === "header" ? (
                <Text accessibilityRole="header" style={[styles.header, { color: t.muted, backgroundColor: t.menu }]}>{item.title}</Text>
              ) : (
                <View style={styles.row}>
                  {item.cells.map((c) => {
                    const on = !!selected?.includes(c.char ?? c.shortcode ?? "");
                    return (
                    <DrawerPressable
                      key={c.key}
                      onPress={() => pick(c)}
                      style={({ pressed }) => [{ width: cell, height: cell }, styles.cell, on && { backgroundColor: t.primaryMuted, borderWidth: 1.5, borderColor: `${t.primary}59` }, pressed && { backgroundColor: t.surface }]}
                      accessibilityLabel={c.char ?? `:${c.shortcode}:`}
                      accessibilityState={selected ? { selected: on } : undefined}
                    >
                      {c.url ? (
                        <Image accessibilityIgnoresInvertColors source={{ uri: mediaUrl(c.url)! }} style={{ width: cell * 0.62, height: cell * 0.62 }} contentFit="contain" />
                      ) : noto ? (
                        <Emoji emoji={c.char!} url={null} size={cell * 0.62} />
                      ) : (
                        <Text style={{ fontSize: cell * 0.62 }}>{c.char}</Text>
                      )}
                    </DrawerPressable>
                    );
                  })}
                </View>
              )
            }
            contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }}
          />
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: { marginHorizontal: 12, marginTop: 0, marginBottom: 6 },
  tabs: { flexGrow: 0, height: TAB_H },
  tabsRow: { paddingHorizontal: 4 },
  tab: { height: TAB_H, alignItems: "center", justifyContent: "center" },
  header: { fontSize: 13, fontWeight: "600", paddingHorizontal: 8, height: HEADER_H, lineHeight: HEADER_H },
  list: { flex: 1 },
  row: { flexDirection: "row" },
  cell: { alignItems: "center", justifyContent: "center", borderRadius: 10 },
  empty: { textAlign: "center", padding: 24 },
});
