import { LinearGradient } from "expo-linear-gradient";
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Pressable, ScrollView, StyleSheet, View, type LayoutRectangle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { useTheme } from "./theme";
import { KeptActive, KeptShown } from "./KeptPages";
import { tabPeek } from "./tabPeek";
import { Text } from "./Text";

/** Tab labels and their badge grow to twice their size (WCAG 1.4.4, OSO-1339); the row scrolls sideways when they no longer fit. */
const CAP = 2;

export type RowMemory = {
  scroll: number;
  bar: { x: number; width: number } | null;
  /** The row as it was last measured, so a fresh row draws whole on its first frame. */
  measured?: { width: number; content: number; layouts: Record<string, LayoutRectangle>; natural: Record<string, number> };
};
const SLIDE = { duration: 250, easing: Easing.out(Easing.cubic) };
const PAD = 14;
const GAP = 4;

/**
 * THE WEB'S TAB ROW (next-app components/ui/TabRow.tsx), for the group's tabs,
 * the admin pages and the settings: grey words on one line, the chosen one
 * purple and bold with a 3px purple bar under it — told apart by bar and
 * weight as well as colour, so it survives without colour.
 *
 * The bar SLIDES to the tab you choose, and the row scrolls that tab to its
 * middle at the same time. Where there are more tabs than room, the row's ends
 * fade into the page, and the line under the row fades out at both ends.
 *
 * `fill` when the tabs should share the width (two or three tabs).
 *
 * A TAP ANSWERS IN THE ROW AT ONCE — the colour, the bar, the scroll — and the
 * page behind it changes after, as a transition, so building the new page
 * never holds the row up (Thea, 2026-10-07: "lagging … everything flickers").
 * A screen that remounts the row keeps its `memory`, measurements included,
 * so the new row's first frame is already the old row's last.
 */
