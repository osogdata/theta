import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef, useState } from "react";
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";

import { fitWave, waveBars } from "../../../next-app/lib/audioWave";
import { Pressable, StyleSheet, View, type AccessibilityActionEvent, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";

import { formatDuration } from "../dm/format";
import { useT } from "../i18n";
import m from "../i18n/messages/audio";
import { Ionicons } from "../ui/icons";
import { CHROME_SCALE } from "../ui/layout";
import { Text } from "../ui/Text";
import type { Theme } from "../ui/theme";
import { TextButton } from "../ui/TextButton";

/**
 * A SOUND CLIP, AS THE WEB DRAWS IT (`next-app/components/AudioPlayer.tsx`,
 * Thea 2026-11-30: "the cute soundwave look"): a box in the primary colour,
 * the file's name, a round play button, a row of bars that fill as it plays
 * (a tap or the screen reader's swipe moves along it), and the time, the speed
 * (1×, 1,5×, 2×, 0,5×) and the length under them. In a post, a comment and a
 * chat alike.
 *
 * The bars are the same made-up speech wave as the web's (`audioWave.ts`),
 * never the clip's own shape; while it plays the light part glides over them
 * on the UI thread, a bar at a time half lit, as Messenger's (Thea, 2026-11-30).
 *
 * The player is made on the first press, not for every card that scrolls by.
 */
const SPEEDS = [1, 1.5, 2, 0.5] as const;

/** The speed chip's field on the primary colour, when no bubble gives one. */
const ON_COLOUR_FIELD = "rgba(255,255,255,0.18)";

/**
 * A chip's field under words of colour `fg`, as the speed chip's: a light veil
 * under light words, a dark one under dark words, so it follows the theme and
 * the bubble (Thea, 2026-11-30).
 */
export function veilFor(fg: string): string {
  const hex = fg.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const light = (0.299 * r! + 0.587 * g! + 0.114 * b!) / 255 > 0.5;
  return light ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.07)";
}

/** A clip drawn on a chat bubble, without its own box (`bare`). */
/**
 * `accent`: the play button and the part heard, in the primary colour, on the
 * other side's bubble (B of "Indgående lydbeskeder", Thea 2026-12-01).
 */
export type Bare = { fg: string; bg: string; field: string; accent?: string };
/** Fewer, wider bars than the web's, for a phone's narrower box: the same wave (`audioWave.ts`). */
const BAR_COUNT = 32;
const BARS = waveBars(BAR_COUNT);

/** How far a screen reader's swipe up or down moves, as the web's arrow keys. */
const STEP_S = 5;

export function AudioClip({
  url,
  filename,
  durationSeconds,
  waveform,
  active,
  t,
  unplayable = false,
  bare,
}: {
  url: string;
  filename: string;
  durationSeconds?: number | null;
  /**
   * The clip's own wave, measured by the server (`uploads.waveform`): drawn
   * once it has started playing; before that the made-up one, and between the
   * press and the first sound a wave running through the bars (option A of
   * Thea's mockup "Lydbølge der indlæses", 2026-11-30).
   */
  waveform?: readonly number[] | null;
  /** The card is on screen: a clip scrolled away stops. */
  active: boolean;
  t: Theme;
  /** The server could not read it (`Attachment.unplayable`): drawn broken, nothing to play. */
  unplayable?: boolean;
  /**
   * Drawn straight onto a coloured ground, without its own box: the reader's
   * own chat bubble, where the web's box is the bubble's colour and so shows
   * only its white parts, and the other person's grey one in its dark text
   * colour (Thea, 2026-11-30): never a box in the bubble's box. `fg` draws,
   * `bg` is the ground, `field` is the speed chip's.
   */
  bare?: Bare;
}) {
  const [started, setStarted] = useState(false);
  const [speed, setSpeed] = useState(0);
  // The phone could not load it, though the server could read it (a format this phone cannot play).
  const [broken, setBroken] = useState(false);
  if (unplayable || broken) return <Broken filename={filename} t={t} bare={bare} />;
  return (
    <View style={styles.wrap}>
      {started ? (
        <Playing url={url} filename={filename} durationSeconds={durationSeconds} onBroken={() => setBroken(true)} waveform={waveform} active={active} t={t} speed={speed} setSpeed={setSpeed} bare={bare} />
      ) : (
        <Look t={t} bare={bare} heights={BARS} running={false} still filename={filename} playing={false} at={0} length={durationSeconds ?? 0} speed={speed} onSpeed={() => setSpeed((s) => (s + 1) % SPEEDS.length)} onPlay={() => setStarted(true)} />
      )}
    </View>
  );
}

let audioModeSet = false;

