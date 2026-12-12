import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { softHyphenate } from "../../../next-app/lib/softHyphenate";
import { GroupTile, tileRadius } from "../groups/GroupTile";
import { useFollowedGroup, useMyGroupCover } from "../groups/hooks";
import { useT } from "../i18n";
import followMessages from "../i18n/messages/groupFollow";
import { Ionicons } from "../ui/icons";
import { GUTTER } from "../ui/layout";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { CHROME_SCALE } from "./Media";
import type { GroupSummary } from "./types";

/**
 * WHICH GROUP A FEED CARD IS FROM, as the web's `GroupTab`: a slim bar across
 * the card's top, the group's name and a chevron, the whole of it opening the
 * group. `PostCard` and `EventFeedCard` draw it in the home feed, whose order
 * mixes every group the viewer is in.
 *
 * It is the card's own colour with a line under it, and greys while pressed
 * (the web's hover).
 *
 * Its top corners are the card's, so it sits flush in the card's border.
 *
 * A group you follow (OSO-1524) is in the home feed too: the bar says
 * "Følger" after the name.
 */
export function GroupTab({ group, onPress, style }: { group: GroupSummary; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const tf = useT(followMessages);
  const followed = useFollowedGroup(group.id);
  return <CardTab name={group.name} label={followed ? tf.followingGroup(group.name) : group.name} mark={followed ? tf.following : undefined} onPress={onPress} style={style} />;
}

/**
 * The tab's bar for what is not a group: "Nyheder fra Theta" over the blog's
 * posts (OSO-2326, D8), opening the blog. `mark`: the small pill after the name.
 */
export function CardTab({ name, label = name, mark, onPress, style }: { name: string; label?: string; mark?: string; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={label}
      // A press greys the whole bar.
      style={({ pressed }) => [styles.tab, { backgroundColor: pressed ? t.fill : t.card, borderBottomColor: t.feedEdge }, style]}
    >
      <Text style={[styles.name, { color: t.text }]} maxFontSizeMultiplier={CHROME_SCALE}>
        {softHyphenate(name)}
      </Text>
      {mark && (
        <View style={[styles.mark, { backgroundColor: t.surface2 }]}>
          <Text style={[styles.markText, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
            {mark}
          </Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={18} color={t.muted} />
    </Pressable>
  );
}

/**
 * THE POST SCREEN'S BAR TITLE (OSO-1552): the group, its picture, name and
 * chevron, in the native bar beside its "‹", so the page has one band on top,
 * not a bar with the "‹" alone over a tab. Tapping it is the tab's tap.
 */
export function GroupBarTitle({ group, onPress, label }: { group: GroupSummary; onPress: () => void; label: string }) {
  const t = useTheme();
  const cover = useMyGroupCover(group.id);
  return (
    <BarTitle name={group.name} label={label} onPress={onPress}>
      {cover === undefined ? (
        <View style={[styles.barEmpty, { backgroundColor: t.cardBorder }]} />
      ) : (
        <GroupTile id={group.id} name={group.name} cover={cover} size={BAR_TILE_SIZE} fade />
      )}
    </BarTitle>
  );
}

/** The bar title's name and chevron, `children` before them; alone for "Nyheder fra Theta" over its post (OSO-2326). */
export function BarTitle({ name, label, onPress, children }: { name: string; label: string; onPress: () => void; children?: ReactNode }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="link" accessibilityLabel={label} style={({ pressed }) => [styles.bar, pressed && { opacity: 0.7 }]}>
      {children}
      <Text style={[styles.barName, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
        {name}
      </Text>
      <Ionicons name="chevron-forward" size={16} color={t.muted} />
    </Pressable>
  );
}

const BAR_TILE_SIZE = 28;

const styles = StyleSheet.create({
  // A custom title view is sized by its content, not the bar: a long name
  // would run under the back button, so it is capped (the old title's cap).
  bar: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, maxWidth: 260, minHeight: 44 },
  barEmpty: { width: BAR_TILE_SIZE, height: BAR_TILE_SIZE, borderRadius: tileRadius(BAR_TILE_SIZE) },
  // The bar's title, as a header's (`HEADER_TITLE`): Inter Semi Bold, no longer Neureal (2026-12-08).
  barName: { flexShrink: 1, fontSize: 16, lineHeight: 20, fontWeight: "600" },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: GUTTER,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    // Inside the card's hairline border, so its corners follow the border's inner edge.
    borderTopLeftRadius: 12 - StyleSheet.hairlineWidth,
    borderTopRightRadius: 12 - StyleSheet.hairlineWidth,
  },
  // "Følger" (OSO-1524), the web's small pill.
  mark: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  markText: { fontSize: 12, fontWeight: "500" },
  // Caption/Strong, as the web's: Inter Semi Bold 12/16 (2026-12-08).
  name: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, fontWeight: "600" },
});
