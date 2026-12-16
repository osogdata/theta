import { usePathname } from "expo-router";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { BackHandler, Platform, Pressable, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardController, useGenericKeyboardHandler } from "react-native-keyboard-controller";
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { keyboardFull, keyboardHold, showKeyboardFor, useKeyboardLift } from "../dm/keyboard";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { useCoversIntro } from "./FeedbackBulb";
import { OnDrawer } from "./List";
import { useTheme } from "./theme";

/**
 * THE DRAWER — one for the whole app, lying under the bottom of the screen,
 * that comes up with whatever a screen asks it to show (OSO-1331). A screen
 * renders `<Sheet open>` where it wants its rows; the rows are drawn by the
 * one `DrawerHost` over every page, so two drawers are never up at once.
 *
 * ONE AT A TIME, AND IN ORDER. A row that leads to another drawer closes its
 * own and opens the next: the host lets the first slide down before the
 * second comes up (Apple: close the first sheet before showing the next).
 * Nothing waits on a timer and nothing is a Modal, so a page, the composer or
 * the phone's share window can follow a row at once.
 *
 * THE KEYBOARD. Nothing an app draws lies over the keyboard, so the drawer
 * puts it away as it comes up — the two move together — and keeps the caret
 * where it was: closed without a choice (a swipe, a tap beside it, Back), the
 * keyboard comes back to that field. While it is up, only a field in it can
 * bring the keyboard up (the page behind is covered), and it rises with the
 * keyboard as far as it has room.
 *
 * On iPhone it is drawn in the window's top layer, above the phone's own
 * pop-up pages (Skriv opslag, Tilføj deltagere, Giv feedback).
 *
 * WHAT IT SHOWS IS DRAWN AT THE APP'S TOP, not in the screen that asked: the
 * app's own contexts (theme, language, data, the shell) reach it, a screen's
 * own (StackTabContext, a page's menus) do not. Rows hand the screen's
 * callbacks in; nothing inside a drawer reads a screen's context.
 */
export function Sheet({
  open,
  onClose,
  onDismiss,
  onOpened,
  children,
  maxHeightRatio = 0.7,
  keepsCaret = false,
  dropsCaret = false,
  refocus,
}: {
  open: boolean;
  /** It was swiped or tapped away, Back closed it, or another page took over: the caller's state should say so. */
  onClose: () => void;
  /** It has slid all the way down, after any close. */
  onDismiss?: () => void;
  /** It has slid all the way up: the moment for heavy content (EmojiPickerSheet). */
  onOpened?: () => void;
  children: ReactNode;
  maxHeightRatio?: number;
  /** A pick goes on into the field it came from (an emoji into the text): the keyboard comes back then too. */
  keepsCaret?: boolean;
  /**
   * A form's picker (a date): it takes the focus from the page's field, the keyboard
   * up or not, and gives none back, as a tap on anything but a field should. Kept, the
   * field had the page scroll back to it when the pick changed the form (OSO-1549).
   * Not with `keepsCaret`: the two contradict, and `dropsCaret` wins.
   */
  dropsCaret?: boolean;
  /**
   * Brings the keyboard back to the field the drawer came from, as it starts down. Needed
   * for a field the keyboard library cannot reach (the rich-text box): it focuses only the
   * app's own text fields.
   */
  refocus?: () => void;
}) {
  const owner = useRef({}).current;
  const since = useRef(0);
  const calls = useRef({ onClose, onDismiss, onOpened, refocus });
  calls.current = { onClose, onDismiss, onOpened, refocus };
  // Every render while open hands the host the rows as they are now: what
  // the drawer shows stays live (a list that loads, a choice that ticks).
  // One render late, so a typed-in field keeps its own text (SearchField, OSO-1621).
  useEffect(() => {
    if (open && !openOwners.has(owner)) since.current = ++openings;
    if (open) openOwners.add(owner);
    else openOwners.delete(owner);
    if (open) ask({ owner, since: since.current, node: children, maxHeightRatio, keepsCaret, dropsCaret, calls });
    else if (wanted?.owner === owner) ask(null);
  });
  useEffect(
    () => () => {
      openOwners.delete(owner);
      if (wanted?.owner === owner) ask(null);
    },
    [owner],
  );
  return null;
}

