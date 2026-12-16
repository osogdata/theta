import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import type React from "react";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, PixelRatio, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type Text as RNText } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import Svg, { Image as SvgImage, Rect } from "react-native-svg";

import { COVER_FILLS } from "../../../next-app/lib/coverFill";
import webMessages from "../../../next-app/lib/i18n/messages/cImage";
import type { LocalFile } from "../dm/transport";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/ui";
import { bandLayout, clampOffset, coverScale, cropRect, MAX_ZOOM, minZoom } from "./CropMath";
import { Text } from "./Text";
import { AppModal } from "./AppModal";
import { useScreenInsets } from "../shell/sides";
import { ROW_TILE_SIZE, tileRadius } from "../groups/GroupTile";
import { groupRowHeight, NAME_LINE_HEIGHT, NAME_LINES } from "../groups/groupTree";
import { GUTTER } from "./layout";
import { Button } from "./Button";
import { useTheme } from "./theme";
import { Ionicons } from "./icons";

/** The preview row's square, in points: Mine grupper's tile. */
const PREVIEW_SIDE = ROW_TILE_SIZE;

/**
 * THE CROP SCREEN (spec 2026-09-25 §4.2) — the web's ImageCropper
 * (next-app/components/ImageCropper.tsx) for a phone: the picture under a
 * fixed-ratio frame, dragged with one finger and pinched to zoom, never
 * leaving a gap unless zoomed out (below); "Gem" cuts what the frame shows out of the picture's own
 * pixels and hands back a JPEG at most 2048 wide (the web's, for a cover — the
 * width the server serves covers at).
 *
 * ZOOMED OUT PAST THE PICTURE'S EDGE (OSO-1589, as the web): down to the whole
 * picture inside the frame, the bands in a colour picked under the controls.
 * `expo-image-manipulator` cannot pad a picture on a phone (its `extent` is
 * web only), so that save crops the piece the frame shows and lays it on the
 * colour in an Svg read back with `toDataURL`, as the perleplade and the QR
 * code export: JS only, so it ships as an EAS Update.
 *
 * For any ratio the picker's own editor cannot do (it is square on iOS): the
 * profile cover at 16:5, a group cover at 3:1 (next-app/lib/coverAspect.ts).
 *
 *   const [source, setSource] = useState<CropSource | null>(null);
 *   <Button onPress={async () => setSource(await pickForCrop())} />
 *   <CropModal source={source} aspect={COVER_ASPECT}
 *     onCancel={() => setSource(null)}
 *     onCrop={(file) => { setSource(null); upload(file); }} />
 *
 * The modal shows while `source` is set; the caller clears it in both callbacks.
 */

/** A picture ready to crop: a local file whose pixel size is known to be right. */
export type CropSource = { uri: string; width: number; height: number };

/**
 * One photo from the library, re-encoded once so its pixels are upright and
 * its size is what the crop rectangle will be measured in (a picker's reported
 * size and an EXIF rotation can disagree) — and no larger than a crop can use.
 * Null when the reader cancels; throws when the photo cannot be read (the
 * caller says so).
 */
export async function pickForCrop(): Promise<CropSource | null> {
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
  if (res.canceled || !res.assets[0]) return null;
  const a = res.assets[0];
  const ctx = ImageManipulator.manipulate(a.uri);
  if (Math.max(a.width, a.height) > MAX_SOURCE_EDGE) {
    ctx.resize(a.width >= a.height ? { width: MAX_SOURCE_EDGE, height: null } : { width: null, height: MAX_SOURCE_EDGE });
  }
  const saved = await (await ctx.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.92 });
  return { uri: saved.uri, width: saved.width, height: saved.height };
}
const MAX_SOURCE_EDGE = 4096;

