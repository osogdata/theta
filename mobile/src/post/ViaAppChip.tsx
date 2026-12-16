import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import type { Theme } from "../ui/theme";
import { Text } from "../ui/Text";
import { useT } from "../i18n";
import m from "../i18n/messages/connectedApps";
import { CHROME_SCALE } from "./Media";
import type { CardPost } from "./types";

type ViaApp = NonNullable<CardPost["viaApp"]>;

/**
 * A connected app's logo: the app's own URL, which Theta does not host and
 * which may not answer. Missing or failed, the app's initial in a coloured
 * circle stands in (the web's components/interop/AppLogo.tsx).
 */
export function AppLogo({ name, logoUrl, size, t }: { name: string; logoUrl: string | null | undefined; size: number; t: Theme }) {
  // The URL that failed, not a flag: a new logo gets its chance.
  const [broken, setBroken] = useState<string | null>(null);
  const round = { width: size, height: size, borderRadius: size / 2 };
  if (logoUrl && broken !== logoUrl) {
    return (
      // The ring and the screen's colour behind the logo are the theme's, outside the
      // logo Smart Invert keeps, so they turn dark with the screen around them.
      <View style={[round, styles.ring, { borderColor: t.border, backgroundColor: t.bg }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Image accessibilityIgnoresInvertColors source={{ uri: logoUrl }} style={StyleSheet.absoluteFill} contentFit="contain" cachePolicy="memory-disk" onError={() => setBroken(logoUrl)} />
      </View>
    );
  }
  return (
    <View style={[round, styles.initial, { backgroundColor: t.primary }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={{ color: t.primaryText, fontSize: Math.round(size * 0.56), fontWeight: "600", lineHeight: size }} maxFontSizeMultiplier={1}>
        {name.trim().slice(0, 1).toUpperCase() || "?"}
      </Text>
    </View>
  );
}

/**
 * "via Vores DN" beside the author's name, on a post or comment a PERSON
 * wrote through a connected app (the web's components/interop/ViaAppChip.tsx).
 * Nothing when no app was involved, or when the app wrote as itself.
 */
export function ViaAppChip({ viaApp, t }: { viaApp: ViaApp | null | undefined; t: Theme }) {
  const tm = useT(m);
  if (!viaApp || viaApp.postedAsApp) return null;
  return (
    <View style={[styles.chip, { backgroundColor: t.fill }]} accessible accessibilityLabel={tm.viaTitle(viaApp.name)}>
      <AppLogo name={viaApp.name} logoUrl={viaApp.logoUrl} size={14} t={t} />
      <Text style={[styles.text, { color: t.muted }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
        {tm.via(viaApp.name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: { borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  initial: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999, paddingLeft: 2, paddingRight: 6, paddingVertical: 2, maxWidth: 160, flexShrink: 1 },
  text: { fontSize: 10, fontWeight: "500", flexShrink: 1 },
});
