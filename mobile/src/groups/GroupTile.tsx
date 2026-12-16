import { Image } from "expo-image";
import { useState } from "react";
import { LinearGradient } from "expo-linear-gradient";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, View } from "react-native";

import { SMART_INVERT } from "../ui/KeepColours";
import { mediaUrl } from "../ui/mediaUrl";
import { useTheme } from "../ui/theme";
import { Text } from "../ui/Text";
import { useImageRetry } from "../ui/useImageRetry";
import { defaultTileColors, initialsOf } from "./tileColors";

/** A group's picture in Mine grupper's rows, and in a feed card's tab, which shows the same picture. */
export const ROW_TILE_SIZE = 36;

/** The corners a tile of `size` has. */
export const tileRadius = (size: number) => Math.max(6, Math.round(size / 4.5));

/**
 * A group's square picture in a row: its cover, or its initials on the colour
 * pair that is that group's everywhere (the web's `GroupInitial`), so a group
 * looks the same in the app's lists, its menu and on the site.
 *
 * `fade`: the colour fading out towards the bottom right, as the group's card
 * in Udforsk and its header draw it (`GroupCoverFallback`) — Mine grupper's
 * and a feed card's tab. A tile fades to 60%, not the cover's 30%, so its
 * small initials keep their contrast (the web's `cover="soft"`).
 */
export function GroupTile({ id, name, cover, size = 48, fade = false }: { id: number; name: string; cover?: string | null; size?: number; fade?: boolean }) {
  const t = useTheme();
  const uri = mediaUrl(cover);
  // A cover that fails twice (useImageRetry) is the initials, not an empty tile.
  const [failed, setFailed] = useState<string | null>(null);
  const retry = useImageRetry(uri, () => setFailed(uri));
  const box = { width: size, height: size, borderRadius: tileRadius(size) };
  // Kept decoded in memory: the same picture is drawn again on every list redraw (⇅, a tab switch).
  if (uri && failed !== uri) {
    const frame = [box, { backgroundColor: t.surface2 }];
    const picture = <Image key={retry.key} source={{ uri }} style={SMART_INVERT ? StyleSheet.absoluteFill : frame} contentFit="cover" cachePolicy="memory-disk" transition={0} onError={retry.onError} accessibilityIgnoresInvertColors />;
    // On iPhone the theme's grey behind, outside the picture Smart Invert keeps (ui/KeepColours).
    return SMART_INVERT ? <View style={[frame, styles.clip]}>{picture}</View> : picture;
  }
  const colors = defaultTileColors(id);
  return (
    <View style={[box, styles.letter, !fade && { backgroundColor: colors.background }]} accessibilityElementsHidden importantForAccessibility="no">
      {fade && <GroupFade background={colors.background} soft />}
      <Text maxFontSizeMultiplier={1} style={{ color: colors.letter, fontSize: Math.round(size * 0.36), fontWeight: "600" }}>
        {initialsOf(name, size < 28 ? 1 : 2)}
      </Text>
    </View>
  );
}

/**
 * A group's cover when it has none — a card's or the header's: the group's
 * colour fading out towards the bottom right, as the web's `GroupInitial cover`.
 */
export function GroupCoverFallback({ id, name, letters = true, style }: { id: number; name: string; letters?: boolean; style?: StyleProp<ViewStyle> }) {
  const colors = defaultTileColors(id);
  return (
    <View style={[style, styles.letter]} accessibilityElementsHidden importantForAccessibility="no">
      <GroupFade background={colors.background} />
      {letters && (
        <Text maxFontSizeMultiplier={1} style={{ color: colors.letter, fontSize: 36, fontWeight: "700" }}>
          {initialsOf(name)}
        </Text>
      )}
    </View>
  );
}

/** The group's colour fading out towards the bottom right, filling the box it is in: to 30%, or 60% when `soft`. */
function GroupFade({ background, soft = false }: { background: string; soft?: boolean }) {
  return <LinearGradient colors={[background, `${background}${soft ? "99" : "4d"}`]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />;
}

const styles = StyleSheet.create({ clip: { overflow: "hidden" }, letter: { alignItems: "center", justifyContent: "center", overflow: "hidden" } });
