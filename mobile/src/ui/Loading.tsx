import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Platform, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { dockSpace } from "../Dock";

import { useTheme } from "./theme";
import { useT } from "../i18n";
import { useDockSpaceMaybe } from "../shell/Shell";
import { releaseSplash } from "../shell/splash";
import common from "../i18n/messages/common";
import {
  LOADER_AFTER_MS,
  arrivedAfterWait,
  holdUntil,
  loaderHandingOver,
  noteArrived,
  noteContentShown,
  noteLoaderGone,
  noteLoaderShown,
  waitStartedAt,
} from "../loadClock";

/**
 * WHAT A SCREEN SHOWS WHILE ITS CONTENT IS ON ITS WAY (2026-10-21) — the web's
 * `components/ui/Loading.tsx`: nothing for the first second, then a turning
 * circle in the middle of where the content will be (`loadClock`). Screen
 * readers hear "Indlæser…"; with no words on screen the turn is the only cue,
 * so it turns under "reduce motion" too (2026-10-23).
 */
export function Loader({
  label,
  late = false,
  fill = true,
  style,
}: {
  label?: string;
  /** The reader is already waiting (at a list's end, more coming): shown at once — the web's. */
  late?: boolean;
  /**
   * Where a screen's content will land, it takes the rest of the screen
   * below it, down to the dock, and the circle sits in the middle of that
   * (2026-10-23). Off for a small part — "load more" at a list's end, a sheet.
   */
  fill?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const tc = useT(common);
  const shown = useShownAfterWait(late);
  const room = useRestOfScreen(fill);
  useEffect(() => {
    if (!shown) return;
    noteLoaderShown();
    return () => noteLoaderGone();
  }, [shown]);
  // Gone, shown or not: the wait it stood for is over.
  useEffect(() => () => noteArrived(), []);
  // Its room is kept from the start, so the circle coming at the second
  // pushes nothing below it down.
  if (!shown) {
    return (
      <View ref={room.ref} onLayout={room.measure} style={[styles.row, room.style, style]}>
        <View style={styles.spinner} />
      </View>
    );
  }
  return (
    <View
      ref={room.ref}
      onLayout={room.measure}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? tc.loading}
      accessibilityLiveRegion="polite"
      style={[styles.row, room.style, style]}
    >
      {/* It fades in when it comes at the second; a later step of the same
          wait takes over from a loader already there, so it is simply there
          (the phone's own circle starts its turn again there; the web's is in step). */}
      <Animated.View entering={shown === "coming" ? FadeIn.duration(300) : undefined}>
        <Spinner track={t.border} arc={t.text} muted={t.muted} />
      </Animated.View>
    </View>
  );
}

/**
 * The loader's circle: each phone's own, which the phone turns outside the
 * app, so it keeps turning while the app is busy building a heavy screen
 * (Thea, 2026-12-03). Ours stood still with it. On Android its circle over
 * our grey track; on iPhone its own spokes, as iPhone apps have them. The web
 * keeps its arc, which the browser turns on its own (components/ui/Loading.tsx).
 */
function Spinner({ track, arc, muted = arc }: { track: string; arc: string; muted?: string }) {
  if (Platform.OS === "android") {
    return (
      <View style={styles.spinner}>
        <Svg width={40} height={40} viewBox="0 0 40 40" fill="none" style={StyleSheet.absoluteFill}>
          <Circle cx={20} cy={20} r={17} stroke={track} strokeWidth={4} />
        </Svg>
        <ActivityIndicator size="large" color={arc} style={styles.androidArc} />
      </View>
    );
  }
  if (Platform.OS === "ios") {
    return (
      <View style={styles.spinner}>
        <ActivityIndicator size="large" color={muted} />
      </View>
    );
  }
  return <TurningSpinner track={track} arc={arc} />;
}

/**
 * The web build's (react-native-web): an arc running round its track, one turn
 * a second — every loader in step, so a step handing over to the next does not restart it.
 */
function TurningSpinner({ track, arc }: { track: string; arc: string }) {
  const [from] = useState(() => ((Date.now() % 1000) / 1000) * 360);
  const turn = useSharedValue(from);
  useEffect(() => {
    turn.value = withRepeat(
      withTiming(from + 360, { duration: 1000, easing: Easing.linear, reduceMotion: ReduceMotion.Never }),
      -1,
      false,
      undefined,
      ReduceMotion.Never,
    );
  }, [from, turn]);
  const turning = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  return (
    <Animated.View style={turning}>
      <Svg width={40} height={40} viewBox="0 0 40 40" fill="none">
        <Circle cx={20} cy={20} r={17} stroke={track} strokeWidth={4} />
        <Circle cx={20} cy={20} r={17} stroke={arc} strokeWidth={4} strokeLinecap="round" strokeDasharray="30 77" />
      </Svg>
    </Animated.View>
  );
}

/**
 * WHERE A LIST GOES ON (Thea, 2026-12-03): the circle at the end of what is
 * loaded, there for as long as there is more. Scrolling to it stops at it, it
 * loads the next stretch, and that stretch takes its place, so the reader's
 * own place stays put. No second's wait, unlike a screen's loader: it is
 * part of the list, seen only by a reader who scrolled to it.
 */
export function ListLoader({ label }: { label?: string }) {
  const t = useTheme();
  const tc = useT(common);
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label ?? tc.loading} style={styles.listEnd}>
      <Spinner track={t.border} arc={t.text} muted={t.muted} />
    </View>
  );
}

