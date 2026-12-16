import * as Haptics from "../ui/haptics";
import { Image } from "expo-image";
import { useEffect, useRef } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { Easing, FadeIn, FadeInRight, runOnJS, useAnimatedStyle, withTiming, type SharedValue } from "react-native-reanimated";

/** One calm curve for the whole reveal: fast out, eased in, no overshoot. */
const EASE = Easing.bezier(0.2, 0.9, 0.3, 1);

import { formatDuration } from "./format";
import { STRIP, useRecentPhotos, type RecentPhoto } from "./recentPhotos";
import type { Theme } from "../ui/theme";
import { KeepColours } from "../ui/KeepColours";
import { Text } from "../ui/Text";
import { useT } from "../i18n";
import m from "../i18n/messages/dm";
import compose from "../i18n/messages/compose";
import { Ionicons } from "../ui/icons";

const TILE_W = 118;
const TILE_H = 156;
const STRIP_H = TILE_H + 16;
const BUTTONS_H = 64 + 6 + 18;
const PAD = 14;

type Props = {
  t: Theme;
  open: boolean;
  /** On screen: open, or still closing. The composer owns it, to know when nothing here animates (OSO-1518). */
  mounted: boolean;
  setMounted: (mounted: boolean) => void;
  /** Driven here, 0 closed → 1 open; the composer reads it to hand over its bottom inset. */
  progress: SharedValue<number>;
  bottomInset: number;
  /** Photo id → selected (already a draft in the composer). */
  selected: Set<string>;
  full: boolean;
  onToggleRecent: (photo: RecentPhoto) => void;
  onLibrary: () => void;
  onCamera: () => void;
  onFile: () => void;
  /** A fourth button, the emoji picker (the comment box, OSO-1256). Never off: a full tray still takes text. */
  onEmoji?: () => void;
  /** A fifth, the formatting row over the field (the comment box, OSO-1592). */
  onFormat?: () => void;
};

/**
 * Signal's attach panel: where the keyboard would be, the newest photos as
 * big tiles (tap to add, tap again to take it back; videos too from 1.0.8,
 * OSO-1444, see recentPhotos.ts), and below
 * them the ways in — Galleri, Kamera, Fil (and Emoji, in a comment). It rises from under the composer on one eased
 * curve (no overshoot); the tiles slide and the buttons fade in a beat behind.
 */
