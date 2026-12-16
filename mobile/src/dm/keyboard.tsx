/**
 * Keyboard handling for the thread, native: the list and the composer follow
 * the keyboard frame by frame (react-native-keyboard-controller). The web
 * preview gets `keyboard.web.tsx`, which Metro picks on web.
 */
import { forwardRef, useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Platform, ScrollView, TextInput, type ScrollViewProps } from "react-native";
import { KeyboardAwareScrollView, type KeyboardAwareScrollViewRef, KeyboardChatScrollView, KeyboardController, KeyboardEvents, KeyboardProvider, useGenericKeyboardHandler, useKeyboardState, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { holdScroll } from "./heldScroll";
import Animated, { Easing, makeMutable, runOnJS, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";

export function KeyboardRoot({ children }: { children: ReactNode }) {
  return <KeyboardProvider>{children}</KeyboardProvider>;
}

/**
 * A list's scroll component that the keyboard lifts: the thread's (inverted),
 * or the post screen's comments (`inverted={false}`). `offset` = what sits
 * below the list when the keyboard is closed.
 */
export const ChatScroll = forwardRef<unknown, ScrollViewProps & { bottomOffset: number; inverted?: boolean }>(function ChatScroll({ bottomOffset, inverted = true, onScroll, ...props }, ref) {
  // ON ANDROID THE KEYBOARD MOVES THE LIST BY SCROLLING IT, a step a frame, and
  // each step reached the list (FlatList) as a scroll: past the rows it had
  // drawn it drew the next, a message with a picture or a video in the middle
  // of the keyboard's slide. That held up the app's drawing for two or three
  // frames while the keyboard went on rising, and the composer stood still,
  // then jumped (a shake). While the keyboard slides those steps are held:
  // the rows it would draw are off screen. Once it is up, the last one held is
  // passed on (unless a newer scroll already was), so the list knows where it
  // stands and loads or draws what it should. Going down, the library's own
  // last step comes after the keyboard says it is gone, and passes on itself;
  // the steps held on the way are stale (they still count the keyboard's lift).
  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;
  const held = useRef<Parameters<NonNullable<ScrollViewProps["onScroll"]>>[0] | null>(null);
  const passScroll = useCallback<NonNullable<ScrollViewProps["onScroll"]>>((e) => {
    if (Platform.OS === "android" && isKeyboardSliding()) {
      // A copy: React Native clears the event before it would be passed on (heldScroll.ts).
      held.current = holdScroll(e);
      return;
    }
    held.current = null;
    onScrollRef.current?.(e);
  }, []);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const up = KeyboardEvents.addListener("keyboardDidShow", () => {
      // After the sliding flag is down (its own listener), and only if nothing newer came.
      setTimeout(() => {
        const e = held.current;
        held.current = null;
        if (e && !isKeyboardSliding()) onScrollRef.current?.(e);
      }, 0);
    });
    const drop = () => void (held.current = null);
    const subs = [up, KeyboardEvents.addListener("keyboardWillHide", drop), KeyboardEvents.addListener("keyboardDidHide", drop)];
    return () => subs.forEach((s) => s.remove());
  }, []);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return <KeyboardChatScrollView {...props} onScroll={onScroll ? passScroll : undefined} ref={ref as any} inverted={inverted} offset={bottomOffset} keyboardLiftBehavior="always" />;
});

/**
 * A form's scroll view (the post composer): it scrolls the focused field's
 * caret into view above the keyboard plus `bottomOffset` — the toolbar riding
 * on the keyboard (`StickyComposer`).
 */
export function FormScroll({ bottomOffset, ref, ...props }: ScrollViewProps & { bottomOffset: number; ref?: Ref<ScrollView>; disableScrollOnKeyboardHide?: boolean }) {
  // `ref`: to scroll it (the event form, to a field a save stopped on); its ScrollView is one.
  // `disableScrollOnKeyboardHide`: the library's own, passed on (the event form, OSO-1549).
  return <KeyboardAwareScrollView {...props} ref={ref as Ref<KeyboardAwareScrollViewRef>} bottomOffset={bottomOffset} />;
}