type Entry = {
  owner: object;
  /** When its owner opened it: the newest open wins. */
  since: number;
  node: ReactNode;
  maxHeightRatio: number;
  keepsCaret: boolean;
  dropsCaret: boolean;
  calls: { current: { onClose: () => void; onDismiss?: () => void; onOpened?: () => void; refocus?: () => void } };
};

/** What the screens ask the drawer to show; the host decides when. */
let wanted: Entry | null = null;
let up = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
/** The owners whose `open` is true as of their last render. */
const openOwners = new Set<object>();
let openings = 0;
const ask = (e: Entry | null) => {
  // Two owners open in one commit: the one opened LAST is the drawer, whichever effect runs
  // first — an older one asking again is told it closed instead of taking the drawer back.
  if (wanted && e && wanted.owner !== e.owner && wanted.since > e.since && openOwners.has(wanted.owner)) {
    const older = e;
    setTimeout(() => {
      if (openOwners.has(older.owner) && wanted?.owner !== older.owner) older.calls.current.onClose();
    });
    return;
  }
  // Another drawer asked for while one is still wanted: once this commit is done, the first
  // one's owner — if it still says open, so it neither picked a row nor closed — is told it
  // closed, or the two would take the drawer from each other on every render.
  const before = wanted;
  wanted = e;
  if (before && e && before.owner !== e.owner) {
    setTimeout(() => {
      if (openOwners.has(before.owner) && wanted?.owner !== before.owner) before.calls.current.onClose();
    });
  }
  listeners.forEach((l) => l());
};
const setUp = (v: boolean) => {
  if (up === v) return;
  up = v;
  listeners.forEach((l) => l());
};

/** Whether the drawer is on screen: the page under it is hidden from a screen reader. */
export function useDrawerUp() {
  return useSyncExternalStore(subscribe, () => up);
}