/**
 * A whole screen on its way: its ground, nothing for a second, then the
 * loader at its top, where the content will be — a native screen before its
 * data, a web page before the WebView has drawn it (WebPage `placeholder`).
 */
export function LoadingScreen({ label, background }: { label?: string; background?: string }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: background ?? t.ground }}>
      <Loader label={label} />
    </View>
  );
}

/** True from a second after the wait began (the tap that started it, or now). */
function useShownAfterWait(late = false): false | "coming" | "there" {
  const [start] = useState(() => waitStartedAt());
  // Taking over from a loader on screen, or past the second already: there at once.
  const [shown, setShown] = useState<false | "coming" | "there">(
    () => (late ? "coming" : (loaderHandingOver() || Date.now() - start >= LOADER_AFTER_MS) && "there"),
  );
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setShown("coming"), Math.max(0, start + LOADER_AFTER_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [shown, start]);
  return shown;
}

/**
 * The rest of the screen below the loader, down to the dock: measured where
 * it lands. A loader that starts in the screen's lowest quarter keeps its own
 * height.
 */
function useRestOfScreen(fill: boolean) {
  const ref = useRef<View>(null);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The screen's own room: none for a dock it does not have (OSO-1560).
  const room = useDockSpaceMaybe() ?? dockSpace(insets.bottom);
  const [minHeight, setMinHeight] = useState<number>();
  const measure = () => {
    if (!fill) return;
    ref.current?.measureInWindow((_x, y) => {
      const rest = height - y - room;
      setMinHeight(y < height * 0.75 && rest > 0 ? rest : undefined);
    });
  };
  return { ref, measure, style: minHeight ? { minHeight, justifyContent: "center" as const } : undefined };
}

/**
 * Whether content that is `ready` may show yet, and whether it fades in — the
 * web's `useLoadGate`: it waits behind a loader that came up less than half a
 * second ago, and fades in when the reader waited for it. Content they had
 * already (a screen seen before) is there at once.
 */
export function useLoadGate(ready: boolean): { show: boolean; fade: number } {
  const [state, setState] = useState(() => {
    if (!ready || holdUntil(false)) return { show: false, fade: 0 };
    return { show: true, fade: arrivedAfterWait(Date.now()) ? fadeWindow() : 0 };
  });
  // Content that was not there at once: its showing ends the wait a loader
  // stood for. A part ready at once (a menu beside the page) ends nothing.
  const [waited] = useState(!state.show);

  // Not ready again after showing — a new search, say — waits anew.
  const [wasReady, setWasReady] = useState(ready);
  if (ready !== wasReady) {
    setWasReady(ready);
    if (!ready && state.show) setState({ show: false, fade: 0 });
  }

  const start = useRef<number | null>(null);
  useEffect(() => {
    if (state.show) {
      start.current = null;
      return;
    }
    start.current ??= waitStartedAt();
    if (!ready) return;
    const now = Date.now();
    const until = holdUntil(now - start.current >= LOADER_AFTER_MS, now);
    const timer = setTimeout(() => setState({ show: true, fade: fadeWindow() }), Math.max(0, until - now));
    return () => clearTimeout(timer);
  }, [ready, state.show]);

  useEffect(() => {
    if (!state.show) return;
    // The first screen's content is there: Android's opening screen may go (shell/splash.ts).
    releaseSplash();
    noteArrived();
    if (waited) noteContentShown();
  }, [state.show, waited]);

  return state;
}

/**
 * Until when rows mounting count as arriving: the first ones, drawn with the
 * content. A row a list draws later — scrolled back to, the next page — is
 * simply there.
 */
const fadeWindow = () => Date.now() + 300;

/**
 * Content that came after a wait fades in; content that was there already is
 * simply there. `style` lays out the box it comes in (a `gap`, a `flex`).
 */
export function Arrive({ fade, style, children }: { fade: number; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const [arriving] = useState(() => Date.now() < fade);
  // An animated opacity, not an `entering` FadeIn (OSO-1286). On Fabric,
  // Reanimated inserts an entering view at opacity 0 and leaves restoring it
  // to a later mount, with a fallback for one that never gets there on Android
  // only.
  // Faded in, the 1 becomes React's own prop at once (OSO-1519). Until then
  // React's prop is the first frame's 0 and the 1 lives only in Reanimated's
  // props registry, whose garbage collector drops it 2s after the last frame
  // and hands it back to React only if its 500ms flush ran in the second
  // before. A flush a second late (a busy or suspended app, or the flush
  // stopped) lost it, and the next render drew the 0: a conversation in
  // Beskeder stayed an empty gap through every poll and new message.
  // (The app has since stopped that hand-over altogether, src/ui/settledStyles.ts.)
  const [faded, setFaded] = useState(!arriving);
  const opacity = useSharedValue(arriving ? 0 : 1);
  useEffect(() => {
    if (arriving) opacity.value = withTiming(1, { duration: 200 }, (done) => done && runOnJS(setFaded)(true));
  }, [arriving, opacity]);
  const shown = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (!arriving) return style ? <View style={style}>{children}</View> : <>{children}</>;
  return <Animated.View style={[style, faded ? styles.shown : shown]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  row: { alignItems: "center", paddingVertical: 48 },
  listEnd: { alignItems: "center", paddingVertical: 20 },
  spinner: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  // "large" turns its arc on a circle of about 13.4 (measured on a phone): scaled
  // so it runs on the track's 17, not inside it as a second, smaller circle.
  androidArc: { transform: [{ scale: 1.27 }] },
  shown: { opacity: 1 },
});
