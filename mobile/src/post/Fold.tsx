import { LinearGradient } from "expo-linear-gradient";
import type { ReactNode } from "react";
import { useLook } from "../settings/appearance";
import { PixelRatio, Pressable, StyleSheet, View } from "react-native";

import type { Theme } from "../ui/theme";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { Text } from "../ui/Text";
import { BODY_LINE } from "./blocks";
import { CHROME_SCALE } from "./Media";

/**
 * A body cut to `lines` lines of body text, with "Vis mere"/"Vis mindre" under
 * it — the web's `RichContent` `collapsible` (line-clamp + `foldFloorChars`).
 * The post card's body and every comment's fold through this.
 *
 * `long` is the caller's character floor, and here it is the whole decision:
 * the web measures whether the clamp hid anything, the app does not, so a
 * floor set too low would offer a "Vis mere" that reveals nothing.
 *
 * The cut fades out over its last line rather than chopping a line in half:
 * into `fadeTo`, the colour behind the text (a card, a bubble, an unread
 * bubble's highlight). `tinted`: that highlight, a new comment's.
 */
export function Fold({ long, lines, expanded, onToggle, fadeTo, tinted = false, t, children }: { long: boolean; lines: number; expanded: boolean; onToggle: () => void; fadeTo: string; tinted?: boolean; t: Theme; children: ReactNode }) {
  const tc = useT(common);
  // A line is the body's, grown by the phone's text size and Udseende's (src/ui/Text.tsx).
  const line = BODY_LINE * PixelRatio.getFontScale() * useLook().scale;
  if (!long) return children;
  return (
    <>
      <View style={!expanded && { maxHeight: lines * line, overflow: "hidden" }}>
        {children}
        {!expanded && <LinearGradient pointerEvents="none" colors={[clearOf(fadeTo), fadeTo]} style={[styles.fade, { height: line }]} />}
      </View>
      <Pressable onPress={onToggle} hitSlop={10} style={styles.fold} accessibilityRole="button" accessibilityState={{ expanded }}>
        {/* On a new comment's tint under Høj kontrast the violet is under 7:1:
            the text's own ink, underlined so it still reads as a control. */}
        <Text style={[styles.foldText, t.contrast && tinted ? { color: t.text, textDecorationLine: "underline" } : { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {expanded ? tc.showLess : tc.showMore}
        </Text>
      </Pressable>
    </>
  );
}

/** `fadeTo` at no opacity — "transparent" is clear BLACK, which greys the fade's middle. */
export const clearOf = (color: string) => (color.startsWith("#") && color.length === 7 ? `${color}00` : "transparent");

const styles = StyleSheet.create({
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  fold: { alignSelf: "flex-start" },
  foldText: { fontSize: 14, fontWeight: "500" },
});
