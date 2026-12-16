import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { RefreshControl, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type RefreshControlProps } from "react-native";
import Animated, { makeMutable, useAnimatedStyle, useReducedMotion, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "./theme";

/** Scrolling this far in one direction flips the header; less is jitter (the web's, useHideOnScroll). */
const FLIP_DISTANCE = 8;

/** What a pop-in header's tap can scroll: a FlatList/FlashList or a ScrollView. */
type ScrollTarget = { scrollToOffset?: (o: { offset: number; animated?: boolean }) => void; scrollTo?: (o: { y: number; animated?: boolean }) => void };
export type Scroll = {
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  scrollEventThrottle?: number;
  top: number;
  /** The list's `ref`, for a pop-in header's tap to the top. */
  ref?: RefObject<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a FlatList's, a FlashList's or a ScrollView's
  /** The list started again at its top (a remount sends no scroll): the header as at the top. */
  atTop?: () => void;
};
const HidingContext = createContext<Scroll>({ top: 0 });
/** Under a HidingHeader: what a tap on its title does — the page to its top. */
const ToTopContext = createContext<(() => void) | null>(null);
/** Under a pop-in HidingHeader: its title repeats the card's name, already the page's heading. */
const PopInContext = createContext(false);

/**
 * A TAB PAGE'S HEADER THAT GETS OUT OF THE WAY (Thea, 2026-10-13): fixed at
 * the top, it slides up out of sight while the reader scrolls down and back
 * the moment they scroll up — the web's rule in the app (useHideOnScroll):
 * fully shown or fully hidden, only the flip animated, always shown near the
 * top. The page scrolls under it; the phone's clock strip stays the page's
 * colour above it.
 *
 * `under`: what hangs from the header, placed from its top (the feed's
 * Giv feedback intro), given whether the header is hidden: it slides and
 * fades with the header, is out of reach while the header is, and is read
 * right after it.
 *
 * `tuck`: the height of a search field the list opens scrolled past
 * (Mine grupper, Beskeder). Scrolling within it is still the top, so the
 * opening scroll past it does not hide the header.
 *
 * `height` is the header's own, known up front so the list starts in its
 * place (no jump when it is measured); a bigger text size is measured.
 * The list inside takes its part — `onScroll`, and `HeaderSpace` at its top —
 * from `children` given as a function, or from `useHidingScroll` deeper down.
 *
 * `popIn`: a page with no top bar, whose card starts at the top (a group, an
 * event, your own profile). The header is out of sight at the top and the
 * list leaves it no room; it pops in on the way back up, with the page's
 * name, and goes again on the way down and near the top (Thea, 2026-10-14).
 *
 * Every header here comes back on the way up, and a tap on its title then
 * takes the page to its top (`useToTop`; Thea, 2026-10-14): the list takes
 * `ref` from the scroll, or a page with its own ref passes it as `scrollRef`.
 */
export function HidingHeader({
  header,
  height: initial,
  popIn = false,
  tuck = 0,
  scrollRef,
  under,
  children,
}: {
  header: ReactNode;
  under?: (headerHidden: boolean) => ReactNode;
  height: number;
  popIn?: boolean;
  tuck?: number;
  scrollRef?: RefObject<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- as Scroll's `ref`
  children: ReactNode | ((scroll: Scroll) => ReactNode);
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const [height, setHeight] = useState(initial);
  const ownRef = useRef(null);
  const list = scrollRef ?? ownRef;
  // 0 shown, 1 hidden; the header's height, for how far that is.
  const hide = useRef(makeMutable(popIn ? 1 : 0)).current;
  const size = useRef(makeMutable(initial)).current;
  const track = useRef({ last: 0, anchor: 0, down: true, hidden: popIn });
  // Told to the header's own part (`Bar`), never kept here: a flip redraws the
  // header alone, not the page under it (a list given as a function was drawn
  // again, every row, at the start and end of a scroll).
  const tell = useRef<(hidden: boolean) => void>(() => {});

  const flip = useCallback(
    (hidden: boolean) => {
      if (track.current.hidden === hidden) return;
      track.current.hidden = hidden;
      tell.current(hidden);
      hide.value = reducedMotion ? (hidden ? 1 : 0) : withTiming(hidden ? 1 : 0, { duration: 200 });
    },
    [hide, reducedMotion],
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      const s = track.current;
      // More than a screen from the last event: another list under the same
      // header (the feed's Grupper | Nyheder) or a jump, not a direction.
      if (Math.abs(y - s.last) > e.nativeEvent.layoutMeasurement.height) s.last = s.anchor = y;
      const down = y > s.last;
      if (down !== s.down) {
        s.down = down;
        s.anchor = s.last;
      }
      s.last = y;
      if (y <= size.value + tuck) flip(popIn);
      else if (down && y - s.anchor > FLIP_DISTANCE) flip(true);
      else if (!down && s.anchor - y > FLIP_DISTANCE) flip(false);
    },
    [flip, size, popIn, tuck],
  );

  const atTop = useCallback(() => {
    track.current.last = track.current.anchor = 0;
    flip(popIn);
  }, [flip, popIn]);

  const onLayout = (e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h === height) return;
    size.value = h;
    setHeight(h);
  };

  const scroll = useMemo(() => ({ onScroll, scrollEventThrottle: 16, top: popIn ? 0 : height, ref: list, atTop }), [onScroll, height, popIn, list, atTop]);
  const toTop = useCallback(() => {
    const target = list.current as ScrollTarget | null;
    if (target?.scrollToOffset) target.scrollToOffset({ offset: 0, animated: !reducedMotion });
    else target?.scrollTo?.({ y: 0, animated: !reducedMotion });
  }, [list, reducedMotion]);

  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: t.ground }}>
      <HidingContext.Provider value={scroll}>
        {typeof children === "function" ? children(scroll) : children}
      </HidingContext.Provider>
      <Bar first={popIn} tell={tell} header={header} under={under} popIn={popIn} toTop={toTop} onLayout={onLayout} hide={hide} size={size} top={insets.top} ground={t.ground} />
      {/* The clock's strip, the page's colour: the header slides under it.
          Its zIndex is above the header's, or the header's own (for taps)
          lifts it over the clock as it slides away (OSO-1123). */}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top, backgroundColor: t.ground, zIndex: 3 }} />
    </View>
  );
}

