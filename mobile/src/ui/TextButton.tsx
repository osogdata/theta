import type { Ref } from "react";
import { Pressable, StyleSheet, type Insets, type StyleProp, type TextStyle, type View, type ViewStyle } from "react-native";

import { Text } from "./Text";
import { useTheme } from "./theme";

/**
 * A BUTTON THAT IS ONLY WORDS, in the link colour: "Jeg har glemt min
 * adgangskode", "Send igen". 14pt semibold, as a small Button's words, unless
 * `textStyle` says otherwise; `hitSlop` makes it as big as a finger where it
 * is drawn smaller. `role` "link" when it opens a page rather than acts.
 *
 * `chip`: the words on a small filled field, as the web player's "1×" (Thea,
 * 2026-11-30): `true` in the primary colour, or the field and words given (a
 * lighter field on a primary ground).
 *
 * `ref`: for a screen reader's focus, moved here from a row that went.
 */
export function TextButton({
  label,
  onPress,
  disabled,
  hitSlop,
  style,
  textStyle,
  role = "button",
  accessibilityLabel,
  maxFontSizeMultiplier,
  chip,
  ref,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  hitSlop?: number | Insets;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  role?: "button" | "link";
  accessibilityLabel?: string;
  /** Chrome among chrome (a clip's chip): grows with the text size only as far as its neighbours (`CHROME_SCALE`). */
  maxFontSizeMultiplier?: number;
  chip?: true | { bg: string; fg: string };
  ref?: Ref<View>;
}) {
  const t = useTheme();
  const filled = chip === true ? { bg: t.primary, fg: t.primaryText } : chip;
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      hitSlop={hitSlop}
      style={({ pressed }) => [styles.button, filled && [styles.chip, { backgroundColor: filled.bg }], style, { opacity: disabled ? 0.5 : pressed ? 0.6 : 1 }]}
    >
      <Text style={[styles.label, { color: filled ? filled.fg : t.link }, filled && styles.chipLabel, textStyle]} maxFontSizeMultiplier={maxFontSizeMultiplier}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { justifyContent: "center" },
  label: { fontSize: 14, fontWeight: "600" },
  chip: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 5 },
  chipLabel: { fontSize: 13 },
});
