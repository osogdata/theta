import type { ReactNode } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";

/** Smart Invert, and the mark that keeps a view out of it, are iPhone's only: Android has no such mode. */
export const SMART_INVERT = Platform.OS === "ios";

// Not flattened away by the new architecture, which drops a plain view whose only other prop is this mark.
const MARK = SMART_INVERT ? ({ accessibilityIgnoresInvertColors: true, collapsable: false } as const) : null;

/**
 * A picture and what is drawn on it, kept as they are under iPhone's Smart
 * Invert (Accessibility > Display & Text Size), which turns the interface dark
 * but leaves alone any view marked `accessibilityIgnoresInvertColors`, with
 * everything inside it. A photo marked alone keeps its colours while a white
 * play mark or spinner on it still inverts to black and disappears, so mark the
 * layer that holds both.
 *
 * Fills its parent by default and lets taps through. Keep a theme colour or
 * border (a placeholder, a ring) on a view outside it: inside, it would stay
 * light in an inverted, dark screen.
 *
 * Nesting is safe: a marked picture inside, or a KeepColours in a
 * KeepColours, is not inverted back, as the mark leaves a whole subtree out of
 * the inversion rather than inverting it again. (As Apple documents it; not
 * yet tried on a phone.)
 *
 * On Android it is a plain view, which the new architecture may flatten away.
 */
export function KeepColours({ style = StyleSheet.absoluteFill, pointerEvents = "box-none", children, ...rest }: Omit<ViewProps, "style"> & { style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  return (
    <View {...rest} style={style} pointerEvents={pointerEvents} {...MARK}>
      {children}
    </View>
  );
}
