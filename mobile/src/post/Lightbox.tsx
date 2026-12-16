import { useEventListener } from "expo";
import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import * as Sharing from "expo-sharing";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView, type VideoSource } from "expo-video";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { FlatList, Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";

import { mediaUrl } from "../ui/Avatar";
import { videoSource } from "../dm/VideoAttachment";
import { KeepColours } from "../ui/KeepColours";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import type { Attachment } from "./types";
import { DescriptionPanel } from "./VideoDescription";
import { useT } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import imageMessages from "../../../next-app/lib/i18n/messages/cImage";
import { AppModal } from "../ui/AppModal";
import { useScreenInsets } from "../shell/sides";
import { Ionicons } from "../ui/icons";
import { GifImage, GifPauseButton, isGif, useGifPause } from "../ui/Gif";

const MAX_ZOOM = 4;

/**
 * A remote file handed to the native share sheet. The sheet wants a LOCAL file
 * (expo-sharing), so it is downloaded to the cache first — which is also what
 * lets "Save image" appear there without the app asking for Photos access.
 */
export async function shareRemoteFile(url: string, filename: string) {
  const safe = filename.replace(/[^\w.\-æøåÆØÅ ]+/g, "_") || "fil";
  const file = new File(Paths.cache, `${Date.now()}-${safe}`);
  await File.downloadFileAsync(url, file);
  await Sharing.shareAsync(file.uri);
}

/**
 * A post's pictures, full screen: swipe between them, pinch (or double-tap)
 * to zoom, drag down to close. One action — Del — hands the image FILE to the
 * share sheet, where "Gem billede" lives, so the app never asks for Photos.
 *
 * It also pages through VIDEOS — the page in front plays with the system
 * controls. The gallery (Galleri) hangs a `footer` under each page (who shared
 * it, "Gå til opslag"); a post's own lightbox has none.
 */
export function Lightbox({
  images,
  index,
  onClose,
  footer,
  visible = true,
  onDismiss,
  counter = true,
  caption,
}: {
  images: Attachment[];
  index: number;
  onClose: () => void;
  footer?: (index: number) => ReactNode;
  /** Kept mounted and hidden instead (the gallery), iOS says when it is gone — see useAfterDismiss. */
  visible?: boolean;
  onDismiss?: () => void;
  /** The "3 / 7". Off for a conversation's, which pages through every picture in the thread: "3998 / 4103" (OSO-1445). */
  counter?: boolean;
  /**
   * Who sent the picture in front, and when: a conversation's, at the top
   * where the counter is not (Messenger's; Thea, 2026-11-22). A picture-only
   * message never shows its time in the thread, so it is said here.
   */
  caption?: (index: number) => { name: string; when: string } | null;
}) {
  const tm = useT(m);
  const tc = useT(common);
  const ti = useT(imageMessages);
  const { width, height } = useWindowDimensions();
  // The whole screen's edges: this draws in the Modal, past the page's padding (`ui/AppModal`).
  const insets = useScreenInsets();
  const reduceMotion = useReducedMotion();
  const [current, setCurrent] = useState(index);
  const [zoomed, setZoomed] = useState(false);
  const [sharing, setSharing] = useState(false);
  // A video's controls sit at its bottom edge: its page stops above the footer.
  const [footerH, setFooterH] = useState(0);
  const backdrop = useSharedValue(1);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));
  const list = useRef<FlatList<Attachment>>(null);
  // The page in front, read from every scroll event so a turn mid-swipe lands
  // on the page the reader is on. `at` is the width the list was last placed
  // for: an event measured at another width (the turn itself, iOS clamping
  // the offset to the new content) says nothing about the page.
  const page = useRef({ index, at: width });
  // The page a ‹ or › is scrolling to: the frames on the way say nothing about the page in front.
  const jumping = useRef<number | null>(null);
  const onScroll = (x: number, measured: number) => {
    if (Math.abs(measured - page.current.at) > 1) return;
    // Clamped: iOS bounces past either end.
    const i = Math.min(images.length - 1, Math.max(0, Math.round(x / measured)));
    if (jumping.current !== null) {
      if (Math.abs(x - jumping.current * measured) > 1) return;
      jumping.current = null;
    }
    page.current.index = i;
    if (i !== current) setCurrent(i);
  };
  // Turned, the pages change width but the list keeps its old offset: back to
  // the picture in front, at the new width.
  useEffect(() => {
    page.current.at = width;
    list.current?.scrollToOffset({ offset: page.current.index * width, animated: false });
  }, [width]);

  // Without the "3 / 7" a screen reader still hears where it is (OSO-1445), as the web's sr-only line.
  const total = images.length;
  useEffect(() => {
    if (visible && !counter && total > 1) AccessibilityInfo.announceForAccessibility(ti.position(current + 1, total));
  }, [visible, counter, total, current, ti]);

  const isVideo = images[current]?.kind === "video";
  // ‹ and › (OSO-1339, WCAG 2.5.1): one tap goes where a swipe goes, as the web's lightbox.
  const goTo = (i: number) => {
    if (i < 0 || i >= images.length) return;
    page.current.index = i;
    if (!reduceMotion) {
      jumping.current = i;
      // A scroll cut short (a turn of the phone, a re-render) never lands: let go after the animation's time.
      setTimeout(() => {
        if (jumping.current === i) jumping.current = null;
      }, 700);
    }
    setCurrent(i);
    list.current?.scrollToOffset({ offset: i * width, animated: !reduceMotion });
  };
  const share = async () => {
    const a = images[current];
    if (!a?.url) return;
    setSharing(true);
    await shareRemoteFile(mediaUrl(a.url)!, a.filename).catch(() => {});
    setSharing(false);
  };

  return (
    <AppModal visible={visible} transparent animationType="fade" onRequestClose={onClose} onDismiss={onDismiss} statusBarTranslucent>
      {/* Light on the black, and kept: hidden, the clock's strip left the
          app's insets too, and the page behind jumped up as this faded in. */}
      <StatusBar style="light" />
      <GestureHandlerRootView style={StyleSheet.absoluteFill}>
        {/* Kept as drawn under Smart Invert, as a photo viewer is: the black
            around the pictures, and the white bar, arrows and words on it,
            which inverted alone would turn black on the black, and the
            caller's footer bar, dark with white words. */}
        <KeepColours>
          <Animated.View style={[StyleSheet.absoluteFill, styles.black, backdropStyle]} />
          <FlatList
            ref={list}
            data={images}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed}
            initialScrollIndex={index}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            showsHorizontalScrollIndicator={false}
            keyExtractor={(a) => String(a.id)}
            extraData={current}
            scrollEventThrottle={16}
            onScroll={(e) => onScroll(e.nativeEvent.contentOffset.x, e.nativeEvent.layoutMeasurement.width)}
            // A finger takes over from a ‹ or ›: its scroll is the page again.
            onScrollBeginDrag={() => (jumping.current = null)}
            renderItem={({ item, index: i }) =>
              item.kind === "video" ? (
                <VideoPage a={item} width={width} height={height - footerH} top={insets.top + 60} front={i === current} opened={i === index} />
              ) : (
                <ZoomPage uri={mediaUrl(item.renditions?.display ?? item.url)!} alt={item.altText} gif={isGif(item)} buttonBottom={insets.bottom + footerH + 12} width={width} height={height} backdrop={backdrop} onZoom={setZoomed} onDismiss={onClose} />
              )
            }
          />
          <View style={[styles.top, { paddingTop: insets.top + 8, paddingLeft: insets.left + 12, paddingRight: insets.right + 12 }]} pointerEvents="box-none">
            <Pressable onPress={onClose} style={styles.button} accessibilityRole="button" accessibilityLabel={tc.close}>
              <Ionicons name="close" size={24} color="#fff" />
            </Pressable>
            {counter && images.length > 1 && (
              <LiveText changesOnly style={styles.counter}>
                {current + 1} / {images.length}
              </LiveText>
            )}
            {!counter && caption?.(current) && (
              <View style={styles.caption} accessible>
                <Text style={styles.captionName} numberOfLines={1}>
                  {caption(current)!.name}
                </Text>
                <Text style={styles.captionWhen} numberOfLines={1}>
                  {caption(current)!.when}
                </Text>
              </View>
            )}
            {isVideo ? (
              // A video's file is an HLS playlist, not something to hand the share sheet.
              <View style={styles.button} />
            ) : (
              <Pressable onPress={share} style={styles.button} accessibilityRole="button" accessibilityLabel={tm.shareImage}>
                {sharing ? <ActivityIndicator color="#fff" /> : <Ionicons name="share-outline" size={22} color="#fff" />}
              </Pressable>
            )}
          </View>
          {images.length > 1 && !zoomed && (
            <>
              {current > 0 && (
                <Pressable onPress={() => goTo(current - 1)} style={[styles.button, styles.side, { left: insets.left + 8, top: height / 2 - 22 }]} accessibilityRole="button" accessibilityLabel={ti.previous}>
                  <Ionicons name="chevron-back" size={24} color="#fff" />
                </Pressable>
              )}
              {current < images.length - 1 && (
                <Pressable onPress={() => goTo(current + 1)} style={[styles.button, styles.side, { right: insets.right + 8, top: height / 2 - 22 }]} accessibilityRole="button" accessibilityLabel={ti.next}>
                  <Ionicons name="chevron-forward" size={24} color="#fff" />
                </Pressable>
              )}
            </>
          )}
          {footer && (
            <View style={[styles.footer, { paddingBottom: insets.bottom + 12, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]} pointerEvents="box-none" onLayout={(e) => setFooterH(e.nativeEvent.layout.height)}>
              {footer(current)}
            </View>
          )}
        </KeepColours>
      </GestureHandlerRootView>
    </AppModal>
  );
}

