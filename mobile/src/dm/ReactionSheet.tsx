import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { FlatList, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { DrawerPressable } from "../ui/SheetRow";
import { useScreenReader } from "../ui/useScreenReader";

import { Avatar, AvatarImage } from "../ui/Avatar";
import { useApi } from "./hooks";
import { Sheet } from "../ui/Sheet";
import type { Theme } from "../ui/theme";
import type { MessageReaction } from "./types";
import { Text } from "../ui/Text";
import { Loader } from "../ui/Loading";
import { Emoji } from "../post/Emoji";
import { Ionicons } from "../ui/icons";
import { useT } from "../i18n";
import { useAuthMaybe } from "../auth/AuthProvider";
import m from "../i18n/messages/dm";
import common from "../i18n/messages/common";
import feedWeb from "../../../next-app/lib/i18n/messages/cFeed";
import { countPillTipShown, endPillTip, noteYourRowUsed, pillTipDue } from "../post/pillTip";

/** What the sheet is about: a DM message, or a post/comment (a comment is a post row). */
export type ReactionSubject = { kind: "message" | "post"; id: number; reactions: MessageReaction[] };

/**
 * Who reacted, with what: a tab per emoji ("❤️ 3 · 😂 2"), and no "Alle" tab
 * (Thea, 2026-11-24). `startOn` opens it on one emoji's tab (a tapped pill).
 *
 * YOU COME FIRST (Thea, 2026-11-22): on each tab, a row that takes yours off
 * when it is yours, or adds it when it is not, so the pills' double tap has
 * single taps here too. Anyone else's row is only a name: it opens nothing.
 */
export function ReactionSheet({
  subject,
  selfId,
  t,
  onClose,
  onToggleMine,
  canReact = true,
  startOn,
}: {
  subject: ReactionSubject | null;
  selfId: number | null;
  t: Theme;
  onClose: () => void;
  /** Yours on that emoji, or off it. The sheet stays open. */
  onToggleMine: (emoji: string, url: string | null) => void;
  /** A reader who may not react (not a member, blocked) sees only who reacted. */
  canReact?: boolean;
  /** The tapped pill's emoji: its tab opens. Without it, the first tab. */
  startOn?: string | null;
}) {
  const api = useApi();
  const tm = useT(m);
  const tc = useT(common);
  const reduced = useReducedMotion();
  const [tab, setTab] = useState<string | undefined>(startOn ?? undefined);

  const kind = subject?.kind === "post" ? "post" : "dm";
  const { data, isLoading } = useQuery({
    queryKey: [kind, "reactors", subject?.id, subject?.reactions.map((r) => r.emoji + r.count).join()],
    queryFn: async () => (await (subject!.kind === "post" ? api.postReactors(subject!.id) : api.reactors(subject!.id))).data,
    enabled: !!subject,
    // Your own add or remove changes the key: the names stay while the new list comes.
    // Only the same post's or message's: the sheet stays mounted, and another one's names are not these.
    placeholderData: (previous, query) => (query?.queryKey[0] === kind && query.queryKey[2] === subject?.id ? previous : undefined),
  });

  const live = subject?.reactions ?? [];
  // WHAT THE SHEET OPENED WITH, kept until it closes (Thea, 2026-11-23): the tabs'
  // order and the height of its tallest tab. So a tab emptied by your own removal
  // stays (at 0, with your undo row); the tabs do not reorder as counts change;
  // your row does not vanish under the finger; and the sheet keeps one height.
  const [opened, setOpened] = useState<{ id: number; order: { emoji: string; url: string | null }[]; rows: number } | null>(null);
  if (!subject && opened) setOpened(null);
  if (subject && opened?.id !== subject.id) {
    const shownNow = live.filter((r) => r.count > 0).sort((x, y) => y.count - x.count);
    setOpened({
      id: subject.id,
      order: shownNow.map((r) => ({ emoji: r.emoji, url: r.url })),
      rows: tallest(shownNow, canReact),
    });
    setTab(startOn ?? undefined);
  }
  const order = opened?.order ?? [];
  // An emoji added while it is open goes at the end.
  const added = live.filter((r) => r.count > 0 && !order.some((o) => o.emoji === r.emoji));
  const tabs = [...order, ...added.map((r) => ({ emoji: r.emoji, url: r.url }))].map((o) => {
    const now = live.find((r) => r.emoji === o.emoji);
    return { emoji: o.emoji, url: now?.url ?? o.url, count: now?.count ?? 0, mine: now?.mine ?? false };
  });
  const shown = tab && tabs.some((r) => r.emoji === tab) ? tab : (tabs[0]?.emoji ?? null);
  // YOUR PICTURE FROM THE SESSION, not from the list of names (Thea, 2026-11-24):
  // the list drops you while a reaction of yours comes and goes, and your row then
  // showed a stand-in figure and loaded your picture again on every tap.
  const auth = useAuthMaybe();
  const me = auth?.state.status === "signedIn" ? auth.state.me : null;
  // Your row on this tab: to take yours off or (again) add it, turning between
  // "fjern" and "tilføj" in place. A reader who may not react sees their own as
  // a name only.
  const own = tabs.filter((r) => r.emoji === shown && (r.mine || canReact));
  const others = (data ?? []).filter((r) => r.user.id !== selfId && r.emoji === shown);
  // One height while open: the tallest tab it opened with, grown if more came.
  const rowsNow = tallest(tabs, canReact);
  // Never past the sheet's own cap (60% of the screen, less its handle and tabs): there it scrolls.
  const { height: screenH } = useWindowDimensions();
  // The cap leaves room for the double-tap tip under the list (`PillTip`), so a
  // long list never pushes the tip and its "OK" out of the sheet.
  const listHeight = Math.min(Math.max(opened?.rows ?? 0, rowsNow) * ROW + 8, screenH * 0.6 - SHEET_CHROME - TIP_ROOM);

  // THE CHOSEN TAB SLIDES, as the app's tab menus do (ui/TabRow): the tinted pill
  // moves to the tapped tab and the row scrolls it to the middle, both over 250 ms.
  const tabRow = useRef<ScrollView>(null);
  const [rowWidth, setRowWidth] = useState(0);
  const [contentWidth, setContentWidth] = useState(0);
  const [tabAt, setTabAt] = useState<Record<string, { x: number; width: number }>>({});
  // HALF A TAB AT THE EDGE (Thea, 2026-11-24): where the tabs run past the
  // sheet, the space between them grows a little so the row ends halfway
  // through a tab, and it shows that it scrolls. From the tabs' widths, which
  // the spacing does not change.
  const cut = halfTabGap(tabs.map((r) => tabAt[r.emoji]?.width), rowWidth);
  const extraGap = cut?.extra ?? 0;
  const pillX = useSharedValue(0);
  const pillW = useSharedValue(0);
  // SLIDING IS FOR A TAB TAPPED IN THE OPEN DRAWER (Thea, 2026-11-24). Opening,
  // the row and the pill are simply where they belong: the tabs are measured
  // over a few frames, and each new measure is no reason to slide.
  const picked = useRef(false);
  const at = shown ? tabAt[shown] : undefined;
  useEffect(() => {
    if (!subject) {
      picked.current = false;
      return;
    }
    if (!at) return;
    const smooth = picked.current && !reduced;
    pillX.value = smooth ? withTiming(at.x, SLIDE) : at.x;
    pillW.value = smooth ? withTiming(at.width, SLIDE) : at.width;
    if (!(contentWidth > rowWidth && rowWidth)) return;
    const end = contentWidth - rowWidth;
    // A tab tapped is brought to the middle, sliding. Opening, the row is put
    // where the chosen tab is whole and the right edge cuts a later tab through
    // its emoji (`openingScroll`), so the row shows that it scrolls on.
    const target = smooth
      ? Math.max(0, Math.min(at.x - (rowWidth - at.width) / 2, end))
      : openingScroll(tabs.map((r) => tabAt[r.emoji]), tabs.findIndex((r) => r.emoji === shown), rowWidth, end);
    tabRow.current?.scrollTo({ x: target, animated: smooth });
  }, [at?.x, at?.width, rowWidth, contentWidth, reduced, !!subject]); // eslint-disable-line react-hooks/exhaustive-deps
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: pillX.value }], width: pillW.value }));
  const measureTab = (key: string) => (e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    setTabAt((m) => (m[key]?.x === x && m[key]?.width === width ? m : { ...m, [key]: { x, width } }));
  };

  const ownRow = (r: (typeof tabs)[number]) => {
    const inside = (
      <>
      {r.mine ? (
        <AvatarImage url={me?.avatar?.small} size={40} />
      ) : (
        <View style={[styles.plus, { backgroundColor: t.fill, borderColor: `${t.primary}59` }]}>
          <Ionicons name="add" size={22} color={t.primary} />
        </View>
      )}
      {r.mine ? (
        <>
          <View style={{ flex: 1 }}>
            <Text style={[styles.name, { color: t.text }]}>{tm.you}</Text>
            {canReact && <Text style={{ color: t.muted, fontSize: 13 }}>{tm.removeYours}</Text>}
          </View>
          <View style={styles.rowEmoji}>
            <Emoji emoji={r.emoji} url={r.url} size={28} />
          </View>
        </>
      ) : (
        // Not yours yet: what the row does, with the emoji it adds (OSO-1607).
        <View style={styles.add}>
          <Text style={[styles.name, { color: t.text }]}>{tm.addYours}</Text>
          <Emoji emoji={r.emoji} url={r.url} size={24} />
        </View>
      )}
      </>
    );
    if (!canReact)
      return (
        <View key="self" style={styles.row} accessible accessibilityLabel={[tm.you, face(r.emoji, r.url)].join(", ")}>
          {inside}
        </View>
      );
    return (
      <DrawerPressable
        key="self"
        onPress={() => {
          noteYourRowUsed();
          onToggleMine(r.emoji, r.url);
        }}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
        accessibilityRole="button"
        accessibilityLabel={r.mine ? [tm.you, face(r.emoji, r.url), tm.removeYours].join(", ") : `${tm.addYours} ${face(r.emoji, r.url)}`}
      >
        {inside}
      </DrawerPressable>
    );
  };

  return (
    <Sheet open={!!subject} onClose={onClose} maxHeightRatio={0.6}>
      <ScrollView
        ref={tabRow}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.tabs, { gap: TAB_GAP + extraGap }]}
        onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
        onContentSizeChange={(w) => setContentWidth(w)}
      >
        {at && <Animated.View pointerEvents="none" style={[styles.pill, { backgroundColor: t.primaryMuted }, pill]} />}
        {tabs.map((r) => (
          <View key={r.emoji} onLayout={measureTab(r.emoji)}>
            <Tab t={t} active={shown === r.emoji} onPress={() => {
              picked.current = true;
              setTab(r.emoji);
            }} emoji={r.emoji} url={r.url} label={String(r.count)} />
          </View>
        ))}
      </ScrollView>
      <View style={[styles.divider, { backgroundColor: t.border }]} />
      <FlatList
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        data={others}
        // ONE HEIGHT FROM THE FIRST FRAME (Thea, 2026-11-24): the drawer slides up at the
        // height it is first drawn at. As a minimum, the first opening's "loading" line
        // made it taller, and the names arriving changed it again mid-slide: it seemed to
        // open twice. A fixed height, the loading line inside it.
        style={{ height: listHeight }}
        ListHeaderComponent={<>{own.map(ownRow)}</>}
        ListFooterComponent={isLoading ? <Loader fill={false} /> : null}
        keyExtractor={(r, i) => `${r.user.id}-${r.emoji}-${i}`}
        renderItem={({ item }) => (
          // Only a name: who, with what (said, not left to the picture inside, OSO-1293).
          <View style={styles.row} accessible accessibilityLabel={[item.user.name ?? tc.unknown, face(item.emoji, item.url)].join(", ")}>
            <Avatar user={item.user} size={40} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.name, { color: t.text }]}>{item.user.name ?? tc.unknown}</Text>
            </View>
            {/* A custom emoji's `emoji` is its name, the picture is in `url` (OSO-1002). Never wider than its cell, so the name keeps its room. */}
            <View style={styles.rowEmoji}>
              <Emoji emoji={item.emoji} url={item.url} size={28} />
            </View>
          </View>
        )}
      />
      <PillTip open={!!subject} t={t} />
    </Sheet>
  );
}

