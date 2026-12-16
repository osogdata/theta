import { BlurView } from "expo-blur";
import * as Haptics from "./haptics";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BackHandler, PixelRatio, Platform, Pressable, StyleSheet, useColorScheme, View } from "react-native";
import { useIsFocused } from "expo-router";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { useTheme } from "./theme";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { barWidth, REACTION_BAR_H, ReactionBar } from "../post/Reactions";
import { Text } from "./Text";
import { Ionicons } from "./icons";
import { useDockSpaceMaybe } from "../shell/Shell";

/** `icon` may be left out — a choice's ✓ shows on the chosen row alone, and the others keep its room. */
export type ContextAction = {
  key: string;
  label: string;
  icon?: keyof typeof Ionicons.glyphMap;
  destructive?: boolean;
  /** A row that is on or off (Udforsk grupper's Kun offentlige): read out as a checkbox with its state. */
  checked?: boolean;
};

export type ContextTarget = {
  /** What was pressed, in WINDOW coordinates (`measureInWindow`). */
  rect: { x: number; y: number; width: number; height: number };
  /** A reaction bar above it (a web post's menu); none for a list row. */
  reactions?: { options: string[]; current: string | null };
  /**
   * `button`: a button's dropdown (an order). `press` (the default): a
   * long-pressed row — on iPhone the rest blurs away around it, as Apple's
   * context menus. Otherwise the page dims around it with the drawers' dim.
   */
  from?: "button" | "press";
  /** The target's corner radius: the hole takes its shape, so a rounded card is not shown in a square (OSO-1522). */
  radius?: number;
};

/**
 * A long-pressed view's window rect, with the menu's haptic: what a list row hands its screen's menu.
 * `radius`: the row's corners, when it is a rounded box.
 */
export function measureTarget(view: View | null, open: (target: ContextTarget) => void, radius?: number) {
  view?.measureInWindow((x, y, width, height) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    open({ rect: { x, y, width, height }, radius });
  });
}

type Props = {
  /** Kept as one object while the menu is open: a new target object is a new opening (`PageMenuHost`). */
  target: ContextTarget | null;
  actions: ContextAction[];
  onAction: (key: string) => void;
  onReact?: (emoji: string) => void;
  onClose: () => void;
};

type Box = { x: number; y: number; width: number; height: number };
const ownerKeys = new WeakMap<object, number>();
let ownerCount = 0;
const ownerKey = (owner: object) => {
  if (!ownerKeys.has(owner)) ownerKeys.set(owner, ++ownerCount);
  return ownerKeys.get(owner)!;
};
const PageMenus = createContext<((owner: object, props: Props | null) => void) | null>(null);

/**
 * WHERE A PAGE'S MENUS ARE DRAWN: around every page of a stack (its
 * `screenLayout`), so a menu lies in its own page, by its own button, and
 * never over the header, the dock or another page's menu. One at a time per
 * page; a tap beside it only closes it.
 */
export function PageMenuHost({ children }: { children: ReactNode }) {
  const box = useRef<View>(null);
  const [shown, setShown] = useState<{ owner: object; props: Props; box: Box } | null>(null);
  // The menu asked for, mirrored for the measure's answer: one closed meanwhile must not come back.
  const wanted = useRef<object | null>(null);
  // The latest props of the menu asked for: the measure's answer shows those, not the first ask's.
  const latest = useRef<Props | null>(null);
  // The target each menu last handed over: a target it had not handed yet is a new opening.
  const [handed] = useState(() => new WeakMap<object, ContextTarget>());
  // Menus already told they lost the page, told once.
  const [told] = useState(() => new WeakSet<object>());
  // Told it closed, after this render — not from inside another component's effect.
  const tell = (owner: object, props: Props) => {
    if (told.has(owner)) return;
    told.add(owner);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (wanted.current !== owner) props.onClose();
    });
    timers.add(timer);
  };
  const [timers] = useState(() => new Set<ReturnType<typeof setTimeout>>());
  // The page gone, nothing on it is told anything later.
  useEffect(() => () => timers.forEach(clearTimeout), [timers]);
  const [set] = useState(() => (owner: object, props: Props | null) => {
    if (!props) {
      handed.delete(owner);
      told.delete(owner);
      if (wanted.current === owner) wanted.current = null;
      return setShown((s) => (s?.owner === owner ? null : s));
    }
    const fresh = handed.get(owner) !== props.target;
    handed.set(owner, props.target!);
    if (wanted.current === owner) {
      latest.current = props;
      return setShown((s) => (s?.owner === owner ? { ...s, props } : s));
    }
    // An older menu that still says open, drawing again: the newest opening has the page.
    if (!fresh) return tell(owner, props);
    // A new opening takes the page's place, with its own props alone; the one it replaces closes.
    if (wanted.current && latest.current) tell(wanted.current, latest.current);
    told.delete(owner);
    wanted.current = owner;
    latest.current = props;
    // The page's own place in the window, asked once as the menu opens: a header that hides moves it.
    box.current?.measureInWindow((x, y, width, height) => {
      if (wanted.current === owner && latest.current) setShown({ owner, props: latest.current, box: { x, y, width, height } });
    });
  });
  // The page left (back, another tab): its menu goes with it, as a Modal's tap-beside would have.
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) shown?.props.onClose();
  }, [focused]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <PageMenus.Provider value={set}>
      <View ref={box} collapsable={false} style={styles.page}>
        {/* Under an open menu the page is out of a screen reader's reach, as under a Modal (TalkBack too). */}
        <View style={styles.page} importantForAccessibility={shown ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={!!shown}>
          {children}
        </View>
        {/* Keyed by owner: another menu taking the place pops in as its own. */}
        {shown && <Menu key={ownerKey(shown.owner)} {...shown.props} box={shown.box} />}
      </View>
    </PageMenus.Provider>
  );
}

