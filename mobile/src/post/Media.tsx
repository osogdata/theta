import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState, type Ref } from "react";
import { AccessibilityInfo, ActivityIndicator, Pressable, StyleSheet, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { WebView } from "react-native-webview";

import { formatFileSize } from "../../../next-app/lib/documents";
import { withAltText } from "../../../next-app/lib/altText";
import { Described } from "./VideoDescription";
import { youtubeRows } from "../../../next-app/lib/youtubeRows";
import { THETA_URL } from "../config";
import { mediaUrl } from "../ui/Avatar";
import { GifCell, isGif } from "../ui/Gif";
import { formatDuration } from "../dm/format";
import type { Theme } from "../ui/theme";
import { DurationBadge, InlineVideo, videoSource } from "../dm/VideoAttachment";
import { GUTTER } from "../ui/layout";
import { Text } from "../ui/Text";
import { useYouTubeVideo } from "./hooks";
import { Lightbox, shareRemoteFile } from "./Lightbox";
import type { Attachment } from "./types";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";

/**
 * Chrome text (chips, buttons, names, times) grows with the phone's text size
 * to twice its size, the most WCAG 1.4.4 asks for (OSO-1339); bodies are
 * uncapped. It was 1.4: a large text setting left buttons and labels small.
 */
export const CHROME_SCALE = 2;

/** A double-tap's `press` (ui/useDoubleTap): a picture's tap goes through it, so it can wait out the window. */
export type Tap = (single: () => void) => (e: GestureResponderEvent) => void;

/**
 * Which media go in the grid and which videos are drawn on their own — for
 * `Attachments` and a DM bubble (OSO-998) alike. Only ready media have bytes:
 * they share one grid in attachment order, except a lone video, which keeps
 * its inline player. Every video outside the grid is drawn in any state
 * (placeholder, failed).
 */
/** The pictures and videos there are bytes behind, in attachment order. */
export function readyMedia(attachments: Attachment[]) {
  return attachments.filter((a) => a.status === "ready" && (a.kind === "image" ? a.url : a.kind === "video" && (a.hlsUrl ?? a.url)));
}

export function splitMedia(attachments: Attachment[]) {
  const media = readyMedia(attachments);
  const grid = media.length === 1 && media[0].kind === "video" ? [] : media;
  const videos = attachments.filter((a) => a.kind === "video" && !grid.includes(a));
  // Audio and file chips, drawn below the media: only those ready to open.
  const files = attachments.filter((a) => (a.kind === "audio" || a.kind === "file") && a.status === "ready" && a.url);
  return { grid, videos, files };
}
export type MediaSplit = ReturnType<typeof splitMedia>;

/**
 * A post's or comment's attachments, in the web's order: the media grid (and
 * its lightbox), videos still processing or failed, then audio and files.
 * Ready pictures and videos share one grid in attachment order (OSO-920); a
 * lone video keeps its inline player. `active` is the list's "on screen":
 * media pause when it goes false. `edge` (a post card): pictures and video run
 * edge to edge and only the chips keep the card's gutter; otherwise (a
 * comment) media sit in a rounded frame. "Tilføj til dokumenter" is in the
 * post's or comment's "…" (OSO-1255), not on the chip.
 */
export function Attachments({ attachments, active, t, edge = false, tap }: { attachments: Attachment[]; active: boolean; t: Theme; edge?: boolean; tap?: Tap }) {
  // Frozen at the tap, as GalleryTab's: a poll that re-signs a URL or readies
  // a video must not restart the open video or move its index.
  const [box, setBox] = useState<{ items: Attachment[]; index: number } | null>(null);
  const { grid, videos, files } = splitMedia(attachments);
  if (!grid.length && !videos.length && !files.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {grid.length > 0 && (
        <View style={!edge && styles.frame}>
          <ImageGrid images={grid} t={t} onOpen={(index) => setBox({ items: grid, index })} whole={!edge} tap={tap} />
        </View>
      )}
      {videos.map((a) => (
        <View key={a.id} style={!edge && styles.frame}>
          <PostVideo a={a} active={active} tap={tap} />
        </View>
      ))}
      {files.map((a) => (
        <View key={a.id} style={edge && styles.gutter}>
          {a.kind === "audio" ? <AudioChip a={a} active={active} t={t} /> : <FileChip a={a} t={t} />}
        </View>
      ))}
      {box && <Lightbox images={box.items} index={box.index} onClose={() => setBox(null)} />}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Images — the grid

/**
 * 1 / 2 / 1+2 / 2×2 / "+N", from the web's gallery (RichContent). The cells of
 * a multi-picture layout use the `grid` rendition (512 px); a LONE picture is
 * drawn full width, where that is blurry on a retina screen, so it loads the
 * `display` rendition (2048 px, or the original), as the lightbox does. Multi-image
 * layouts have a FIXED height so a few portrait screenshots cannot make the
 * gallery taller than the post (OSO-324). `whole` (a comment): a lone picture
 * is shown uncropped at its own shape, letterboxed only past the height cap.
 * A video cell is its poster under the play badge (OSO-920). `bubble` (a DM,
 * OSO-998): a lone picture at its own shape, cropped past the height cap or 1.91:1;
 * several in square cells, their height taken from the grid's width.
 */
export function ImageGrid({ images, t, onOpen, whole = false, bubble = false, tap }: { images: Attachment[]; t: Theme; onOpen: (index: number) => void; whole?: boolean; bubble?: boolean; tap?: Tap }) {
  const tm = useT(m);
  const n = images.length;
  const cell = (i: number, style: object) => {
    const a = images[i];
    const more = n > 4 && i === 3 ? n - 4 : 0;
    const video = a.kind === "video";
    const uri = video ? a.posterUrl : n === 1 ? (a.renditions?.display ?? a.url) : (a.renditions?.grid ?? a.url);
    if (!video && uri && isGif(a))
      return (
        <GifCell
          key={a.id}
          uri={mediaUrl(uri)!}
          fit={whole && n === 1 ? "contain" : "cover"}
          style={[styles.cell, { backgroundColor: t.surface }, style]}
          onPress={tap ? tap(() => onOpen(i)) : () => onOpen(i)}
          label={withAltText(tm.showImage(i + 1, n), a.altText)}
        >
          {more > 0 && (
            <View style={styles.more}>
              <Text style={styles.moreText}>+{more}</Text>
            </View>
          )}
        </GifCell>
      );
    return (
      <Pressable
        key={a.id}
        onPress={tap ? tap(() => onOpen(i)) : () => onOpen(i)}
        style={[styles.cell, { backgroundColor: video ? "#1f2937" : t.surface }, style]}
        accessibilityRole={video ? "button" : "imagebutton"}
        accessibilityLabel={video ? withAltText(tm.playVideoN(i + 1, n), a.altText) : withAltText(tm.showImage(i + 1, n), a.altText)}
      >
        {uri && <Image source={{ uri: mediaUrl(uri)! }} style={StyleSheet.absoluteFill} contentFit={whole && n === 1 ? "contain" : "cover"} transition={120} />}
        {video && !more && <PlayBadge />}
        {video && !more && <DurationBadge seconds={a.durationSeconds} raised={bubble} />}
        {more > 0 && (
          <View style={styles.more}>
            <Text style={styles.moreText}>+{more}</Text>
          </View>
        )}
      </Pressable>
    );
  };
  if (n === 1) {
    const a = images[0];
    const ratio = a.width && a.height ? a.width / a.height : 4 / 3;
    // Bounds: no taller than 4:5, no flatter than 1.91:1.
    return cell(0, { width: "100%", aspectRatio: whole ? ratio : bubble ? Math.min(1.91, ratio) : Math.min(1.91, Math.max(0.8, ratio)), maxHeight: 520 });
  }
  if (n === 2) return <View style={[styles.row, bubble ? { aspectRatio: 2 } : { height: 240 }]}>{[cell(0, styles.flex), cell(1, styles.flex)]}</View>;
  if (n === 3) {
    return (
      <View style={[styles.row, bubble ? { aspectRatio: 1 } : { height: 280 }]}>
        {cell(0, styles.flex)}
        <View style={[styles.flex, styles.col]}>{[cell(1, styles.flex), cell(2, styles.flex)]}</View>
      </View>
    );
  }
  return (
    <View style={[styles.col, bubble ? { aspectRatio: 1 } : { height: 280 }]}>
      <View style={[styles.row, styles.flex]}>{[cell(0, styles.flex), cell(1, styles.flex)]}</View>
      <View style={[styles.row, styles.flex]}>{[cell(2, styles.flex), cell(3, styles.flex)]}</View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Video

/**
 * A video on a post or a comment (spec: nothing autoplays): the poster under
 * ▶, and a tap plays it inline with sound and the system's controls
 * (`InlineVideo`, OSO-1155). It pauses when `active` goes false (the list
 * scrolled it away). `tap`: the double-tap's `press`, as a picture's.
 */
export function PostVideo({ a, active, tap }: { a: Attachment; active: boolean; tap?: Tap }) {
  const tc = useT(common);
  const [started, setStarted] = useState(false);
  const source = videoSource(a);
  const ratio = a.width && a.height ? Math.min(1.91, Math.max(0.8, a.width / a.height)) : 16 / 9;

  if (a.status !== "ready" || !source) {
    const failed = a.status === "failed";
    return (
      <Described words={a.altText} always>
      <View style={[styles.video, styles.center, { aspectRatio: 16 / 9 }]} accessibilityLabel={failed ? tc.videoFailed : tc.processingVideo}>
        {failed ? <Ionicons name="alert-circle-outline" size={28} color="#fff" /> : <ActivityIndicator color="#fff" />}
        <Text style={styles.videoNote}>{failed ? tc.videoFailed : tc.processingVideoDots}</Text>
      </View>
      </Described>
    );
  }
  const box = [styles.video, { aspectRatio: ratio }];
  const player = started ? (
    <InlineVideo source={source} poster={a.posterUrl} style={box} active={active} />
  ) : (
    <Pressable onPress={tap ? tap(() => setStarted(true)) : () => setStarted(true)} style={box} accessibilityRole="button" accessibilityLabel={tc.playVideo}>
      {a.posterUrl && <Image source={{ uri: mediaUrl(a.posterUrl)! }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />}
      <PlayBadge />
      <DurationBadge seconds={a.durationSeconds} />
    </Pressable>
  );
  return (
    <Described words={a.altText} playing={started} tap={tap}>
      {player}
    </Described>
  );
}

export function PlayBadge({ style }: { style?: ViewStyle }) {
  return (
    <View style={[styles.play, style]} pointerEvents="none">
      <Ionicons name="play" size={26} color="#fff" style={{ marginLeft: 3 }} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// YouTube

/**
 * The web's facade (components/YouTubeEmbed.tsx, OSO-770): nothing of
 * Google's loads until the reader presses play — the poster comes from our
 * own proxy — and then the nocookie embed swaps in, inline. It is an HTML page
 * with our origin as its base so YouTube sees the same referrer the web's
 * iframe sends (an embed with none refuses to play). Scrolled away, it goes
 * back to the poster, which is how it stops.
 */
export function YouTube({ videoId, active, autoplay = false }: { videoId: string; active: boolean; autoplay?: boolean }) {
  const tm = useT(m);
  // `autoplay`: picked from `YouTubeList`'s rows, and that tap was the press (OSO-1520).
  const [playing, setPlaying] = useState(autoplay);
  const { data: video } = useYouTubeVideo(videoId);
  // Scrolled AWAY, not merely mounted off-threshold: a row tapped on a card
  // under the feed's visibility line still plays (OSO-1520).
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) setPlaying(false);
    wasActive.current = active;
  }, [active]);
  const id = encodeURIComponent(videoId);
  if (playing) {
    const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;background:#000}iframe{border:0;width:100%;height:100%}</style><iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
    return (
      <View style={[styles.video, { aspectRatio: 16 / 9 }]}>
        <WebView
          source={{ html, baseUrl: THETA_URL }}
          style={styles.webview}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          allowsFullscreenVideo
          scrollEnabled={false}
        />
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => setPlaying(true)}
      style={[styles.video, { aspectRatio: 16 / 9 }]}
      accessibilityRole="button"
      accessibilityLabel={video ? `${tm.playYouTube}: ${video.title}` : tm.playYouTube}
    >
      <Image source={{ uri: `${THETA_URL}/api/v1/link-previews/youtube-thumbnail/${id}` }} style={StyleSheet.absoluteFill} contentFit="cover" />
      {/* YouTube's mark, then title and channel, along the top as the web's
          (OSO-899) — white on its linear-gradient(#0008 calc(100% - 5rem),
          #0000) whatever the theme, since it sits on a picture. */}
      <View style={styles.ytTop} pointerEvents="none">
        <View style={styles.ytMeta}>
          {/* The web's mark, white triangle and all — Ionicons' logo-youtube cuts the triangle out. */}
          <Svg viewBox="0 0 28 20" width={28} height={20}>
            <Rect width={28} height={20} rx={5} fill="#f00" />
            <Path d="M11 5.5v9l8-4.5z" fill="#fff" />
          </Svg>
          <View style={styles.flex}>
            <Text style={styles.ytTitle} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
              {video ? video.title : tm.youTube}
            </Text>
            {!!video?.channel && (
              <Text style={styles.ytChannel} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
                {video.channel}
              </Text>
            )}
          </View>
        </View>
        <LinearGradient colors={["#0008", "#0000"]} style={styles.ytFade} />
      </View>
      {/* YouTube's own player button: a rounded rectangle, not our circle. */}
      <PlayBadge style={styles.ytPlay} />
    </Pressable>
  );
}

/**
 * A post's or a comment's YouTube links, as the web's `YouTubeList`
 * (OSO-1520): one link is one player; several are ONE player for the first and
 * a compact row for each of the others, and a tap on a row plays it in that
 * player. Which rows show, which is marked and what folds is the web's
 * `lib/youtubeRows.ts` (asserted by `scripts/check-youtube-rows.cjs`).
 * `frame` wraps the player; `rowsStyle` the rows and "Vis N mere".
 */
export function YouTubeList({ ids, active, t, frame, rowsStyle }: { ids: string[]; active: boolean; t: Theme; frame?: StyleProp<ViewStyle>; rowsStyle?: StyleProp<ViewStyle> }) {
  const tm = useT(m);
  // `n` counts the taps, so the marked row tapped again restarts a player that went back to its poster.
  const [pick, setPick] = useState<{ id: string; n: number } | null>(null);
  // Where "Vis N mere" was: the first row it revealed, which then gets the screen reader's focus.
  const [revealFrom, setRevealFrom] = useState<number | null>(null);
  const { player, chosen, rows, total, more } = youtubeRows(ids, pick?.id ?? null, revealFrom !== null);
  const revealed = useRef<View>(null);
  useEffect(() => {
    if (revealFrom === null) return;
    // A beat for the new rows to be laid out before VoiceOver/TalkBack can land on one.
    const timer = setTimeout(() => {
      if (revealed.current) AccessibilityInfo.sendAccessibilityEvent(revealed.current, "focus");
    }, 100);
    return () => clearTimeout(timer);
  }, [revealFrom]);
  return (
    <View style={styles.ytList}>
      <View style={frame}>
        {/* Keyed by the video: a pick starts a fresh player. */}
        <YouTube key={`${player}-${pick?.n ?? 0}`} videoId={player} active={active} autoplay={chosen} />
      </View>
      {rows.length > 0 && (
        <View style={[styles.ytRows, rowsStyle]}>
          {rows.map((r, i) => (
            <YouTubeRow
              key={r.id}
              videoId={r.id}
              playing={r.playing}
              position={r.position}
              total={total}
              onPress={() => setPick({ id: r.id, n: (pick?.n ?? 0) + 1 })}
              focusRef={i === revealFrom ? revealed : undefined}
              t={t}
            />
          ))}
          {more > 0 && (
            <Pressable onPress={() => setRevealFrom(rows.length)} hitSlop={10} style={styles.ytMore} accessibilityRole="button">
              <Text style={[styles.ytMoreText, { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
                {tm.moreVideos(more)}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

function YouTubeRow({ videoId, playing, position, total, onPress, focusRef, t }: { videoId: string; playing: boolean; position: number; total: number; onPress: () => void; focusRef?: Ref<View>; t: Theme }) {
  const tm = useT(m);
  const { data: video } = useYouTubeVideo(videoId);
  return (
    <Pressable
      ref={focusRef}
      onPress={onPress}
      style={({ pressed }) => [styles.ytRow, (playing || pressed) && { backgroundColor: t.fill }]}
      accessibilityRole="button"
      accessibilityState={{ selected: playing }}
      accessibilityLabel={tm.youTubeRow(video?.title ?? null, position, total)}
    >
      <View style={styles.ytThumb}>
        <Image source={{ uri: `${THETA_URL}/api/v1/link-previews/youtube-thumbnail/${encodeURIComponent(videoId)}` }} style={StyleSheet.absoluteFill} contentFit="cover" />
        {/* The one in the player: a play mark over its poster, not colour alone. */}
        {playing && (
          <View style={[StyleSheet.absoluteFill, styles.ytNow]}>
            <Ionicons name="play" size={18} color="#fff" />
          </View>
        )}
      </View>
      <View style={styles.flex}>
        <Text style={[styles.ytRowTitle, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
          {video ? video.title : tm.youTube}
        </Text>
        {!!video?.channel && (
          <Text style={[styles.ytRowChannel, { color: t.muted }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
            {video.channel}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Audio and files

/**
 * An audio attachment — or a local recording (Giv feedback's voice memo). The
 * player is made on the first press, not for every card that scrolls by.
 */
export function AudioChip({ a, active, t }: { a: Pick<Attachment, "url" | "filename">; active: boolean; t: Theme }) {
  const [started, setStarted] = useState(false);
  if (started && a.url) return <AudioPlaying url={mediaUrl(a.url)!} filename={a.filename} active={active} t={t} />;
  return (
    <View style={[styles.chip, { backgroundColor: t.surface, borderColor: t.border }]}>
      <PlayButton playing={false} t={t} onPress={() => setStarted(true)} />
      <Text style={[styles.chipName, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
        {a.filename}
      </Text>
    </View>
  );
}

let audioModeSet = false;

function AudioPlaying({ url, filename, active, t }: { url: string; filename: string; active: boolean; t: Theme }) {
  const player = useAudioPlayer(url);
  const status = useAudioPlayerStatus(player);
  useEffect(() => {
    // Heard with the ringer switch off, like a video — somebody pressed play.
    if (!audioModeSet) {
      audioModeSet = true;
      setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    }
    player.play();
  }, [player]);
  useEffect(() => {
    if (!active) player.pause();
  }, [active, player]);
  const progress = status.duration > 0 ? status.currentTime / status.duration : 0;
  const toggle = () => {
    if (status.playing) return player.pause();
    if (status.didJustFinish || progress >= 0.999) player.seekTo(0);
    player.play();
  };
  return (
    <View style={[styles.chip, { backgroundColor: t.surface, borderColor: t.border }]}>
      <PlayButton playing={status.playing} t={t} onPress={toggle} />
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={[styles.chipName, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
          {filename}
        </Text>
        <View style={[styles.track, { backgroundColor: t.surface2 }]}>
          <View style={[styles.fill, { backgroundColor: t.primary, width: `${progress * 100}%` }]} />
        </View>
      </View>
      <Text style={[styles.meta, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
        {formatDuration(status.playing || status.currentTime > 0 ? status.currentTime : status.duration)}
      </Text>
    </View>
  );
}

function PlayButton({ playing, t, onPress }: { playing: boolean; t: Theme; onPress: () => void }) {
  const tc = useT(common);
  return (
    <Pressable onPress={onPress} style={[styles.playSmall, { backgroundColor: t.primary }]} accessibilityRole="button" accessibilityLabel={playing ? tc.pause : tc.play} hitSlop={6}>
      <Ionicons name={playing ? "pause" : "play"} size={18} color={t.primaryText} style={playing ? undefined : { marginLeft: 2 }} />
    </Pressable>
  );
}

/**
 * A file: a tap opens it in the in-app browser (which previews PDFs, Office
 * files and images), the share button hands the file itself to the share sheet.
 * The two are side by side, not one inside the other: a button inside a button
 * is two nested <button>s on the web build (OSO-1206).
 */
export function FileChip({ a, t }: { a: Attachment; t: Theme }) {
  const tm = useT(m);
  const locale = useLocale();
  const [sharing, setSharing] = useState(false);
  const url = mediaUrl(a.url)!; // Attachments passes only files with a url
  const ext = a.filename.includes(".") ? a.filename.split(".").pop()!.toUpperCase() : "";
  const meta = [ext, formatFileSize(a.filesize, locale)].filter(Boolean).join(" · ");
  return (
    <View style={[styles.chip, styles.fileChip, { backgroundColor: t.surface, borderColor: t.border }]}>
      <Pressable
        onPress={() => WebBrowser.openBrowserAsync(url).catch(() => {})}
        style={styles.fileOpen}
        accessibilityRole="button"
        accessibilityLabel={tm.openFile(a.filename)}
      >
        <Ionicons name="document-outline" size={20} color={t.muted} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.chipName, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
            {a.filename}
          </Text>
          {!!meta && (
            <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
              {meta}
            </Text>
          )}
        </View>
      </Pressable>
      <Pressable
        onPress={async () => {
          setSharing(true);
          await shareRemoteFile(url, a.filename).catch(() => {});
          setSharing(false);
        }}
        style={styles.shareBtn}
        accessibilityRole="button"
        accessibilityLabel={tm.shareFile(a.filename)}
      >
        {sharing ? <ActivityIndicator color={t.muted} /> : <Ionicons name="share-outline" size={20} color={t.muted} />}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: 12, overflow: "hidden" },
  gutter: { paddingHorizontal: GUTTER },
  flex: { flex: 1 },
  row: { flexDirection: "row", gap: 2 },
  col: { flexDirection: "column", gap: 2 },
  cell: { overflow: "hidden" },
  more: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center" },
  moreText: { color: "#fff", fontSize: 26, fontWeight: "700" },
  video: { width: "100%", maxHeight: 520, backgroundColor: "#000", overflow: "hidden" },
  center: { alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "#1f2937" },
  videoNote: { color: "#fff", fontSize: 14, fontWeight: "500" },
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
  webview: { flex: 1, backgroundColor: "#000" },
  // Black 0.55 under white: 4.8:1 over a white poster (0.53 was 4.4:1).
  ytTop: { position: "absolute", top: 0, left: 0, right: 0 },
  ytMeta: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingTop: 8, backgroundColor: "rgba(0,0,0,0.55)" },
  ytFade: { height: 80 },
  ytPlay: { width: 68, height: 48, marginTop: -24, borderRadius: 14, backgroundColor: "rgba(0,0,0,0.55)" },
  ytTitle: { color: "#fff", fontSize: 15, fontWeight: "600" },
  ytChannel: { color: "#fff", fontSize: 13 },
  ytList: { gap: 6 },
  ytRows: { gap: 2 },
  ytRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 6, borderRadius: 8 },
  ytThumb: { width: 96, aspectRatio: 16 / 9, borderRadius: 6, overflow: "hidden", backgroundColor: "#000" },
  ytNow: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.55)" },
  ytRowTitle: { fontSize: 14, fontWeight: "600" },
  ytRowChannel: { fontSize: 12 },
  ytMore: { alignSelf: "flex-start", paddingHorizontal: 6, paddingVertical: 4 },
  ytMoreText: { fontSize: 14, fontWeight: "500" },
  chip: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingLeft: 10, paddingRight: 4, minHeight: 52 },
  chipName: { fontSize: 14, fontWeight: "500", flexShrink: 1 },
  meta: { fontSize: 12 },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: 4 },
  playSmall: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  // The open button reaches the chip's left edge and its height: all of the chip but the share button opens the file.
  fileChip: { paddingLeft: 0, gap: 0 },
  fileOpen: { flex: 1, alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 10, paddingRight: 6 },
  shareBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