/** A row's height: an avatar (40) and its padding (2 × 8). */
const ROW = 56;
/** The sheet's handle, tabs and line above the list. */
const SHEET_CHROME = 72;
/** The space between tabs, and the row's padding at each end. */
const TAB_GAP = 6;
const TAB_PAD = 12;
/** From a tab's left edge to the middle of its emoji: its padding (12) and half the emoji (18) — Thea, 2026-11-24: half an emoji, not half a tab. */
const TAB_EMOJI_MIDDLE = 12 + 9;
/** The space between tabs may go this far either way to end the row on half a tab. */
const MIN_GAP = 4;
const MAX_GAP = 16;

/**
 * The rows of the sheet's tallest tab: an emoji's count, plus your add row
 * where it is not yours and you may react.
 */
function tallest(tabs: readonly { count: number; mine: boolean }[], canReact: boolean) {
  return Math.max(0, ...tabs.map((r) => r.count + (!r.mine && canReact ? 1 : 0)));
}

/**
 * How much to add between the tabs (or take away: down to 4 between them, up
 * to 16) so the row's visible width ends at the middle of a tab, as near the
 * usual spacing as can be — the web's rule (WhoReacted) — and which tab is
 * cut. Null while the tabs fit or are not all measured yet.
 */
export function halfTabGap(widths: readonly (number | undefined)[], rowWidth: number): { extra: number; index: number } | null {
  if (!rowWidth || widths.some((w) => w === undefined)) return null;
  const ws = widths as number[];
  const content = TAB_PAD * 2 + ws.reduce((n, w) => n + w, 0) + TAB_GAP * Math.max(0, ws.length - 1);
  if (content <= rowWidth) return null;
  let best: number | null = null;
  let index = 0;
  let before = TAB_PAD;
  for (let i = 1; i < ws.length; i++) {
    before += ws[i - 1];
    // Tab i's middle on the edge: the padding, the i tabs before it, i gaps and half of it.
    const gap = (rowWidth - TAB_EMOJI_MIDDLE - before) / i;
    if (gap >= MIN_GAP && gap <= MAX_GAP && (best === null || Math.abs(gap - TAB_GAP) < Math.abs(best - TAB_GAP))) {
      best = gap;
      index = i;
    }
  }
  return best === null ? null : { extra: best - TAB_GAP, index };
}

