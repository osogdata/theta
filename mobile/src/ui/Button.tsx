import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, type Insets, type StyleProp, type ViewStyle } from "react-native";

import { Ionicons } from "./icons";
import { Text } from "./Text";
import { useTheme, type Theme } from "./theme";

export type ButtonVariant = "primary" | "secondary" | "outline" | "destructive";

/** A button's corners: a rounded rectangle, never a pill (Niels, 2026-11-03), as the web's `rounded-control`. */
const BUTTON_RADIUS = 10;

const LOOK: Record<ButtonVariant, (t: Theme) => { bg: string; fg: string; edge: string }> = {
  primary: (t) => ({ bg: t.primarySolid, fg: t.onPrimarySolid, edge: t.solidEdge ?? t.primarySolid }),
  // The web's secondary: white (gray-800 in dark) with the field's grey edge.
  secondary: (t) => ({ bg: t.field, fg: t.text, edge: t.fieldBorder }),
  outline: (t) => ({ bg: "transparent", fg: t.primary, edge: t.primary }),
  // The words in the page's ground, not white: white on dark mode's light red is 2.8:1.
  destructive: (t) => ({ bg: t.dangerSolid, fg: t.onDanger, edge: t.solidEdge ?? t.dangerSolid }),
};

/**
 * THE BUTTON — the web's components/ui/Button.tsx, with its variant names.
 * Every button with words in it is this one; an icon alone is IconButton or
 * HeaderIconButton. In a column it fills the width, as any View does; in a
 * row it is as wide as its words, so give it `flex: 1` to share the row.
 *
 * `busy` puts a spinner where the icon is and holds the button; `disabled`
 * dims it. `waiting`: dimmed too, but still pressed (the web's WAITING_CLASS:
 * the press says what is missing). `iconEnd`: after the words, as Næste's ›.
 */
export function Button({
  label,
  onPress,
  variant = "primary",
  size = "regular",
  icon,
  iconEnd,
  busy = false,
  disabled = false,
  waiting = false,
  style,
  accessibilityLabel,
  accessibilityHint,
  lang,
  hitSlop,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  /** `small` for a button in a page's header row or a popover. */
  size?: "regular" | "small";
  icon?: keyof typeof Ionicons.glyphMap | ReactNode;
  iconEnd?: ReactNode;
  busy?: boolean;
  disabled?: boolean;
  waiting?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** When the words are in another language than the app ("English" among Danish): read in that voice, as ChoiceRow's. */
  lang?: string;
  /** A `small` button's 32pt, out to a finger's 44 (WCAG 2.5.5) where a taller box would crowd its bar. */
  hitSlop?: Insets;
}) {
  const { bg, fg, edge } = LOOK[variant](useTheme());
  const small = size === "small";
  const glyph = typeof icon === "string" ? <Ionicons name={icon as keyof typeof Ionicons.glyphMap} size={small ? 15 : 17} color={fg} /> : icon;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={hitSlop}
      disabled={busy || disabled}
      accessibilityRole="button"
      // Always a name of its own, never the children's: Android keeps the last
      // contentDescription it was given when the label goes from set to unset,
      // so a button named by its words was read as "busy" after its spinner, or
      // by its previous label after a state change (OSO-2341 QA). The icon's
      // glyph stays out of the name too.
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityLanguage={lang}
      accessibilityState={{ busy, disabled: busy || disabled || waiting }}
      style={({ pressed }) => [
        styles.button,
        small && styles.small,
        { backgroundColor: bg, borderColor: edge, opacity: disabled || waiting ? 0.5 : busy ? 0.7 : pressed ? 0.8 : 1 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : glyph}
      <Text style={[styles.label, small && styles.smallLabel, { color: fg }]}>{label}</Text>
      {iconEnd}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 44, paddingHorizontal: 16, paddingVertical: 6, borderRadius: BUTTON_RADIUS, borderWidth: 1 },
  small: { minHeight: 32, paddingHorizontal: 12, paddingVertical: 4, gap: 4, borderRadius: 8 },
  // Shrinks inside the side padding, so words too long for one line wrap, centred, instead of running to the edge (OSO-1339).
  label: { flexShrink: 1, fontSize: 15, fontWeight: "600", textAlign: "center" },
  smallLabel: { fontSize: 14 },
});
