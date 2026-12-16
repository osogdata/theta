import { Image, type ImageProps } from "expo-image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { useT } from "../i18n";
// The web's words for the button (cImage), one wording on both.
import m from "../../../next-app/lib/i18n/messages/cImage";
import { isGif } from "../../../next-app/lib/gif";
import { KeepColours } from "./KeepColours";

/**
 * A GIF THAT CAN BE STOPPED (OSO-1339, WCAG 2.2.2), as on the web
 * (next-app/components/ui/Gif.tsx): it plays with its own pause button, and
 * for someone whose phone asks for less motion it starts paused.
 */
export function useGifPause() {
  const reduce = useReducedMotion();
  const [own, setOwn] = useState<boolean | null>(null);
  const paused = own ?? reduce;
  return { paused, toggle: () => setOwn(!paused) };
}

export { isGif };

/**
 * The GIF itself: expo-image stops and starts its animation in place.
 *
 * Only on a press: on mount `autoplay` already has it right. The call lands
 * on the native side a moment later, and a GIF scrolled or swapped away by
 * then rejects it (`ViewNotFound`, THETA-MOBILE-R), which is nothing to report.
 */
export function GifImage({ paused, ...props }: { paused: boolean } & ImageProps) {
  const ref = useRef<Image>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const image = ref.current;
    (paused ? image?.stopAnimating() : image?.startAnimating())?.catch(() => {});
  }, [paused]);
  return <Image accessibilityIgnoresInvertColors ref={ref} autoplay={!paused} {...props} />;
}

/**
 * Bottom left, a SIBLING of what opens the picture: 44 pt to press, a 32 pt
 * round mark. The play triangle is drawn wider than the pause bars, as
 * Material's icons are, so the two read as the same size.
 */
export function GifPauseButton({ paused, onToggle, style }: { paused: boolean; onToggle: () => void; style?: ViewStyle }) {
  const t = useT(m);
  return (
    <Pressable onPress={onToggle} style={[styles.hit, style]} accessibilityRole="button" accessibilityLabel={paused ? t.playGif : t.pauseGif}>
      {/* Always on a picture: kept with it under Smart Invert (ui/KeepColours). */}
      <View style={styles.mark} accessibilityIgnoresInvertColors collapsable={false}>
        <Svg width={18} height={18} viewBox="0 0 24 24">
          <Path fill="#fff" d={paused ? "M8 5v14l11-7z" : "M6 19h4V5H6v14zm8-14v14h4V5h-4z"} />
        </Svg>
      </View>
    </Pressable>
  );
}

/**
 * A GIF's cell — in a post's grid, a group's gallery — (OSO-1339, WCAG 2.2.2):
 * the press that opens it, and beside it, not inside it, its pause button.
 * `children` lie over the picture, inside the press (a "+3").
 */
export function GifCell({
  uri,
  fit,
  style,
  onPress,
  label,
  children,
}: {
  uri: string;
  fit: "cover" | "contain";
  style: StyleProp<ViewStyle>;
  onPress: (e: GestureResponderEvent) => void;
  label: string;
  children?: ReactNode;
}) {
  const { paused, toggle } = useGifPause();
  return (
    <View style={style}>
      <Pressable onPress={onPress} style={StyleSheet.absoluteFill} accessibilityRole="imagebutton" accessibilityLabel={label}>
        <KeepColours>
          <GifImage paused={paused} source={{ uri }} style={StyleSheet.absoluteFill} contentFit={fit} transition={120} />
          {children}
        </KeepColours>
      </Pressable>
      <GifPauseButton paused={paused} onToggle={toggle} />
    </View>
  );
}

const styles = StyleSheet.create({
  hit: { position: "absolute", left: 6, bottom: 6, width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  mark: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(17,24,39,0.72)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.4)",
  },
});
