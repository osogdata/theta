import { useNavigation } from "expo-router";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, findNodeHandle, type View } from "react-native";

import { useScreenReader } from "./useScreenReader";

/**
 * Which element each screen was left from, by the screen's own `navigation`
 * (one object per screen, so a feed and a group page under it keep apart).
 * Module-wide: the card can be remounted (a list recycles it) while the screen
 * on top is open, and the new one must still know it is the one to come back to.
 */
const leftFrom = new WeakMap<object, string>();

/** How long after the screen is back before the focus is moved: iOS first puts it on the screen's top itself. */
const SETTLE_MS = 150;

type Nav = { addListener: (e: "transitionEnd", f: (e: { data?: { closing?: boolean } }) => void) => () => void };

/**
 * BACK TO WHERE THE READER WAS (VoiceOver, TalkBack): a list's element that
 * opens a screen gets the screen reader's focus again when that screen is
 * closed. Without it, iOS puts the focus at the top of the screen it comes back
 * to, and the next swipe reads the first post and scrolls the list up to it:
 * eight posts down, a reader had to find the place again by ear after every
 * post they opened (a member's report, 2026-12-15).
 *
 * `ref` goes on the element that is ONE screen-reader element (the feed
 * card); `leave` marks it, called as the element opens another screen.
 * With no screen reader on, nothing happens.
 */
export function useReturnFocus(id: string, on = true) {
  const navigation = useNavigation<Nav>();
  const reader = useScreenReader();
  const ref = useRef<View>(null);
  useEffect(() => {
    if (!reader || !on) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = navigation.addListener("transitionEnd", (e) => {
      // The screen appearing again; `closing` is this screen's own way out.
      if (e.data?.closing || leftFrom.get(navigation) !== id) return;
      leftFrom.delete(navigation);
      timer = setTimeout(() => {
        const node = findNodeHandle(ref.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, SETTLE_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [navigation, reader, on, id]);
  const leave = () => {
    if (reader && on) leftFrom.set(navigation, id);
  };
  return { ref, leave };
}
