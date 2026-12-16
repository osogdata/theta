import { gateBlocks } from "../verification/gate";
import * as Haptics from "../ui/haptics";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { Easing, FadeIn, FadeOut, LayoutAnimationConfig, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Emoji } from "./Emoji";
import { EmojiPickerSheet } from "../dm/EmojiPickerSheet";
import { useTheme, type Theme } from "../ui/theme";
import { Text } from "../ui/Text";
import { useQuickReactions, type QuickReaction } from "./hooks";
import { withSelected } from "../../../next-app/lib/reactions";
import { tapSplitter } from "../../../next-app/lib/doubleTap";
import { endPillTip } from "./pillTip";
import { CHROME_SCALE } from "./Media";
import type { GroupSummary, ReactionCount, ReactionSummary } from "./types";
import { useT } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import { useFloating, useTouchGuard } from "../ui/Floating";
import { Ionicons } from "../ui/icons";
import { useColourless } from "../ui/useColourless";

/** What a pill needs: a post's and a comment's counts and a message's reactions alike. */
export type Pill = Pick<ReactionCount, "emoji" | "url" | "count" | "mine">;

/**
 * One pill per emoji with its count, in the order each was first used (Slack's,
 * OSO-1242; the web's `ReactionChips`). Mine are tinted and outlined.
 *
 * A TAP opens who reacted, on that emoji's tab (`onWho`); a DOUBLE TAP takes
 * yours on or off (`onToggle`), so a lone tap waits DOUBLE_TAP_MS for a
 * second (Thea, 2026-11-22). The sheet can do both with single taps too
 * (ReactionSheet). A screen reader's double tap is its press: there the
 * press opens the sheet, and on/off is an action of its own.
 *
 * A pill that arrives fades in and one that goes fades out, briefly (the
 * web's `.animate-pill-in/out`); Reanimated skips both under Reduce Motion.
 * MOUNT IT WHETHER OR NOT THERE ARE REACTIONS: the config below lives as long
 * as the card, so the pills there when the card is drawn do not grow in, the
 * card going (a tab switch, a recycled cell) shrinks nothing, and the first
 * pill and the last are animated like any other.
 */