/**
 * The scroll view over a composer that rides the keyboard (Opret opslag). With
 * the keyboard up its lower part is behind the composer; when the text reaches
 * down there it ends at the composer's top, so Android keeps the caret in view.
 *
 * That re-layout costs the rich-text box a sixth of a second, so it is made only
 * when the text is long enough to need it, and only once the keyboard has
 * settled: made during the keyboard's slide it held up the app's drawing while
 * the keyboard went on rising, and the composer stood still under it, then
 * jumped. (So did the library's keyboard-aware scroll view, which this replaces.)
 * Undone as the keyboard starts down.
 */
export function ComposerScroll({ bottomInset, style, onLayout, onContentSizeChange, ...props }: ScrollViewProps & { bottomInset: number }) {
  const [keyboard, setKeyboard] = useState(0);
  const [box, setBox] = useState(0);
  const [content, setContent] = useState(0);
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const up = KeyboardEvents.addListener("keyboardDidShow", (e) => {
      clearTimeout(settle);
      settle = setTimeout(() => setKeyboard(e.height), SETTLE_MS);
    });
    const hide = () => {
      clearTimeout(settle);
      // A drawer taking the keyboard's place keeps it (`keyboardHold`): the composer stays put, so does this.
      if (keyboardHold.value > 0) return;
      setKeyboard(0);
    };
    const down = KeyboardEvents.addListener("keyboardWillHide", hide);
    // A keyboard Android put away with no slide says only that it is gone.
    const gone = KeyboardEvents.addListener("keyboardDidHide", hide);
    return () => {
      clearTimeout(settle);
      up.remove();
      down.remove();
      gone.remove();
    };
  }, []);
  // The drawer let its place go with no keyboard coming back (a row picked): the room goes too.
  const released = useCallback(() => {
    if (!KeyboardController.isVisible()) setKeyboard(0);
  }, []);
  useAnimatedReaction(
    () => keyboardHold.value > 0,
    (held, was) => {
      if (was && !held) runOnJS(released)();
    },
    [released],
  );
  const covered = Math.max(0, keyboard - bottomInset);
  // `box` is the full height (measured while nothing is taken off): the text reaches under the composer.
  const reaches = covered > 0 && content > box - covered;
  return (
    <ScrollView
      {...props}
      onLayout={(e) => {
        if (!reaches) setBox(e.nativeEvent.layout.height);
        onLayout?.(e);
      }}
      onContentSizeChange={(w, h) => {
        setContent(h);
        onContentSizeChange?.(w, h);
      }}
      style={[style, reaches ? { marginBottom: covered } : null]}
    />
  );
}
/** After the keyboard says it is up: its window still eases in for about this long. */
const SETTLE_MS = 250;

/**
 * THE KEYBOARD'S PLACE, HELD BY A DRAWER (ui/Sheet.tsx): a drawer opened over a
 * field takes the keyboard's place, as a chat app's emoji panel does. While it
 * is up, and while the keyboard comes back as it goes, a composer stays where
 * the keyboard had it: nothing under the drawer moves. In px; 0 = nothing held.
 */
export const keyboardHold = makeMutable(0);
/** The keyboard's height the last time it was all the way up (px). */
export const keyboardFull = makeMutable(0);

/**
 * The composer rides the keyboard — or the place a drawer holds for it. It
 * moves only once the keyboard is past the safe area under it (`bottomInset`,
 * its own padding), frame by frame from the keyboard's height alone. The
 * library's sticky view also blended that padding in by the keyboard's
 * progress, which on Android reaches its end after the height does: the
 * composer stopped short, then jumped the rest when the keyboard had settled.
 */
export function StickyComposer({ bottomInset, children }: { bottomInset: number; children: ReactNode }) {
  return <Animated.View style={useRideKeyboard(bottomInset)}>{children}</Animated.View>;
}

