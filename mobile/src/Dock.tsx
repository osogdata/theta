import { Feather, Ionicons, MessagesIcon } from "./ui/icons";
import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import { Image } from "expo-image";
import { useIsFocused, useSegments } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View, useColorScheme, type LayoutChangeEvent } from "react-native";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { useT } from "./i18n";
import { useLook } from "./settings/appearance";
import m from "./i18n/messages/shell";
import { lastDockCounts, sayRise } from "./shell/dockCounts";
import type { Tab, TabKey } from "./tabs";
import { Text } from "./ui/Text";
import { useDockStrips } from "./shell/sides";

const glyph = require("../assets/glyph.png");

export const DOCK_HEIGHT = 60;

/**
 * On iOS the dock floats: a pill clear of the screen's sides, sitting low over
 * the home indicator's strip, as the system's own tab bars do
 * do. Android keeps the edge-to-edge bar over its own buttons.
 */
const PILL = Platform.OS === "ios";
/**
 * iOS's own tab bars switch the moment a finger lands. Ours opens the tab when
 * the finger lifts, on both platforms (WCAG 2.5.2: a finger that lands on the
 * wrong tab can slide off and nothing happens). On iOS the highlight still
 * moves to the tab as the finger lands, the feel of the system's bars, and
 * goes back if the finger slides off instead.
 */
const SLIDE_ON_TOUCH = Platform.OS === "ios";
/** The pill's gap to the screen's sides, and its least gap to the bottom. */
const PILL_MARGIN = 16;
/** How far the pill sits into the home indicator's strip. */
const PILL_INTO_INSET = 12;

function pillBottom(bottomInset: number): number {
  return Math.max(bottomInset - PILL_INTO_INSET, PILL_MARGIN);
}

/**
 * The cards' 8 between a list's last card and a solid dock (Android): the
 * pill's `dockSpace` already ends 8 above it.
 */
export const DOCK_GAP = PILL ? 0 : 8;

/** The room the dock takes from the bottom of the screen: what a page leaves free under its content. */
export function dockSpace(bottomInset: number): number {
  return PILL ? DOCK_HEIGHT + pillBottom(bottomInset) + 8 : DOCK_HEIGHT + bottomInset;
}

/**
 * iOS 26's Liquid Glass where the runtime has it; the solid pill everywhere
 * else (Android, iOS < 26). Asked once — it cannot change while the app runs.
 */
const GLASS = isGlassEffectAPIAvailable();

type Props = {
  tabs: Tab[];
  active: TabKey;
  badges: Partial<Record<TabKey, number>>;
  /** Whose counts they are: the signed-in account's id. */
  who: number;
  avatarUrl: string | null;
  /** No answer from the server (OSO-1068): a cloud on the avatar, until there is one. */
  offline?: boolean;
  bottomInset: number;
  onPress: (key: TabKey) => void;
};

/**
 * The bar at the bottom: a floating pill on iOS, edge to edge with square
 * corners on Android. Outline icons —
 * the web header's, in both modes (Thea, 2026-10-08). The chosen tab is its
 * icon on a filled square with rounded corners — told apart by the filled
 * shape, not by colour alone. The home tab is Theta's glyph,
 * the web header's mark; the profile tab is the reader's avatar once we know
 * who they are, ringed when chosen.
 *
 * On iOS 26 the bar is a native glass surface, so the feed shows through it
 * as it scrolls underneath; elsewhere it is opaque — white over the grey
 * page, lifted by a shadow; gray-900 under a line on the black one — and runs on under Android's own
 * buttons (`bottomInset`), so the bar and the strip below it are one colour. Android gets no blur on purpose: its BlurView has to wrap the
 * content it blurs, and that content is the tabs' screens.
 */