export function ReactionChips({
  counts,
  t,
  onToggle,
  onWho,
  style,
  rows = 1,
  ring,
  onRowWidth,
  readOnly = false,
}: {
  counts: Pill[];
  t: Theme;
  onToggle: (emoji: string, url: string | null) => void;
  onWho: (emoji: string) => void;
  style?: StyleProp<ViewStyle>;
  /** How many rows of pills before "Vis flere": a post's 4, a comment's 2, a message's 1. */
  rows?: number;
  /** A ring of this colour round each pill: a message's pills overlap its bubble (OSO-1632), the ring keeps them apart from it. */
  ring?: string;
  /** The drawn pills' width: a message's (OSO-1632) overlap their bubble only when they fit under it. */
  onRowWidth?: (width: number) => void;
  /**
   * Counts only, nothing to tap: a group chat's preview (group chat opt-in),
   * whose reader may not ask who reacted (`GET /messages/{id}/reactions` is
   * the seated's) nor react.
   */
  readOnly?: boolean;
}) {
  const tm = useT(m);
  const chips = counts.filter((c) => c.count > 0);
  // "VIS FLERE" (Thea, 2026-11-23): the pills that fit in `rows` rows — yours
  // first, then the most used, each in its own place — and then "Vis flere",
  // words and not a pill, which lets in MORE_ROWS more rows per tap until all
  // show (Thea, 2026-11-24: four, not two). Each pill's width is measured once in an unseen layer, so which
  // ones fit is worked out before they are drawn: the row never jumps.
  const [room, setRoom] = useState(0);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [moreWidth, setMoreWidth] = useState(0);
  const [taps, setTaps] = useState(0);
  const flat = StyleSheet.flatten(style) ?? {};
  const padding = num(flat.paddingLeft ?? flat.paddingHorizontal ?? flat.padding) + num(flat.paddingRight ?? flat.paddingHorizontal ?? flat.padding);
  const kept = useMemo(
    () => fitPills(chips, widths, room, moreWidth, rows + MORE_ROWS * taps),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chips.map((c) => `${c.emoji}${c.count}${c.mine}`).join(), widths, room, moreWidth, rows, taps],
  );
  const hiddenCount = kept ? chips.length - kept.size : 0;
  // One splitter per pill (lib/doubleTap's, as every double tap): only a second tap on the
  // same pill makes a double tap, and a tap on another pill keeps the first one's own.
  const splitters = useRef(new Map<string, ReturnType<typeof tapSplitter>>());
  useEffect(() => {
    const all = splitters.current;
    return () => all.forEach((x) => x.cancel());
  }, []);
  const press = (c: Pill) => {
    let splitter = splitters.current.get(c.emoji);
    if (!splitter) splitters.current.set(c.emoji, (splitter = tapSplitter()));
    if (splitter.tap(() => onWho(c.emoji))) {
      endPillTip();
      Haptics.selectionAsync().catch(() => {});
      onToggle(c.emoji, c.url);
    }
  };
  const face = (c: Pill) => {
    const pill = (
      <View style={[styles.chip, c.mine ? { borderColor: soft(t.primary), backgroundColor: t.primaryMuted } : { borderColor: "transparent", backgroundColor: t.fill }]}>
        <Emoji emoji={c.emoji} url={c.url} size={16} />
        <Text style={[styles.chipCount, { color: c.mine ? t.primary : t.text }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {c.count}
        </Text>
      </View>
    );
    return ring ? <View style={[styles.ring, { borderColor: ring }]}>{pill}</View> : pill;
  };
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      {chips.length > 0 && (
        <View style={[style, styles.chipsOuter]} onLayout={(e) => setRoom(e.nativeEvent.layout.width - padding)}>
        {/* The unseen measuring layer: every pill, and the words, at their own width. */}
        <View style={styles.measure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {chips.map((c) => (
            <View
              key={c.emoji}
              onLayout={(e) => {
                const w = e.nativeEvent.layout.width;
                setWidths((m0) => (m0[c.emoji] === w ? m0 : { ...m0, [c.emoji]: w }));
              }}
            >
              {face(c)}
            </View>
          ))}
          <Text style={styles.more} maxFontSizeMultiplier={CHROME_SCALE} onLayout={(e) => setMoreWidth(e.nativeEvent.layout.width)}>
            {tm.morePills}
          </Text>
        </View>
        <Animated.View exiting={PILLS_OUT} style={styles.chips} onLayout={onRowWidth && ((e) => onRowWidth(e.nativeEvent.layout.width))}>
          {chips.filter((c) => !kept || kept.has(c.emoji)).map((c) => (
            <Animated.View key={c.emoji} entering={PILL_IN} exiting={PILL_OUT} style={styles.chipLine}>
              {readOnly ? (
                <View style={styles.chipTarget} accessible accessibilityRole="text" accessibilityLabel={tm.reactionPill(c.url ? `:${c.emoji}:` : c.emoji, c.count)}>
                  {face(c)}
                </View>
              ) : (
              <Pressable
                onPress={() => press(c)}
                style={styles.chipTarget}
                accessibilityRole="button"
                accessibilityState={{ selected: c.mine }}
                accessibilityLabel={tm.reactionPill(c.url ? `:${c.emoji}:` : c.emoji, c.count)}
                accessibilityHint={tm.pillHint}
                accessibilityActions={[{ name: "activate" }, { name: "toggle", label: c.mine ? tm.removeMine : tm.addMine }]}
                onAccessibilityAction={(e) => (e.nativeEvent.actionName === "toggle" ? onToggle(c.emoji, c.url) : onWho(c.emoji))}
              >
                {face(c)}
              </Pressable>
              )}
            </Animated.View>
          ))}
          {hiddenCount > 0 && (
            <View style={styles.chipLine}>
              <Pressable
                onPress={() => setTaps((n) => n + 1)}
                style={styles.chipTarget}
                hitSlop={{ left: 4 }}
                accessibilityRole="button"
                accessibilityLabel={tm.morePillsLabel(hiddenCount)}
              >
                <Text style={[styles.more, { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
                  {tm.morePills}
                </Text>
              </Pressable>
            </View>
          )}
        </Animated.View>
        </View>
      )}
    </LayoutAnimationConfig>
  );
}

const num = (v: unknown) => (typeof v === "number" ? v : 0);
/** `styles.chips`'s gap between pills. */
const PILL_GAP = 6;
/** How many more rows of pills each press on "Vis flere" lets in. */
const MORE_ROWS = 4;

/** How many rows these widths take in `room`, wrapping as the row does. */
function rowsOf(ws: number[], room: number) {
  let n = 0;
  let x = 0;
  for (const w of ws) {
    if (n === 0 || x + PILL_GAP + w > room) {
      n += 1;
      x = w;
    } else x += PILL_GAP + w;
  }
  return n;
}
/**
 * Which pills to draw: null for all of them (they fit, or the row is not
 * measured yet); else the most that fit in `limit` rows with "Vis flere"
 * last — yours first, then the most used. A pill not measured yet (the first
 * frame, or a new emoji) counts by an estimate of its width, so the row is cut
 * from the first frame instead of drawing everything and then fading the cut
 * pills out.
 */
function fitPills(chips: Pill[], widths: Record<string, number>, room: number, moreWidth: number, limit: number): Set<string> | null {
  if (!room) return null;
  const w = (c: Pill) => widths[c.emoji] ?? estimatedWidth(c);
  const more = moreWidth || ESTIMATED_MORE;
  if (rowsOf(chips.map(w), room) <= limit) return null;
  const order = chips.map((c, i) => ({ c, i })).sort((a, b) => Number(b.c.mine) - Number(a.c.mine) || b.c.count - a.c.count || a.i - b.i);
  for (let keep = chips.length - 1; keep >= 1; keep--) {
    const set = new Set(order.slice(0, keep).map((o) => o.c.emoji));
    const ws = chips.filter((c) => set.has(c.emoji)).map(w);
    if (rowsOf([...ws, more], room) <= limit) return set;
  }
  return new Set(order.slice(0, 1).map((o) => o.c.emoji));
}

/** A pill's width before it is measured: its padding and border, the emoji, the gap and its digits. */
const estimatedWidth = (c: Pill) => 9 * 2 + 2 + 16 + 4 + 8 * String(c.count).length;
/** "Vis flere" before it is measured. */
const ESTIMATED_MORE = 72;

/** The outline on what is mine, softened (Niels, OSO-1242): the theme's `#rrggbb` at about 35%. */
const soft = (hex: string) => `${hex}59`;

const EASE = Easing.inOut(Easing.quad);
// Fade only, no grow or shrink (Niels, OSO-1242).
const PILL_IN = FadeIn.duration(160).easing(EASE);
const PILL_OUT = FadeOut.duration(140).easing(EASE);
/** The whole row, when its last pill goes. */
const PILLS_OUT = FadeOut.duration(140).easing(EASE);

// THE REACTION BAR — one look everywhere in Native (OSO-1180): a post's and
// a comment's Reagér, a chat message's hold, a web page's menu. The feed's
// bar with Messenger-sized faces.
const CELL = 40;
const PAD = 4;
const BAR_H = 48;
export const REACTION_BAR_H = BAR_H;
const FACE = 26;
const GAP = 8;
/** How far a message's bar rises to its place. */
const RISE = 20;
const HOLD_MS = 320;
const ABOVE_SLACK = 40;
/** How far a held finger moves before it can be on a face. */
const STILL = 8;

type Rect = { x: number; y: number; width: number; height: number };

/** The bar's width for `cells` faces (and "+"). */
export const barWidth = (cells: number) => cells * CELL + PAD * 2;

/**
 * Where the bar goes for `rect` (window coordinates): GAP above it, always —
 * it belongs to what was pressed (Thea, 2026-10-28) — but no higher than
 * `room.top` (it may lie over the header) and no lower than `room.bottom`
 * (clear of an actions row, the keyboard), where it lies over the rect's
 * top. Its left edge on the rect's (`align` "end": its right edge), kept 8
 * from the screen's sides.
 */
export function placeBar(rect: Rect, cells: number, align: "start" | "end", screenW: number, room: { top: number; bottom: number }) {
  const width = barWidth(cells);
  const wanted = align === "start" ? rect.x : rect.x + rect.width - width;
  const left = Math.max(8, Math.min(wanted, screenW - 8 - width));
  return { left, top: Math.max(room.top, Math.min(rect.y - GAP - BAR_H, room.bottom - BAR_H)) };
}

/** Where a placed bar is, in window coordinates, and its cells (faces and "+"). */
export type BarFrame = { left: number; top: number; cells: number };

/**
 * DRAG AND LET GO (a post's Reagér, a chat message): the cell a held finger
 * is on — `e` a gesture-handler event, in window coordinates — or null. A
 * finger a little ABOVE the bar still counts, as it hides the face it is on.
 * Nothing before the bar is placed, nor before the finger has moved: a hold
 * let go where it began picks nothing, even where the bar lies over it.
 */
export function faceAt(frame: BarFrame | null, e: { absoluteX: number; absoluteY: number; translationX: number; translationY: number }): number | null {
  "worklet";
  if (!frame || Math.abs(e.translationX) + Math.abs(e.translationY) < STILL) return null;
  if (e.absoluteY < frame.top - ABOVE_SLACK || e.absoluteY > frame.top + BAR_H) return null;
  const i = Math.floor((e.absoluteX - frame.left - PAD) / CELL);
  return i >= 0 && i < frame.cells ? i : null;
}

/**
 * The bar itself. `onPress(i)`: a face, or `options.length` for "+" (every
 * emoji; left out with `more={false}`). `hover` lifts the face a held finger is on. It comes in ONCE, as it
 * mounts: a fade where it opens, or `rise` — a message's — from the message
 * up to its place.
 */
export function ReactionBar({
  options,
  selected,
  hover = null,
  rise = false,
  more = true,
  focus = false,
  onPress,
}: {
  options: QuickReaction[];
  /** Your reactions, marked. */
  selected: readonly string[];
  hover?: number | null;
  rise?: boolean;
  more?: boolean;
  /** Send a screen reader to the first face as it opens, as a Modal would: the bar floats (ui/Floating). */
  focus?: boolean;
  onPress?: (i: number) => void;
}) {
  const t = useTheme();
  const edge = useColourless();
  const first = useRef<View>(null);
  const focused = useRef(false);
  const tc = useT(common);
  const reduced = useReducedMotion();
  const shown = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (!reduced) shown.value = withTiming(1, { duration: rise ? 180 : 120, easing: Easing.out(Easing.cubic) });
  }, [reduced, rise, shown]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: rise ? (1 - shown.value) * RISE : 0 }] }));
  return (
    <Animated.View
      style={[styles.bar, { backgroundColor: t.menu, boxShadow: t.barShadow }, edge && styles.edged, edge && { borderColor: t.barEdge }, style]}
      onLayout={() => {
        if (!focus || focused.current || !first.current) return;
        focused.current = true;
        AccessibilityInfo.sendAccessibilityEvent(first.current, "focus");
      }}
    >
      {options.map(({ emoji, url }, i) => (
        <Pressable
          key={`${emoji}|${url ?? ""}`}
          ref={i === 0 ? first : undefined}
          disabled={!onPress}
          onPress={() => onPress?.(i)}
          style={[styles.cell, selected.includes(emoji) && { backgroundColor: t.primaryMuted, borderWidth: 1.5, borderColor: soft(t.primary) }, hover === i && styles.hovered]}
          accessibilityRole="button"
          accessibilityState={{ selected: selected.includes(emoji) }}
          accessibilityLabel={tc.reactWith(url ? `:${emoji}:` : emoji)}
        >
          <Emoji emoji={emoji} url={url} size={FACE} />
        </Pressable>
      ))}
      {more && (
        <Pressable disabled={!onPress} onPress={() => onPress?.(options.length)} style={[styles.cell, hover === options.length && styles.hovered]} accessibilityRole="button" accessibilityLabel={tc.moreEmoji}>
          <View style={[styles.plus, { backgroundColor: t.surface }]}>
            <Ionicons name="add" size={20} color={t.muted} />
          </View>
        </Pressable>
      )}
    </Animated.View>
  );
}

