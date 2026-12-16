import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View, type ViewStyle } from "react-native";

import { Text } from "./Text";
import { useTheme } from "./theme";

/** What stands in for a missing cover (events, profiles, sub-groups): Violet Light, the web's `bg-violet-400`.
 *  Solid — Theta has no brand gradients (the indigo→pink one read as Meta's). */
export const BRAND_COVER = "#a783ff";

/** The web's primary call to action (login's "Log ind"): the filled button's colours (theme `primarySolid`), rounded-xl.
 *  Pressed darkens it rather than fading it, which would pale it under its words. */
export function GradientButton({
  label,
  onPress,
  disabled,
  busy,
  style,
  icon,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  style?: ViewStyle;
  icon?: ReactNode;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={[styles.wrap, { opacity: disabled ? 0.5 : 1 }, style]}
    >
      {({ pressed }) => (
        <View style={[styles.fill, { backgroundColor: t.primarySolid }, t.solidEdge ? { borderWidth: 1, borderColor: t.solidEdge } : null]}>
          {pressed && <View pointerEvents="none" style={styles.pressed} />}
          {busy ? <ActivityIndicator color={t.onPrimarySolid} /> : icon}
          <Text style={[styles.label, { color: t.onPrimarySolid }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 12, overflow: "hidden" },
  fill: { height: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  label: { fontSize: 15, fontWeight: "500" },
  pressed: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.1)" },
});
