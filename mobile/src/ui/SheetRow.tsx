import { useState, type ReactNode, type RefAttributes } from "react";
import { Pressable, StyleSheet, View, type PressableProps } from "react-native";

import { useTheme } from "./theme";
import { FaqIcon, Ionicons, MessagesIcon } from "./icons";
import { Text } from "./Text";

/**
 * A row's press in a drawer: Pressable, with its pressed look ending as the
 * finger lifts. React Native holds it for 130 ms (`minPressDuration`, which
 * Pressable does not pass on), so a tap that closes the drawer redrew the row
 * 100 ms into the slide down, and on Android a redraw mid-slide holds the
 * slide back a frame (Thea's phone, 2026-11-18). Here the look goes as the
 * press runs, drawn with whatever the press changes, as the slide starts.
 * Pressable's own late press-out changes nothing it draws (its style is not a
 * function to it), so nothing is drawn then.
 */
export function DrawerPressable({ style, children, onPressIn, onPress, onPressOut, ...rest }: PressableProps & RefAttributes<View>) {
  const [pressed, setPressed] = useState(false);
  const state = { pressed, hovered: false };
  return (
    <Pressable
      {...rest}
      onPressIn={(e) => {
        setPressed(true);
        onPressIn?.(e);
      }}
      onPress={(e) => {
        setPressed(false);
        onPress?.(e);
      }}
      onPressOut={(e) => {
        setPressed(false);
        onPressOut?.(e);
      }}
      style={typeof style === "function" ? style(state) : style}
    >
      {typeof children === "function" ? children(state) : children}
    </Pressable>
  );
}

/** A bottom drawer's rows (Forlad gruppen, Log ud): the same frame in every drawer. */
export function SheetRows({ children }: { children: ReactNode }) {
  return <View style={styles.rows}>{children}</View>;
}

/** A bottom drawer's title (Notifikationer fra gruppen, Del gruppen): above its rows, in every drawer that has one. */
export function SheetTitle({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: "600", marginHorizontal: 32, marginTop: 12, marginBottom: 12 }}>
      {children}
    </Text>
  );
}

/**
 * A drawer that explains (the verification sheet, the badges' drawers): its
 * title, then its words and buttons in one column. `SHEET_TEXT` is its words'
 * size, so every such drawer reads alike.
 */
export function SheetBody({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.body}>
      <SheetTitle>{title}</SheetTitle>
      <View style={styles.column}>{children}</View>
    </View>
  );
}

export const SHEET_TEXT = { fontSize: 15, lineHeight: 21 } as const;

/**
 * One action in a bottom drawer: an outline icon and its words, red when it
 * cannot be undone. `"messages"` is Beskeder's own picture (`MessagesIcon`),
 * `"faq"` Ofte stillede spørgsmål (`FaqIcon`).
 */
export type SheetIcon = keyof typeof Ionicons.glyphMap | "messages" | "faq";

export function SheetRow({ icon, label, destructive, onPress }: { icon: SheetIcon; label: string; destructive?: boolean; onPress: () => void }) {
  const t = useTheme();
  const c = destructive ? t.danger : t.text;
  return (
    // Named by its words alone: TalkBack read the Ionicons glyph's text as an empty word first (", Fjern som kontakt").
    <DrawerPressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}>
      {icon === "messages" ? <MessagesIcon size={22} color={c} /> : icon === "faq" ? <FaqIcon size={22} color={c} /> : <Ionicons name={icon} size={22} color={c} />}
      <Text style={{ color: c, fontSize: 16, fontWeight: "400" }}>{label}</Text>
    </DrawerPressable>
  );
}

/** A line between a drawer's rows: the way out (Forlad gruppen) set apart from the rest (OSO-1818). */
export function SheetDivider() {
  const t = useTheme();
  return <View accessible={false} style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginVertical: 4, marginHorizontal: 12 }} />;
}

const styles = StyleSheet.create({
  rows: { paddingHorizontal: 8, paddingBottom: 8 },
  body: { paddingBottom: 12 },
  column: { marginHorizontal: 32, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 52, paddingHorizontal: 12, borderRadius: 12 },
});