/** A stack's `screenLayout`: every page draws its own menus. */
export const pageMenus = ({ children }: { children: ReactNode }) => <PageMenuHost>{children}</PageMenuHost>;

const ROW_H = 46;
const GAP = 10;
const LIST_W = 230;

/**
 * A long-press menu or a button's dropdown — `MessageMenu`'s look for
 * anything that is not a DM bubble: a web page's element (WebPage), a list
 * row (the Notifikationer and Beskeder lists, OSO-822/823) and an order
 * (SortButton). Drawn by the page's `PageMenuHost`.
 */
export function ContextMenu(props: Props) {
  const host = useContext(PageMenus);
  const owner = useRef({}).current;
  // Every render while open hands the page the menu as it is now.
  useEffect(() => {
    if (props.target) host?.(owner, props);
    else host?.(owner, null);
  });
  useEffect(() => () => host?.(owner, null), [host, owner]);
  return null;
}

/**
 * NOTHING IS LIFTED. On iPhone, a long-press blurs the rest of the page away
 * in four pieces around the target's rect, and the target stays in the hole,
 * crisp, exactly where the finger left it; elsewhere the same four pieces dim. A target taller than the page just
 * fills the hole; the bar and the list are then kept in the page over it.
 */
function Menu({ target: menu, actions, onAction, onReact, onClose, box }: Props & { box: Box }) {
  const t = useTheme();
  const scheme = useColorScheme();
  const tc = useT(common);
  const fade = useSharedValue(0);
  const pop = useSharedValue(0);
  // The floating dock (or, dockless, the home indicator) lies over the page's bottom: the menu stays above it.
  const dock = useDockSpaceMaybe() ?? 0;
  // The list as drawn: a long label wraps at a large text size, so it can be taller than its rows' count says.
  // Kept with the opening and the rows it was measured for, so another opening never starts from this one's height.
  const [drawn, setDrawn] = useState<{ target: ContextTarget; rows: number; h: number } | null>(null);
  const drawnH = drawn && drawn.target === menu && drawn.rows === actions.length ? drawn.h : null;

  useEffect(() => {
    fade.value = withTiming(1, { duration: 160 });
    pop.value = withTiming(1, { duration: 200, easing: Easing.out(Easing.cubic) });
  }, [fade, pop]);
  // Android's Back closes the menu, not the page under it.
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => (onClose(), true));
    return () => back.remove();
  }, [onClose]);

  const backdrop = useAnimatedStyle(() => ({ opacity: fade.value }));
  const chrome = useAnimatedStyle(() => ({ opacity: pop.value, transform: [{ scale: 0.94 + pop.value * 0.06 }] }));

  if (!menu) return null;
  // The target in the page's coordinates, its hole clamped to the page.
  const r = { ...menu.rect, x: menu.rect.x - box.x, y: menu.rect.y - box.y };
  const top = Math.max(0, r.y);
  const bottom = Math.min(box.height, r.y + r.height);
  const left = Math.max(0, r.x);
  const right = Math.min(box.width, r.x + r.width);
  const blur = Platform.OS === "ios" && menu.from !== "button";
  // Elsewhere the drawers' dim, round the target alone (Thea, 2026-11-17): the
  // page under the menu is out of use, and what was pressed stays in view.
  const tint = blur ? "rgba(0,0,0,0.12)" : t.scrim;

  const minY = 8;
  const maxY = box.height - dock - 8;
  const barW = barWidth(menu.reactions?.options.length ?? 0);
  const barSpace = menu.reactions ? REACTION_BAR_H + GAP : 0;
  const listH = drawnH ?? actions.length * ROW_H;
  const listSpace = listH ? listH + GAP : 0;
  // THE BAR AND THE LIST MOVE TOGETHER, as `MessageMenu`'s one `offset` moves
  // its bubble, bar and list: clamping each on its own let a short post near
  // the dock push the list up over the bar. When all three fit, the pair
  // slides as one to stay in the page; when the post is taller than the room,
  // the bar pins to the top and the list to the bottom, over the post.
  let barTop: number;
  let listTop: number;
  if (barSpace + (bottom - top) + listSpace <= maxY - minY) {
    const shift = Math.max(0, minY - (top - barSpace)) - Math.max(0, bottom + listSpace - maxY);
    barTop = top - barSpace + shift;
    listTop = bottom + GAP + shift;
  } else {
    barTop = minY;
    listTop = maxY - listH;
  }
  // A row near the bottom with no room under it: its menu opens upward, above the row, rather than over it.
  if (!menu.reactions && bottom + listSpace > maxY && top - listSpace >= minY) listTop = top - GAP - listH;
  // A button's dropdown hangs from the button's right edge when there is no room from its left.
  const edge = Math.max(12, left + 8);
  const listLeft = Math.max(12, Math.min(menu.from === "button" ? (left + LIST_W <= box.width - 12 ? left : right - LIST_W) : edge, box.width - LIST_W - 12));

  // Whole pixels: a border of 31.5px (12pt at 2.625x) leaves a faint line at its inner edge.
  const radius = PixelRatio.roundToNearestPixel(Math.min(menu.radius ?? 0, r.width / 2, r.height / 2));

  const piece = (style: object) => (
    <View style={[styles.piece, style]} pointerEvents="none">
      {blur ? <BlurView intensity={28} tint={scheme === "dark" ? "dark" : "light"} style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />
    </View>
  );

  return (
    <View style={StyleSheet.absoluteFill} onAccessibilityEscape={onClose}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={tc.closeMenu} />
      <Animated.View style={[StyleSheet.absoluteFill, backdrop]} pointerEvents="none">
        {piece({ top: 0, left: 0, right: 0, height: top })}
        {piece({ top: bottom, left: 0, right: 0, bottom: 0 })}
        {piece({ top, left: 0, width: left, height: bottom - top })}
        {piece({ top, left: right, right: 0, height: bottom - top })}
        {/* A rounded target's corners: a border `radius` thick round the
            target's rect, clipped to it, leaves the hole the target's own
            shape (OSO-1522). The tint alone: what is under a corner is the
            page's plain ground, which a blur leaves as it is. */}
        {radius > 0 ? (
          // Clipped to the hole, drawn on the target's own rect: a row partly under the header
          // has its corners there, out of sight, not at the page's edge or over the header.
          <View style={[styles.piece, { top, left, width: right - left, height: bottom - top }]} pointerEvents="none">
            <View style={{ position: "absolute", top: r.y - top, left: r.x - left, width: r.width, height: r.height, overflow: "hidden" }}>
              <View style={{ position: "absolute", top: -radius, left: -radius, right: -radius, bottom: -radius, borderWidth: radius, borderRadius: 2 * radius, borderColor: tint }} />
            </View>
          </View>
        ) : null}
      </Animated.View>

      {menu.reactions ? (
        <View style={[styles.bar, { top: barTop, left: Math.max(12, Math.min(edge, box.width - barW - 12)) }]}>
          <ReactionBar
            options={menu.reactions.options.map((emoji) => ({ emoji, url: null }))}
            selected={menu.reactions.current ? [menu.reactions.current] : []}
            more={false}
            onPress={(i) => onReact?.(menu.reactions!.options[i])}
          />
        </View>
      ) : null}

      {actions.length && menu ? (
        // Unseen until measured: its first frame is placed by a guess, the next by its drawn height. Keyed by the
        // opening and its rows, so a new one is drawn afresh and always measured (`onLayout` fires on a mount).
        <View key={`${ownerKey(menu)}:${actions.length}`} style={[StyleSheet.absoluteFill, { opacity: drawnH === null ? 0 : 1 }]} pointerEvents="box-none">
        <Animated.View
          accessibilityViewIsModal
          onLayout={(e) => setDrawn({ target: menu, rows: actions.length, h: e.nativeEvent.layout.height })}
          style={[styles.list, { top: listTop, left: listLeft, width: LIST_W, backgroundColor: t.menu, borderColor: t.border }, chrome]}
        >
          {actions.map((a, i) => (
            <Pressable
              key={a.key}
              onPress={() => onAction(a.key)}
              // A row that turns something on or off is a checkbox; any other a menu item (as MessageMenu's).
              accessibilityRole={a.checked !== undefined ? "checkbox" : "menuitem"}
              accessibilityState={a.checked !== undefined ? { checked: a.checked } : undefined}
              style={({ pressed }) => [styles.action, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }, pressed && { backgroundColor: t.surface }]}
            >
              <Text style={[styles.actionLabel, { color: a.destructive ? t.danger : t.text }]}>{a.label}</Text>
              {a.icon ? <Ionicons name={a.icon} size={19} color={a.destructive ? t.danger : t.text} /> : <View style={{ width: 19 }} />}
            </Pressable>
          ))}
        </Animated.View>
        </View>
      ) : null}
    </View>
  );
}

const shadow = { shadowColor: "#000", shadowOpacity: 0.16, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 12 };

const styles = StyleSheet.create({
  page: { flex: 1 },
  piece: { position: "absolute", overflow: "hidden" },
  bar: { position: "absolute" },
  // The border keeps its edge where nothing behind it is dimmed, and in high contrast.
  list: { position: "absolute", borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", ...shadow },
  // `minHeight` and a label that wraps: a long one ("Slå lyd til (slået fra til 14.13)") at a large text size is not cut.
  action: { minHeight: ROW_H, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  actionLabel: { fontSize: 16, flex: 1 },
});
