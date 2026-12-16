import { Platform } from "react-native";
import { isLiquidGlassAvailable } from "expo-glass-effect";

/**
 * The app's side spacings, the feed's (OSO-963): a card stands CARD_INSET
 * from the screen's edge and its words GUTTER inside it. Words not on a card
 * stand at CARD_INSET + GUTTER, so lists and cards line up with the feed's
 * posts.
 *
 * EDGE: a page's cards and its header stand the same distance from the
 * screen's edge — the header's title and buttons line up with the cards'
 * edges, not with the words in them (Thea, 2026-10-27; was 6 for cards, 14 for
 * headers since Niels's 2026-10-09 halving).
 */
export const EDGE = 10;
export const CARD_INSET = EDGE;
export const GUTTER = 8;

/**
 * A pushed page's top-bar buttons, either side — the "‹", Gem, ⋯ — stand a
 * little further in than EDGE: their stroke 14 from the screen's edge (Thea,
 * 2026-10-27). Their tappable boxes stay (all but 2pt) in the bar's own slot:
 * Android hands a tap only to what lies inside it, and pulled out to 10 their
 * outer strip took none.
 */
export const BAR_BUTTON_EDGE = 14;

/**
 * How far a pushed page's system top bar keeps its buttons in from the screen
 * edge: Android's toolbar 16, iOS's bar 16 (20 on the widest phones). A header
 * button pulls itself out by the difference, so it stands at BAR_BUTTON_EDGE. iOS 26
 * places its buttons in glass circles of its own: those are left where it puts
 * them.
 */
export const SYSTEM_BAR_GLASS = isLiquidGlassAvailable();
export function systemBarPull(screenWidth: number): number {
  if (SYSTEM_BAR_GLASS) return 0;
  return systemBarInset(screenWidth) - BAR_BUTTON_EDGE;
}

/** The system top bar's own side inset: Android's toolbar 16, iOS's bar 16 (20 on the widest phones). */
export function systemBarInset(screenWidth: number): number {
  return Platform.OS === "ios" && screenWidth >= 414 ? 20 : 16;
}

/**
 * Chrome text (chips, buttons, names, times) grows with the phone's text size
 * to twice its size, the most WCAG 1.4.4 asks for (OSO-1339); bodies are
 * uncapped. It was 1.4: a large text setting left buttons and labels small.
 */
export const CHROME_SCALE = 2;