/**
 * Where the tab row starts as the drawer opens on tab `k`: as far left as
 * keeps tab `k` whole while the right edge goes through the emoji of a later
 * tab — the half tab that says "scroll for more". The start when that is 0;
 * the end when no later tab can be cut so.
 */
export function openingScroll(tabs: readonly ({ x: number; width: number } | undefined)[], k: number, rowWidth: number, end: number): number {
  const at = tabs[k];
  if (!at) return 0;
  for (let m = k + 1; m < tabs.length; m++) {
    const cutAt = tabs[m];
    if (!cutAt) return 0;
    const s = cutAt.x + TAB_EMOJI_MIDDLE - rowWidth;
    if (s <= 0) return 0;
    if (s > end) break;
    if (s <= at.x) return s;
  }
  return at.x + at.width <= rowWidth ? 0 : end;
}

/**
 * The double-tap tip (`post/pillTip`), in the web's tips card's look: the
 * "Tips" chip, small text, "OK" in the primary colour. Decided as the sheet
 * opens, so it is in the first frame the sheet slides up with.
 *
 * NOT WITH A SCREEN READER: its double tap is its press, so the shortcut does
 * not exist there — the pill's "Tilføj din" action and the "Dig" row do it.
 */
function PillTip({ open, t }: { open: boolean; t: Theme }) {
  const tm = useT(m);
  const tf = useT(feedWeb);
  const reader = useScreenReader();
  const [opening, setOpening] = useState({ open: false, show: false });
  if (opening.open !== open) setOpening({ open, show: open && pillTipDue() });
  const show = opening.open && opening.show && !reader;
  // Counted once per opening that shows it, also under StrictMode's double effects.
  const counted = useRef(false);
  useEffect(() => {
    if (!show) {
      counted.current = false;
      return;
    }
    if (counted.current) return;
    counted.current = true;
    countPillTipShown();
  }, [show]);
  if (!show) return null;
  return (
    <View style={[styles.tip, { borderColor: t.border, backgroundColor: t.card }]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Text style={[styles.tipChip, { backgroundColor: t.primaryMuted, color: t.primary }]}>{tf.tipsChip}</Text>
      <Text style={[styles.tipText, { color: t.text }]}>{tm.pillTip}</Text>
      <Pressable
        onPress={() => {
          endPillTip();
          setOpening((o) => ({ ...o, show: false }));
        }}
        hitSlop={10}
        accessibilityRole="button"
      >
        <Text style={[styles.tipOk, { color: t.primary }]}>{tm.pillTipOk}</Text>
      </Pressable>
    </View>
  );
}

/** Room kept under the list for `PillTip`: its card, three short lines and its margins. */
const TIP_ROOM = 112;

/** The app's tab slide (ui/TabRow). */
const SLIDE = { duration: 250, easing: Easing.out(Easing.cubic) };

/** An emoji as a screen reader should say it: a group's own by its `:name:`. */
const face = (emoji: string, url: string | null) => (url ? `:${emoji}:` : emoji);

function Tab({ t, active, onPress, label, emoji, url }: { t: Theme; active: boolean; onPress: () => void; label: string; emoji?: string; url?: string | null }) {
  return (
    <Pressable
      onPress={onPress}
      style={styles.tab}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={emoji ? `${face(emoji, url ?? null)} ${label}` : label}
    >
      {emoji ? <Emoji emoji={emoji} url={url ?? null} size={18} /> : null}
      <Text style={{ color: active ? t.primary : t.muted, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The tips card's look (web FeedAside): a card, the "Tips" chip, small text, "OK".
  tip: { marginHorizontal: 16, marginTop: 8, marginBottom: 4, padding: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, gap: 8, alignItems: "flex-start" },
  tipChip: { fontSize: 12, fontWeight: "600", paddingHorizontal: 12, paddingVertical: 4, borderRadius: 999, overflow: "hidden" },
  tipText: { fontSize: 12, lineHeight: 19 },
  tipOk: { fontSize: 12, fontWeight: "500" },
  tabs: { paddingHorizontal: TAB_PAD, paddingBottom: 8 },
  tab: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, height: 34, borderRadius: 17 },
  // The chosen tab's tint, sliding behind the tabs (its left is the transform).
  pill: { position: "absolute", left: 0, top: 0, height: 34, borderRadius: 17 },
  divider: { height: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  name: { fontSize: 16, fontWeight: "500" },
  rowEmoji: { maxWidth: 96, overflow: "hidden" },
  add: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  // Your add row's "+", where an avatar goes.
  plus: { width: 40, height: 40, borderRadius: 20, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
});
