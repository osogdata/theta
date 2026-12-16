import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";

import { STORE_SHOTS } from "../config";
import { useTheme } from "./theme";
import { FEEDBACK_FAQ_PATH } from "../../../next-app/lib/feedbackFaq";
import { useActionSheet } from "./ActionSheet";
import { Button } from "./Button";
import { useT } from "../i18n";
import feedbackMessages from "../i18n/messages/feedback";
import faqMessages from "../../../next-app/lib/i18n/messages/feedbackFaq";
import { BAR_MID, GLYPH_INSET, HeaderRoundButton, ROUND_BUTTON } from "./HeaderButtons";
import { FeedbackIcon } from "./icons";
import { CARD_INSET, EDGE } from "./layout";
import { Text } from "./Text";
import { useContentWidth } from "../shell/sides";
import { useShell } from "../shell/Shell";

/**
 * GIV FEEDBACK, ON THE FEED ONLY (Niels, 2026-10-21; OSO-1085): the bulb,
 * the last of the feed's header buttons, after search. In the header, so it
 * slides away and back with it, and a screen reader reaches it after search
 * (OSO-1339): drawn over the app, it came after the whole feed.
 *
 * The first time the feed is in front on a phone, a bubble under the bulb
 * says what it is and how to get back to it (`FeedbackIntro`), once. A
 * window over the feed (a sheet, a Floating layer, an AppModal) hides it and
 * keeps it quiet until it closes (`useCoversIntro`).
 * Your own profile has a Giv feedback button too.
 */
const FEEDBACK = "/feedback";

const BUTTON = ROUND_BUTTON;
/** The bulb's right edge, in from the header's: its glyph's edge on the header's (EDGE). */
const RIGHT = EDGE - GLYPH_INSET;

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
let covers = 0;
/** A window covers the page; also asked before an update's reload (src/shell/OtaUpdates.tsx). */
export const covered = () => covers > 0;

/** While `on`, a window covers the page: the intro hides until it closes. */
export function useCoversIntro(on: boolean) {
  useEffect(() => {
    if (!on) return;
    covers += 1;
    listeners.forEach((l) => l());
    return () => {
      covers -= 1;
      listeners.forEach((l) => l());
    };
  }, [on]);
}

/**
 * The intro seen on this phone: a device flag, kept through a logout, in
 * SecureStore for its synchronous read (as the theme, settings/appearance.ts).
 * Never in the store screenshots. The web preview has no SecureStore: it
 * shows the intro once per load.
 */
// A new key when the bubble says something new (2026-12-07: Theta is in beta), so a phone that
// closed the old one sees it once more.
const INTRO_KEY = "theta.feedbackIntroSeen.beta";
let introSeen: boolean | null = null;
function isIntroSeen() {
  if (introSeen === null) {
    try {
      introSeen = STORE_SHOTS || SecureStore.getItem(INTRO_KEY) === "1";
    } catch {
      introSeen = false;
    }
  }
  return introSeen;
}
function markIntroSeen() {
  if (isIntroSeen()) return;
  introSeen = true;
  listeners.forEach((l) => l());
  try {
    SecureStore.setItem(INTRO_KEY, "1");
  } catch {
    // Seen for this run.
  }
}

/** Not yet seen on this phone: the intro still to come (FeedScreen hangs it from its header only then). */
export function useIntroPending() {
  return !useSyncExternalStore(subscribe, isIntroSeen, isIntroSeen);
}

/**
 * The Feedback drawer: Ofte stillede spørgsmål (src/faq) first, so the answers are seen
 * before Giv feedback (the feedback window), as the web's bulb menu, and
 * with no heading over them. Opened by the
 * bulb and by Feedback on your own profile.
 */
export function useFeedbackMenu() {
  const tq = useT(faqMessages);
  const sheet = useActionSheet();
  const { openPath } = useShell();
  return () =>
    sheet(undefined, [
      { text: tq.title, icon: "faq", onPress: () => openPath(FEEDBACK_FAQ_PATH) },
      { text: tq.add, icon: "add", onPress: () => router.push(FEEDBACK) },
    ]);
}