export function AttachPanel({ t, open, mounted, setMounted, progress: p, bottomInset, selected, full, onToggleRecent, onLibrary, onCamera, onFile, onEmoji, onFormat }: Props) {
  const tm = useT(m);
  const tc = useT(compose);
  const { access, photos, request, more } = useRecentPhotos(open);
  const height = PAD + (STRIP ? STRIP_H + 10 : 0) + BUTTONS_H + PAD + bottomInset;

  // Mounted closed while the composer still counts it as on screen: an edit
  // took the panel away while it was open, and nothing here ran its close.
  const first = useRef(true);
  useEffect(() => {
    const snap = first.current && !open;
    first.current = false;
    if (snap) {
      p.value = 0;
      setMounted(false);
    } else if (open) {
      setMounted(true);
      p.value = withTiming(1, { duration: 280, easing: EASE });
    } else {
      p.value = withTiming(0, { duration: 200, easing: Easing.in(Easing.quad) }, (done) => {
        if (done) runOnJS(setMounted)(false);
      });
    }
  }, [open, p, setMounted]);

  const wrapStyle = useAnimatedStyle(() => ({ height: p.value * height }));
  const innerStyle = useAnimatedStyle(() => ({ opacity: Math.min(1, p.value * 1.6), transform: [{ translateY: (1 - p.value) * 16 }] }));

  if (!mounted) return null;

  const buttons = [
    { icon: "images-outline" as const, label: tm.gallery, run: onLibrary, off: full },
    { icon: "camera-outline" as const, label: tm.camera, run: onCamera, off: full },
    { icon: "document-outline" as const, label: tm.file, run: onFile, off: full },
    ...(onEmoji ? [{ icon: "happy-outline" as const, label: tm.emoji, run: onEmoji, off: false }] : []),
    ...(onFormat ? [{ icon: "text-outline" as const, label: tc.formatting, run: onFormat, off: false }] : []),
  ];

  return (
    <Animated.View style={[styles.wrap, wrapStyle]}>
      <Animated.View style={[styles.panel, { backgroundColor: t.surface, height, paddingBottom: PAD + bottomInset }, innerStyle]}>
        {STRIP && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip} style={{ height: STRIP_H, flexGrow: 0 }}>
            {access === "ask" || access === "denied" ? (
              <Animated.View entering={FadeIn.duration(200)}>
                <Pressable
                  onPress={access === "ask" ? request : () => Linking.openSettings()}
                  style={[styles.tile, styles.askTile, { backgroundColor: t.menu }]}
                  accessibilityRole="button"
                >
                  <Ionicons name="images" size={30} color={t.primary} />
                  <Text style={[styles.askText, { color: t.text }]}>{access === "ask" ? tm.showRecentPhotos : tm.allowPhotos}</Text>
                </Pressable>
              </Animated.View>
            ) : (
              photos.map((photo, i) => {
                const on = selected.has(photo.id);
                return (
                  <Animated.View key={photo.id} entering={FadeInRight.duration(240).delay(Math.min(i, 6) * 25).easing(EASE)}>
                    <Pressable
                      onPress={() => {
                        if (full && !on) return;
                        Haptics.selectionAsync().catch(() => {});
                        onToggleRecent(photo);
                      }}
                      style={[styles.tile, { backgroundColor: t.surface2, opacity: full && !on ? 0.5 : 1 }]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={photo.isVideo ? tm.recentVideo(i + 1) : tm.recentPhoto(i + 1)}
                    >
                      <KeepColours>
                        <Image source={{ uri: photo.preview }} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={photo.id} transition={120} />
                        {photo.isVideo && (
                          <View style={styles.videoBadge}>
                            <Ionicons name="videocam" size={12} color="#fff" />
                            <Text style={styles.videoBadgeText}>{formatDuration(photo.duration)}</Text>
                          </View>
                        )}
                      </KeepColours>
                      {/* A chosen photo's circle: its fill is the theme's, so it lies outside,
                          under the white ring and tick, which are kept with the photo. */}
                      {on && <View style={[styles.check, { backgroundColor: t.mineBubble, borderColor: "transparent" }]} />}
                      <KeepColours>
                        <View style={[styles.check, { borderColor: on ? "#fff" : "rgba(255,255,255,0.9)" }]}>
                          {on && <Ionicons name="checkmark" size={15} color="#fff" />}
                        </View>
                      </KeepColours>
                    </Pressable>
                  </Animated.View>
                );
              })
            )}
            {access === "limited" && (
              <Pressable onPress={more} style={[styles.tile, styles.askTile, { backgroundColor: t.menu }]} accessibilityRole="button">
                <Ionicons name="add-circle-outline" size={28} color={t.primary} />
                <Text style={[styles.askText, { color: t.text }]}>{tm.chooseMorePhotos}</Text>
              </Pressable>
            )}
          </ScrollView>
        )}

        <View style={styles.buttons}>
          {buttons.map((b, i) => (
            <Animated.View key={b.label} entering={FadeIn.duration(220).delay(60 + i * 35)} style={styles.buttonCol}>
              <Pressable
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  b.run();
                }}
                disabled={b.off}
                style={({ pressed }) => [styles.button, { backgroundColor: t.menu, opacity: b.off ? 0.5 : pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.96 : 1 }] }]}
                accessibilityRole="button"
                accessibilityLabel={b.label}
              >
                <Ionicons name={b.icon} size={26} color={t.text} />
              </Pressable>
              {/* Five in a row (a comment): a long label shrinks, it does not break mid-word. */}
              <Text style={[styles.buttonLabel, { color: t.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {b.label}
              </Text>
            </Animated.View>
          ))}
        </View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { overflow: "hidden", marginHorizontal: -10, marginTop: 8 },
  panel: { borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: PAD, gap: 10 },
  strip: { gap: 10, paddingHorizontal: 14, alignItems: "center" },
  tile: { width: TILE_W, height: TILE_H, borderRadius: 26, overflow: "hidden" },
  askTile: { width: 170, alignItems: "center", justifyContent: "center", gap: 10, padding: 14 },
  askText: { fontSize: 13, fontWeight: "500", textAlign: "center" },
  videoBadge: { position: "absolute", left: 8, bottom: 8, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, backgroundColor: "rgba(0,0,0,0.55)" },
  videoBadgeText: { color: "#fff", fontSize: 12, fontWeight: "600" },
  check: { position: "absolute", top: 8, right: 8, width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  buttons: { flexDirection: "row", justifyContent: "space-evenly", paddingHorizontal: 10 },
  // Up to 92 wide, narrower when four do not fit (a 375 pt phone).
  buttonCol: { alignItems: "center", gap: 6, flex: 1, maxWidth: 92 },
  button: {
    alignSelf: "stretch",
    marginHorizontal: 4,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  buttonLabel: { fontSize: 14, fontWeight: "500" },
});