/**
 * A video page. Only the page in front has a player (one decoder, and a
 * swipe away stops the sound); the others show the poster under a play button.
 * The video the lightbox was opened on plays at once (OSO-1445); one swiped
 * to waits for a tap on its play button, and so does that first one when the
 * reader swipes back to it.
 * No drag-to-close here: the system controls own the touches. The player starts
 * at `top`, below the X: over it, the X covered the controls' full-screen
 * button. Turned with the phone, the page is landscape too.
 *
 * The poster stays where it is, over the player, until the player has drawn
 * its first frame: the player's view is black until then, and swapping the
 * poster out for it flickered as a swipe landed on a video.
 */
function VideoPage({ a, width, height, top, front, opened }: { a: Attachment; width: number; height: number; top: number; front: boolean; opened: boolean }) {
  const tc = useT(common);
  const source = videoSource(a);
  const [started, setStarted] = useState(opened);
  const live = front && started && !!source;
  const [shown, setShown] = useState(false);
  // Swiped away, the player goes: the poster and its play button cover the page again for the next time.
  if (!front && started) setStarted(false);
  if (!live && shown) setShown(false);
  const poster = mediaUrl(a.posterUrl);
  return (
    <View style={{ width, height, paddingTop: top }}>
      <View style={{ flex: 1 }}>
        {live && <PlayingVideo source={source} onShown={setShown} />}
        {/* The same view before and after the player comes, so nothing remounts; only its opacity changes. */}
        <Pressable
          onPress={() => setStarted(true)}
          disabled={live || !source}
          style={[StyleSheet.absoluteFill, styles.center, live && shown && styles.gone]}
          pointerEvents={live ? "none" : "auto"}
          accessibilityRole="button"
          accessibilityLabel={tc.playVideo}
          accessibilityElementsHidden={live}
          importantForAccessibility={live ? "no-hide-descendants" : "auto"}
        >
          <KeepColours style={[StyleSheet.absoluteFill, styles.center]}>
            {poster && <Image source={{ uri: poster }} style={StyleSheet.absoluteFill} contentFit="contain" />}
            {live ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <View style={styles.play}>
                <Ionicons name="play" size={30} color="#fff" style={{ marginLeft: 3 }} />
              </View>
            )}
          </KeepColours>
        </Pressable>
      </View>
      {/* What the uploader wrote (OSO-1339), under the video: at most a third
          of the page, scrolling past that, so a long one cannot crush the video. */}
      {!!a.altText?.trim() && (
        <ScrollView style={{ maxHeight: height / 3, flexGrow: 0 }} keyboardShouldPersistTaps="handled">
          <DescriptionPanel words={a.altText} />
        </ScrollView>
      )}
    </View>
  );
}