/**
 * The composer's ride on the keyboard (`StickyComposer`), for anything that
 * stands just above the composer and must go up with it: a thread's arrow to
 * its newest message stayed down behind the keyboard.
 */
export function useRideKeyboard(bottomInset: number) {
  const { height } = useReanimatedKeyboardAnimation();
  // On the way up Android stops reporting the keyboard's height ~100px short of where it
  // lands, then gives the rest in one step when it is up: the composer stood still with the
  // keyboard sliding over its button, then jumped. So it also slides to where the keyboard
  // will stop, in the keyboard's own time and curve, and goes by whichever is higher.
  const rising = useSharedValue(0);
  useGenericKeyboardHandler(
    {
      // `progress` 0 = on its way down: a start that still reports the open keyboard's height must not hold the composer up.
      onStart: (e) => {
        "worklet";
        rising.value = e.progress > 0 && e.height > 0 ? withTiming(e.height, { duration: e.duration || 250, easing: Easing.bezier(0.2, 0, 0, 1) }) : 0;
      },
      // Dragged down by the finger (a thread's interactive dismiss): it follows the keyboard.
      onInteractive: (e) => {
        "worklet";
        rising.value = e.height;
      },
      // Where the keyboard came to rest. A keyboard Android put away with no slide (another window
      // over the app, Back as it opened) gets only a move and an end, no start: the composer stood
      // where the keyboard had been, with the thread scrolling behind it.
      onEnd: (e) => {
        "worklet";
        rising.value = e.height;
      },
    },
    [],
  );
  return useAnimatedStyle(() => {
    const lift = Math.max(-height.value, rising.value, keyboardHold.value);
    return { transform: [{ translateY: -Math.max(0, lift - bottomInset) }] };
  });
}

/**
 * Up, or on its way up: from the moment it starts up until it starts down.
 * `KeyboardController.isVisible()` stays true while it slides away, when it
 * should be called back.
 */
let keyboardUp = false;
KeyboardEvents.addListener("keyboardWillShow", () => void (keyboardUp = true));
KeyboardEvents.addListener("keyboardWillHide", () => void (keyboardUp = false));
// Put away with no slide, it says only that it is gone.
KeyboardEvents.addListener("keyboardDidHide", () => void (keyboardUp = false));

/**
 * Sliding, up or down: from the moment it starts until it has settled. On
 * Android a chat's list (`ChatScroll`) moves with it by scrolling; those steps
 * are held from the list's `onScroll` while it slides.
 */
let keyboardSliding = false;
KeyboardEvents.addListener("keyboardWillShow", () => void (keyboardSliding = true));
KeyboardEvents.addListener("keyboardWillHide", () => void (keyboardSliding = true));
KeyboardEvents.addListener("keyboardDidShow", () => void (keyboardSliding = false));
KeyboardEvents.addListener("keyboardDidHide", () => void (keyboardSliding = false));
export const isKeyboardSliding = () => keyboardSliding;

/**
 * The keyboard for a text field. A TextInput's focus() skips a field that has
 * the focus, and one whose keyboard was put away (Back, a drawer) keeps it, so
 * that one is let go and taken again: only a focus asks Android for the
 * keyboard (`setFocusTo("current")` does not, on a field that has it). With
 * the keyboard up it is left alone, or the keyboard would drop and come back.
 */
export function showKeyboardFor(input: { focus(): void; blur?: () => void; isFocused?: () => boolean } | null) {
  if (!input) return;
  const focused = input.isFocused ? input.isFocused() : TextInput.State.currentlyFocusedInput() === input;
  if (focused && keyboardUp) return;
  if (focused) input.blur?.();
  input.focus();
}

/** How far the keyboard reaches up, frame by frame: 0 closed, negative open (a translateY). Sheets ride on it. */
export function useKeyboardLift(): SharedValue<number> {
  return useReanimatedKeyboardAnimation().height;
}

/** The keyboard's height once it is up, 0 while it is down: what it covers at the screen's bottom. */
export function useKeyboardHeight(): number {
  return useKeyboardState((s) => (s.isVisible ? s.height : 0));
}
