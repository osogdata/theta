import { useNavigation } from "expo-router";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Platform, type View } from "react-native";

import { useScreenReader } from "./useScreenReader";

/**
 * Which element each screen was left from, by the screen's own `navigation`
 * (one object per screen, so a feed and a group page under it keep apart).
 * Module-wide: the card can be remounted (a list recycles it) while the screen
 * on top is open, and the new one must still know it is the one to come back to.
 */
const leftFrom = new WeakMap<object, string>();

/**
 * When the focus is moved, counted from the screen being back. iOS puts it on
 * the screen's top itself, at no fixed moment and with no event to JS, and
 * whoever moves it last wins: one try at 150 ms held only sometimes (a member's
 * report, 2026-12-16). So iOS gets a second try, for when its own move came
 * after the first. No later than this: a reader who has already swiped on
 * would be pulled back.
 */
const TRIES_MS = Platform.OS === "ios" ? [300, 1000] : [150];

type Nav = { addListener: (e: "transitionStart" | "transitionEnd", f: (e: { data?: { closing?: boolean } }) => void) => () => void };

/**
 * BACK TO WHERE THE READER WAS (VoiceOver, TalkBack): a list's element that
 * opens a screen gets the screen reader's focus again when that screen is
 * closed. Without it, iOS puts the focus at the top of the screen it comes back
 * to, and the next swipe reads the first post and scrolls the list up to it:
 * eight posts down, a reader had to find the place again by ear after every
 * post they opened (a member's report, 2026-12-15).
 *
 * `ref` goes on the element that is ONE screen-reader element (the feed
 * card, an event card's button to the event); `leave` marks it, called as the
 * element opens another screen.
 * With no screen reader on, nothing happens.
 */
export function useReturnFocus(id: string, on = true) {
  const navigation = useNavigation<Nav>();
  const reader = useScreenReader();
  const ref = useRef<View>(null);
  useEffect(() => {
    if (!reader || !on) return;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const cancel = () => {
      timers.forEach(clearTimeout);
      timers = [];
    };
    // Off to another screen before the last try: that screen's focus is its own.
    const offStart = navigation.addListener("transitionStart", (e) => {
      if (e.data?.closing) cancel();
    });
    const offEnd = navigation.addListener("transitionEnd", (e) => {
      // The screen appearing again; `closing` is this screen's own way out.
      if (e.data?.closing || leftFrom.get(navigation) !== id) return;
      leftFrom.delete(navigation);
      cancel();
      timers = TRIES_MS.map((ms) =>
        setTimeout(() => {
          if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, "focus");
        }, ms),
      );
    });
    return () => {
      offStart();
      offEnd();
      cancel();
    };
  }, [navigation, reader, on, id]);
  const leave = () => {
    if (reader && on) leftFrom.set(navigation, id);
  };
  return { ref, leave };
}
