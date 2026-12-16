import { useEffect, useRef, useState, type ReactNode } from "react";
import { BackHandler, Keyboard, Platform, StyleSheet, View, useWindowDimensions } from "react-native";
import Animated, { Easing, SlideInLeft, SlideInRight, runOnJS, type ExitAnimationsValues, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FormScroll } from "../dm/keyboard";
import { useT } from "../i18n";
import m from "../i18n/messages/auth";
import { RoundIconButton } from "../ui/RoundIconButton";
import { useTheme } from "../ui/theme";

/**
 * A CARD OF THE FRONT DOOR (Figma "Theta — Opslagskort": Login, Get code,
 * Create account): it comes up from the bottom over the welcome screen and
 * fills the screen below the status bar, whatever it holds.
 *
 * Only the × and Android's Back close it (Back steps back first, when the card
 * has a step to go back to: `onBack`). No swipe down and no tap beside it:
 * its steps change height, and a card that closed on a stray touch would lose
 * what was typed (the designer's call, 2026-11-27).
 *
 * The keyboard does not move it: its content scrolls instead, and the field
 * being typed in is scrolled up to stand clear above the keyboard (FormScroll).
 * It scrolls under ‹ and ×, which stay where they are, up to the card's top.
 *
 * Its own, not the app's drawer (ui/Sheet.tsx): that one is drawn by the
 * signed-in shell, for menus, with a handle; this is the front door's, with
 * the frames' 40pt corners and its own head (a way back, or the brand, and ×).
 *
 * ON ANDROID IT IS A PAGE, NOT A CARD (the designer's call, 2026-11-27): the
 * whole screen, in from the right and out to the right, as Android's own
 * screens move. No × and no "Theta": only a way back on every step, which
 * closes it from the first. A step further in comes from the right, a step
 * back from the left (`depth`).
 */

/** Android: a page from the right. iOS: a card from the bottom. */
const PAGE = Platform.OS === "android";

const MOVE_MS = 280;
/** The gap left above the card, under the status bar: the welcome screen shows through it, dimmed. */
const TOP_GAP = 12;
/** From the card's top to its head row (‹, ×, the small "Theta"). */
const HEAD_TOP = 24;