export function TabRow<K extends string>({
  tabs,
  active: ownActive,
  onPick,
  fill = false,
  ground,
  memory,
  followsPages = false,
}: {
  /** `icon` draws beside the words, in the label's colour (the group's Chat tab). */
  /**
   * `dot`, where there is no `badge`: a quiet mark that something is new (the
   * group's Chat tab, for a member reading along), said aloud as `dotLabel`
   * after the tab's name.
   */
  tabs: { key: K; label: string; badge?: number; dot?: boolean; dotLabel?: string; icon?: (color: string) => ReactNode }[];
  active: K;
  onPick: (key: K) => void;
  fill?: boolean;
  /** The page colour the ends fade into. */
  ground?: string;
  /**
   * Kept by a screen that remounts the row on every switch (the group's tabs
   * live in each tab's own list): the row's scroll position and where the bar
   * last was, so a fresh row starts there and slides on.
   */
  memory?: RefObject<RowMemory>;
  /** On a page kept by KeptPages: the shown tab is KeptPages' (`active` is only its own page's). */
  followsPages?: boolean;
}) {
  const keptActive = useContext(KeptActive);
  const active = (followsPages && keptActive !== null ? keptActive : ownActive) as K;
  // On a kept page out of sight: snap, animate nothing, write nothing to `memory`.
  const keptShown = useContext(KeptShown);
  const onScreen = !followsPages || keptShown !== false;
  const onScreenRef = useRef(onScreen);
  onScreenRef.current = onScreen;
  const t = useTheme();
  const reduced = useReducedMotion();
  const row = useRef<ScrollView>(null);
  const own = useRef<RowMemory>({ scroll: 0, bar: null });
  const kept = memory ?? own;
  const measured = kept.current.measured;
  const [startOffset] = useState(() => ({ x: kept.current.scroll, y: 0 }));
  const [width, setWidth] = useState(measured?.width ?? 0);
  const [content, setContent] = useState(measured?.content ?? 0);
  // Where the row is scrolled, for its end fades only: kept in a ref, and the
  // row drawn again only when a fade comes or goes — not on every scroll
  // event of a slide, which restarted the page's switch each time and held
  // it back until the slide was done (measured 2026-10-07).
  const scrollX = useRef(kept.current.scroll);
  const [, setEdges] = useState("");
  const updateEdges = (x: number) => {
    scrollX.current = x;
    setEdges(`${x > 2}${x + width < content - 2}`);
  };
  const [layouts, setLayouts] = useState<Partial<Record<K, LayoutRectangle>>>((measured?.layouts ?? {}) as Partial<Record<K, LayoutRectangle>>);
  // Each tab's own width (its words and badge, without the room around
  // them), and from those the room that makes the row's edge cut a tab.
  const [natural, setNatural] = useState<Record<string, number>>(measured?.natural ?? {});
  const known = tabs.every((tab) => natural[tab.key] !== undefined);
  const peek = fill || !known ? 0 : tabPeek(tabs.map((tab) => natural[tab.key]! + 2 * PAD), GAP, width);
  // A row seen for the first time is drawn once it knows its room, not
  // before: else its tabs would shift sideways on its second frame.
  const hidden = !fill && (!known || !width);
  if (onScreen) kept.current.measured = { width, content, layouts: layouts as Record<string, LayoutRectangle>, natural };
  // The tab just tapped, shown as chosen before the screen has caught up.
  const [tapped, setTapped] = useState<K | null>(null);
  if (tapped !== null && tapped === active) setTapped(null);
  const shown = tapped ?? active;
  const pick = (key: K) => {
    if (key === shown) return;
    setTapped(key);
    onPick(key);
  };
  const x = useSharedValue(0);
  const w = useSharedValue(0);
  const placed = useRef(false);
  const placedPeek = useRef(peek);

  const at = layouts[shown];
  useEffect(() => {
    if (!at || !width) return;
    const target = Math.max(0, Math.min(at.x - (width - at.width) / 2, content - width));
    if (!onScreen) {
      x.value = at.x;
      w.value = at.width;
      if (content > width) row.current?.scrollTo({ x: target, animated: false });
      placed.current = true;
      return;
    }
    // A fresh row starts exactly where the last row in sight was — set here,
    // not left to `contentOffset`, which not every platform applies.
    if (!placed.current && content > width) row.current?.scrollTo({ x: kept.current.scroll, animated: false });
    const from = !placed.current ? kept.current.bar : null;
    if (from && !reduced) {
      x.value = from.x;
      w.value = from.width;
    }
    // New room around the tabs moves them all: the bar goes straight to its
    // tab then, it does not slide there as if a tab had been chosen.
    const smooth = ((placed.current && placedPeek.current === peek) || !!from) && !reduced;
    placedPeek.current = peek;
    kept.current.bar = { x: at.x, width: at.width };
    x.value = smooth ? withTiming(at.x, SLIDE) : at.x;
    w.value = smooth ? withTiming(at.width, SLIDE) : at.width;
    // The chosen tab to the middle of the row, moving only the row. Where it
    // is going is what the next row starts from — at once, not as the scroll
    // events come (a slide sends few or none): the row that came into sight
    // started from 0 and slid past every tab again (measured 2026-10-07).
    if (content > width) {
      kept.current.scroll = target;
      row.current?.scrollTo({ x: target, animated: smooth });
    }
    placed.current = true;
  }, [at?.x, at?.width, width, content, reduced, onScreen, peek]); // eslint-disable-line react-hooks/exhaustive-deps

  // Gone before its slide ended (the new page came quickly): the next row
  // carries on from where the bar is, not from where it was going.
  useEffect(
    () => () => {
      if (placed.current && onScreenRef.current) kept.current.bar = { x: x.value, width: w.value };
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const bar = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }], width: w.value }));
  const fadeTo = ground ?? t.bg;
  const clear = fadeTo.startsWith("#") && fadeTo.length === 7 ? `${fadeTo}00` : "transparent";
  const overflow = content > width + 1;

  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={hidden && styles.unmeasured}>
      <LinearGradient
        pointerEvents="none"
        colors={["transparent", t.border, t.border, "transparent"]}
        locations={[0, 0.06, 0.94, 1]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={styles.line}
      />
      <ScrollView
        ref={row}
        horizontal
        scrollEnabled={overflow}
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        // Once, when the row is made: a new offset object on every redraw was
        // applied again by Android mid-slide, throwing the row back and
        // letting it slide on again (Thea, 2026-10-08: "back and forth").
        contentOffset={startOffset}
        onContentSizeChange={(cw) => setContent(cw)}
        onScroll={(e) => updateEdges(e.nativeEvent.contentOffset.x)}
        // Where the row rests after the reader moved it is what a new row
        // starts from — never a point in the row's own slide: a slide still
        // under way wrote its halfway place, and the next page's row jumped
        // back there and slid again (Thea's screen recording, 2026-10-07,
        // frame 9). The slide itself records where it is going.
        onScrollEndDrag={(e) => {
          if (onScreenRef.current) kept.current.scroll = e.nativeEvent.contentOffset.x;
        }}
        onMomentumScrollEnd={(e) => {
          if (onScreenRef.current) kept.current.scroll = e.nativeEvent.contentOffset.x;
        }}
        scrollEventThrottle={32}
        contentContainerStyle={[styles.tabs, fill && { flexGrow: 1 }]}
      >
        {tabs.map((tab) => {
          const on = tab.key === shown;
          return (
            <Pressable
              key={tab.key}
              onPress={() => pick(tab.key)}
              onLayout={(e) => {
                const l = e.nativeEvent.layout;
                setLayouts((prev) => (prev[tab.key]?.x === l.x && prev[tab.key]?.width === l.width ? prev : { ...prev, [tab.key]: l }));
              }}
              accessibilityRole="tab"
              accessibilityLabel={!tab.badge && tab.dot && tab.dotLabel ? `${tab.label}, ${tab.dotLabel}` : undefined}
              accessibilityState={{ selected: on }}
              style={[styles.tab, { paddingHorizontal: PAD + peek }, fill && styles.fill]}
            >
              <View
                style={styles.words}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  setNatural((prev) => (prev[tab.key] === w ? prev : { ...prev, [tab.key]: w }));
                }}
              >
                {tab.icon?.(on ? t.primary : t.muted)}
                <SteadyLabel label={tab.label} on={on} color={on ? t.primary : t.muted} />
                {!!tab.badge && (
                  <View style={[styles.badge, { backgroundColor: t.primary }]}>
                    <Text maxFontSizeMultiplier={CAP} style={[styles.badgeText, { color: t.primaryText }]}>
                      {tab.badge > 99 ? "99+" : tab.badge}
                    </Text>
                  </View>
                )}
                {!tab.badge && tab.dot && <View style={[styles.dot, { backgroundColor: t.primary }]} />}
              </View>
            </Pressable>
          );
        })}
        {at && <Animated.View pointerEvents="none" style={[styles.bar, { backgroundColor: t.primary }, bar]} />}
      </ScrollView>
      {overflow && scrollX.current > 2 && (
        <LinearGradient pointerEvents="none" colors={[fadeTo, clear]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[styles.fade, { left: 0 }]} />
      )}
      {overflow && scrollX.current + width < content - 2 && (
        <LinearGradient pointerEvents="none" colors={[clear, fadeTo]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[styles.fade, { right: 0 }]} />
      )}
    </View>
  );
}

