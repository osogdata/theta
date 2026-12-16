import { StyleSheet, View } from "react-native";

/**
 * A row's unread dot, at its right edge (Notifikationer, Beskeder). Always
 * there and always coloured — a view that gains its colour later loses its
 * round corners on Android — and simply shown or hidden as the row is marked
 * unread or read, at once (Thea, 2026-10-08: no animation). `label`, while
 * unread, goes into a row that reads out its children (Beskeder's).
 */
export function UnreadDot({ unread, color, label, size = 12 }: { unread: boolean; color: string; label?: string; size?: number }) {
  return (
    <View
      accessibilityLabel={unread ? label : undefined}
      style={[styles.dot, size !== 12 && { width: size, height: size, borderRadius: size / 2 }, { backgroundColor: color, opacity: unread ? 1 : 0 }]}
    />
  );
}

const styles = StyleSheet.create({
  dot: { width: 12, height: 12, borderRadius: 6 },
});