export function CropModal({ source, aspect, onCancel, onCrop, square }: {
  source: CropSource | null;
  /** Width over height: 16 / 5, 3. */
  aspect: number;
  onCancel: () => void;
  /** `squareAt` only when `square` is set: where the square sits, 0-100. */
  onCrop: (file: LocalFile, squareAt?: number) => void;
  /**
   * A GROUP'S OR AN EVENT'S COVER (OSO-1429, the web's ImageCropper): a square
   * to drag across the picture, the slice its small picture is cut from, and a
   * list row showing it beside `name`. Not for a profile cover. A second step
   * (OSO-1571, as the web): the cover is framed first, then the square slides
   * along it, the picture held still.
   */
  square?: { name: string };
}) {
  const tm = useT(m);
  const tc = useT(common);
  const tw = useT(webMessages);
  const theme = useTheme();
  // The whole screen's edges: this draws in the Modal, past the page's padding (`ui/AppModal`).
  const insets = useScreenInsets();
  const { width: screenW, height: screenH } = useWindowDimensions();
  // Sideways the picture has the room left of the controls' column, and its
  // band (the frame and 40% above and below) the height under the bar.
  const sideways = screenW > screenH;
  const leftW = sideways ? screenW - insets.left - insets.right - PANEL : screenW;
  const roomH = screenH - insets.top - insets.bottom - BAR_HEIGHT - 16;
  const frameW = sideways ? Math.max(120, Math.min(leftW - 32, (roomH / 1.8) * aspect)) : screenW - 32;
  const frame = { width: frameW, height: frameW / aspect };
  const frameLeft = (leftW - frame.width) / 2;
  // Step 1 shows what the frame cuts away, dimmed, in a band around it: to
  // the screen's edges sideways, and this much above and below.
  const reveal = Math.round(frame.height * 0.4);
  const img = source ?? { uri: "", width: 1, height: 1 };
  const base = coverScale(img, frame);
  const zoom = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const [saving, setSaving] = useState(false);
  // The square (OSO-1429): 0-100 of the room the frame leaves it, on the UI
  // thread for the drag and mirrored here for VoiceOver and "Gem".
  const sq = useSharedValue(50);
  const [squareAt, setSquareAt] = useState(50);
  const [step, setStep] = useState<1 | 2>(1);
  // Upright, the taller step's height under the picture (`below`). Only
  // measured upright, so a turn and back keeps both steps' heights.
  const [belowH, setBelowH] = useState(0);
  const room = Math.max(0, frame.width - frame.height);
  // Zoomed out past the edge (OSO-1589): the frame shows bands, in `fill`.
  // On the UI thread for the gestures, mirrored here for the colour row.
  const lowest = minZoom(img, frame);
  const [fill, setFill] = useState(COVER_FILLS[0].hex);
  const [bare, setBare] = useState(false);
  const bareNow = useSharedValue(false);
  // A zoomed-out save in progress: the piece on the colour, in the Svg below.
  const [composing, setComposing] = useState<Composing | null>(null);
  const job = useRef<Composing | null>(null);
  const composeSvg = useRef<Svg>(null);

  // Each new picture starts centred, unzoomed, its square in the middle, on white.
  useEffect(() => {
    zoom.value = 1;
    x.value = 0;
    y.value = 0;
    sq.value = 50;
    bareNow.value = false;
    setSquareAt(50);
    setStep(1);
    setSaving(false);
    setBare(false);
    setFill(COVER_FILLS[0].hex);
    job.current = null;
    setComposing(null);
  }, [source, zoom, x, y, sq, bareNow]);

  const size = { width: img.width, height: img.height };
  // Both gestures apply their CHANGE since the last event, not a total since
  // they began: they run together, and a second finger landing mid-drag
  // must not snap the picture back to where either started.
  // `snap` (a pinch let go, a tap) lands within 3% of the cover zoom on it, so
  // zooming back in does not stop a hair short and leave a one-point band.
  const moveBy = (dx: number, dy: number, factor: number, snap = false) => {
    "worklet";
    // Worked out in a local, never read back: from the JS thread (a tap on
    // + or -) a shared value read straight after a write still gives the old
    // one, so the snap undid every step from the cover zoom.
    let z = Math.min(MAX_ZOOM, Math.max(lowest, zoom.value * factor));
    if (snap && Math.abs(z - 1) < 0.03) z = 1;
    zoom.value = z;
    const c = clampOffset(size, frame, z, x.value + dx, y.value + dy);
    x.value = c.x;
    y.value = c.y;
    const b = z < 0.999;
    if (b !== bareNow.value) {
      bareNow.value = b;
      runOnJS(setBare)(b);
    }
  };
  // Two steps when there is a square (OSO-1571, as the web): the cover, then
  // the square over it, one job on screen at a time. Step 2 shows the step-1
  // crop as it will be saved; "Tilbage" keeps both the crop and the square.
  const showSquare = !!square && room > 0;
  const squareStep = showSquare && step === 2;
  const stepLine = useRef<RNText>(null);
  const goToStep = (next: 1 | 2) => {
    setStep(next);
    // VoiceOver and TalkBack follow the step to its line, once it has its new words.
    setTimeout(() => stepLine.current && AccessibilityInfo.sendAccessibilityEvent(stepLine.current, "focus"), 100);
  };
  // In step 1 a drag moves the picture; in step 2, anywhere on the frame, the square.
  const pan = Gesture.Pan()
    .onChange((e) => {
      if (!squareStep) return moveBy(e.changeX, e.changeY, 1);
      sq.value = Math.min(100, Math.max(0, sq.value + (e.changeX / room) * 100));
    })
    .onFinalize(() => {
      if (squareStep) runOnJS(setSquareAt)(Math.round(sq.value));
    });
  const nudgeSquare = (by: number) => {
    const next = Math.min(100, Math.max(0, Math.round(sq.value) + by));
    sq.value = next;
    setSquareAt(next);
  };
  const pinch = Gesture.Pinch()
    .enabled(!squareStep)
    .onChange((e) => moveBy(0, 0, e.scaleChange))
    .onEnd(() => moveBy(0, 0, 1, true));

  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: zoom.value }] }));
  const movedGhost = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: zoom.value }] }));
  // The same, for the preview's copy of the picture: one animated style per view.
  const movedCopy = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: zoom.value }] }));
  const squareBox = useAnimatedStyle(() => ({ left: (room * sq.value) / 100 }));
  const dimLeft = useAnimatedStyle(() => ({ width: (room * sq.value) / 100 }));
  const dimRight = useAnimatedStyle(() => ({ width: room - (room * sq.value) / 100 }));
  // The row's tile: the frame, scaled down and slid so the square's slice fills it.
  const k = PREVIEW_SIDE / frame.height;
  const previewSlide = useAnimatedStyle(() => ({ transform: [{ translateX: (-room * sq.value * k) / 100 }, { scale: k }] }));

  const failed = (why?: unknown) => {
    // In a dev build, Metro's log says which step gave up.
    if (__DEV__) console.warn("[crop] failed", why);
    job.current = null;
    setComposing(null);
    setSaving(false);
    Alert.alert(tm.cropFailed, tm.cropFailedBody);
  };
  const save = async () => {
    if (!source) return;
    setSaving(true);
    try {
      const state = { zoom: zoom.value, x: x.value, y: y.value };
      const rect = cropRect(size, frame, state);
      if (state.zoom < 0.999) {
        // Zoomed out: the piece the frame shows, at the size it takes in the
        // saved picture; the Svg below lays it on the colour.
        const layout = bandLayout(size, frame, state);
        const piece = await (await ImageManipulator.manipulate(source.uri).crop(rect).resize({ width: layout.piece.width, height: layout.piece.height }).renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.92 });
        const next = { ...layout, uri: piece.uri };
        job.current = next;
        setComposing(next);
        // An Svg picture that never loads must not leave "Gem" spinning.
        setTimeout(() => {
          if (job.current === next) failed("compose timed out");
        }, 15000);
        return;
      }
      const image = await ImageManipulator.manipulate(source.uri).crop(rect).resize({ width: Math.min(2048, rect.width), height: null }).renderAsync();
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
      onCrop({ uri: saved.uri, name: `cover-${Date.now()}.jpg`, type: "image/jpeg" }, showSquare ? squareAt : undefined);
    } catch (e) {
      failed(e);
    }
  };
  // Android loads an Svg picture when the Svg is first drawn; reading it once
  // draws it even where the screen would not (the result is thrown away).
  const composeLaidOut = () => {
    if (Platform.OS === "android") requestAnimationFrame(() => composeSvg.current?.toDataURL(() => {}));
  };
  // The piece has loaded: a frame later it is drawn, and the Svg is read back.
  const composeLoaded = (e: { nativeEvent?: { source?: { width?: number } } }) => {
    const mine = job.current;
    // iOS calls onLoad on a failed load too: a picture of only the colour must not be saved.
    if (!(Number(e.nativeEvent?.source?.width) > 0)) {
      if (mine && job.current === mine) failed(["compose load", e.nativeEvent]);
      return;
    }
    requestAnimationFrame(() => {
      if (!mine || job.current !== mine || !composeSvg.current) return;
      // iOS sizes a plain read-back by the Svg's last on-screen draw, and an
      // Svg off screen is never drawn: no size, no picture. Its size given,
      // it draws for the read-back itself. (Android reads its laid-out size.)
      const size = Platform.OS === "ios" ? { width: mine.width / PixelRatio.get(), height: mine.height / PixelRatio.get() } : undefined;
      composeSvg.current.toDataURL((base64?: string) => {
        if (typeof base64 === "string" && base64.length > 0) void composed(mine, base64);
        else if (job.current === mine) failed("no picture from the Svg");
      }, size);
    });
  };
  const composed = async (mine: Composing, base64: string) => {
    let raw: File | null = null;
    try {
      raw = new File(Paths.cache, `cover-${Date.now()}.png`);
      raw.create();
      raw.write(base64, { encoding: "base64" });
      // The Svg is in points, so its pixels are the screen's: back to the exact size.
      const image = await ImageManipulator.manipulate(raw.uri).resize({ width: mine.width, height: mine.height }).renderAsync();
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
      if (job.current !== mine) return;
      job.current = null;
      setComposing(null);
      onCrop({ uri: saved.uri, name: `cover-${Date.now()}.jpg`, type: "image/jpeg" }, showSquare ? squareAt : undefined);
    } catch (e) {
      if (job.current === mine) failed(e);
    } finally {
      try {
        raw?.delete();
        new File(mine.uri).delete();
      } catch {
        // the cache is the OS's to clear anyway
      }
    }
  };

  const w = img.width * base;
  const h = img.height * base;
  const picture = (style: typeof moved) =>
    source && (
      <Animated.View style={[{ position: "absolute", width: w, height: h, left: (frame.width - w) / 2, top: (frame.height - h) / 2 }, style]}>
        <Image source={{ uri: source.uri }} style={StyleSheet.absoluteFill} contentFit="fill" accessibilityIgnoresInvertColors />
      </Animated.View>
    );
  const bar = (
    <View style={styles.bar}>
      <Pressable onPress={onCancel} hitSlop={12} accessibilityRole="button" style={styles.barButton}>
        <Text style={styles.barText}>{tc.cancel}</Text>
      </Pressable>
      <Text accessibilityRole="header" style={[styles.barText, styles.barTitle]}>
        {tm.cropTitle}
      </Text>
      {/* Keeps the title in the middle: the bar's actions are at the foot. */}
      <View style={styles.barButton} />
    </View>
  );
  const stepText = showSquare && (
    <Text ref={stepLine} accessibilityRole="header" style={styles.step}>
      {squareStep ? tw.stepSquare : tw.stepCover}
    </Text>
  );
  // In step 2 the frame is only the picture: the row below is the square's control.
  const band = (
    <GestureDetector gesture={Gesture.Simultaneous(pan, pinch)}>
      {/* The band keeps its height in step 2 too, so nothing jumps between the steps. */}
      <View style={{ width: leftW, height: frame.height + 2 * reveal, overflow: "hidden" }}>
        {!squareStep && (
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ position: "absolute", left: frameLeft, top: reveal, width: frame.width, height: frame.height, opacity: 0.35 }}
          >
            {picture(movedGhost)}
          </View>
        )}
        <View
          style={[styles.frame, frame, { position: "absolute", left: frameLeft, top: reveal, backgroundColor: fill }]}
          accessible={!squareStep}
          accessibilityRole="adjustable"
          accessibilityLabel={tm.cropLabel}
          accessibilityHint={tm.cropA11yHint}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          // VoiceOver cannot pinch: the frame is adjustable, a swipe up or down zooms.
          onAccessibilityAction={(e) => !squareStep && moveBy(0, 0, e.nativeEvent.actionName === "increment" ? 1.25 : 0.8, true)}
        >
          {picture(moved)}
          {squareStep && (
            <>
              <Animated.View pointerEvents="none" style={[styles.dim, { left: 0 }, dimLeft]} />
              <Animated.View pointerEvents="none" style={[styles.dim, { right: 0 }, dimRight]} />
              <Animated.View pointerEvents="none" style={[styles.square, { width: frame.height, height: frame.height }, squareBox]} />
            </>
          )}
        </View>
      </View>
    </GestureDetector>
  );
  const coverControls = (
    <>
      <Text style={styles.hint}>{tm.cropHint}</Text>
      {/* THE SAME BY TAPS (OSO-1339, WCAG 2.5.1): zoom where a pinch zooms,
          move where a drag moves — one tap each, for a hand that cannot
          pinch or drag. The frame keeps its VoiceOver actions too. Zoom and
          move are a row each: side by side upright, one above the other in
          the column beside a turned picture, never broken mid-row. */}
      <View style={[styles.controls, sideways && styles.controlsStacked]}>
        <View style={styles.controlRow}>
          <CropButton icon="remove" label={tm.zoomOut} onPress={() => moveBy(0, 0, 0.8, true)} />
          <CropButton icon="add" label={tm.zoomIn} onPress={() => moveBy(0, 0, 1.25, true)} />
        </View>
        <View style={styles.controlRow}>
          <CropButton icon="chevron-back" label={tm.moveLeft} onPress={() => moveBy(-STEP, 0, 1)} />
          <CropButton icon="chevron-up" label={tm.moveUp} onPress={() => moveBy(0, -STEP, 1)} />
          <CropButton icon="chevron-down" label={tm.moveDown} onPress={() => moveBy(0, STEP, 1)} />
          <CropButton icon="chevron-forward" label={tm.moveRight} onPress={() => moveBy(STEP, 0, 1)} />
        </View>
      </View>
      {/* OSO-1589: the colour of the bands, only while there are any. Its
          room is kept, so the frame does not jump mid-pinch when it shows. */}
      <View
        style={[styles.fills, !bare && { opacity: 0 }]}
        pointerEvents={bare ? "auto" : "none"}
        accessibilityElementsHidden={!bare}
        importantForAccessibility={bare ? "auto" : "no-hide-descendants"}
      >
        <Text style={styles.fillLabel}>{tw.fill}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={tw.fill} style={styles.swatches}>
          {COVER_FILLS.map((f) => {
            const chosen = f.hex === fill;
            return (
              <Pressable
                key={f.key}
                onPress={() => setFill(f.hex)}
                accessibilityRole="radio"
                accessibilityLabel={tw.fillName(f.key)}
                accessibilityState={{ selected: chosen, checked: chosen }}
                hitSlop={4}
                style={[styles.swatch, { backgroundColor: f.hex }, chosen && styles.swatchChosen]}
              >
                {chosen && <Ionicons name="checkmark" size={20} color={f.key === "black" || f.key === "indigo" ? "#fff" : "#000"} />}
              </Pressable>
            );
          })}
        </View>
      </View>
    </>
  );
  const squareControls = (
    <>
      <Text style={styles.hint}>{tm.squareHint}</Text>
      {/* The row is also the square's control for VoiceOver, which cannot
          reach inside the frame. Mine grupper's row as it is drawn there:
          its card, height, padding, picture and name. */}
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={`${tm.squareLabel}, ${tm.squarePreview}`}
        accessibilityHint={tm.squareA11yHint}
        accessibilityValue={{ min: 0, max: 100, now: squareAt }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => nudgeSquare(e.nativeEvent.actionName === "increment" ? 5 : -5)}
        style={[styles.previewLine, { width: sideways ? PANEL - 16 : frame.width }]}
      >
        {/* The square's own ‹ › sit by its preview: no row of their own on a small phone. */}
        <CropButton icon="chevron-back" label={tm.squareLeft} onPress={() => nudgeSquare(-5)} />
        <View style={[styles.previewRow, { backgroundColor: theme.card, borderColor: theme.cardBorder }]}>
          <View style={[styles.previewTile, { backgroundColor: fill }]}>
            <Animated.View style={[{ width: frame.width, height: frame.height, transformOrigin: "0 0" }, previewSlide]}>{picture(movedCopy)}</Animated.View>
          </View>
          <Text numberOfLines={NAME_LINES} style={[styles.previewName, { color: theme.text }]}>
            {square?.name.trim() || tm.untitled}
          </Text>
        </View>
        <CropButton icon="chevron-forward" label={tm.squareRight} onPress={() => nudgeSquare(5)} />
      </View>
    </>
  );
  // Upright, what is under the picture keeps the taller step's height, so the
  // step line, the picture and the square stay put from step 1 to step 2.
  const below = (
    <View
      onLayout={(e) => {
        if (sideways) return;
        const h = Math.ceil(e.nativeEvent.layout.height);
        setBelowH((was) => (h > was ? h : was));
      }}
      style={[styles.below, sideways ? styles.belowTight : { minHeight: belowH }]}
    >
      {squareStep ? squareControls : coverControls}
    </View>
  );
  const back = (
    <Pressable onPress={() => goToStep(1)} disabled={saving} hitSlop={8} accessibilityRole="button" style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}>
      <Ionicons name="chevron-back" size={16} color="#fff" />
      <Text style={styles.barText}>{tc.back}</Text>
    </Pressable>
  );
  // Tilbage and Næste (or Gem) at the foot, in thumb's reach, as in the
  // create-group wizard; Annuller stays in the bar. Sideways Tilbage is the
  // picture's, at its bottom left, as Annuller is at its top left.
  const foot = (
    <View style={[styles.foot, sideways && styles.footEnd]}>
      {sideways ? null : squareStep ? back : <View />}
      <Button
        label={showSquare && !squareStep ? tw.nextStep : tc.save}
        onPress={showSquare && !squareStep ? () => goToStep(2) : save}
        disabled={saving}
        busy={saving}
        iconEnd={showSquare && !squareStep ? <Ionicons name="chevron-forward" size={16} color={theme.onPrimarySolid} /> : undefined}
      />
    </View>
  );
  return (
    <AppModal visible={!!source} animationType="slide" presentationStyle="fullScreen" onRequestClose={squareStep ? () => goToStep(1) : onCancel} statusBarTranslucent>
      <GestureHandlerRootView style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        {sideways ? (
          // SIDEWAYS (WCAG 1.3.4): the picture on the left, under the bar
          // (Annuller at its top left) and over Tilbage (at its bottom left);
          // the words, the controls and Næste/Gem in the column beside it, the
          // foot at its bottom. At the phone's own text size it all fits; only
          // a large one makes the column scroll, rather than cut it off (1.4.4).
          <View style={styles.sideRow}>
            <View style={{ width: leftW }}>
              {bar}
              <View style={styles.sidePicture}>{band}</View>
              {squareStep && <View style={styles.sideBack}>{back}</View>}
            </View>
            <View style={{ width: PANEL }}>
              <ScrollView style={styles.grow} contentContainerStyle={styles.sidePanel} keyboardShouldPersistTaps="handled">
                <View style={styles.sideTop}>
                  {stepText}
                  {below}
                </View>
                {foot}
              </ScrollView>
            </View>
          </View>
        ) : (
          <>
            {bar}
            <View style={styles.middle}>
              {stepText}
              {band}
              {below}
            </View>
            {foot}
          </>
        )}
        {/* The zoomed-out save: the piece on the colour, at the saved size in
            pixels (so its points are those over the screen's scale), read
            back once the piece has loaded. On screen but unseen: a picture
            in an Svg off screen may never be drawn, so never load. */}
        {composing && (
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            onLayout={composeLaidOut}
            style={[styles.compose, { width: composing.width / PixelRatio.get(), height: composing.height / PixelRatio.get() }]}
          >
            <Svg ref={composeSvg} width={composing.width / PixelRatio.get()} height={composing.height / PixelRatio.get()} viewBox={`0 0 ${composing.width} ${composing.height}`}>
              <Rect x={0} y={0} width={composing.width} height={composing.height} fill={fill} />
              <SvgImage
                href={composing.uri}
                x={composing.piece.x}
                y={composing.piece.y}
                width={composing.piece.width}
                height={composing.piece.height}
                preserveAspectRatio="none"
                onLoad={composeLoaded}
              />
            </Svg>
          </View>
        )}
      </GestureHandlerRootView>
    </AppModal>
  );
}