/**
 * The poster goes at the player's first frame. A video that cannot play draws
 * none, nor does an audio-only clip or a stream that stalls: on an error at
 * once, a little after it is ready to play, and after 3 s in any case, so the
 * controls can say what is wrong or play the sound.
 */
function PlayingVideo({ source, onShown }: { source: VideoSource; onShown: (shown: true) => void }) {
  const player = useVideoPlayer(source, (p) => p.play());
  const [ready, setReady] = useState(false);
  useEventListener(player, "statusChange", ({ status }) => {
    if (status === "error") onShown(true);
    else if (status === "readyToPlay") setReady(true);
  });
  useEffect(() => {
    const id = setTimeout(() => onShown(true), ready ? 500 : 3000);
    return () => clearTimeout(id);
  }, [ready, onShown]);
  return <VideoView accessibilityIgnoresInvertColors player={player} style={StyleSheet.absoluteFill} nativeControls contentFit="contain" fullscreenOptions={{ enable: true }} onFirstFrameRender={() => onShown(true)} />;
}

/**
 * One picture. Not zoomed, a vertical drag is the close gesture and a
 * horizontal one is left to the list (the pan fails sideways); zoomed, the
 * pan moves the picture and the list stops paging until it is back at 1×.
 */
function ZoomPage({
  uri,
  alt,
  gif = false,
  buttonBottom = 0,
  width,
  height,
  backdrop,
  onZoom,
  onDismiss,
}: {
  uri: string;
  /** The uploader's description (OSO-1339): the picture's name for VoiceOver and TalkBack. */
  alt?: string | null;
  /** A GIF gets its own pause button (OSO-1339, WCAG 2.2.2), above the footer. */
  gif?: boolean;
  buttonBottom?: number;
  width: number;
  height: number;
  backdrop: SharedValue<number>;
  onZoom: (zoomed: boolean) => void;
  onDismiss: () => void;
}) {
  const reduced = useReducedMotion();
  const { paused, toggle } = useGifPause();
  const scale = useSharedValue(1);
  const saved = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const [zoomed, setZoomed] = useState(false);

  const settle = (z: boolean) => {
    setZoomed(z);
    onZoom(z);
  };
  const reset = () => {
    "worklet";
    const to = (v: number) => (reduced ? v : withSpring(v, { damping: 24, stiffness: 240 }));
    scale.value = to(1);
    x.value = to(0);
    y.value = to(0);
    saved.value = 1;
    savedX.value = 0;
    savedY.value = 0;
    runOnJS(settle)(false);
  };
  // Turned: the pan was kept within the old size, so the picture goes back
  // to 1× (no spring; the whole screen is moving anyway).
  useEffect(() => {
    if (saved.value === 1) return;
    scale.value = 1;
    x.value = 0;
    y.value = 0;
    saved.value = 1;
    savedX.value = 0;
    savedY.value = 0;
    settle(false);
    // Only a new size resets; the shared values and settle are the same box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height]);

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = Math.min(MAX_ZOOM, Math.max(0.8, saved.value * e.scale));
    })
    .onEnd(() => {
      if (scale.value <= 1.02) return reset();
      saved.value = scale.value;
      runOnJS(settle)(true);
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (saved.value > 1) return reset();
      scale.value = reduced ? 2.5 : withTiming(2.5, { duration: 200 });
      saved.value = 2.5;
      runOnJS(settle)(true);
    });

  const pan = zoomed
    ? Gesture.Pan()
        .averageTouches(true)
        .onUpdate((e) => {
          x.value = savedX.value + e.translationX;
          y.value = savedY.value + e.translationY;
        })
        .onEnd(() => {
          // Keep an edge of the picture on screen.
          const maxX = (width * (saved.value - 1)) / 2;
          const maxY = (height * (saved.value - 1)) / 2;
          x.value = Math.min(maxX, Math.max(-maxX, x.value));
          y.value = Math.min(maxY, Math.max(-maxY, y.value));
          savedX.value = x.value;
          savedY.value = y.value;
        })
    : Gesture.Pan()
        .activeOffsetY([-12, 12])
        .failOffsetX([-12, 12])
        .onUpdate((e) => {
          y.value = e.translationY;
          backdrop.value = 1 - Math.min(Math.abs(e.translationY) / 400, 0.7);
        })
        .onEnd((e) => {
          if (Math.abs(e.translationY) > 120 || Math.abs(e.velocityY) > 900) {
            runOnJS(onDismiss)();
            return;
          }
          y.value = reduced ? 0 : withSpring(0, { damping: 24, stiffness: 240 });
          backdrop.value = reduced ? 1 : withTiming(1, { duration: 150 });
        });

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));

  // Without a description the picture stays unnamed, as before.
  const named = alt ? { accessible: true, accessibilityRole: "image" as const, accessibilityLabel: alt } : {};
  const page = (
    <GestureDetector gesture={Gesture.Race(doubleTap, Gesture.Simultaneous(pinch, pan))}>
      <Animated.View style={[{ width, height }, style]}>
        {gif ? (
          <GifImage paused={paused} source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" {...named} />
        ) : (
          <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityIgnoresInvertColors {...named} />
        )}
      </Animated.View>
    </GestureDetector>
  );
  if (!gif) return page;
  return (
    <View style={{ width, height }}>
      {page}
      <GifPauseButton paused={paused} onToggle={toggle} style={{ left: 16, bottom: buttonBottom }} />
    </View>
  );
}

const styles = StyleSheet.create({
  black: { backgroundColor: "#000" },
  top: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  button: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" },
  side: { position: "absolute" },
  counter: { color: "#fff", fontSize: 15, fontWeight: "600" },
  // Between the two buttons, white on the picture's black (the buttons' own backdrop under it, for a light picture).
  caption: { flex: 1, minWidth: 0, alignItems: "center", marginHorizontal: 8, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: "rgba(0,0,0,0.45)" },
  captionName: { color: "#fff", fontSize: 15, fontWeight: "600" },
  captionWhen: { color: "rgba(255,255,255,0.85)", fontSize: 13 },
  footer: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 12, backgroundColor: "rgba(0,0,0,0.55)" },
  center: { alignItems: "center", justifyContent: "center" },
  gone: { opacity: 0 },
  play: { width: 64, height: 64, borderRadius: 32, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" },
});
