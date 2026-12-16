import { useNavigation } from "expo-router";
import { HeaderTitle } from "expo-router/react-navigation";
import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View, type ColorValue } from "react-native";

import { useTheme } from "./theme";
import { HEADER_TITLE, PAGE_TITLE, Text } from "./Text";
import { BAR_MID, GLYPH_INSET } from "./HeaderButtons";
import { HidingHeader, usePopIn, useToTop, type Scroll } from "./HidingHeader";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { EDGE, systemBarInset } from "./layout";
import { HeaderBack } from "./HeaderBack";
import { useContentWidth } from "../shell/sides";

/**
 * A tab's page title — the web's PageHeader (components/ui/PageHeader.tsx):
 * the page's name (`PAGE_TITLE`: Inter Semi Bold 20/28), its actions on the right, clear
 * of the phone's clock. One for Grupper, Begivenheder, Beskeder and
 * Notifikationer, so alike pages look alike (no system header on them).
 *
 * `back`: a pushed page with no top bar of its own (a group, an event), whose
 * header pops in on the way up: it leads with the "‹" while there is
 * somewhere to go back to (OSO-1552).
 *
 * `leading`: a picture before the title (a group's square on its Chat tab).
 */
export function PageHeader({ title, back = false, leading, children }: { title?: string; back?: boolean; leading?: ReactNode; children?: ReactNode }) {
  const t = useTheme();
  const tc = useT(common);
  const navigation = useNavigation();
  const width = useContentWidth();
  // In a header that comes back on the way up (HidingHeader): a tap on the title takes the page to its top.
  const toTop = useToTop();
  // A group's, an event's or a profile's bar pops in with the card's name: the card's is the heading, read once.
  const popIn = usePopIn();
  const heading = title ? (
    // The double tap's action on the heading itself: TalkBack does not pass it on to the
    // Pressable around it on every version (VoiceOver taps its centre, which does).
    <Text
      accessibilityRole={popIn ? undefined : "header"}
      accessibilityHint={toTop ? tc.scrollsToTop : undefined}
      accessibilityActions={toTop ? [{ name: "activate" }] : undefined}
      onAccessibilityAction={toTop ? (e) => e.nativeEvent.actionName === "activate" && toTop() : undefined}
      numberOfLines={1}
      style={[styles.title, { color: t.text }]}
    >
      {title}
    </Text>
  ) : null;
  return (
    // On the page's grey, as the web's page titles are.
    <View style={[styles.row, { backgroundColor: t.ground }]}>
      {/* At the system bar's own inset, as BarHeader's: HeaderBack's pulls are
          made for it, so its stroke lands at BAR_BUTTON_EDGE, where a pushed
          page's bar has it. */}
      {back && navigation.canGoBack() && (
        <View style={{ marginLeft: systemBarInset(width) - EDGE }}>
          <HeaderBack />
        </View>
      )}
      {leading}
      {heading && toTop ? (
        // Not an element of its own to a screen reader: the title inside stays the
        // page's heading (WCAG 1.3.1, 2.4.6), with the hint; a double tap on it
        // lands here and takes the page to its top.
        <Pressable onPress={toTop} accessible={false} style={styles.titleButton}>
          {heading}
        </Pressable>
      ) : (
        heading ?? <View style={styles.title} />
      )}
      {/* Always there and always the icon buttons' height, so the title stands
          where it stands whatever the actions are — the Grupper header's 30px
          "Færdig" in place of its 36px icons moved the page (Thea, 2026-10-07). */}
      <View style={styles.actions}>
        {children}
      </View>
    </View>
  );
}

/**
 * A PUSHED PAGE'S BAR THAT GETS OUT OF THE WAY (Udforsk grupper; Thea,
 * 2026-10-27): drawn as the system's top bar on every other pushed page —
 * Udforsk begivenheder's — its height, "‹" where the system puts it, the
 * title in the middle in the bar's face; but in a HidingHeader, so it slides
 * away with the scroll. A tap on the title takes the page to its top.
 */
export function BarHeader({ title }: { title: string }) {
  const t = useTheme();
  const tc = useT(common);
  const toTop = useToTop();
  return (
    <View style={[styles.bar, { backgroundColor: t.ground }]}>
      <HeaderBack />
      {/* As PageHeader's title: the heading inside is what a screen reader reads. */}
      <Pressable onPress={toTop ?? undefined} disabled={!toTop} accessible={false} style={styles.barTitle}>
        <Text
          accessibilityRole="header"
          accessibilityHint={toTop ? tc.scrollsToTop : undefined}
          accessibilityActions={toTop ? [{ name: "activate" }] : undefined}
          onAccessibilityAction={toTop ? (e) => e.nativeEvent.actionName === "activate" && toTop() : undefined}
          numberOfLines={1}
          style={[styles.barTitleText, { color: t.text }]}
        >
          {title}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * A STACK'S TITLE IS ITS PAGE'S HEADING (WCAG 2.4.6), for TalkBack too. On
 * Android the native stack draws a centred title as its own HeaderTitle,
 * which TalkBack did not announce as a heading; this is that same component
 * — same face, size, colour, one line with "…", in the same place — with the
 * role every other heading in the app has. iOS keeps the system's title,
 * which VoiceOver already reads as one. A screen's own `headerTitle` (a
 * post's group, a conversation's people) still replaces it. Goes with
 * `headerTitleStyle: HEADER_TITLE` and `headerTitleAlign: "center"`.
 */
export const headerTitle =
  Platform.OS === "android"
    ? ({ children, tintColor }: { children: string; tintColor?: ColorValue }) =>
        children ? (
          <HeaderTitle tintColor={typeof tintColor === "string" ? tintColor : undefined} style={HEADER_TITLE} role={undefined} accessibilityRole="header">
            {children}
          </HeaderTitle>
        ) : null
    : undefined;

/** The system bar's height: twice its middle (56 on Android, 44 on iOS). */
export const BAR_HEADER_H = BAR_MID * 2;

/** Its height: the buttons (36) centred at a top bar's middle, 8 under them. */
export const PAGE_HEADER_H = BAR_MID - 18 + 36 + 8;

/**
 * A tab's root page under its PageHeader, which slides away while scrolling
 * down and back on the way up (HidingHeader). The list inside reads
 * `useHidingScroll` and starts with `HeaderSpace`.
 */
export function TabPage({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode | ((scroll: Scroll) => ReactNode) }) {
  return (
    <HidingHeader height={PAGE_HEADER_H} header={<PageHeader title={title}>{actions}</PageHeader>}>
      {children}
    </HidingHeader>
  );
}

const styles = StyleSheet.create({
  // The system bar's own side inset (Android's toolbar, iOS's bar): the "‹" lands where theirs does.
  bar: { height: BAR_MID * 2, flexDirection: "row", alignItems: "center", paddingHorizontal: 16 },
  barTitle: { position: "absolute", left: 64, right: 64, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: EDGE, paddingTop: BAR_MID - 18, paddingBottom: 8 },
  title: { flex: 1, ...PAGE_TITLE },
  // The native header's title (`HEADER_TITLE`), through `Text`, so Ekstra tydelig tekst reaches it.
  barTitleText: { fontSize: 20, fontWeight: "600", letterSpacing: -0.4 },
  titleButton: { flex: 1, flexDirection: "row" },
  actions: { flexDirection: "row", alignItems: "center", gap: 4, height: 36, marginRight: -GLYPH_INSET },
});