/**
 * The bulb, the feed header's last button, as search beside it (HeaderRoundButton):
 * the Feedback drawer (`useFeedbackMenu`).
 */
export function FeedbackBulb() {
  const t = useTheme();
  const tq = useT(faqMessages);
  const openMenu = useFeedbackMenu();
  const open = () => {
    markIntroSeen();
    openMenu();
  };
  return (
    <HeaderRoundButton onPress={open} label={tq.menu}>
      <FeedbackIcon size={25} color={t.primary} />
    </HeaderRoundButton>
  );
}

/** Due once the feed has been in front a moment; it stays due when the header comes back. */
let introDue = false;
/** Read out once per app run, not again on every return to the feed. */
let introAnnounced = false;

/**
 * The bubble under the bulb, its point on the bulb: what it is, and where it
 * is found. Placed from the header's top (HidingHeader's `under`), so it goes
 * with the header and comes back with it. Only while the header is shown
 * (`headerShown`): its wait starts then, and it is read out only then, not
 * from a header slid out of sight.
 */
export function FeedbackIntro({ headerShown }: { headerShown: boolean }) {
  const t = useTheme();
  const tf = useT(feedbackMessages);
  const width = useContentWidth();
  const seen = useSyncExternalStore(subscribe, isIntroSeen, isIntroSeen);
  // A moment after the feed is first in front, so it does not arrive with the page.
  const [due, setDue] = useState(introDue);
  useEffect(() => {
    if (due || seen || !headerShown) return;
    const id = setTimeout(() => setDue((introDue = true)), 800);
    return () => clearTimeout(id);
  }, [due, seen, headerShown]);
  const hidden = useSyncExternalStore(subscribe, covered, covered);
  const shown = due && !seen && !hidden && headerShown;
  useEffect(() => {
    if (!shown || introAnnounced) return;
    introAnnounced = true;
    AccessibilityInfo.announceForAccessibility(`${tf.introTitle}. ${tf.introBody}`);
  }, [shown, tf]);
  if (!shown) return null;
  return (
    <View style={[styles.intro, { width: Math.min(320, width - 2 * CARD_INSET), backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <View style={[styles.point, { backgroundColor: t.card, borderColor: t.cardBorder }]} />
      <Text style={[styles.introTitle, { color: t.text }]}>{tf.introTitle}</Text>
      <Text style={[styles.introBody, { color: t.text }]}>{tf.introBody}</Text>
      <Button label={tf.introOk} size="small" onPress={markIntroSeen} style={styles.introOk} />
    </View>
  );
}

const POINT = 14;
/**
 * The bubble's corner by the bulb, nearly square: the bulb is only ~12px in from the
 * bubble's edge, so on the 16px round corner the point sat crooked and stuck out over
 * it (OSO-1456). The point's middle stays clear of it, under the bulb's give or take 2px.
 */
const CORNER = 4;
const POINT_MID = Math.max(RIGHT + BUTTON / 2 - CARD_INSET, CORNER + POINT * Math.SQRT1_2);

const styles = StyleSheet.create({
  intro: { position: "absolute", top: BAR_MID + BUTTON / 2 + 6, right: CARD_INSET, padding: 16, gap: 8, borderRadius: 16, borderTopRightRadius: CORNER, borderWidth: StyleSheet.hairlineWidth, boxShadow: "0 4px 16px rgba(0, 0, 0, 0.18)" },
  // A square turned on its corner, its top half above the bubble, under the bulb's middle.
  point: { position: "absolute", top: -POINT / 2, right: POINT_MID - POINT / 2, width: POINT, height: POINT, transform: [{ rotate: "45deg" }], borderTopWidth: StyleSheet.hairlineWidth, borderLeftWidth: StyleSheet.hairlineWidth },
  introTitle: { fontSize: 17, fontWeight: "700" },
  introBody: { fontSize: 15, lineHeight: 21 },
  introOk: { alignSelf: "flex-end", marginTop: 4 },
});