/** Sideways: the controls' column beside the picture, and the bar's height above the picture. */
const PANEL = 320;
const BAR_HEIGHT = 52;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 16, minHeight: BAR_HEIGHT },
  sideRow: { flex: 1, flexDirection: "row" },
  sidePicture: { flex: 1, justifyContent: "center" },
  // Over the band's empty foot: in step 2 nothing is drawn there.
  sideBack: { position: "absolute", left: 16, bottom: 12 },
  grow: { flex: 1 },
  // The words and controls at the top, the foot at the bottom: no scroll while they fit.
  sidePanel: { flexGrow: 1, justifyContent: "space-between" },
  sideTop: { alignItems: "center", gap: 12, paddingTop: 16 },
  barButton: { minWidth: 80, minHeight: 44, justifyContent: "center" },
  barText: { color: "#fff", fontSize: 17 },
  barTitle: { flexShrink: 1, textAlign: "center", fontWeight: "600" },
  foot: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 },
  footEnd: { justifyContent: "flex-end" },
  back: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16 },
  below: { alignItems: "center", gap: 16 },
  belowTight: { gap: 12 },
  controls: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 14, paddingHorizontal: 8 },
  controlsStacked: { flexDirection: "column", alignItems: "center", gap: 6 },
  controlRow: { flexDirection: "row", gap: 6 },
  previewLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  control: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.14)", borderWidth: 1, borderColor: "rgba(255,255,255,0.35)" },
  frame: { overflow: "hidden", borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.6)", backgroundColor: "#111" },
  step: { color: "#fff", fontSize: 15, fontWeight: "600", textAlign: "center", paddingHorizontal: 24 },
  hint: { color: "rgba(255,255,255,0.7)", fontSize: 14, textAlign: "center", paddingHorizontal: 24 },
  dim: { position: "absolute", top: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)" },
  square: { position: "absolute", top: 0, borderWidth: 2, borderColor: "#fff", borderRadius: 4 },
  // Mine grupper's row (groups/MyGroupsScreen): 52pt, its padding and gap, its name's size.
  previewRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: groupRowHeight(1), paddingHorizontal: GUTTER, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  previewTile: { width: PREVIEW_SIDE, height: PREVIEW_SIDE, borderRadius: tileRadius(PREVIEW_SIDE), overflow: "hidden", backgroundColor: "#111" },
  previewName: { flex: 1, fontSize: 16, lineHeight: NAME_LINE_HEIGHT, fontWeight: "500" },
  fills: { flexDirection: "row", alignItems: "center", gap: 12 },
  fillLabel: { color: "rgba(255,255,255,0.7)", fontSize: 14 },
  swatches: { flexDirection: "row", gap: 10 },
  swatch: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.35)" },
  swatchChosen: { borderWidth: 2, borderColor: "#fff" },
  // Off the screen, as QrSheet's and PerlerBoard's exports: drawn, never seen.
  compose: { position: "absolute", top: 0, left: -10000 },
});

/** A zoomed-out save on its way: the saved size, and the piece (a file) and where it goes. */
type Composing = ReturnType<typeof bandLayout> & { uri: string };

/** How far one tap moves the picture, in points: a drag's short nudge. */
const STEP = 20;

/** One of the crop's tap controls: a round 44 pt button, white on the dark screen. */
function CropButton({ icon, label, onPress }: { icon: React.ComponentProps<typeof Ionicons>["name"]; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.control} accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name={icon} size={22} color="#fff" />
    </Pressable>
  );
}
