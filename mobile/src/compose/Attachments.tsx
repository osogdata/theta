import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, PixelRatio, Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, withTiming } from "react-native-reanimated";

import { rejectionForFile } from "../../../next-app/lib/upload-limits";
import { serverMessage } from "../comments/hooks";
import { MAX_ALT_TEXT_LENGTH } from "../../../next-app/lib/altText";
import { MAX_ATTACHMENTS, attachmentInputs, describedKind, iCloudFetchFailed, usePendingPicks, type Draft } from "../dm/attachments";
import type { Upload } from "../dm/types";
import type { OnProgress } from "../dm/transport";
import { useApi } from "../dm/hooks";
import { useTheme, type Theme } from "../ui/theme";
import { fileSize } from "../dm/video";
import { useVideoThumbnail } from "../dm/VideoAttachment";
import { KeepColours } from "../ui/KeepColours";
import { Text } from "../ui/Text";
import { TextField } from "../ui/TextField";
import { useActionSheet } from "../ui/ActionSheet";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/compose";
import webAttachments from "../../../next-app/lib/i18n/messages/cAttachments";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { Fold } from "../groups/formLook";
import { useContentWidth } from "../shell/sides";

/**
 * THE COMPOSER'S ATTACHMENTS — the web's useAttachments + AttachmentTray,
 * native. A file uploads the moment it is picked (`api.uploadToGroup`, video
 * to Bunny when the server says so), so "Slå op" waits only for what is still
 * climbing. A file `/meta` already says is too big is refused before a byte
 * leaves, in the server's own words (`rejectionForFile`). A failed upload
 * stays as a tile to tap and try again — the web drops the row, but a phone
 * loses its signal more often than a desk does.
 */
export function useUploads(
  /** Where a file goes: a group's post (`api.uploadToGroup`), or a feedback's screenshot (app/feedback.tsx). */
  upload: (d: Draft, onProgress: OnProgress, signal: AbortSignal) => Promise<Upload>,
  initial: () => Draft[] = () => [],
) {
  const locale = useLocale();
  const tm = useT(m);
  const api = useApi();
  // The api's own memoised `/meta` (the one that routes video): one ask per session.
  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api.meta(), staleTime: Infinity });
  // `null` on the server means no limit; a picker still wants one.
  const max = meta.data?.policy.maxAttachmentsPerPost ?? MAX_ATTACHMENTS;
  const [drafts, setDrafts] = useState<Draft[]>(initial);
  const [error, setError] = useState<string | null>(null);
  const picks = usePendingPicks();
  const aborts = useRef(new Map<string, AbortController>());
  // Leaving the composer (posted, discarded, saved as a draft) stops what is still climbing.
  useEffect(() => {
    const running = aborts.current;
    return () => running.forEach((c) => c.abort());
  }, []);

  const patch = (key: string, p: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...p } : d)));

  const start = (d: Draft) => {
    const ctrl = new AbortController();
    aborts.current.set(d.key, ctrl);
    patch(d.key, { failed: false, progress: 0, phase: undefined });
    upload(d, (progress, phase) => patch(d.key, { progress, phase }), ctrl.signal)
      .then((u) => patch(d.key, { uploadId: u.id, progress: 1 }))
      .catch((e: unknown) => {
        // Removed mid-upload: not an error (a Bunny transfer rejects with "afbrudt").
        if (ctrl.signal.aborted) return;
        patch(d.key, { failed: true });
        setError(serverMessage(e, tm.uploadFailed(d.isVideo ? "video" : d.isImage ? "image" : "file")));
      })
      .finally(() => aborts.current.delete(d.key));
  };

  /** Picks up to the room left; each accepted file starts uploading at once. */
  const add = async (pick: (room: number) => Promise<Draft[]>) => {
    const room = max - drafts.length;
    if (room <= 0) return;
    let picked: Draft[];
    const id = picks.start();
    try {
      picked = (await pick(room)).slice(0, room);
    } catch (e) {
      // A closed picker resolves empty; a rejection is a pick that failed (OSO-1481).
      if (picks.end(id)) setError(tm.pickFailed(iCloudFetchFailed(e)));
      return;
    }
    // Dropped with its tile's ✕ while it was on its way.
    if (!picks.end(id)) return;
    const rejections: string[] = [];
    const ok = picked.filter((d) => {
      const rejection = rejectionForFile({ name: d.name, type: d.type, size: sizeOf(d.uri) } as File, meta.data?.uploads, locale);
      if (rejection) rejections.push(rejection);
      return !rejection;
    });
    setError([...new Set(rejections)].join(" ") || null);
    setDrafts((ds) => [...ds, ...ok]);
    ok.forEach(start);
  };

  const remove = (key: string) => {
    aborts.current.get(key)?.abort();
    setError(null);
    setDrafts((ds) => ds.filter((d) => d.key !== key));
  };

  const move = (key: string, by: -1 | 1) =>
    setDrafts((ds) => {
      const from = ds.findIndex((d) => d.key === key);
      const to = from + by;
      if (from < 0 || to < 0 || to >= ds.length) return ds;
      const next = [...ds];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });

  return {
    drafts,
    error,
    full: drafts.length >= max,
    /** Picks still on their way: each a placeholder tile with a ✕ (`dropPick`), and the post waits for them. */
    picking: picks.pending,
    dropPick: picks.end,
    uploading: picks.pending.length > 0 || drafts.some((d) => d.uploadId === null && !d.failed),
    failed: drafts.some((d) => d.failed),
    /** In the tray's order: the order the post shows them in. */
    uploadIds: drafts.flatMap((d) => (d.uploadId === null ? [] : [d.uploadId])),
    /** The same, as a post's write sends them: with each picture's description (OSO-1339). */
    inputs: attachmentInputs(drafts),
    /** A picture's description, as typed (OSO-1339). */
    describe: (key: string, altText: string) => patch(key, { altText, altEdited: true }),
    add,
    retry: (d: Draft) => {
      setError(null);
      start(d);
    },
    remove,
    move,
  };
}

