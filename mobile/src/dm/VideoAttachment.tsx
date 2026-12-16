import { useEvent } from "expo";
import { Image } from "expo-image";
import { createVideoPlayer, useVideoPlayer, VideoView, type VideoPlayer, type VideoSource, type VideoThumbnail } from "expo-video";
import { useIsFocused } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { fitBox } from "../../../next-app/lib/mediaFit";

import { mediaUrl } from "../ui/Avatar";
import { formatDuration } from "./format";
import type { Attachment } from "./types";
import type { Tap } from "../post/Media";
import { KeepColours } from "../ui/KeepColours";
import { Text } from "../ui/Text";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { useContentWidth } from "../shell/sides";

/** A message picture's corners (OSO-1447): the bubble's outer ones. */
export const MEDIA_RADIUS = 18;

/**
 * The box a message's picture or video fits in (OSO-1447): as tall as the
 * web's 320, and narrow enough that a fanned stack (`MediaStack`) keeps clear
 * of the screen's edge.
 */
export function useMediaMax() {
  const width = useContentWidth();
  return { maxW: Math.min(280, Math.round(width * 0.62)), maxH: 320 };
}

/**
 * A video over a message's bubble. While Bunny transcodes, a placeholder that says so
 * (only its author sees the message then — it is held back from everyone else
 * until the video is ready, OSO-564; the bubble's line under it says when it
 * goes out); once ready, the poster with a play
 * button. A tap opens `onOpen`, the thread's lightbox, full screen and
 * playing (OSO-1445); without one it plays where it is (`InlineVideo`), as a
 * post's video does (OSO-1159).
 *
 * On its own over the words, at its own shape inside `useMediaMax` (OSO-1447):
 * a portrait clip is no longer cut to a landscape box. `tap`: the double-tap's `press`, so a double tap hearts the message instead
 * of starting the video (OSO-998).
 */
