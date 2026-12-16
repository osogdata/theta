import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

import { Ionicons } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";

/**
 * A block of Indstillinger › Verificering, as the web's white sections
 * (next-app/app/indstillinger/verificering/page.tsx): a card in line with the
 * list's, holding its own heading and sentences rather than rows.
 */
export function VerificationCard({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }, style]}>{children}</View>;
}

/** The state in one coloured line with its icon ("Bekræftet med MitID", "Ikke verificeret endnu"). A heading. */
export function StatusLine({ icon, label, color, size = 16 }: { icon: keyof typeof Ionicons.glyphMap; label: string; color: string; size?: number }) {
  return (
    <View style={styles.status}>
      <Ionicons name={icon} size={size + 2} color={color} />
      <Text accessibilityRole="header" style={[styles.statusText, { color, fontSize: size, lineHeight: size + 6 }]}>
        {label}
      </Text>
    </View>
  );
}

/** A sentence in a card: the web's text-sm, muted. */
export function CardText({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const t = useTheme();
  return <Text style={[styles.text, { color: t.muted }, style]}>{children}</Text>;
}

/** A line across the card, above what follows (the web's border-t). */
export function CardRule() {
  const t = useTheme();
  return <View style={[styles.rule, { backgroundColor: t.border }]} />;
}

const styles = StyleSheet.create({
  card: { marginHorizontal: EDGE, marginBottom: 24, padding: 20, gap: 16, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  status: { flexDirection: "row", alignItems: "center", gap: 8 },
  statusText: { flexShrink: 1, fontWeight: "600" },
  text: { fontSize: 14, lineHeight: 20 },
  rule: { height: StyleSheet.hairlineWidth },
});
