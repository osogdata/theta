import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

import { Ionicons } from "./icons";
import { Text } from "./Text";
import { useTheme } from "./theme";

/**
 * "Skift coverbillede" in a cover's corner — the web's CoverButton
 * (next-app/components/CoverButton.tsx). One look on a group, a profile and an
 * event: a camera and the words, white on a dark rounded rectangle (radius 10,
 * never a pill); Høj kontrast makes it solid black with a white edge.
 *
 * With `onPress` it is the button. Without, it only names a button around it
 * (a group's whole cover is pressed), so a screen reader skips it.
 */
export function CoverButton({ label, onPress, busy = false }: { label: string; onPress?: () => void; busy?: boolean }) {
  const t = useTheme();
  const look = [styles.chip, t.contrast && styles.contrast];
  const inside = (
    <>
      {busy ? <ActivityIndicator color="#fff" size="small" /> : <Ionicons name="camera-outline" size={15} color="#fff" />}
      <Text style={styles.label}>{label}</Text>
    </>
  );
  if (!onPress) {
    return (
      <View style={look} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {inside}
      </View>
    );
  }
  return (
    <Pressable onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityState={{ busy }} style={({ pressed }) => [look, pressed && styles.pressed]}>
      {inside}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    position: "absolute",
    right: 12,
    bottom: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "transparent",
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  contrast: { backgroundColor: "#000000", borderColor: "#ffffff" },
  pressed: { opacity: 0.8 },
  label: { color: "#fff", fontSize: 13, fontWeight: "500" },
});