export function VideoAttachment({ a, style, tap, onOpen, onStart }: { a: Attachment; style?: StyleProp<ViewStyle>; tap?: Tap; onOpen?: () => void; /** It starts playing here, under the system's controls. */ onStart?: () => void }) {
  const { maxW, maxH } = useMediaMax();
  const tc = useT(common);
  const [started, setStarted] = useState(false);
  // A thread has no "on screen" per message: it pauses when the thread is
  // covered or left, not when its bubble scrolls away.
  const focused = useIsFocused();
  const source = videoSource(a);

  if (a.status !== "ready" || !source) {
    const failed = a.status === "failed";
    return (
      // The dark video box, with its white words, is kept as it is under Smart Invert.
      <Pressable onPress={tap?.(() => {})} style={[styles.box, styles.placeholder, fitBox(null, null, maxW, maxH, 16 / 9), style]} accessibilityRole="image" accessibilityLabel={failed ? tc.videoFailed : tc.processingVideo} accessibilityIgnoresInvertColors collapsable={false}>
        {failed ? <Ionicons name="alert-circle-outline" size={28} color="#fff" /> : <ActivityIndicator color="#fff" />}
        <Text style={styles.placeholderText}>{failed ? tc.videoFailed : tc.processingVideoDots}</Text>
      </Pressable>
    );
  }

  const box = [styles.box, fitBox(a.width, a.height, maxW, maxH, 16 / 9), style];
  if (started) return <InlineVideo source={source} poster={a.posterUrl} style={box} active={focused} />;
  const play =
    onOpen ??
    (() => {
      setStarted(true);
      onStart?.();
    });
  return (
    // The dark box itself is kept under Smart Invert, as a post's waiting video's is.
    <Pressable onPress={tap ? tap(play) : play} style={box} accessibilityRole="button" accessibilityLabel={tc.playVideo} accessibilityIgnoresInvertColors collapsable={false}>
      <KeepColours>
        {a.posterUrl ? (
          <Image source={{ uri: mediaUrl(a.posterUrl)! }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
        ) : (
          <View style={[StyleSheet.absoluteFill, styles.placeholder]} />
        )}
        <View style={styles.play}>
          <Ionicons name="play" size={26} color="#fff" style={{ marginLeft: 3 }} />
        </View>
        <DurationBadge seconds={a.durationSeconds} raised />
      </KeepColours>
    </Pressable>
  );
}

/**
 * A video's length on its poster (OSO-1158), in the look the composer's and
 * the photo picker's tiles already use. Nothing while the server doesn't know
 * it (a video from before the length was stored, until the backfill).
 * `raised` (a DM bubble): clear of the reaction pill that hangs over the
 * bubble's bottom edge. Its text grows with the phone's text size, all the way
 * (WCAG 1.4.4): the box is padding round it, never a set height, so it grows
 * with it, and at most four fifths of the tile wide, so it wraps inside the picture
 * rather than running off it.
 */
export function DurationBadge({ seconds, raised = false }: { seconds: number | null; raised?: boolean }) {
  if (!seconds) return null;
  return (
    <View style={[styles.duration, raised && { bottom: 14 }]} pointerEvents="none">
      <Ionicons name="videocam" size={12} color="#fff" />
      <Text style={styles.durationText}>
        {formatDuration(seconds)}
      </Text>
    </View>
  );
}

/**
 * What a player plays for a video: the HLS playlist when there is one (a
 * Bunny video), else the file. The playlist's URL (`/media/:id/hls`) has no
 * `.m3u8`, and Android's player guesses the format from that: untold, it reads
 * the playlist as a video file and fails (OSO-1131). iOS goes by the response's
 * content type, so it played either way.
 */
export function videoSource(a: Attachment): VideoSource | null {
  const uri = mediaUrl(a.hlsUrl ?? a.url);
  return uri ? { uri, contentType: a.hlsUrl ? "hls" : "auto" } : null;
}

// The inline video playing now: when another starts, by our tap or the
// player's own controls, this one pauses, so two never talk over each other.
let current: VideoPlayer | null = null;

/**
 * A video playing where its poster was — a post's, a comment's, a message's —
 * with the system's own controls: time, progress, sound, and the full-screen
 * button, which is the way to landscape (the app is portrait only). Until its
 * first frame, the poster under a spinner. It pauses when `active` goes false
 * (the list scrolled it away). One that fails says so,
 * with the web's way out (OSO-714); "Prøv igen" is a new player, a real second
 * attempt.
 */
export function InlineVideo({ source, poster, style, active }: { source: VideoSource; poster: string | null; style: StyleProp<ViewStyle>; active: boolean }) {
  const [attempt, setAttempt] = useState(0);
  return <Player key={attempt} source={source} poster={poster} style={style} active={active} onRetry={() => setAttempt((n) => n + 1)} />;
}

function Player({ source, poster, style, active, onRetry }: { source: VideoSource; poster: string | null; style: StyleProp<ViewStyle>; active: boolean; onRetry: () => void }) {
  const tc = useT(common);
  const [shown, setShown] = useState(false);
  const fullscreen = useRef(false);
  const pausedOff = useRef(false);
  const player = useVideoPlayer(source, (p) => p.play());
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  const { status } = useEvent(player, "statusChange", { status: player.status });

  useEffect(() => {
    if (!isPlaying) return;
    if (current && current !== player) current.pause();
    current = player;
    // Played since that pause: a pause now is the reader's, not to undo.
    pausedOff.current = false;
  }, [isPlaying, player]);
  // Android's full screen is an activity of its own: the app reads as
  // backgrounded and `active` goes false as the video enters it, in either
  // order with the enter event. That pause is undone; the video plays on.
  useEffect(() => {
    if (active) {
      pausedOff.current = false;
      return;
    }
    if (fullscreen.current) return;
    if (player.playing) pausedOff.current = true;
    player.pause();
  }, [active, player]);
  const enterFullscreen = () => {
    fullscreen.current = true;
    if (pausedOff.current) player.play();
    pausedOff.current = false;
  };
  // Not left to pause once it is released.
  useEffect(
    () => () => {
      if (current === player) current = null;
    },
    [player],
  );

  if (status === "error") {
    return (
      <View style={[style, styles.placeholder]} accessibilityIgnoresInvertColors collapsable={false}>
        <Ionicons name="alert-circle-outline" size={28} color="#fff" />
        <Text style={styles.placeholderText}>{tc.cantPlayVideo}</Text>
        <Pressable onPress={onRetry} style={styles.retry} accessibilityRole="button">
          <Text style={[styles.placeholderText, styles.underline]}>{tc.tryAgain}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    // The black box is kept with its video under Smart Invert, so it does not
    // turn white round a video that keeps its colours.
    <View style={style} accessibilityIgnoresInvertColors collapsable={false}>
      <VideoView
        accessibilityIgnoresInvertColors
        player={player}
        style={StyleSheet.absoluteFill}
        nativeControls
        contentFit="contain"
        fullscreenOptions={{ enable: true }}
        onFirstFrameRender={() => setShown(true)}
        onFullscreenEnter={enterFullscreen}
        onFullscreenExit={() => (fullscreen.current = false)}
      />
      {/* Android's controls show no spinner while HLS starts: a black box. */}
      {!shown && (
        <KeepColours style={[StyleSheet.absoluteFill, styles.placeholder]} pointerEvents="none">
          {poster && <Image source={{ uri: mediaUrl(poster)! }} style={StyleSheet.absoluteFill} contentFit="cover" />}
          <ActivityIndicator color="#fff" />
        </KeepColours>
      )}
    </View>
  );
}

/** A frame from a local video, for the composer's tile before it is sent. */
export function useVideoThumbnail(uri: string | null): VideoThumbnail | { uri: string } | null {
  const [thumb, setThumb] = useState<VideoThumbnail | null>(null);
  // A Photos library video (the DM's recent strip, OSO-1444) is drawn by
  // expo-image from the library, as the strip's own tile is: expo-video would
  // fetch the whole clip, from iCloud perhaps, for one frame.
  const library = uri?.startsWith("ph://") ? uri : null;
  const fromLibrary = useMemo(() => (library ? { uri: library } : null), [library]);
  useEffect(() => {
    if (!uri || library) return;
    let live = true;
    let player: ReturnType<typeof createVideoPlayer> | null = null;
    try {
      player = createVideoPlayer(uri);
      player
        .generateThumbnailsAsync([0.5])
        .then(([t]) => live && setThumb(t ?? null))
        .catch(() => {})
        .finally(() => player?.release());
    } catch {
      player?.release();
    }
    return () => {
      live = false;
    };
  }, [uri, library]);
  return fromLibrary ?? thumb;
}

const styles = StyleSheet.create({
  box: { borderRadius: MEDIA_RADIUS, overflow: "hidden", backgroundColor: "#111827" },
  placeholder: { backgroundColor: "#1f2937", alignItems: "center", justifyContent: "center", gap: 6, padding: 12 },
  placeholderText: { color: "#fff", fontSize: 14, fontWeight: "500" },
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
  duration: { position: "absolute", left: 8, bottom: 8, maxWidth: "80%", flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, backgroundColor: "rgba(0,0,0,0.55)" },
  durationText: { color: "#fff", fontSize: 12, fontWeight: "600", flexShrink: 1 },
  retry: { minHeight: 44, paddingHorizontal: 16, justifyContent: "center" },
  underline: { textDecorationLine: "underline" },
});