/** Bytes, or 0 where the file cannot be read (the web preview) — the server stays the authority. */
function sizeOf(uri: string): number {
  try {
    return fileSize(uri);
  } catch {
    return 0;
  }
}

const GAP = 8;

/**
 * The tray under the text: three to a row. Tap a failed tile to retry, ✕ to
 * remove; long-press (or VoiceOver's actions) moves a tile left or right —
 * the web's drag-to-reorder, which a phone's scroll view would fight.
 */
export function AttachmentGrid({
  uploads,
  t,
  tileSize,
  describe = false,
}: {
  uploads: ReturnType<typeof useUploads>;
  t: Theme;
  /** Fixed tiles (feedback's 64, as the web's thumbnails) instead of three to the screen's row. */
  tileSize?: number;
  /** A description field under the tiles for each picture (OSO-1339): a post's, not feedback's screenshots. */
  describe?: boolean;
}) {
  const tm = useT(m);
  const tc = useT(common);
  const width = useContentWidth();
  const size = tileSize ?? Math.floor((width - 32 - GAP * 2) / 3);
  const sheet = useActionSheet();
  const { drafts } = uploads;
  if (!drafts.length && !uploads.picking.length) return null;
  return (
    <>
    <View style={styles.grid}>
      {drafts.map((d, i) => {
        // A video already on the post (editing) comes as its poster (`attachmentDraft`): `describedKind` knows.
        const kind = describedKind(d);
        const posted = kind === "video" && !d.isVideo;
        const label = kind === "image" ? tm.imageN(i + 1) : kind === "video" ? tm.videoN(i + 1) : d.name;
        const moves = [
          ...(i > 0 ? [{ name: "left", label: tm.moveLeft, by: -1 as const }] : []),
          ...(i < drafts.length - 1 ? [{ name: "right", label: tm.moveRight, by: 1 as const }] : []),
        ];
        const uploading = d.uploadId === null && !d.failed;
        // What lies on a picture (the upload's scrim and bar, a failed upload's red, the ✕ ‹ ›)
        // is kept with it under Smart Invert, as its badges are: inverted alone, the white
        // marks would turn black on the photo.
        const onTile = (
          <>
            {uploading && <UploadOverlay draft={d} compact={size < 100} />}
            {d.failed && (
              <View style={[styles.overlay, { backgroundColor: "rgba(185,28,28,0.8)" }]}>
                <Ionicons name="refresh" size={24} color="#fff" />
              </View>
            )}
            <TileButton icon="close" small={size < 2 * 44} onPress={() => uploads.remove(d.key)} label={d.isImage ? tm.removeImage(i + 1) : tc.remove(d.name)} style={styles.remove} />
            {/* ‹ › on the tile, as the web's (OSO-1339, WCAG 2.5.1; Thea, 2026-11-19): the order in
                one tap, where it took a hold. From `moves`, as the hold's menu and the screen
                reader's actions, which already offer these, so they are hidden from screen
                readers. Not while it uploads (as the web), nor on feedback's 64 pt tiles. */}
            {!uploading && size >= 2 * 44 && moves.map((mv) => (
              <TileButton key={mv.by} icon={mv.by < 0 ? "chevron-back" : "chevron-forward"} onPress={() => uploads.move(d.key, mv.by)} style={mv.by < 0 ? styles.moveLeft : styles.moveRight} hidden />
            ))}
          </>
        );
        return (
          <View key={d.key} style={{ width: size }}>
          <Pressable
            onPress={d.failed ? () => uploads.retry(d) : undefined}
            onLongPress={moves.length ? () => sheet(label, moves.map((m) => ({ text: m.label, icon: m.by < 0 ? "caret-back-outline" : "caret-forward-outline", onPress: () => uploads.move(d.key, m.by) }))) : undefined}
            style={[styles.tile, { width: size, height: size, backgroundColor: t.surface, borderColor: d.failed ? t.danger : t.border }]}
            accessibilityLabel={d.failed ? tm.couldNotUpload(label) : uploading ? tm.uploadingA11y(label, tm.uploadPhase(d.phase ?? "uploading")) : label}
            accessibilityHint={d.failed ? tm.tapToRetry : undefined}
            accessibilityRole={d.failed ? "button" : "image"}
            accessibilityValue={uploading ? { min: 0, max: 100, now: Math.round(d.progress * 100) } : undefined}
            // The ✕ inside is not reachable on its own while the tile is one element (iOS),
            // so removing is one of the tile's actions too, beside moving it.
            accessibilityActions={[...moves.map((m) => ({ name: m.name, label: m.label })), { name: "remove", label: d.isImage ? tm.removeImage(i + 1) : tc.remove(d.name) }]}
            onAccessibilityAction={(e) => {
              if (e.nativeEvent.actionName === "remove") return uploads.remove(d.key);
              const m = moves.find((x) => x.name === e.nativeEvent.actionName);
              if (m) uploads.move(d.key, m.by);
            }}
          >
            {d.isVideo ? (
              <VideoThumb uri={d.uri}>{onTile}</VideoThumb>
            ) : d.isImage || posted ? (
              <KeepColours>
                <Image source={{ uri: d.uri }} style={[StyleSheet.absoluteFill, posted && { backgroundColor: "#1f2937" }]} contentFit="cover" />
                {posted && <Ionicons name="videocam" size={16} color="#fff" style={styles.videoBadge} />}
                {onTile}
              </KeepColours>
            ) : (
              <>
                <View style={styles.file}>
                  <Ionicons name="document-outline" size={26} color={t.muted} />
                  <Text numberOfLines={2} style={{ color: t.text, fontSize: 11, textAlign: "center" }}>
                    {d.name}
                  </Text>
                </View>
                {onTile}
              </>
            )}
          </Pressable>
          </View>
        );
      })}
      {uploads.picking.map((id) => (
        <View key={id} style={[styles.tile, styles.pending, { width: size, height: size, backgroundColor: t.surface, borderColor: t.border }]}>
          <ActivityIndicator color={t.muted} accessible accessibilityLabel={tm.picking} />
          <TileButton icon="close" small={size < 2 * 44} onPress={() => uploads.dropPick(id)} label={tm.stopPicking} style={styles.remove} />
        </View>
      ))}
    </View>
    {describe && <AltTextFields drafts={drafts} onChange={uploads.describe} />}
    </>
  );
}