function Playing({ url, filename, durationSeconds, onBroken, waveform, active, t, speed, setSpeed, bare }: { url: string; filename: string; durationSeconds?: number | null; onBroken: () => void; waveform?: readonly number[] | null; active: boolean; t: Theme; speed: number; setSpeed: (s: number) => void; bare?: Bare }) {
  const player = useAudioPlayer(url);
  const status = useAudioPlayerStatus(player);
  // Has sounded: the clip's own wave from now on, and no more running wave.
  const [heard, setHeard] = useState(false);
  if (!heard && status.playing && status.currentTime > 0) setHeard(true);
  // Played to the end: the player's last report can stop a little short of
  // the length, which would leave the wave's last bars unlit.
  // Set when the player says so, not while it still says so: the flag stays up
  // a moment after play is pressed again.
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    if (status.didJustFinish) setEnded(true);
  }, [status.didJustFinish]);
  useEffect(() => {
    // Heard with the ringer switch off, like a video — somebody pressed play.
    if (!audioModeSet) {
      audioModeSet = true;
      setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    }
    player.play();
  }, [player]);
  // Failed before a sound: the clip is broken for this phone, not a pause.
  useEffect(() => {
    if (status.error && !heard) onBroken();
  }, [status.error, heard, onBroken]);
  useEffect(() => {
    if (!active) player.pause();
  }, [active, player]);
  useEffect(() => {
    player.setPlaybackRate(SPEEDS[speed]!);
  }, [player, speed]);

  // The server's length until the player knows it, so it does not drop to 0:00 while loading.
  const length = status.duration || durationSeconds || 0;
  const toggle = () => {
    if (status.playing) return player.pause();
    if (ended || (length > 0 && status.currentTime >= length - 0.05)) void player.seekTo(0);
    setEnded(false);
    player.play();
  };
  const seek = (to: number) => {
    if (length <= 0) return;
    setEnded(false);
    void player.seekTo(Math.max(0, Math.min(length, to)));
  };
  return (
    <Look
      t={t}
      bare={bare}
      heights={heard && waveform?.length ? fitWave(waveform, BAR_COUNT) : BARS}
      running={!heard}
      filename={filename}
      playing={status.playing}
      at={ended && !status.playing ? length : status.currentTime}
      length={length}
      speed={speed}
      onSpeed={() => setSpeed((speed + 1) % SPEEDS.length)}
      onPlay={toggle}
      onSeek={seek}
    />
  );
}