export function AuthSheet({
  open,
  onClose,
  onBack,
  head,
  step,
  depth = 0,
  closable = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The card's step back (Get code → Login): the round ‹ on its left, and Android's Back. */
  onBack?: () => void;
  /** The head's left side when there is no way back: the small "Theta". */
  head?: ReactNode;
  /** Which step it shows: a new one slides in on Android. */
  step?: string;
  /** How far in the step is (the first 0): whether Android's step comes from the right or the left. */
  depth?: number;
  /**
   * False: no ×, and on its first step no ‹ and Android's Back does nothing
   * (the two-step card, OSO-2226: leaving it is signing out, which only its
   * own "Log ud" does). Its steps further in still go back.
   */
  closable?: boolean;
  children: ReactNode;
}) {
  const t = useTheme();
  const tr = useT(m);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // Where it goes away to: down for the card, right for the page.
  const away = PAGE ? width : height;
  const reduced = useReducedMotion();
  // Drawn while open, and while it slides away after.
  const [shown, setShown] = useState(open);
  const down = useSharedValue(away);
  // While it slides away, it keeps showing what it showed (the screen behind has already let go of it).
  const kept = useRef({ children, step, onBack, head });
  if (open) kept.current = { children, step, onBack, head };
  // The page's first step comes in with the page; only a later step slides in on its own.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = !shown;
  }, [shown]);
  // Android's step: further in from the right, back from the left. The step
  // going away was drawn before the move was known, so its way out reads it
  // here, when it goes (`stepOut`).
  const move = useRef({ depth, forward: true });
  const outLeft = useSharedValue(true);
  if (depth !== move.current.depth) {
    // Kept, so a second render of the same move (React's checks) gives the same answer.
    move.current = { depth, forward: depth > move.current.depth };
    outLeft.value = move.current.forward;
  }
  const forward = move.current.forward;
  const stepOut = (values: ExitAnimationsValues) => {
    "worklet";
    const by = outLeft.value ? -values.currentWidth : values.currentWidth;
    return {
      initialValues: { originX: values.currentOriginX },
      animations: { originX: withTiming(values.currentOriginX + by, { duration: MOVE_MS, easing: Easing.out(Easing.cubic) }) },
    };
  };

  useEffect(() => {
    const ms = reduced ? 0 : MOVE_MS;
    if (open) {
      setShown(true);
      down.value = withTiming(0, { duration: ms, easing: Easing.out(Easing.cubic) });
    } else if (shown) {
      Keyboard.dismiss();
      down.value = withTiming(away, { duration: ms, easing: Easing.in(Easing.cubic) }, (done) => {
        if (done) runOnJS(setShown)(false);
      });
    }
    // `shown` and the shared value are read, not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, away, reduced]);

  // Android's Back: a step back first, then closed.
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (onBack) onBack();
      else if (closable) onClose();
      return true;
    });
    return () => sub.remove();
  }, [open, onBack, onClose, closable]);

  const card = useAnimatedStyle(() => ({ transform: PAGE ? [{ translateX: down.value }] : [{ translateY: down.value }] }));
  const dim = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, down.value / Math.max(1, away * 0.6)) }));

  if (!shown) return null;
  const { step: shownStep, onBack: shownBack, head: shownHead } = kept.current;
  const stepIn = opening.current ? undefined : forward ? SlideInRight.duration(MOVE_MS) : SlideInLeft.duration(MOVE_MS);
  const headTop = PAGE ? insets.top + 8 : HEAD_TOP;
  const scroller = (
    <FormScroll
      // The room left between the field typed in and the keyboard.
      bottomOffset={24}
      style={styles.scroll}
      contentContainerStyle={[styles.body, { paddingTop: headTop, paddingBottom: Math.max(insets.bottom, 16) + 32 }]}
      keyboardShouldPersistTaps="handled"
      bounces={false}
      overScrollMode="never"
      showsVerticalScrollIndicator={false}
    >
      {/* The head's row in the content: room under ‹ and ×, and the small "Theta" (the card's), which scrolls away. */}
      <View style={styles.headRoom}>{shownBack || PAGE ? null : shownHead}</View>
      {kept.current.children}
    </FormScroll>
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "auto" : "none"}>
      {/* Dimmed, and deaf: a touch beside the card does nothing. */}
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim }, dim]} />
      <Animated.View accessibilityViewIsModal style={[PAGE ? styles.page : [styles.card, { top: insets.top + TOP_GAP }], { backgroundColor: t.bg }, card]}>
        {/* ‹ and × stay put, over the content scrolling under them (first, so a screen reader meets them first). */}
        <View style={[styles.head, { top: headTop }]} pointerEvents="box-none">
          {PAGE ? (
            shownBack || closable ? <RoundIconButton icon="chevron-back" label={tr.back} onPress={shownBack ?? onClose} /> : null
          ) : (
            <>
              {shownBack ? <RoundIconButton icon="chevron-back" label={tr.back} onPress={shownBack} /> : <View />}
              {closable && <RoundIconButton icon="close" label={tr.close} onPress={onClose} />}
            </>
          )}
        </View>
        {PAGE ? (
          // Each step its own page, sliding over the one before.
          <Animated.View
            key={shownStep}
            style={StyleSheet.absoluteFill}
            entering={stepIn}
            exiting={stepOut}
          >
            {scroller}
          </Animated.View>
        ) : (
          scroller
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 40,
    borderTopRightRadius: 40,
    // The content scrolls up to the card's rounded edge, not past it.
    overflow: "hidden",
  },
  // Android's page: the whole screen, square.
  page: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" },
  head: { position: "absolute", left: 24, right: 24, zIndex: 1, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  // 44: the buttons' height; 8 more makes the frames' 32 to the content with the body's 24.
  headRoom: { minHeight: 44, marginBottom: 8, justifyContent: "center", paddingRight: 56 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 36, gap: 24 },
});