/**
 * A dark round button on a picture tile (✕, ‹ ›), as the web's: 28 pt to see
 * (24 on the message composer's small tiles), 44 to tap. The 44 is the button
 * itself, inside the tile's corner, not a hitSlop: the tile clips, and Android
 * drops a touch outside the parent's bounds.
 */
export function TileButton({ icon, onPress, label, hidden = false, small = false, style }: { icon: "close" | "chevron-back" | "chevron-forward"; onPress: () => void; label?: string; hidden?: boolean; small?: boolean; style?: StyleProp<ViewStyle> }) {
  const size = small ? 24 : 28;
  return (
    <Pressable
      onPress={onPress}
      // Small tiles (64 pt) keep their middle free for a failed tile's retry: a 32 pt box there.
      style={[styles.tileButton, small && styles.tileButtonSmall, style]}
      accessibilityRole={hidden ? undefined : "button"}
      accessibilityLabel={label}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
    >
      <View style={[styles.tileDot, { width: size, height: size, borderRadius: size / 2 }]}>
        <Ionicons name={icon} size={small ? 14 : 16} color="#fff" />
      </View>
    </Pressable>
  );
}

/**
 * THE DESCRIPTIONS, FOLDED AWAY — OSO-1339, WCAG 1.1.1; the web's
 * AttachmentTray `MediaDescriptions` (Thea, 2026-11-19), in its words. One
 * quiet button, "Beskriv dine billeder", with a small amber dot before it
 * while any picture or video has no description, a green ✓ once all have
 * (one spot, so the words never move; VoiceOver and TalkBack hear "3 mangler"
 * / "alle beskrevet"). It folds out, as Opret gruppe's folds, one sentence on
 * who the words are for and a field per picture or video, in the tiles' order.
 */