/** A label that keeps its width when it turns bold: the bold word holds the room, unseen. */
function SteadyLabel({ label, on, color }: { label: string; on: boolean; color: string }) {
  return (
    <View>
      <Text maxFontSizeMultiplier={CAP} style={[styles.label, styles.hold]} accessibilityElementsHidden importantForAccessibility="no">
        {label}
      </Text>
      <Text maxFontSizeMultiplier={CAP} style={[styles.label, styles.shown, { color, fontWeight: on ? "600" : "500" }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { position: "absolute", left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth * 2 },
  tabs: { flexDirection: "row", gap: GAP },
  // `minHeight`: a tab grows with a large text size instead of cutting its label.
  tab: { minHeight: 40, paddingVertical: 6, flexDirection: "row", alignItems: "center" },
  words: { flexDirection: "row", alignItems: "center", gap: 6 },
  unmeasured: { opacity: 0 },
  fill: { flex: 1, justifyContent: "center" },
  label: { fontSize: 14 },
  hold: { fontWeight: "600", opacity: 0 },
  shown: { position: "absolute", left: 0, right: 0, textAlign: "center" },
  bar: { position: "absolute", left: 0, bottom: 0, height: 3 },
  fade: { position: "absolute", top: 0, bottom: 0, width: 32 },
  badge: { minWidth: 18, minHeight: 18, paddingHorizontal: 5, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  badgeText: { fontSize: 11, fontWeight: "600" },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
