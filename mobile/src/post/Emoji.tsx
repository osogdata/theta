import { Image } from "expo-image";
import { useState } from "react";
import { Platform } from "react-native";

import { mediaUrl } from "../ui/Avatar";
import { Text } from "../ui/Text";
import { notoEmojiPath } from "../../../next-app/lib/emoji/noto";

/**
 * No `lineHeight` on the glyph: the emoji font runs taller than the line
 * `size * 1.15` gave it, and iOS cut the top of the glyph off (OSO-879).
 * Nor Inter on iOS: the line box still came from Inter's metrics, shorter than
 * Apple Color Emoji's, and clipped the top. The system face's box fits it.
 */
const EMOJI_FACE = Platform.OS === "ios" ? { fontFamily: "System" } : null;

/**
 * ONE REACTION FACE: a pill's, the bar's, the picker's, who reacted. A group's
 * own emoji is its picture; a unicode one is Noto Color Emoji's picture from
 * our own server (OSO-1293, next-app/lib/emoji/noto.ts), so it looks the same
 * on an iPhone, an Android and the web. Neither phone draws the Noto font
 * itself (iOS has no CBDT or COLRv1), and a picture needs no native change.
 *
 * Kept on disk once seen (expo-image), so it is there offline. One it cannot
 * get (offline before it was ever seen, or not in the catalog) is the
 * system's glyph, as it was before.
 */
export function Emoji({ emoji, url, size, onError }: { emoji: string; url: string | null; size: number; /** A custom picture did not load. */ onError?: () => void }) {
  // The address that failed, not a flag: a new emoji in a reused cell gets its chance.
  const [failed, setFailed] = useState<string | null>(null);
  if (url) return <Image accessibilityIgnoresInvertColors source={{ uri: mediaUrl(url)! }} style={{ width: size, height: size }} contentFit="contain" accessibilityLabel={`:${emoji}:`} onError={onError} />;
  const noto = mediaUrl(notoEmojiPath(emoji));
  if (noto && failed !== noto)
    return (
      <Image
        accessibilityIgnoresInvertColors
        source={{ uri: noto }}
        style={{ width: size, height: size }}
        contentFit="contain"
        cachePolicy="memory-disk"
        accessibilityLabel={emoji}
        onError={() => setFailed(noto)}
      />
    );
  return (
    <Text style={[{ fontSize: size * 0.9 }, EMOJI_FACE]} maxFontSizeMultiplier={1} numberOfLines={1}>
      {emoji}
    </Text>
  );
}
