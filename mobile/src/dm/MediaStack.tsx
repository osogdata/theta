import { Image } from "expo-image";
import { Pressable, StyleSheet, View } from "react-native";

import { fitBox } from "../../../next-app/lib/mediaFit";
import { stackLabel } from "../../../next-app/lib/altText";
import { mediaUrl } from "../ui/Avatar";
import { GifImage, GifPauseButton, isGif, useGifPause } from "../ui/Gif";
import type { Theme } from "../ui/theme";
import { KeepColours } from "../ui/KeepColours";
import { Text } from "../ui/Text";
import { Ionicons } from "../ui/icons";
import { useT } from "../i18n";
import m from "../i18n/messages/dm";
import type { Attachment } from "./types";
import type { Tap } from "../post/Media";
import { DurationBadge, MEDIA_RADIUS, useMediaMax } from "./VideoAttachment";

/** How the cards behind the first lie: a fan wide enough to see a little of each, two at most. */
/** Room on each side for the fan, which leans past the front card's edges. */
const FAN_ROOM = 28;
const FAN = [
  [{ rotate: "7deg" }, { translateX: 14 }, { translateY: 2 }],
  [{ rotate: "-6deg" }, { translateX: -14 }, { translateY: 2 }],
] as const;

/**
 * A MESSAGE'S PICTURES, OVER ITS BUBBLE (OSO-1447), the web's `MessageMedia`.
 * They hung under the bubble in its width, where a grid cropped a portrait
 * photo hard. Now they stand on their own above the words, the first one
 * whole at its own shape inside `useMediaMax`; more lie under it as a small
 * fan of cards with their number on it. A tap opens the lightbox (`onOpen`)
 * through `tap`, the bubble's double-tap, so a double tap still hearts it.
 *
 * Ready images and videos alike, a video as its poster under a play badge; a
 * video that is the message's only picture is drawn by `VideoAttachment`.
 */
export function MediaStack({ items, t, onOpen, tap }: { items: Attachment[]; t: Theme; onOpen: () => void; tap?: Tap }) {
  const tm = useT(m);
  const { maxW, maxH } = useMediaMax();
  const front = items[0];
  const behind = items.slice(1, 1 + FAN.length);
  // The front card and the fan's room together inside the bubble's width.
  const room = behind.length > 0 ? 2 * FAN_ROOM : 0;
  const box = fitBox(front.width, front.height, maxW - room, maxH, front.kind === "video" ? 16 / 9 : 1);
  const gif = front.kind !== "video" && isGif(front);
  const { paused, toggle } = useGifPause();
  // The fan leans past the front card's edges: room for it.
  const frame = [box, behind.length > 0 && styles.fanRoom];
  const stack = (
    <Pressable
      onPress={tap ? tap(onOpen) : onOpen}
      accessibilityRole="imagebutton"
      // The front picture's own words after "Vis 3 billeder" (OSO-1339), as the web's MessageMedia.
      accessibilityLabel={stackLabel(tm.showMedia(items.length, items.some((a) => a.kind === "video")), items)}
      style={gif ? StyleSheet.absoluteFill : frame}
    >
      {behind
        .map((a, i) => (
          <View key={a.id} style={[styles.card, styles.behind, { borderColor: t.bg, backgroundColor: t.surface, transform: [...FAN[i]] }]}>
            {/* A GIF behind the front card stands still: only its edge shows until the stack is opened (WCAG 2.2.2). */}
            <KeepColours>
              <Still a={a} fit="cover" paused={a.kind !== "video" && isGif(a) ? true : undefined} />
            </KeepColours>
          </View>
        ))
        .reverse()}
      {/* `contain`: the box is the picture's own shape, so nothing is cut, and one of unknown size is shown whole. */}
      <View style={[styles.card, { backgroundColor: t.surface }]}>
        <KeepColours>
          <Still a={front} fit="contain" paused={gif ? paused : undefined} />
          {front.kind === "video" && (
            <>
              <View style={styles.play}>
                <Ionicons name="play" size={26} color="#fff" style={{ marginLeft: 3 }} />
              </View>
              <DurationBadge seconds={front.durationSeconds} />
            </>
          )}
          {behind.length > 0 && (
            <View style={styles.count} pointerEvents="none">
              <Ionicons name="copy-outline" size={12} color="#fff" />
              <Text style={styles.countText}>
                {items.length}
              </Text>
            </View>
          )}
        </KeepColours>
      </View>
    </Pressable>
  );
  // A GIF in front gets its own pause button, beside the stack's press, not in it (WCAG 2.2.2).
  if (!gif) return stack;
  return (
    <View style={frame}>
      {stack}
      <GifPauseButton paused={paused} onToggle={toggle} />
    </View>
  );
}

/**
 * The phone's own copy of a picture sent from here, by upload id: the server's
 * copy of the message shows it until its own rendition has loaded, so the
 * picture the sending message showed does not blink out as it arrives.
 */
export const sentFromHere = new Map<number, string>();

/** An image's display rendition, or a video's poster (a dark card without one). */
function Still({ a, fit, paused }: { a: Attachment; fit: "cover" | "contain"; /** A GIF's: whether it stands still. */ paused?: boolean }) {
  const uri = a.kind === "video" ? a.posterUrl : (a.renditions?.display ?? a.url);
  if (!uri) return <View style={[StyleSheet.absoluteFill, { backgroundColor: "#1f2937" }]} />;
  const local = sentFromHere.get(a.uploadId);
  const props = {
    source: { uri: mediaUrl(uri)! },
    placeholder: local ? { uri: local } : undefined,
    placeholderContentFit: fit,
    style: StyleSheet.absoluteFill,
    contentFit: fit,
    transition: local ? 0 : 120,
  };
  return paused === undefined ? <Image accessibilityIgnoresInvertColors {...props} /> : <GifImage paused={paused} {...props} />;
}

const styles = StyleSheet.create({
  card: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderRadius: MEDIA_RADIUS, overflow: "hidden" },
  behind: { borderWidth: 2 },
  fanRoom: { marginHorizontal: FAN_ROOM, marginVertical: 12 },
  play: {
    position: "absolute",
    alignSelf: "center",
    top: "50%",
    marginTop: -28,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  // Padding round the number, never a set height: it grows with the phone's
  // text size (WCAG 1.4.4), and wraps inside the picture rather than off it.
  count: {
    position: "absolute",
    right: 8,
    bottom: 8,
    maxWidth: "80%",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  countText: { color: "#fff", fontSize: 12, fontWeight: "600", flexShrink: 1 },
});