export function Dock({ tabs, active, badges, who, avatarUrl, offline = false, bottomInset, onPress }: Props) {
  const isDark = useColorScheme() === "dark";
  const contrast = useLook().contrast;
  const scheme = isDark ? (contrast ? darkContrast : dark) : contrast ? lightContrast : light;
  const t = useT(m);
  // An opaque violet-50 pill on glass reads as a sticker; let it tint instead.
  const c = GLASS ? { ...scheme, activeBg: scheme.activeBgGlass } : scheme;
  // Android's bar runs to the phone's edges sideways: the side strips beside it
  // take its colour and its line (src/shell/sides.tsx). Not iOS's floating pill,
  // and not while a page over the tabs (Opret opslag, Anmeld) hides the bar.
  // Giv feedback is see-through (app/_layout.tsx): the bar still shows under it.
  const focused = useIsFocused();
  const top = useSegments()[0];
  const covered = !focused && top !== "feedback";
  useDockStrips(PILL || covered ? null : { color: c.surface, border: c.shadow ? "transparent" : c.border, height: DOCK_HEIGHT + bottomInset });
  const slide = useSlide(tabs.length, tabs.findIndex((tab) => tab.key === active));
  // A rise in a tab's count is said aloud, as the web's header does (OSO-642,
  // WCAG 4.1.3): never the first count, and both rises in one sentence. The
  // last counts outlive the dock, which is unmounted under a post, a thread or
  // the keyboard, so a rise while it was away is said when it comes back.
  const badgeKey = tabs.map((tab) => badges[tab.key] ?? 0).join(",");
  useEffect(() => {
    // The kept `/me`'s counts are not compared: the server's are the first.
    if (lastDockCounts.waiting) return;
    // Another account's counts are a first count again, not a rise.
    const before = lastDockCounts.who === who ? lastDockCounts.current : null;
    lastDockCounts.who = who;
    lastDockCounts.current = badges;
    if (!before) return;
    const rose = tabs
      .filter((tab) => (badges[tab.key] ?? 0) > (before[tab.key] ?? 0))
      .map((tab) => t.tabUnread(t.tab(tab.key), badges[tab.key]!));
    if (rose.length) sayRise.say(rose.join(". "));
  }, [badgeKey, who, t]);
  // The highlight sets off on the UI thread first, so it moves while React
  // is still drawing the tab it is going to.
  const chose = useRef(false);
  const activeIndex = tabs.findIndex((tab) => tab.key === active);
  const choose = (i: number) => {
    chose.current = true;
    slide.to(i);
    onPress(tabs[i].key);
  };
  // A press that ended without choosing (the finger slid off): the highlight back
  // on the open tab. After the frame, so a press that does choose is seen first.
  const released = () =>
    requestAnimationFrame(() => {
      if (!chose.current) slide.to(activeIndex);
      chose.current = false;
    });

  return (
    <View
      pointerEvents="box-none"
      style={PILL ? [styles.wrapPill, { bottom: pillBottom(bottomInset) }] : styles.wrap}
    >
      <Surface c={c} bottomInset={bottomInset}>
        <Highlight onLayout={slide.onLayout} moved={slide.moved} color={c.activeBg} />
        {tabs.map((tab, i) => {
          const isActive = tab.key === active;
          const count = badges[tab.key] ?? 0;
          const cloud = offline && tab.key === "profil";
          return (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityLabel={cloud ? t.tabOffline(t.tab(tab.key)) : count > 0 ? t.tabUnread(t.tab(tab.key), count) : t.tab(tab.key)}
              accessibilityState={{ selected: isActive }}
              onPressIn={SLIDE_ON_TOUCH ? () => slide.to(i) : undefined}
              onPressOut={SLIDE_ON_TOUCH ? released : undefined}
              onPress={() => choose(i)}
              style={styles.item}
              hitSlop={4}
            >
              <View style={styles.pill}>
                {tab.glyph ? (
                  <Image
                    source={glyph}
                    style={styles.glyph}
                    tintColor={isActive ? c.active : c.icon}
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                  />
                ) : tab.key === "profil" && avatarUrl ? (
                  // The ring is the dock's colour, drawn over the photo's edge but
                  // outside the photo Smart Invert keeps (ui/KeepColours); the photo stays 32pt.
                  <View style={styles.avatar}>
                    <Image accessibilityIgnoresInvertColors source={{ uri: avatarUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
                    {isActive && <View style={[styles.avatarRing, { borderColor: c.active }]} />}
                  </View>
                ) : tab.messages ? (
                  <MessagesIcon size={24} color={isActive ? c.active : c.icon} />
                ) : tab.feather ? (
                  <Feather name={tab.feather} size={24} color={isActive ? c.active : c.icon} />
                ) : (
                  // The outline icon in both states, as on the web: colour and
                  // the square carry the state.
                  <Ionicons name={tab.icon} size={27} color={isActive ? c.active : c.icon} />
                )}
                {cloud && (
                  <View style={[styles.offline, { borderColor: GLASS ? "transparent" : c.surface }]}>
                    <Ionicons name="cloud-offline" size={10} color="#ffffff" />
                  </View>
                )}
                {count > 0 && (
                  // On glass the selected tab's count gets a ring in the highlight's colour: the pill and the icon under it are the same violet.
                  <View style={[styles.badge, { backgroundColor: c.active, borderColor: GLASS ? (isActive ? c.activeBg : "transparent") : c.surface }]}>
                    <Text style={[styles.badgeText, { color: c.onActive }]}>{count > 99 ? "99+" : count}</Text>
                  </View>
                )}
              </View>
            </Pressable>
          );
        })}
      </Surface>
    </View>
  );
}

/** The highlight's size: the slot each tab's icon sits in. */
const HIGHLIGHT = 48;
/** Ease in and out: it sets off gently and settles gently (Niels, 2026-11-06). */
const SLIDE = { duration: 300, easing: Easing.inOut(Easing.cubic) };

/**
 * The chosen tab's highlight: ONE view under the row that slides from tab to
 * tab on the UI thread, rather than a square per tab that blinks on and off.
 * Always there and always coloured, only moved: a view that gains its colour
 * later loses its round corners on Android (Thea, 2026-10-07). It jumps
 * straight to its place on the first layout and under Reduce Motion.
 *
 * `to` starts the slide at the tap; the tab's own change (`index`) then finds
 * it already on its way and leaves it be.
 */
function useSlide(count: number, index: number) {
  const [width, setWidth] = useState(0);
  const reduced = useReducedMotion();
  const x = useSharedValue(-1);
  const aimed = useRef(-1);
  const slot = width / count;
  const at = (i: number) => slot * i + (slot - HIGHLIGHT) / 2;
  const to = (i: number) => {
    if (!width || i < 0 || i === aimed.current) return;
    const first = aimed.current < 0;
    aimed.current = i;
    x.value = first || reduced ? at(i) : withTiming(at(i), SLIDE);
  };
  useEffect(() => {
    // A new width (first layout) re-places it where it is aimed.
    aimed.current = -1;
  }, [width]);
  useEffect(() => to(index));
  const moved = useAnimatedStyle(() => ({ opacity: x.value < 0 ? 0 : 1, transform: [{ translateX: x.value }] }));
  return { to, moved, onLayout: (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width) };
}

function Highlight({ onLayout, moved, color }: { onLayout: (e: LayoutChangeEvent) => void; moved: ReturnType<typeof useSlide>["moved"]; color: string }) {
  return (
    <View pointerEvents="none" style={styles.track} onLayout={onLayout}>
      <Animated.View style={[styles.highlight, PILL && styles.highlightPill, { backgroundColor: color }, moved]} />
    </View>
  );
}

function Surface({ c, bottomInset, children }: { c: Palette; bottomInset: number; children: ReactNode }) {
  if (PILL) {
    if (GLASS) {
      return (
        <GlassView style={styles.pillDock} glassEffectStyle="regular" isInteractive>
          <View style={styles.row}>{children}</View>
        </GlassView>
      );
    }
    // iOS < 26: an opaque pill, lifted all round in Lys, ringed by the
    // header's line in Mørk.
    return (
      <View
        style={[
          styles.pillDock,
          { backgroundColor: c.surface },
          c.shadow ? { boxShadow: c.pillShadow } : { borderWidth: StyleSheet.hairlineWidth, borderColor: c.border },
        ]}
      >
        <View style={styles.row}>{children}</View>
      </View>
    );
  }
  if (GLASS) {
    return (
      <GlassView style={[styles.dock, { paddingBottom: bottomInset, borderTopColor: c.border }]} glassEffectStyle="regular">
        <View style={styles.row}>{children}</View>
      </GlassView>
    );
  }
  return (
    <View style={[c.shadow ? { boxShadow: c.shadow } : styles.dock, { paddingBottom: bottomInset, backgroundColor: c.surface, borderTopColor: c.border }]}>
      <View style={styles.row}>{children}</View>
    </View>
  );
}

type Palette = {
  surface: string;
  /** Lifts the bar off the page instead of a line above it. */
  shadow?: string;
  /** The same lift all round, for the iOS pill. */
  pillShadow?: string;
  border: string;
  icon: string;
  active: string;
  /** The unread count's digits on `active`: the count is the brand's colour, never red (red says urgent). */
  onActive: string;
  activeBg: string;
  activeBgGlass: string;
};

// Lys (Thea, 2026-10-08: "make the live menu white … with a shadow above;
// same icon color and highlighting as web mobile"): a white bar lifted off
// the page by a soft shadow, no line; the web header's icons — gray-700
// (`--muted-foreground`), the chosen one violet-700 on violet-50
// (`headerIconClass`, 7:1). Mørk likewise the web's dark header (Thea,
// 2026-10-08): gray-900 under a gray-700 line, gray-300 icons, the chosen one
// violet-300 on violet-950. Her earlier picks (F, J, R5-Va) are in git history.
const light: Palette = {
  surface: "#ffffff",
  shadow: "0px -2px 12px rgba(17, 24, 39, 0.08)",
  pillShadow: "0px 4px 16px rgba(17, 24, 39, 0.14)",
  border: "transparent",
  icon: "#374151", // gray-700
  active: "#5d17e0", // violet-700, the web's --primary: the count's white on it 7.9:1
  onActive: "#ffffff",
  activeBg: "#f1f1fe", // violet-50, the web's --primary-muted
  activeBgGlass: "#f1f1fe",
};

const dark: Palette = {
  surface: "#111827", // gray-900, the web's dark --surface (its header)
  border: "#374151", // gray-700, the web's dark --border: the header's line
  icon: "#d1d5db", // gray-300, the web's dark --muted-foreground
  active: "#b4affe", // violet-300, the web's dark --primary: gray-950 on it 10:1
  onActive: "#030712", // gray-950, the web's dark --primary-foreground
  // The chosen icon on the web's dark --primary-muted (violet-950, 5.4:1),
  // as its header does: a filled shape, not a colour alone.
  activeBg: "#27046a",
  activeBgGlass: "#27046a",
};

// Høj kontrast, as the web header's (globals.css .high-contrast, headerIconClass):
// the icons in the one ink; the chosen one violet-800 on violet-100 (8.3:1) in
// light and the pale violet ink on violet-900 (9.3:1) in dark. The count is
// white on violet-800 (10.3:1) in light, gray-950 on the pale violet in dark.
const lightContrast: Palette = {
  ...light,
  icon: "#000000",
  active: "#3c04c8",
  activeBg: "#e6e5ff",
  activeBgGlass: "#e6e5ff",
};

const darkContrast: Palette = {
  ...dark,
  border: "#9ca3af", // gray-400, the web's dark Høj kontrast --border
  icon: "#ffffff",
  active: "#e6e5ff",
  activeBg: "#40189d",
  activeBgGlass: "#40189d",
};

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  wrapPill: {
    position: "absolute",
    left: PILL_MARGIN,
    right: PILL_MARGIN,
  },
  // Edge to edge, square, a hairline on top — Android's bar.
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  // iOS: a capsule, its ends fully round.
  pillDock: {
    borderRadius: DOCK_HEIGHT / 2,
    borderCurve: "continuous",
  },
  row: {
    height: DOCK_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 4,
  },
  item: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    height: "100%",
  },
  // The chosen tab's square: well-rounded corners (Thea, 2026-10-07: "a
  // suitable border radius"), as the sheets' and cards' own.
  pill: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  // The row less its side padding: the highlight's x is a slot's.
  track: {
    position: "absolute", top: 0, bottom: 0, left: 4, right: 4,
  },
  highlight: {
    position: "absolute", top: (DOCK_HEIGHT - HIGHLIGHT) / 2, left: 0,
    width: HIGHLIGHT, height: HIGHLIGHT,
    borderRadius: 14,
  },
  // In the pill the chosen tab is a round of its own, matching the capsule.
  highlightPill: {
    borderRadius: 24,
  },
  glyph: {
    width: 26,
    height: 26,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    overflow: "hidden",
  },
  avatarRing: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 16,
    borderWidth: 2,
  },
  badge: {
    position: "absolute",
    top: 2,
    right: 6,
    minWidth: 20,
    // `minHeight`: the count grows with a large text size (WCAG 1.4.4).
    minHeight: 20,
    paddingHorizontal: 5,
    borderRadius: 999,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  // Under the avatar's right edge, where the unread count (top right) is not.
  offline: {
    position: "absolute",
    bottom: 4,
    right: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    backgroundColor: "#6b7280",
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
});