/** The box itself, idle or playing. */
function Look({
  t,
  bare,
  heights,
  running,
  still = false,
  filename,
  playing,
  at,
  length,
  speed,
  onSpeed,
  onPlay,
  onSeek,
}: {
  t: Theme;
  bare?: Bare;
  heights: readonly number[];
  running: boolean;
  /** Not played yet: the bars are drawn plain, with nothing to animate (see `BarRow`). */
  still?: boolean;
  filename: string;
  playing: boolean;
  at: number;
  length: number;
  speed: number;
  onSpeed: () => void;
  onPlay: () => void;
  onSeek?: (to: number) => void;
}) {
  const tm = useT(m);
  // While a finger is on the wave the fill is the finger's; once let go it
  // starts from there (`pinned`, seconds) until the player says it is there too.
  const [dragging, setDragging] = useState(false);
  const [pinned, setPinned] = useState<number | null>(null);
  useEffect(() => {
    if (pinned === null) return;
    if (Math.abs(at - pinned) < 0.75) return setPinned(null);
    const late = setTimeout(() => setPinned(null), 1500);
    return () => clearTimeout(late);
  }, [at, pinned]);
  const fill = useGlide(playing, pinned ?? at, length, SPEEDS[speed]!, dragging);
  const [width, setWidth] = useState(0);
  const litStyle = useAnimatedStyle(() => ({ width: fill.value * width }), [width]);
  const fg = bare?.fg ?? t.primaryText;
  const ground = bare?.bg ?? t.primary;
  const speedLabel = `${String(SPEEDS[speed]).replace(".", ",")}×`;

  /**
   * A FINGER ON THE WAVE MOVES THE SOUND (Thea, 2026-12-01: "spoler lyden"):
   * the fill follows the finger as it slides, and the sound goes to where it
   * is let go. Measured from where the finger first touched the wave (`pageX`
   * from there), not from the bar under it: a touch on a 3px bar used to be
   * read from that bar's own edge, so it landed near the clip's start. Before
   * the clip has started, a touch plays it.
   */
  const touch = useRef<{ startX: number; startAt: number } | null>(null);
  const fractionAt = (e: GestureResponderEvent) => {
    const t0 = touch.current!;
    return Math.max(0, Math.min(1, (t0.startAt + e.nativeEvent.pageX - t0.startX) / width));
  };
  const scrubbing = Boolean(onSeek) && width > 0 && length > 0;
  const onGrant = (e: GestureResponderEvent) => {
    touch.current = { startX: e.nativeEvent.pageX, startAt: e.nativeEvent.locationX };
    if (scrubbing) {
      setDragging(true);
      cancelAnimation(fill);
      fill.value = fractionAt(e);
    }
  };
  const onMove = (e: GestureResponderEvent) => {
    if (scrubbing && touch.current) fill.value = fractionAt(e);
  };
  const onRelease = (e: GestureResponderEvent) => {
    if (!touch.current) return;
    if (!scrubbing) onPlay();
    else {
      const to = fractionAt(e) * length;
      setPinned(to);
      setDragging(false);
      onSeek!(to);
    }
    touch.current = null;
  };
  const swipe = (e: AccessibilityActionEvent) => {
    if (!onSeek) return;
    if (e.nativeEvent.actionName === "increment") onSeek(at + STEP_S);
    if (e.nativeEvent.actionName === "decrement") onSeek(at - STEP_S);
  };

  return (
    <View style={bare ? styles.bare : [styles.box, { backgroundColor: ground }]}>
      <Text style={[styles.name, { color: fg }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
        {filename}
      </Text>
      <View style={styles.row}>
        <Pressable
          onPress={onPlay}
          accessibilityRole="button"
          accessibilityLabel={playing ? tm.pause : tm.play}
          hitSlop={6}
          style={[styles.play, { backgroundColor: bare?.accent ?? fg }]}
        >
          <Ionicons name={playing ? "pause" : "play"} size={16} color={ground} style={playing ? undefined : { marginLeft: 2 }} />
        </Pressable>
        <View
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          // A sideways slide stays the wave's; the chat scrolls when the finger starts elsewhere.
          onResponderTerminationRequest={() => false}
          onResponderGrant={onGrant}
          onResponderMove={onMove}
          onResponderRelease={onRelease}
          onResponderTerminate={() => {
            touch.current = null;
            setDragging(false);
          }}
          onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={tm.position}
          accessibilityValue={{ min: 0, max: Math.round(length), now: Math.round(at), text: tm.positionOf(formatDuration(at), formatDuration(length)) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={swipe}
          style={styles.bars}
        >
          {/* Dim underneath; bright over them, cut off where the sound has got to. */}
          <BarRow fg={fg} opacity={0.35} heights={heights} running={running} still={still} />
          {width > 0 && (
            <Animated.View pointerEvents="none" style={[styles.lit, litStyle]}>
              <View style={{ width, height: "100%" }}>
                <BarRow fg={bare?.accent ?? fg} opacity={0.95} heights={heights} running={running} still={still} />
              </View>
            </Animated.View>
          )}
        </View>
      </View>
      <View style={styles.foot}>
        <Text style={[styles.time, { color: fg }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {formatDuration(at)}
        </Text>
        <TextButton
          label={speedLabel}
          accessibilityLabel={tm.speed(speedLabel)}
          onPress={onSpeed}
          hitSlop={10}
          chip={{ bg: bare?.field ?? ON_COLOUR_FIELD, fg }}
          style={styles.speed}
          textStyle={styles.speedText}
          maxFontSizeMultiplier={CHROME_SCALE}
        />
        <Text style={[styles.time, { color: fg }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {formatDuration(length)}
        </Text>
      </View>
    </View>
  );
}

/**
 * A CLIP THAT CANNOT BE PLAYED (A of "Ødelagt lydklip", Thea 2026-12-01; the
 * web's `AudioPlayer` draws it the same): the player's layout, with the wave a
 * flat line saying so, the buttons off and its length 0:00.
 */
function Broken({ filename, t, bare }: { filename: string; t: Theme; bare?: Bare }) {
  const tm = useT(m);
  const fg = bare?.fg ?? t.primaryText;
  const ground = bare?.bg ?? t.primary;
  return (
    <View style={styles.wrap}>
      <View style={bare ? styles.bare : [styles.box, { backgroundColor: ground }]}>
        <Text style={[styles.name, { color: fg }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
          {filename}
        </Text>
        <View style={styles.row}>
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={tm.play}
            accessibilityState={{ disabled: true }}
            style={[styles.play, styles.off, { backgroundColor: bare?.accent ?? fg }]}
          >
            <Ionicons name="play" size={16} color={ground} style={{ marginLeft: 2 }} />
          </View>
          <View style={[styles.bars, styles.flatBox]}>
            <View style={[styles.flat, { backgroundColor: fg }]} />
            <Text style={[styles.flatText, { color: fg, backgroundColor: ground }]} maxFontSizeMultiplier={CHROME_SCALE}>
              {tm.unplayable}
            </Text>
          </View>
        </View>
        <View style={styles.foot}>
          <Text style={[styles.time, { color: fg }]} maxFontSizeMultiplier={CHROME_SCALE}>
            0:00
          </Text>
          <View style={[styles.speed, styles.off, { backgroundColor: bare?.field ?? ON_COLOUR_FIELD, borderRadius: 5 }]} accessibilityState={{ disabled: true }}>
            <Text style={[styles.speedText, { color: fg }]} maxFontSizeMultiplier={CHROME_SCALE}>
              1×
            </Text>
          </View>
          <Text style={[styles.time, { color: fg }]} maxFontSizeMultiplier={CHROME_SCALE}>
            0:00
          </Text>
        </View>
      </View>
    </View>
  );
}

/** One row of the wave's bars, filling its box: the same number for every clip, so a long one has more seconds to a bar. */
function BarRow({ fg, opacity, heights, running, still }: { fg: string; opacity: number; heights: readonly number[]; running: boolean; still: boolean }) {
  return (
    // `none`: a touch belongs to the wave, measured from its start, never to one bar.
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.barRow, { opacity }]}>
      {heights.map((h, i) =>
        // A clip not played yet has nothing to animate: plain bars. A chat
        // full of clips had 64 animated bars each, and leaving it froze the
        // phone for seconds while Reanimated wrote to every one of them after
        // they were gone (Thea, 2026-12-03).
        still ? (
          <View key={i} style={[styles.bar, { backgroundColor: fg, height: `${h}%` }]} />
        ) : (
          <Bar key={i} index={i} height={h} running={running} fg={fg} />
        ),
      )}
    </View>
  );
}

/**
 * One bar: its height glides to a new one (the clip's own wave arriving), and
 * while the clip loads it rises and falls, each a little after the one before,
 * so a wave runs through the row (the web's `audioRun`). Still with "reduce
 * motion" on.
 */
function Bar({ index, height, running, fg }: { index: number; height: number; running: boolean; fg: string }) {
  const reduced = useReducedMotion();
  const h = useSharedValue(height);
  const scale = useSharedValue(1);
  useEffect(() => {
    h.value = reduced ? height : withTiming(height, { duration: 500, easing: Easing.out(Easing.cubic) });
  }, [h, height, reduced]);
  useEffect(() => {
    cancelAnimation(scale);
    if (running && !reduced) {
      scale.value = 0.25;
      scale.value = withDelay(index * 35, withRepeat(withTiming(1, { duration: 700, easing: Easing.inOut(Easing.ease) }), -1, true));
    } else scale.value = withTiming(1, { duration: reduced ? 0 : 200 });
  }, [scale, running, reduced, index]);
  const style = useAnimatedStyle(() => ({ height: `${h.value}%`, transform: [{ scaleY: scale.value }] }));
  return <Animated.View style={[styles.bar, { backgroundColor: fg, opacity: running && reduced ? 0.6 : 1 }, style]} />;
}

/**
 * How far the sound has got, 0–1, gliding: set to where the player says it is,
 * then, while it plays, run on to the end over the time left at its speed.
 * Each report from the player sets it again, so it cannot drift.
 */
function useGlide(playing: boolean, at: number, length: number, rate: number, held = false) {
  const p = useSharedValue(length > 0 ? at / length : 0);
  useEffect(() => {
    if (held) return;
    cancelAnimation(p);
    if (length <= 0) return;
    p.value = Math.min(1, at / length);
    if (playing) p.value = withTiming(1, { duration: Math.max(0, ((length - at) / rate) * 1000), easing: Easing.linear });
  }, [p, playing, at, length, rate, held]);
  return p;
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "stretch" },
  box: { borderRadius: 12, padding: 12 },
  bare: { paddingVertical: 2 },
  name: { fontSize: 12, fontWeight: "500", marginBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  play: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  bars: { flex: 1, height: 32 },
  // Always a gap between the bars (Thea, 2026-12-01): in a narrow box they grow thinner, the gap stays (the web's `Bars`).
  barRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 2 },
  bar: { flexBasis: 3, flexShrink: 1, minWidth: 1, borderRadius: 1.5 },
  lit: { position: "absolute", left: 0, top: 0, bottom: 0, overflow: "hidden" },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 },
  time: { fontSize: 12, fontVariant: ["tabular-nums"] },
  speed: { paddingHorizontal: 6, paddingVertical: 2, alignSelf: "center" },
  speedText: { fontSize: 12, fontWeight: "500" },
  off: { opacity: 0.4 },
  flatBox: { alignItems: "center", justifyContent: "center" },
  flat: { position: "absolute", left: 0, right: 0, top: 15, height: 2, borderRadius: 1, opacity: 0.55 },
  flatText: { fontSize: 12, fontWeight: "500", paddingHorizontal: 8 },
});