/** The header and what hangs from it: the one part a flip draws again. */
function Bar({
  first,
  tell,
  header,
  under,
  popIn,
  toTop,
  onLayout,
  hide,
  size,
  top,
  ground,
}: {
  first: boolean;
  tell: RefObject<(hidden: boolean) => void>;
  header: ReactNode;
  under?: (headerHidden: boolean) => ReactNode;
  popIn: boolean;
  toTop: () => void;
  onLayout: (e: LayoutChangeEvent) => void;
  hide: SharedValue<number>;
  size: SharedValue<number>;
  top: number;
  ground: string;
}) {
  // Out of sight is out of reach: a hidden header is not read out (its "‹" would be a second "Tilbage").
  const [hidden, setHidden] = useState(first);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateY: -hide.value * size.value }] }));
  const follow = useAnimatedStyle(() => ({ opacity: 1 - hide.value, transform: [{ translateY: -hide.value * size.value }] }));
  useLayoutEffect(() => {
    tell.current = setHidden;
  }, [tell]);
  return (
    <>
      <Animated.View
        onLayout={onLayout}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        style={[{ position: "absolute", top, left: 0, right: 0, backgroundColor: ground, zIndex: 2 }, slide]}
      >
        <PopInContext.Provider value={popIn}>
          <ToTopContext.Provider value={toTop}>{header}</ToTopContext.Provider>
        </PopInContext.Provider>
      </Animated.View>
      {/* Right after the header, so read right after it (the bulb, then its intro).
          The header's zIndex, drawn after it so over it, and under the clock's strip. */}
      {under && (
        <Animated.View
          pointerEvents={hidden ? "none" : "box-none"}
          accessibilityElementsHidden={hidden}
          importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
          style={[StyleSheet.absoluteFill, { top, zIndex: 2 }, follow]}
        >
          {under(hidden)}
        </Animated.View>
      )}
    </>
  );
}

/** In a HidingHeader (PageHeader's title): scroll the page to its top; null in any other header. */
export function useToTop() {
  return useContext(ToTopContext);
}

/** In a pop-in HidingHeader: the title is a repeat of the card's name, so not a second heading (WCAG 1.3.1). */
export function usePopIn() {
  return useContext(PopInContext);
}

/** For the list under a HidingHeader: its `onScroll` and `scrollEventThrottle`, and the room to leave at its top. */
export function useHidingScroll(): Scroll {
  return useContext(HidingContext);
}

/** The room at the top of a list (or a loading view) under a HidingHeader; nothing elsewhere. */
export function HeaderSpace() {
  const { top } = useContext(HidingContext);
  return top ? <View style={{ height: top }} /> : null;
}

/**
 * PULL TO REFRESH, every list's: the platform's own spinner. Under a shown
 * HidingHeader it comes down by the header's height: the header lies over the
 * list's top, where the spinner is drawn, and hid it (OSO-1122). Read where it
 * is drawn, in the list, so a page that makes it above its header (Mine
 * grupper) gets that height too; none on a pop-in page or without a header.
 * Android's circle takes the page's colours (it was white, in dark mode too).
 * Android's ScrollView wraps itself in this (its style, the list as
 * children): `props` passes them on.
 */
export function PullRefresh(props: RefreshControlProps) {
  const t = useTheme();
  const { top } = useContext(HidingContext);
  return <RefreshControl progressViewOffset={top} progressBackgroundColor={t.card} colors={[t.primary]} {...props} />;
}
