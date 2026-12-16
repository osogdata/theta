import { usePathname } from "expo-router";
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { BackHandler, Pressable, StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { useCoversIntro } from "./FeedbackBulb";
import { DrawerHost, useDrawerUp } from "./Sheet";

/**
 * THE LAYER OVER THE APP for the reaction bar, a chat message's actions and
 * the one drawer (OSO-1180, OSO-1331): one thing at a time, drawn above every
 * page in window coordinates. The drawer coming up sends the floating thing
 * away; the drawer itself blocks the page, so nothing floats up under it.
 *
 * NOT A MODAL. A Modal is a window of its own: Android closes the keyboard
 * for it and sends the chat list a keyboard event that scrolled it away, and
 * it takes every touch, so the page under it could not scroll. Here the page
 * keeps scrolling — a swipe beside the thing closes it — and a TAP beside it
 * only closes it, as the finger lifts (WCAG 2.5.2: nothing happens on the
 * touch down); the next tap acts. So do Back and another page.
 *
 * A screen reader finds only the thing while it is up, as in a Modal, with a
 * "Luk" after it.
 */
/** `onClose(fromThing)`: true for Luk, escape and Back; false for a touch elsewhere or another page. */
type Floating = { owner: object; node: ReactNode; onClose: (fromThing: boolean) => void };
let current: Floating | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const set = (f: Floating | null) => {
  // A second one closes the first: its owner would think it still up.
  if (current && f && current.owner !== f.owner) current.onClose(false);
  current = f;
  listeners.forEach((l) => l());
};

/** The page touch that closed it: still down, or lifted when. */
let closingDown = false;
let closingUpAt = 0;
/** Its lift and a gesture-handler tap's end come in either order. */
const AFTER_MS = 150;
const lift = () => {
  if (!closingDown) return;
  closingDown = false;
  closingUpAt = Date.now();
};
/** The page touch that began while the thing was up ends: a tap lifting, or a scroll taking it. Either closes it. */
const endPageTouch = () => {
  if (closingDown) current?.onClose(false);
  lift();
};

/**
 * True while a touch is the one closing the thing: the thing still up (that
 * touch not seen here yet: the two arrive on separate channels), or that
 * touch still down or just lifted.
 */
const closingTouch = () => current !== null || closingDown || Date.now() - closingUpAt < AFTER_MS;

/**
 * For a gesture-handler gesture on the page (a Reagér, a chat bubble's tap,
 * double-tap, hold or swipe), which the responder capture below cannot hold
 * back: `begin` as its touch comes down (`onBegin`, via runOnJS), and it
 * `acts()` at its end only if that touch was not the one closing the thing.
 * A double-tap's second tap, or a single tap that waited for it, is judged
 * by the touch it began with.
 */
export function useTouchGuard() {
  const closing = useRef(false);
  return useMemo(
    () => ({
      begin: () => {
        closing.current = closingTouch();
      },
      acts: () => !closing.current,
    }),
    [],
  );
}

/** Around the app: the page, and the floating thing over it. */
export function FloatingHost({ children }: { children: ReactNode }) {
  const tc = useT(common);
  const floating = useSyncExternalStore(subscribe, () => current);
  const drawer = useDrawerUp();
  const up = !!floating;
  // Another page — the header's ‹, a swipe back, a notification — leaves it behind.
  const pathname = usePathname();
  useEffect(() => {
    current?.onClose(false);
  }, [pathname]);
  useEffect(() => {
    if (!up) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => (current?.onClose(true), true));
    return () => back.remove();
  }, [up]);
  return (
    <View style={styles.root}>
      <View
        style={styles.root}
        // A touch on the page, not on the floating thing (its sibling): taken
        // from the page's own buttons, so it does nothing but close, as it
        // lifts. A native scroll takes it back from here as soon as the finger
        // moves, which cancels the touch: the page moves, and the thing, drawn
        // over where its message was, closes then.
        onStartShouldSetResponderCapture={() => current !== null}
        onTouchStart={() => {
          closingDown = current !== null;
        }}
        onTouchEnd={endPageTouch}
        onTouchCancel={endPageTouch}
        importantForAccessibility={up || drawer ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={up || drawer}
      >
        {children}
      </View>
      {/* Under what floats: a drawer coming up closes it (`onShow`), so the two meet only
          as a drawer goes — a row that opens a reaction bar — and that bar is over its slide. */}
      <DrawerHost onShow={() => current?.onClose(false)} />
      {floating && (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill} onAccessibilityEscape={() => floating.onClose(true)}>
          {floating.node}
          {/* For a screen reader only. */}
          <Pressable onPress={() => floating.onClose(true)} style={styles.srOnly} accessibilityRole="button" accessibilityLabel={tc.close} />
        </View>
      )}
    </View>
  );
}

/**
 * While `node` is set it floats over the app — positioned in window
 * coordinates, and Giv feedback's intro waits. `onClose` is how it goes.
 *
 * The host draws again only when `node` changes: memoise it on what it shows,
 * not on every render of its owner. `onClose` may change freely.
 */
export function useFloating(node: ReactNode | null, onClose: (fromThing: boolean) => void) {
  const owner = useRef({}).current;
  const latest = useRef(onClose);
  latest.current = onClose;
  const close = useRef((fromThing: boolean) => latest.current(fromThing)).current;
  useCoversIntro(!!node);
  useEffect(() => {
    if (node) set({ owner, node, onClose: close });
    else if (current?.owner === owner) set(null);
  }, [owner, node, close]);
  useEffect(
    () => () => {
      if (current?.owner === owner) set(null);
    },
    [owner],
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // Nothing to see: no background, one point.
  srOnly: { position: "absolute", width: 1, height: 1 },
});