export function AltTextFields({ drafts, onChange, compact = false }: { drafts: readonly Draft[]; onChange: (key: string, altText: string) => void; /** The message composer: a box of about two fields over the keyboard, cut through a field's middle when the rest must scroll (`altsHeight`). */ compact?: boolean }) {
  // The web's own words (AttachmentTray), so the two clients say the same.
  const tw = useT(webAttachments);
  const t = useTheme();
  const [open, setOpen] = useState(false);
  // Over the keyboard: where each field sits in the box and how tall all of it is (live), and the
  // box's height, decided once per set of fields so it holds still while someone types.
  const rowsAt = useRef<Record<string, { y: number; h: number }>>({});
  const whole = useRef(0);
  const [cut, setCut] = useState<{ fields: string; h: number } | null>(null);
  const reduced = useReducedMotion();
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "180deg" : "0deg", { duration: reduced ? 0 : 300 }) }] }), [open, reduced]);
  const items = drafts.map((d, i) => ({ d, i, kind: describedKind(d) })).filter((x) => x.kind !== null);
  const fontScale = Math.min(PixelRatio.getFontScale(), 1.6);
  const fields = `${fontScale}|${items.map((x) => x.d.key).join(",")}`;
  // Shut again once the pictures are gone (sent, removed): the next ones start folded, and measured afresh.
  useEffect(() => {
    if (items.length) return;
    setOpen(false);
    rowsAt.current = {};
    whole.current = 0;
    setCut(null);
  }, [items.length]);
  // Once every field of a new set has measured; growth while typing does not move the cut.
  const decide = () => {
    if (!compact || cut?.fields === fields || !whole.current) return;
    const rows = items.map((x) => rowsAt.current[x.d.key]);
    if (!rows.every((r) => r !== undefined)) return;
    // Only this set's fields: one removed or sent is forgotten.
    rowsAt.current = Object.fromEntries(items.map((x, n) => [x.d.key, rows[n]]));
    setCut({ fields, h: altsHeight(whole.current, rows, fontScale) });
  };
  if (!items.length) return null;
  const images = items.filter((x) => x.kind === "image").length;
  const videos = items.length - images;
  const missing = items.filter((x) => !x.d.altText?.trim()).length;
  const words = tw.describeMedia(images, videos);
  const body = (
    <View style={styles.altBody} onLayout={
        compact
          ? (e) => {
              whole.current = e.nativeEvent.layout.height;
              decide();
            }
          : undefined
      }
    >
      <Text style={[styles.altLabel, { color: t.muted }]}>{videos ? tw.describeWhoVideos : tw.describeWhoImages}</Text>
      {items.map(({ d, i, kind }) => (
        <View
          key={d.key}
          style={styles.altRow}
          onLayout={
            compact
              ? (e) => {
                  const { y, height } = e.nativeEvent.layout;
                  rowsAt.current[d.key] = { y, h: height };
                  decide();
                }
              : undefined
          }
        >
          {kind === "image" || !d.isVideo ? (
            <View style={[styles.altThumb, { backgroundColor: t.surface }]} accessible={false}>
              <Image accessibilityIgnoresInvertColors source={{ uri: d.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
            </View>
          ) : (
            <View style={[styles.altThumb, styles.altVideoThumb]} accessible={false}>
              <Ionicons name="play" size={14} color="#fff" />
            </View>
          )}
          <TextField
            multiline
            value={d.altText ?? ""}
            onChangeText={(text) => onChange(d.key, text)}
            maxLength={MAX_ALT_TEXT_LENGTH}
            // Which tile it describes, by ear, when there are several.
            accessibilityLabel={drafts.length > 1 ? (kind === "video" ? tw.videoNumber : tw.imageNumber)(i + 1) : words}
            style={[{ flex: 1 }, styles.altField]}
          />
        </View>
      ))}
    </View>
  );
  return (
    <View style={compact ? styles.altsCompact : styles.alts}>
      <Pressable
        onPress={() => setOpen(!open)}
        style={styles.altToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${words}, ${missing ? tw.describeMissing(missing) : tw.describeDone}`}
      >
        <View style={styles.altLead}>
          {missing ? <View style={[styles.altDot, { backgroundColor: t.warn }]} /> : <Text style={[styles.altTick, { color: t.green }]}>✓</Text>}
        </View>
        <Text style={[styles.altWords, { color: t.muted }]}>{words}</Text>
        <Animated.View style={turn}>
          <Ionicons name="chevron-down" size={16} color={t.muted} />
        </Animated.View>
      </Pressable>
      <Fold open={open}>
        {compact ? (
          // Over the keyboard the box and Send must stay in sight: every field when they fit in about
          // two fields' height; else the box ends in the middle of a field and the rest scroll.
          <ScrollView
            style={[styles.altsScroll, { maxHeight: cut?.h ?? ALTS_CAP * fontScale }]}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            {body}
          </ScrollView>
        ) : (
          body
        )}
      </Fold>
    </View>
  );
}

/**
 * Over a tile while it climbs, here and in the message composer: the phase
 * and the whole upload's percentage ("Konverterer 34 %", OSO-1473) over the
 * bar, a spinner until the upload has said what it is doing. A `compact`
 * tile (64 points: the message composer, the feedback grid) shows only the
 * percentage, since Greenlandic's phase words break mid-word there; VoiceOver
 * still reads the phase.
 */
export function UploadOverlay({ draft, compact = false }: { draft: Draft; compact?: boolean }) {
  const tm = useT(m);
  const pct = Math.round(draft.progress * 100);
  const full = draft.phase ? `${tm.uploadPhase(draft.phase)} ${tm.percent(pct)}` : "";
  return (
    <View style={styles.overlay}>
      {draft.phase ? (
        <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.6} style={styles.phase} accessibilityLabel={full}>
          {compact ? tm.percent(pct) : full}
        </Text>
      ) : (
        <ActivityIndicator color="#fff" size="small" />
      )}
      <View style={[styles.bar, { width: `${pct}%` }]} />
    </View>
  );
}

function VideoThumb({ uri, children }: { uri: string; children?: ReactNode }) {
  const thumb = useVideoThumbnail(uri);
  return (
    <KeepColours>
      {thumb ? <Image source={thumb} style={StyleSheet.absoluteFill} contentFit="cover" /> : <View style={[StyleSheet.absoluteFill, { backgroundColor: "#1f2937" }]} />}
      <Ionicons name="videocam" size={16} color="#fff" style={styles.videoBadge} />
      {children}
    </KeepColours>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP, marginTop: 12 },
  tile: { borderRadius: 12, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  moveLeft: { left: 0, bottom: 0 },
  moveRight: { right: 0, bottom: 0 },
  tileButton: { position: "absolute", width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  tileButtonSmall: { width: 32, height: 32 },
  tileDot: { backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" },
  file: { flex: 1, alignItems: "center", justifyContent: "center", padding: 6, gap: 4 },
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" },
  bar: { position: "absolute", left: 0, bottom: 0, height: 3, backgroundColor: "#fff" },
  phase: { color: "#fff", fontSize: 11, fontWeight: "600", textAlign: "center", paddingHorizontal: 4 },
  pending: { alignItems: "center", justifyContent: "center" },
  remove: { top: 0, right: 0 },
  // Top-left: the ‹ has the bottom-left corner.
  videoBadge: { position: "absolute", left: 6, top: 6 },
  alts: { marginTop: 8 },
  altsCompact: { marginBottom: 4, marginHorizontal: 4 },
  // Its maxHeight is decided per set of fields (`altsHeight`).
  altsScroll: { flexGrow: 0 },
  altToggle: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, alignSelf: "flex-start" },
  // The dot and the ✓ share one spot, so the words never move.
  altLead: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
  altDot: { width: 7, height: 7, borderRadius: 3.5 },
  altTick: { fontSize: 15, fontWeight: "700", lineHeight: 16 },
  altWords: { fontSize: 14, fontWeight: "500", flexShrink: 1 },
  altBody: { gap: 6, paddingBottom: 4 },
  altLabel: { fontSize: 14 },
  altRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  altThumb: { width: 36, height: 36, borderRadius: 6, marginTop: 4, overflow: "hidden" },
  altVideoThumb: { backgroundColor: "#1f2937", alignItems: "center", justifyContent: "center" },
  // One line to start (TextField's multiline is three).
  altField: { minHeight: 44, paddingTop: 10 },
});

/** About two fields show over the keyboard, so the box and Send stay in sight (at font scale 1). */
const ALTS_CAP = 150;
/** A box that misses fitting by no more than this is shown whole, not scrolled (at font scale 1). */
const ALTS_SLACK = 24;

/**
 * THE DESCRIPTIONS' HEIGHT OVER THE KEYBOARD, the cap and slack grown with the
 * font: all of them when they fit within cap + slack; otherwise the cut runs
 * through the middle of a field, so at least half a field is plainly hidden —
 * the lowest middle at or under the cap, or, when that leaves under half the
 * cap (or none is under it), the middle of the first field past the cap. A
 * box cut a few pixels short read as all there, and the field under the cut
 * was missed (Thea, 2026-11-23).
 */
function altsHeight(whole: number, rows: { y: number; h: number }[], fontScale: number): number {
  const cap = ALTS_CAP * fontScale;
  if (whole <= cap + ALTS_SLACK * fontScale) return whole;
  const middles = rows.map((r) => r.y + r.h / 2);
  const under = middles.filter((m) => m <= cap);
  const best = under.length ? Math.max(...under) : 0;
  if (best >= cap / 2) return best;
  return middles.find((m) => m > cap) ?? cap;
}