/** The one drawer, over every page (`FloatingHost`). `onShow`: it is coming up, so whatever else floats goes. */
export function DrawerHost({ onShow }: { onShow: () => void }) {
  const t = useTheme();
  const tc = useT(common);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const want = useSyncExternalStore(subscribe, () => wanted);
  // What is on screen: the asked-for entry, or the one still sliding down.
  const [shown, setShown] = useState<Entry | null>(null);
  const current = useRef<Entry | null>(null);
  const leaving = useRef(false);
  // What the slide down is for: a row picked, or nothing.
  const leavingChose = useRef(false);
  // Sliding down: its rows no longer take a tap (a second tap would run the row twice).
  const [going, setGoing] = useState(false);
  const [retry, setRetry] = useState(0);
  // Closed from here (a swipe, Back): its owner has not said so yet, and must not reopen it meanwhile.
  const dropped = useRef<object | null>(null);
  // The keyboard was up when the drawer came: its field keeps the caret.
  const caret = useRef(false);
  const caretField = useRef<ReturnType<typeof TextInput.State.currentlyFocusedInput>>(null);
  // The page it came up on: a page change after that leaves it behind, one in the same commit does not.
  const openedOn = useRef<string | null>(null);
  const y = useSharedValue(height);
  const backdrop = useSharedValue(0);
  const sheetH = useSharedValue(0);
  // Opened, not measured yet: its first layout starts the slide.
  const rising = useRef(false);
  const lift = useKeyboardLift();
  // The keyboard is up for a field IN the drawer (its search): only then does the drawer rise
  // with it — not with the page's keyboard going away under it, nor coming back as it closes.
  const ownKeyboard = useSharedValue(0);
  const sheetUp = useSharedValue(0);
  // Closing with the keyboard on its way back: it ends the hold once it is up.
  const returning = useSharedValue(0);
  // Where the slide up starts above the bottom edge: the keyboard's top, when the drawer takes its place.
  const startAt = useRef(0);
  useGenericKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        if (e.height > 0 && sheetUp.value === 1 && returning.value === 0) ownKeyboard.value = 1;
        if (e.height === 0) ownKeyboard.value = 0;
      },
      onEnd: (e) => {
        "worklet";
        if (e.height <= 0) return;
        keyboardFull.value = e.height;
        if (returning.value === 1) {
          returning.value = 0;
          keyboardHold.value = 0;
        }
      },
    },
    [],
  );
  const pathname = usePathname();
  useCoversIntro(!!shown);
  useEffect(() => setUp(!!shown), [shown]);

  // Once per opening, also when a drag cut the slide short.
  const opening = useRef(0);
  const announced = useRef(0);
  const opened = (e: Entry) => {
    if (announced.current === opening.current || current.current?.owner !== e.owner) return;
    announced.current = opening.current;
    e.calls.current.onOpened?.();
  };
  const settled = () => {
    if (current.current) opened(current.current);
  };
  const slideUp = (e: Entry) => {
    onShow();
    // Away with the keyboard, the caret kept: back it comes if nothing is chosen.
    caret.current = !e.dropsCaret && KeyboardController.isVisible();
    caretField.current = caret.current ? TextInput.State.currentlyFocusedInput() : null;
    // Also a field the keyboard was put away from, and the rich-text box (no TextInput).
    if (e.dropsCaret) void KeyboardController.dismiss();
    // The drawer takes the keyboard's place: what rode on the keyboard stays where it is, the
    // keyboard goes away under the drawer, which comes up out of the keyboard's top edge.
    const held = caret.current ? keyboardFull.value || -lift.value : 0;
    keyboardHold.value = held;
    startAt.current = held;
    returning.value = 0;
    ownKeyboard.value = 0;
    sheetUp.value = 1;
    if (caret.current) void KeyboardController.dismiss({ keepFocus: true });
    openedOn.current = pathname;
    current.current = e;
    opening.current += 1;
    // Below the screen until it is measured: the slide starts at the bottom edge (`onLayout`).
    y.value = height;
    rising.current = true;
    setShown(e);
  };
  // `chose`: its owner closed it (a row was picked), so the keyboard stays down.
  const gone = (e: Entry, chose: boolean, refusable = true) => {
    // By owner: the entry is a new object each time its owner draws it.
    if (current.current?.owner !== e.owner) return;
    current.current = null;
    leaving.current = false;
    setGoing(false);
    sheetUp.value = 0;
    // The keyboard was asked back as the slide began; should it not come, the composer goes down.
    if (keyboardHold.value > 0) {
      setTimeout(() => {
        if (keyboardHold.value > 0 && sheetUp.value === 0) {
          returning.value = 0;
          keyboardHold.value = withTiming(0, CLOSE);
        }
      }, 500);
    }
    caretField.current = null;
    caret.current = false;
    // Another drawer waits behind it: up it comes at once, under the same dim — the host stays
    // up, so the dim never blinks off and on between the two.
    const next = wanted && wanted.owner !== e.owner && wanted.owner !== dropped.current ? wanted : null;
    if (next) slideUp(next);
    else setShown(null);
    e.calls.current.onDismiss?.();
    if (chose) return;
    e.calls.current.onClose();
    // An owner that keeps it open (one busy sending) has refused: up it comes again. Asked
    // once its owner has drawn the answer — asked sooner, an owner still on its way to closed
    // looked like a refusal, and the drawer came up again unseen and took the keyboard away.
    if (refusable) setTimeout(() => {
      if (wanted?.owner === e.owner && openOwners.has(e.owner) && dropped.current === e.owner) {
        dropped.current = null;
        setRetry((n) => n + 1);
      }
    }, REFUSAL_CHECK_MS);
  };
  // The animations' ends hand back nothing of the entry: a worklet would copy it (its rows,
  // the owner's callbacks) to the UI thread and freeze it there. They ask the JS side.
  const leavingEntry = useRef<Entry | null>(null);
  const finishLeaving = () => {
    if (leavingEntry.current) gone(leavingEntry.current, leavingChose.current);
  };
  // Another drawer is asked for: this one's slide down hands the dim straight over to it.
  const handingOver = (e: Entry) => !!wanted && wanted.owner !== e.owner;
  const slideDown = (e: Entry, chose: boolean) => {
    if (leaving.current) {
      // The next one gave up while this one slid: the dim goes with it after all.
      if (!handingOver(e)) backdrop.value = withTiming(0, CLOSE);
      return;
    }
    leaving.current = true;
    leavingEntry.current = e;
    leavingChose.current = chose;
    setGoing(true);
    // Going: a keyboard that comes up now (a row focused a field) is not the drawer's to rise with.
    sheetUp.value = 0;
    if (!chose) dropped.current = e.owner;
    if ((caret.current && !chose) || (chose && e.keepsCaret && !e.dropsCaret)) {
      // Back to its field: the keyboard starts up as the drawer starts down, behind it, into
      // the place the drawer held — so what rides on the keyboard never moves. A pick that
      // goes into the field (an emoji) brings it there even when it was down.
      returning.value = 1;
      // `ownKeyboard` stays: a drawer raised by its own search keeps its rise while the keyboard,
      // still up, goes over to the page's field, and slides down from there.
      // A pick goes on into the caller's field (`refocus`: the text an emoji went into); closed
      // without one, back to the field it came from (the title stays the title) — shown again if
      // it kept the focus, focused if the drawer's own search took it. A field no TextInput is
      // (the rich-text box) is the caller's to bring back.
      const field = caretField.current;
      const refocus = e.calls.current.refocus;
      if (chose && refocus) refocus();
      else if (field) showKeyboardFor(field);
      else if (refocus) refocus();
      else KeyboardController.setFocusTo("current");
    } else if (chose && caret.current) {
      // A row picked: the old field lets its caret go now, before the slide ends. A row
      // that focuses that same field a moment later (Redigér, once its comment has loaded;
      // Svar, a frame later) finds it let go and brings the keyboard; let go after, it would
      // lose it again.
      if (TextInput.State.currentlyFocusedInput() === caretField.current) caretField.current?.blur();
      caretField.current = null;
      caret.current = false;
      // What rode on the keyboard goes down with the drawer.
      keyboardHold.value = withTiming(0, CLOSE);
    }
    rising.current = false;
    if (!handingOver(e)) backdrop.value = withTiming(0, CLOSE);
    // Down past the bottom edge, and past the keyboard when it holds the drawer up.
    const below = sheetH.value ? sheetH.value + Math.max(0, -lift.value) : height;
    const parked = height;
    y.value = withTiming(below, CLOSE, (done) => {
      if (!done) return;
      // Parked below the screen for any drawer, here on the UI thread: a taller one drawn next
      // reads this before a write from JS lands (those are queued), and was seen for a frame
      // halfway up the screen — at the short one's own height.
      y.value = parked;
      runOnJS(finishLeaving)();
    });
  };

  useEffect(() => {
    if (want?.owner !== dropped.current) dropped.current = null;
    if (!shown) {
      if (want && want.owner !== dropped.current) slideUp(want);
    } else if (want?.owner === shown.owner) {
      if (!leaving.current) {
        current.current = want;
        setShown(want);
      }
    } else slideDown(shown, true);
    // `shown` going back to null brings up whatever waited behind it.
  }, [want, shown, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  // Another page leaves it behind at once, as the keyboard: no slide, no caret.
  useEffect(() => {
    const e = current.current;
    if (!e || openedOn.current === pathname) return;
    // A row picked that opened this page: the drawer goes on sliding down over it, and is gone
    // when the slide ends — cut off, it vanished in a frame and showed the page under it bare.
    if (leaving.current && leavingChose.current) return;
    dropped.current = e.owner;
    caret.current = false;
    returning.value = 0;
    keyboardHold.value = 0;
    // Setting the values stops a slide in progress (its end does not run).
    y.value = height;
    backdrop.value = 0;
    gone(e, false, false);
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!shown) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => (slideDown(shown, false), true));
    return () => back.remove();
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    if (current.current) slideDown(current.current, false);
  };
  const drag = Gesture.Pan()
    .onChange((e) => {
      y.value = Math.max(0, y.value + e.changeY);
    })
    .onEnd((e) => {
      if (y.value > 120 || e.velocityY > 900) runOnJS(close)();
      else {
        // A drag that cut the opening short: it is up once it springs back.
        y.value = withSpring(0, { damping: 22, stiffness: 240, overshootClamping: true }, (done) => {
          if (done) runOnJS(settled)();
        });
      }
    });

  const topInset = insets.top;
  const bottomInset = insets.bottom;
  const sheetStyle = useAnimatedStyle(() => {
    // Only a drawer with a field rises with the keyboard, as far as it has room;
    // the keyboard also covers the home-indicator padding, so that much less.
    const rise = ownKeyboard.value === 1 && lift.value < 0 ? Math.min(0, lift.value + bottomInset) : 0;
    const room = Math.max(0, height - sheetH.value - topInset - 8);
    return { transform: [{ translateY: y.value + Math.max(rise, -room) }] };
  });
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));

  if (!shown) return null;
  const drawer = (
    <GestureHandlerRootView style={StyleSheet.absoluteFill} pointerEvents={going ? "none" : "auto"}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim }, backdropStyle]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel={tc.close} />
      </Animated.View>
      <Animated.View
        // A new view per opening: its first layout starts the slide, also when the drawer
        // before it (handed over without the host going down) had the same height.
        key={opening.current}
        accessibilityViewIsModal
        onAccessibilityEscape={close}
        style={[styles.sheet, { backgroundColor: t.menu, maxHeight: height * sheetRatio(shown.maxHeightRatio, width, height), paddingBottom: insets.bottom + 8, paddingLeft: insets.left, paddingRight: insets.right }, sheetStyle]}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          sheetH.value = h;
          if (!rising.current) return;
          rising.current = false;
          // From just below the bottom edge, so every frame of the slide is seen, with the dim
          // beside it — or out of the keyboard's top edge, when it takes the keyboard's place.
          y.value = Math.max(0, h - startAt.current);
          y.value = withTiming(0, OPEN, (done) => {
            if (done) runOnJS(settled)();
          });
          backdrop.value = withTiming(1, OPEN);
        }}
      >
        <GestureDetector gesture={drag}>
          <View style={styles.handleArea}>
            <View style={[styles.handle, { backgroundColor: t.handle }]} />
          </View>
        </GestureDetector>
        <OnDrawer.Provider value>{shown.node}</OnDrawer.Provider>
      </Animated.View>
    </GestureHandlerRootView>
  );
  return Platform.OS === "ios" ? <FullWindowOverlay>{drawer}</FullWindowOverlay> : <View style={StyleSheet.absoluteFill}>{drawer}</View>;
}

/**
 * As Android's own bottom sheet: up in 350 ms on Material's standard curve, a
 * gentle start and a long, slow end (its "emphasized decelerate" put a third of
 * the way in the first frame: a jump, then a creep); down in 200 ms, gathering
 * speed. The dim fades with the slide.
 */
const OPEN = { duration: 350, easing: Easing.bezier(0.2, 0, 0, 1) };
/** Long enough for an owner told it closed to have drawn that (a render and its effects). */
const REFUSAL_CHECK_MS = 150;
const CLOSE = { duration: 200, easing: Easing.bezier(0.3, 0, 0.8, 0.15) };

const styles = StyleSheet.create({
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 16,
  },
  handleArea: { alignItems: "center", paddingVertical: 10 },
  handle: { width: 38, height: 5, borderRadius: 3 },
});

/**
 * A drawer's share of the screen. Sideways the screen is short, and a drawer
 * held to 70% of it shows a row or two (the emoji drawer, Thea 2026-11-25):
 * it may then take nearly all of it (WCAG 1.3.4).
 */
export function sheetRatio(ratio: number, width: number, height: number): number {
  return width > height ? Math.max(ratio, 0.92) : ratio;
}