type Props = {
  summary: ReactionSummary;
  /** Whose own emoji the picker offers; none for a groupless event's post (OSO-1643), whose group is hidden. */
  group: GroupSummary | null;
  t: Theme;
  /**
   * A tap: "Synes godt om" on or off — a comment's. Left out (a post's
   * Reagér, OSO-927), a tap opens the bar instead, as a hold does.
   */
  onLike?: () => void;
  /** A pick from the bar or the full picker: the same emoji again takes it off. */
  onPick: (emoji: string, url: string | null) => void;
  /** The trigger: always the plain "Reagér" since OSO-1242; the pills show which are mine. */
  children: ReactNode;
  disabled?: boolean;
  /** When `disabled`, a tap does this instead (explains why). */
  onBlocked?: () => void;
  style?: StyleProp<ViewStyle>;
  /** `open()`: the bar, as a tap on Reagér opens it, from elsewhere (a screen reader's Reagér action on a post). */
  ref?: Ref<LikeButtonHandle>;
};

/**
 * `open()`: the bar over the button, as a tap on Reagér opens it. A double
 * tap on a post or a comment opens nothing (Thea, 2026-11-23): only Reagér does.
 */
export type LikeButtonHandle = { open: () => void };

/**
 * The like button. A TAP likes (or un-likes) — or, without `onLike`,
 * opens the bar, where it stays up for a tap on a face. A LONG-PRESS raises
 * the bar above the button; slide along it — a haptic tick per face — and let
 * go on one to pick it, or on "+" for every emoji incl. the group's own. Let
 * go anywhere else and the bar stays up for a tap.
 *
 * The bar floats over the app (`ui/Floating`) from the hold until it closes —
 * one bar, so it fades in once. The page under it still scrolls.
 */
