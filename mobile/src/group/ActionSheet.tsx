import { StyleSheet, View } from "react-native";
import { DrawerPressable } from "../ui/SheetRow";

import { Sheet } from "../ui/Sheet";
import { useTheme } from "../ui/theme";
import { Text } from "../ui/Text";
import { Ionicons } from "../ui/icons";

export type SheetAction = {
  /** The row's React key, where two labels can be the same (two files called "scan.pdf"). */
  key?: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  destructive?: boolean;
  /** Shown, not offered — with the reason as its second line ("Fuldt booket"). */
  disabled?: boolean;
  hint?: string;
  selected?: boolean;
};

/**
 * An action sheet: a few rows from the bottom. The picked row closes
 * it and runs; whatever the row opens follows at once (ui/Sheet.tsx).
 */
export function ActionSheet({ open, onClose, title, actions }: { open: boolean; onClose: () => void; title?: string; actions: SheetAction[] }) {
  const t = useTheme();
  return (
    <Sheet open={open} onClose={onClose}>
      <View style={styles.rows}>
        {title ? (
          <Text accessibilityRole="header" style={[styles.title, { color: t.muted }]}>
            {title}
          </Text>
        ) : null}
        {actions.map((a) => {
          const c = a.destructive ? t.danger : a.selected ? t.primary : t.text;
          return (
            <DrawerPressable
              key={a.key ?? a.label}
              disabled={a.disabled}
              onPress={() => {
                onClose();
                a.onPress();
              }}
              accessibilityRole="button"
              accessibilityState={{ disabled: !!a.disabled, selected: !!a.selected }}
              accessibilityHint={a.hint}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }, a.disabled && { opacity: 0.5 }]}
            >
              <Ionicons name={a.icon} size={22} color={c} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: c, fontSize: 16, fontWeight: a.selected ? "600" : "400" }}>{a.label}</Text>
                {a.hint ? <Text style={{ color: t.muted, fontSize: 13, fontWeight: "400" }}>{a.hint}</Text> : null}
              </View>
              {a.selected && <Ionicons name="checkmark" size={20} color={t.primary} />}
            </DrawerPressable>
          );
        })}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  rows: { paddingHorizontal: 8, paddingBottom: 8 },
  title: { fontSize: 13, fontWeight: "500", paddingHorizontal: 12, paddingBottom: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 52, paddingHorizontal: 12, borderRadius: 12 },
});
