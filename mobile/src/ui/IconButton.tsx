import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "./theme";
import { Text } from "./Text";

/**
 * A small picture button — the web's GROUP_ICON_BUTTON (44×36, 8px corners, a
 * thin edge): the group card's membership, bell, Invitér and message, and your
 * own profile's edit and share (`style` makes those two a finger's 48). Its
 * name is its accessible name.
 */
export function IconButton({
  label,
  onPress,
  busy,
  badge = 0,
  badgeLabel,
  style,
  children,
}: {
  label: string;
  onPress: () => void;
  busy?: boolean;
  /** A count on its corner — the group chat's unread messages; said after the name. */
  badge?: number;
  badgeLabel?: string;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={badge > 0 && badgeLabel ? `${label}, ${badgeLabel}` : label}
      accessibilityState={{ busy: !!busy }}
      hitSlop={{ top: 4, bottom: 4 }}
      // White with the web's grey edge (bg-surface, border-border): grey read as disabled (Thea, 2026-10-07).
      style={({ pressed }) => [styles.button, { borderColor: t.fieldBorder, backgroundColor: pressed ? t.surface : t.card }, style]}
    >
      {busy ? <ActivityIndicator size="small" color={t.text} /> : children}
      {badge > 0 && (
        <View style={[styles.badge, { backgroundColor: t.primary }]}>
          <Text style={[styles.badgeText, { color: t.primaryText }]}>{badge > 99 ? "99+" : badge}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 36, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  badge: {
    position: "absolute",
    top: -7,
    right: -7,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontSize: 10, fontWeight: "700" },
});