export function LikeButton({ summary, group, t, onLike, onPick, children, disabled, onBlocked, style, ref }: Props) {
  const tm = useT(m);
  const tc = useT(common);
  const insets = useSafeAreaInsets();
  const { width: screenW, height: screenH } = useWindowDimensions();
  const quick = useQuickReactions(group?.id ?? null);
  const button = useRef<View>(null);
  const [bar, setBar] = useState<{ left: number; top: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [picker, setPicker] = useState(false);
  const hoverSV = useSharedValue<number | null>(null);
  // Where the bar is, once placed: what a held finger is matched against.
  const frame = useSharedValue<BarFrame | null>(null);
  // A tap or hold that closes a bar does nothing else (ui/Floating).
  const guard = useTouchGuard();
  /** Closed from the bar itself (a face, Luk, Back): a screen reader goes back to the button. */
  const refocus = useRef(false);

  const mine = useMemo(() => summary.counts.filter((c) => c.mine).map((c) => ({ emoji: c.emoji, url: c.url })), [summary.counts]);
  const selected = useMemo(() => mine.map((r) => r.emoji), [mine]);
  // Your own reactions are always on the bar, marked — even a rare one (`withSelected`).
  const options = useMemo(() => withSelected(quick, mine), [quick, mine]);

  /**
   * `finger`: where the touch is, in the window and in the button. Under an
   * open keyboard keyboard-controller has scrolled the page, and a measure
   * still answers where the button was before (Android, as a chat bubble's):
   * the finger says how far off it is. Without one (a screen reader's
   * action) the measure is all there is.
   */
  const show = (finger?: { windowY: number; y: number }) => {
    // Read-only until verified (OSO-1577): the sheet, not a bar of faces that would each lead to it.
    // With a reaction of their own the bar still opens: taking it off is allowed, and adding one asks again.
    if (mine.length === 0 && gateBlocks()) return;
    setHover(null);
    frame.value = null;
    button.current?.measureInWindow((x, my, width, height) => {
      const y = finger ? finger.windowY - finger.y : my;
      const cells = options.length + 1;
      const at = placeBar({ x, y, width, height }, cells, "start", screenW, { top: insets.top + 4, bottom: screenH - insets.bottom - 8 });
      frame.value = { ...at, cells };
      setBar(at);
    });
  };
  const hold = (windowY: number, y: number) => {
    if (!guard.acts()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    show({ windowY, y });
  };
  const tick = (i: number | null) => {
    if (!guard.acts()) return;
    setHover(i);
    if (i !== null) Haptics.selectionAsync().catch(() => {});
  };
  const choose = (i: number) => {
    const option = options[i];
    // "+" hands the screen reader to the picker instead.
    refocus.current = !!option;
    setBar(null);
    if (option) onPick(option.emoji, option.url);
    else if (!gateBlocks()) setPicker(true);
  };
  const release = (i: number | null) => {
    if (!guard.acts()) return;
    setHover(null);
    if (i !== null) choose(i);
  };
  const onTap = onLike ?? (() => show());
  useImperativeHandle(ref, () => ({ open: () => show() }));
  const onFingerTap = (windowY: number, y: number) => {
    if (!guard.acts()) return;
    if (onLike) onLike();
    else show({ windowY, y });
  };
  const begin = guard.begin;
  const close = (fromThing: boolean) => {
    refocus.current = fromThing;
    setBar(null);
  };
  // The bar's taps reach today's `choose` from a node drawn only when the bar changes.
  const chooseNow = useRef(choose);
  chooseNow.current = choose;

  const press = Gesture.Pan()
    .activateAfterLongPress(HOLD_MS)
    .onBegin(() => {
      frame.value = null;
      runOnJS(begin)();
    })
    .onStart((e) => {
      hoverSV.value = null;
      runOnJS(hold)(e.absoluteY, e.y);
    })
    .onUpdate((e) => {
      const i = faceAt(frame.value, e);
      if (i !== hoverSV.value) {
        hoverSV.value = i;
        runOnJS(tick)(i);
      }
    })
    // A cancelled drag (the list took the touch) picks nothing either.
    .onEnd((_e, success) => {
      runOnJS(release)(success ? hoverSV.value : null);
    });
  const tap = Gesture.Tap()
    .onBegin(() => runOnJS(begin)())
    .onEnd((e) => runOnJS(onFingerTap)(e.absoluteY, e.y));

  const floating = useMemo(
    () =>
      bar ? (
        <View
          style={{ position: "absolute", left: bar.left, top: bar.top }}
        >
          <ReactionBar options={options} selected={selected} hover={hover} focus onPress={(i) => chooseNow.current(i)} />
        </View>
      ) : null,
    [bar, hover, options, selected],
  );
  useFloating(floating, close);
  // Closed from the bar: the screen reader is back on the button, as after the Modal.
  const wasUp = useRef(false);
  useEffect(() => {
    // A frame later: the host shows the page to the screen reader again first.
    if (wasUp.current && !bar && refocus.current) requestAnimationFrame(() => button.current && AccessibilityInfo.sendAccessibilityEvent(button.current, "focus"));
    wasUp.current = !!bar;
  }, [bar]);

  const name = onLike ? tc.likeIt : tm.react;
  return (
    <View style={style}>
      {disabled ? (
        <Pressable onPress={onBlocked} accessibilityRole="button" accessibilityLabel={name}>
          {children}
        </Pressable>
      ) : (
        <GestureDetector gesture={Gesture.Exclusive(press, tap)}>
          <View
            ref={button}
            collapsable={false}
            accessible
            accessibilityRole="button"
            accessibilityLabel={name}
            accessibilityHint={onLike ? tm.holdForOther : undefined}
            accessibilityActions={[{ name: "activate" }, { name: "longpress", label: tm.chooseReaction }]}
            onAccessibilityAction={(e) => (e.nativeEvent.actionName === "longpress" ? !gateBlocks() && setPicker(true) : onTap())}
          >
            {children}
          </View>
        </GestureDetector>
      )}
      {picker && (
        <EmojiPickerSheet
          open
          t={t}
          groups={group ? [group] : []}
          noto
          selected={selected}
          onClose={() => setPicker(false)}
          onPick={({ emoji, url }) => {
            setPicker(false);
            onPick(emoji, url);
          }}
        />
      )}
    </View>
  );
}

const EDGE = 1.5;

const styles = StyleSheet.create({
  // A 30pt pill in a 44pt target: hitSlop cannot reach past the row's own bounds.
  // flexShrink: a row child is not capped at its parent's width everywhere, and must wrap.
  // A row of its own everywhere (posts, comments, messages). Each 44pt target
  // takes 30 of it, so a wrapped line sits close under the one before (OSO-1299);
  // where two lines' targets overlap, the later one wins.
  // `box-none`, both: the room between and beside the pills takes no touch, so
  // a message's bubble under them (OSO-1632) still gets its hold and its taps.
  chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: PILL_GAP, rowGap: 4, flexShrink: 1, pointerEvents: "box-none" },
  // Stretched to the room it has, whichever side the caller sets it on: that width is what the pills must fit.
  chipsOuter: { alignSelf: "stretch", flexDirection: "row", pointerEvents: "box-none" },
  measure: { position: "absolute", left: 0, top: 0, flexDirection: "row", opacity: 0 },
  more: { fontSize: 13, fontWeight: "600", paddingHorizontal: 4 },
  chipLine: { marginVertical: -7 },
  chipTarget: { minHeight: 44, justifyContent: "center" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 30, paddingHorizontal: 9, borderRadius: 999, borderWidth: 1 },
  chipCount: { fontSize: 13, fontVariant: ["tabular-nums"] },
  ring: { borderWidth: 2, borderRadius: 999 },
  bar: { height: BAR_H, borderRadius: BAR_H / 2, flexDirection: "row", alignItems: "center", paddingHorizontal: PAD },
  // The edge inside the padding: the bar keeps barWidth, and faceAt its cells.
  edged: { borderWidth: EDGE, paddingHorizontal: PAD - EDGE },
  cell: { width: CELL, height: CELL, borderRadius: CELL / 2, alignItems: "center", justifyContent: "center" },
  hovered: { transform: [{ scale: 1.35 }, { translateY: -8 }] },
  plus: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
});
