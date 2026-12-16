import { useNavigation } from "expo-router";
import { Pressable, StyleSheet } from "react-native";

import { useTheme } from "./theme";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { Ionicons } from "./icons";
import { SYSTEM_BAR_GLASS } from "./layout";
import { pullBearing, useBarPull } from "./HeaderButtons";

/**
 * THE APP'S ONE BACK BUTTON: "‹" — the chevron every back link on the web and
 * in the app has (the web's BackChevron), on iOS and Android alike. The
 * system's own back button is an arrow on Android ("←"), which is why every
 * stack draws this one instead (`headerLeft`). Don't add another back arrow:
 * scripts/check-back-arrow.cjs fails on one (CONVENTIONS.md "One back arrow").
 * A header-left that goes somewhere else than one step back (Ny besked's)
 * passes its own `onPress` and `label`.
 */
export function HeaderBack({ onPress, label }: { onPress?: () => void; label?: string } = {}) {
  const t = useTheme();
  const tc = useT(common);
  const navigation = useNavigation();
  const pull = useBarPull();
  return (
    <Pressable
      onPress={onPress ?? (() => navigation.goBack())}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={label ?? tc.back}
      style={SYSTEM_BAR_GLASS ? styles.glass : [styles.button, { marginLeft: -pull }]}
    >
      {/* The drawing moves, not the box: the room left of its stroke is pulled out of sight. */}
      <Ionicons name="chevron-back" size={26} color={t.text} style={pullBearing(CHEVRON_BEARING)} />
    </Pressable>
  );
}

/**
 * Whether a navigation action is ONE step back (the "‹", Android's back, the
 * swipe), which a screen with history of its own may answer itself; anything
 * bigger (a tab re-tap popping to the root) is a leave.
 */
export function isOneStepBack(action: { type: string; payload?: object }): boolean {
  const count = (action.payload as { count?: number } | undefined)?.count;
  return action.type === "GO_BACK" || (action.type === "POP" && (count ?? 1) === 1);
}

/**
 * THE "‹" OVER A COVER (OSO-1552): a page with no top bar (a group, an event)
 * keeps the way back at the top left of its cover, in a round, dark,
 * see-through button that reads on any picture in light and dark alike, as
 * the lightbox's buttons and "Skift cover" do. Only while there is somewhere
 * to go back to. It stands COVER_BACK_INSET in from its parent's top left
 * corner, so it goes inside the view the cover fills. The page keeps clear of
 * the phone's clock itself (HidingHeader's top inset).
 */
export function CoverBack() {
  const tc = useT(common);
  const navigation = useNavigation();
  if (!navigation.canGoBack()) return null;
  return (
    <Pressable
      onPress={() => navigation.goBack()}
      accessibilityRole="button"
      accessibilityLabel={tc.back}
      style={({ pressed }) => [styles.cover, pressed && styles.pressed]}
    >
      {/* The glyph's stroke is centred in its own box: centred here, as in iOS 26's glass circle. */}
      <Ionicons name="chevron-back" size={26} color="#fff" />
    </Pressable>
  );
}

/** How far CoverBack stands in from its cover's top left corner. */
export const COVER_BACK_INSET = 8;

/** A stack's `headerLeft`: the chevron while there is somewhere to go back to. */
export const headerBack = ({ canGoBack }: { canGoBack?: boolean }) => (canGoBack ? <HeaderBack /> : null);

/**
 * iOS 26's Liquid Glass puts a header-left in a round glass button and centres
 * whatever it is given in that circle (react-native-screens' wrapper view), so
 * the chevron must sit in the middle of its own box: a fixed square, centred
 * both ways, nothing pulled left. The pull (and the glyph at the box's left
 * edge, where the stretched icon text puts it) put it ~8pt left of the
 * circle's middle (OSO-956). Without glass — Android, iOS before 26 — the box
 * is pulled out of the bar's own margin, and the chevron out of the room it has
 * in its box, so its stroke stands at BAR_BUTTON_EDGE, 14 (Thea, 2026-10-27).
 */
/** The room left of the chevron's stroke in its 26pt box: 168 of 512. */
const CHEVRON_BEARING = 8;

const styles = StyleSheet.create({
  glass: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  button: { minWidth: 36, minHeight: 36, justifyContent: "center" },
  // 44 round, the lightbox's button: a whole touch target, no hitSlop needed.
  cover: {
    position: "absolute",
    top: COVER_BACK_INSET,
    left: COVER_BACK_INSET,
    zIndex: 1,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  pressed: { opacity: 0.7 },
});
