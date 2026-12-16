import * as Haptics from "../ui/haptics";
import { Image } from "expo-image";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text as RNText, useWindowDimensions, View } from "react-native";
import Animated, { Easing, interpolate, interpolateColor, useAnimatedStyle, useSharedValue, withSequence, withTiming } from "react-native-reanimated";

import { AttachPanel } from "./AttachPanel";
import { showKeyboardFor } from "./keyboard";
import { AltTextFields, TileButton, UploadOverlay } from "../compose/Attachments";
import type { OnProgress } from "./transport";
import { useVideoThumbnail } from "./VideoAttachment";
import type { RecentPhoto } from "./recentPhotos";
import { KeyboardMedia } from "./KeyboardMedia";
import { MAX_ATTACHMENTS, attachmentInputs, draftFromKeyboard, draftsFromShared, iCloudFetchFailed, draftFromLibrary, pickFiles, pickPhotos, takePhoto, usePendingPicks, type AttachmentInput, type Draft } from "./attachments";
import { authorLabel, formatDuration, messageText } from "./format";
import type { Theme } from "../ui/theme";
import type { Message } from "./types";
import { getDraft, setDraft } from "../comments/drafts";
import { useSharedFor } from "../share/incoming";
import { interFace, Text, TextInput } from "../ui/Text";
import { matchAddressedBot, type AddressableBot } from "../../../next-app/lib/botAddress";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import compose from "../i18n/messages/compose";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { KeepColours } from "../ui/KeepColours";
import { LiveText } from "../ui/LiveText";
import { AttachmentKindText } from "./AttachmentKind";

export type ComposerHandle = {
  focus: () => void;
  /** The tray as it is now (the comment box sets it aside while editing another comment). */
  drafts: () => Draft[];
  /** Empty the field and the tray — with `holdOnSend`, once the send has landed. */
  clear: () => void;
  /** Put the selection there (the comment box's formatting row, after it rewrote the text). */
  select: (start: number, end: number) => void; // nothing on the web build, whose field has no setSelection
};

type Props = {
  t: Theme;
  bottomInset: number;
  replyTo: Message | null;
  editing: Message | null;
  onCancel: () => void;
  /** `attachments`: the uploaded drafts as a write sends them, descriptions included (OSO-1339). */
  onSend: (text: string, attachments: AttachmentInput[], drafts: Draft[]) => void;
  /** Upload one picked file and return its upload id. Omitted = no "+" button. */
  onUpload?: (draft: Draft, onProgress: OnProgress, signal: AbortSignal) => Promise<number>;
  /**
   * Keep the unsent text on the device under this key (comments/drafts.ts —
   * the web's `useDraft` scope, `message:new` or `message:{id}`), so it
   * survives the composer unmounting and the screen being left. Its own text only.
   */
  draftKey?: string;

  // --- the post screen's comment box (src/comments/CommentBox.tsx) ---------
  /** Controlled text; omitted = the composer keeps its own. */
  text?: string;
  onChangeText?: (text: string) => void;
  onSelectionChange?: (caret: number, start: number) => void;
  /** Drawn inside the field in place of plain text (mention chips). */
  runs?: ReactNode;
  /**
   * The bots seated in a GROUP DM, which answer only a message that opens
   * "Kære <navn>" (next-app/lib/botAddress.ts). The moment the draft does,
   * those words light up in the field and a sparkle pops beside them once —
   * so the writer knows they hit them exactly, before sending. Omitted in a
   * 1:1, where the bot answers everything.
   */
  bots?: readonly AddressableBot[];
  placeholder?: string;
  inputLabel?: string;
  sendLabel?: string;
  /** Replaces the reply/edit bar built from `replyTo`/`editing` (a DM message). */
  bar?: { icon?: "pencil" | "arrow-undo"; title: string; body: ReactNode } | null;
  /** Between the bar and the field: the mention list, a link preview. */
  above?: ReactNode;
  /** Right above the field, under the tray: the comment box's formatting row. */
  tools?: ReactNode;
  /** Buttons between the field and send: anonymous. */
  extra?: ReactNode;
  /**
   * An Emoji button in the attach panel, not one beside the field, which left
   * the placeholder too little room (OSO-1256). It closes the panel; the owner
   * opens its picker.
   */
  onEmoji?: () => void;
  /** A Formatering button in the attach panel, as `onEmoji` (OSO-1592). */
  onFormat?: () => void;
  /** Replaces the tray when it changes: a comment's attachments to edit, or the new comment back after an edit. */
  seedDrafts?: Draft[];
  /** Send leaves everything in place; the owner calls `clear()` once it has landed (the comment box). */
  holdOnSend?: boolean;
  /** A send is in flight: the button is off (typing is not). */
  sending?: boolean;
  /** Sendable with nothing written: the owner adds what goes out (Ny besked's shared post). */
  allowEmpty?: boolean;
  /**
   * Focus the field once it is on screen. Not an effect calling `focus()`: that
   * is lost if it runs before the new screen is in the window, autoFocus is
   * retried when it gets there.
   */
  autoFocus?: boolean;
  /** The field took focus: the post screen scrolls to the end of its thread. */
  onFocus?: () => void;
  /** Pictures and videos shared to this composer from another app (OSO-1585, src/share/incoming.ts) go in its tray: `dm:{id}`. */
  shareKey?: string;
  /** With `shareKey`: is this composer's screen the one in front? Only then does it take what was shared. */
  shareFocused?: boolean;
};

/** The field's text, with a bot greeting at its start in the greeting's colour. */
function greetingRuns(text: string, match: { length: number } | null, color: string): ReactNode {
  if (!match) return [text]; // an array even when empty: "" would hand the field back to `value`
  const at = text.length - text.trimStart().length;
  const end = at + match.length;
  return [
    text.slice(0, at),
    <RNText key="greeting" style={[{ color }, interFace("600")]}>
      {text.slice(at, end)}
    </RNText>,
    text.slice(end),
  ];
}

/**
 * The one-shot ✨ beside a bot greeting (the web's .theta-bot-address-sparkle):
 * up, bigger and gone in a second, each time the draft STARTS to match — not on
 * every keystroke while it still does. At rest it sits at its end, invisible;
 * under Reduce Motion Reanimated jumps straight there, so it never shows.
 */
function GreetingSparkle({ on }: { on: boolean }) {
  const p = useSharedValue(1);
  useEffect(() => {
    if (!on) return;
    p.value = 0;
    p.value = withTiming(1, { duration: 1000, easing: Easing.out(Easing.quad) });
  }, [on, p]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0, 0.3, 1], [0, 1, 0]),
    transform: [
      { translateY: interpolate(p.value, [0, 0.3, 1], [6, -3, -19]) },
      { scale: interpolate(p.value, [0, 0.3, 1], [0.4, 1.35, 0.9]) },
      { rotate: `${interpolate(p.value, [0, 0.3, 1], [-20, 10, 0])}deg` },
    ],
  }));
  return (
    <Animated.Text style={[styles.sparkle, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      ✨
    </Animated.Text>
  );
}

/** The pill input. Grows with the text (`inputMax`), then scrolls; send is always there, muted until there is something to send. */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer(props, ref) {
  const { t, bottomInset, replyTo, editing, onCancel, onSend, onUpload, above, extra, seedDrafts, draftKey, bots } = props;
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  const tp = useT(compose);
  const input = useRef<TextInput>(null);
  // A long reply had ~4 lines to be read back in (OSO-1566): the field grows to a
  // quarter of the screen, then scrolls; never under those 4 lines. Not by the keyboard:
  // a cap that followed it made the field jump as the keyboard went (＋, a drag, a drawer).
  const inputMax = Math.max(INPUT_MIN_MAX, Math.round(useWindowDimensions().height * 0.25));
  const [ownText, setOwnText] = useState(() => (draftKey && getDraft(draftKey)?.text) || "");
  const text = props.text ?? ownText;
  const setText =
    props.onChangeText ??
    ((next: string) => {
      setOwnText(next);
      // An edit is not a draft: the draft is the new message waiting underneath.
      if (draftKey && !editing) setDraft(draftKey, next, []);
    });
  const [drafts, setDrafts] = useState<Draft[]>([]);
  useEffect(() => {
    if (seedDrafts) setDrafts(seedDrafts);
  }, [seedDrafts]);
  const [panel, setPanel] = useState(false);
  // Picks still on their way, and the last one that failed (OSO-1481).
  const picks = usePendingPicks();
  const [pickError, setPickError] = useState<string | null>(null);
  // Recent-photo id → the draft it became, so a second tap takes it back.
  const [fromStrip, setFromStrip] = useState<Record<string, string>>({});
  const show = useSharedValue(0);
  // The attach panel's openness, 0–1. The composer hands its bottom inset to
  // the panel along the same curve, so opening and closing do not jump.
  const panelP = useSharedValue(0);
  const insetStyle = useAnimatedStyle(() => ({ height: (1 - panelP.value) * (bottomInset + 6) }));
  /**
   * The panel is on screen: open, or still closing. Only then are the bottom
   * inset and the plus animated views; at rest they are plain ones. Reanimated
   * writes an animated view's settled style back into React and draws it over
   * ours, and when Android pauses the app mid-animation (a system picker or
   * the camera opens as the panel closes) the closed state is never written
   * back: the composer kept the open panel's zero inset and sat under the
   * navigation buttons, where it cannot be tapped (OSO-1518). An animated view
   * that is gone at rest has nothing stale to draw.
   * (The app has since stopped that write-back altogether, src/ui/settledStyles.ts;
   * this stays as it is.)
   */
  const [panelMounted, setPanelMounted] = useState(false);
  const panelMoving = !!onUpload && !editing && (panel || panelMounted);
  const turn = useSharedValue(0);
  // A failed draft holds the send too (OSO-1440): sent anyway, the message went
  // without it and `clear()` threw it away. The red tile retries or is removed.
  // A pick on its way holds only a message that carries attachments: one that
  // never settles must not keep text from going (OSO-1481).
  const uploading = drafts.some((d) => d.uploadId === null) || (picks.pending.length > 0 && drafts.length > 0);
  const ready = drafts.filter((d) => d.uploadId !== null);
  // Less the U+FFFC an iOS sticker can leave behind: the paste wrapper takes the
  // sticker out of the native field without RN hearing of it (OSO-1421).
  const body = text.replace(/\uFFFC/g, "").trim();
  const hasText = body.length > 0 || (ready.length > 0 && !uploading) || !!props.allowEmpty;
  // Always runs once there are bots, not only while the greeting matches: a
  // field that swapped between `value` and children mid-word would lose its caret.
  const greeting = !props.runs && bots?.length ? matchAddressedBot(text, bots) : null;
  const runs = props.runs ?? (bots?.length ? greetingRuns(text, greeting, t.botAddress) : undefined);

  const patchDraft = (key: string, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  // Uploads start the moment a file is picked, so pressing send is instant.
  // A removed draft stops its upload: a video can be a long transfer.
  const aborts = useRef(new Map<string, AbortController>());
  const startUpload = (d: Draft) => {
    if (!onUpload) return;
    const ctrl = new AbortController();
    aborts.current.set(d.key, ctrl);
    patchDraft(d.key, { failed: false, progress: 0, phase: undefined });
    onUpload(d, (progress, phase) => patchDraft(d.key, { progress, phase }), ctrl.signal)
      .then((uploadId) => patchDraft(d.key, { uploadId, progress: 1 }))
      .catch(() => {
        if (!ctrl.signal.aborted) patchDraft(d.key, { failed: true });
      })
      // Only this attempt's own controller (OSO-1446): an old attempt settling
      // after a retry began must not take away the one × aborts.
      .finally(() => {
        if (aborts.current.get(d.key) === ctrl) aborts.current.delete(d.key);
      });
  };

  const add = async (pick: () => Promise<Draft[]>) => {
    let picked: Draft[];
    setPickError(null);
    const id = picks.start();
    try {
      picked = (await pick()).slice(0, MAX_ATTACHMENTS - drafts.length);
    } catch (e) {
      // A closed picker resolves empty; a rejection is a pick that failed.
      if (picks.end(id)) setPickError(tp.pickFailed(iCloudFetchFailed(e)));
      return;
    }
    // Dropped with its tile's ✕ while it was on its way.
    if (!picks.end(id) || !picked.length) return;
    setDrafts((ds) => [...ds, ...picked]);
    picked.forEach(startUpload);
  };

  // Shared from another app to this conversation (OSO-1585): in the tray, uploading, as a pick.
  useSharedFor(onUpload ? props.shareKey : undefined, (files) => void add(() => draftsFromShared(files)), props.shareFocused ?? true);

  // The attach panel takes the keyboard's place (Signal): opening it lowers
  // the keyboard, focusing the field closes it again.
  const togglePanel = () => {
    Haptics.selectionAsync().catch(() => {});
    if (!panel) Keyboard.dismiss();
    setPanel(!panel);
  };
  useEffect(() => {
    turn.value = withTiming(panel ? 1 : 0, { duration: 220 });
  }, [panel, turn]);
  const plusStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 45}deg` }] }));

  // A system picker is its own screen; the panel has done its job by then.
  const fromPicker = (pick: () => Promise<Draft[]>) => {
    setPanel(false);
    add(pick);
  };

  // A GIF or sticker from the keyboard, or a pasted picture (OSO-1421), joins
  // the tray as a picked photo does. Not while editing: an edit keeps its attachments.
  const fromKeyboard = (uris: string[]) => {
    if (!editing) add(() => Promise.all(uris.map(draftFromKeyboard)));
  };

  const removeDraft = (key: string) => {
    aborts.current.get(key)?.abort();
    setDrafts((ds) => ds.filter((x) => x.key !== key));
    setFromStrip((m) => Object.fromEntries(Object.entries(m).filter(([, k]) => k !== key)));
  };

  // Reading and shrinking a photo takes a moment (a 12 MP HEIC), so taps
  // made meanwhile count against the limit too, and a tile being read cannot
  // be added twice.
  const loading = useRef(new Set<string>());
  const draftCount = useRef(0);
  draftCount.current = drafts.length;
  const toggleRecent = async (photo: RecentPhoto) => {
    const existing = fromStrip[photo.id];
    if (existing) return removeDraft(existing);
    if (loading.current.has(photo.id) || draftCount.current + loading.current.size >= MAX_ATTACHMENTS) return;
    loading.current.add(photo.id);
    try {
      const d = await draftFromLibrary(await photo.load());
      setFromStrip((m) => ({ ...m, [photo.id]: d.key }));
      setDrafts((ds) => [...ds, d]);
      startUpload(d);
    } catch {
      /* an asset still in iCloud that will not download is skipped */
    } finally {
      loading.current.delete(photo.id);
    }
  };

  const draftsNow = useRef(drafts);
  draftsNow.current = drafts;
  // The native field is emptied too, not only the state (OSO-985): with the
  // state alone the field kept its grown height, and now and then the old
  // message — iOS's own text (a pending autocorrect, dictation) outliving it.
  const clear = () => {
    setText("");
    input.current?.clear();
    setDrafts([]);
    setFromStrip({});
    setPickError(null);
    setPanel(false);
  };
  useImperativeHandle(ref, () => ({ focus: () => showKeyboardFor(input.current), drafts: () => draftsNow.current, clear, select: (start, end) => requestAnimationFrame(() => input.current?.setSelection?.(start, end)) }));

  // Editing pre-fills; leaving edit mode gives the draft back.
  useEffect(() => {
    if (editing) {
      setText(messageText(editing));
      // After Back the field keeps its caret without a keyboard: this brings the keyboard too.
      showKeyboardFor(input.current);
    } else if (draftKey) setOwnText(getDraft(draftKey)?.text ?? "");
  }, [editing]);
  useEffect(() => {
    if (replyTo) showKeyboardFor(input.current);
  }, [replyTo]);

  useEffect(() => {
    show.value = withTiming(hasText ? 1 : 0, { duration: 150 });
  }, [hasText, show]);
  // Ready to send: your own bubble's blue, which carries the white arrow in dark mode too
  // (the dark primary is a light fill, 3:1 under white). Not yet: a grey fill of its own
  // (`sendIdle`), the white arrow 3:1 or more on it in every look.
  const sendStyle = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(show.value, [0, 1], [t.sendIdle, t.mineBubble]) }));

  // A tap into the field lights the pill for a moment, with a tick (Signal, OSO-988). Only
  // the finger going down on a field not yet in use: a reply's or an edit's focus is not a tap.
  const flash = useSharedValue(0);
  const pillStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(flash.value, [0, 1], [t.surface, t.surface2]),
    borderColor: interpolateColor(flash.value, [0, 1], [t.border, t.primary]),
  }));
  const tapIn = () => {
    if (input.current?.isFocused()) return;
    Haptics.selectionAsync().catch(() => {});
    flash.value = withSequence(withTiming(1, { duration: 80 }), withTiming(0, { duration: 350 }));
  };

  const send = () => {
    if ((!body && !ready.length && !props.allowEmpty) || uploading || props.sending) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSend(body, attachmentInputs(ready), ready);
    if (!props.holdOnSend) clear();
  };

  // A message's reply bar is words alone, as the web's: "Svarer <name>" in bold, the text under it, a round ✕.
  const bar: { icon?: "pencil" | "arrow-undo"; title: string; body: ReactNode } | null = props.bar !== undefined ? props.bar : editing ? { icon: "pencil" as const, title: tm.editMessage, body: messageText(editing) } : replyTo ? { title: tm.replyingTo(replyTo.isMine ? tm.yourself : authorLabel(replyTo, locale)), body: messageText(replyTo) || <AttachmentKindText kind={replyTo.attachments[0]?.kind} name={replyTo.attachments[0] ? tm.attachmentKind(replyTo.attachments[0].kind) : tm.quoteNoWords} /> } : null;

  return (
    <View style={[styles.wrap, { backgroundColor: t.bg, borderTopColor: t.border }]}>
      {bar && (
        <View style={styles.bar}>
          {bar.icon && <Ionicons name={bar.icon} size={16} color={t.primary} style={styles.barIcon} />}
          <View style={{ flex: 1 }}>
            <Text style={[styles.barTitle, { color: t.text }]}>{bar.title}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>
              {bar.body}
            </Text>
          </View>
          <Pressable
            hitSlop={10}
            onPress={() => {
              if (editing) setText("");
              onCancel();
            }}
            accessibilityRole="button"
            accessibilityLabel={bar.icon === "pencil" ? tm.cancelEdit : tm.cancelReply}
            style={styles.barClose}
          >
            <Ionicons name="close-circle" size={22} color={t.subtle} />
          </Pressable>
        </View>
      )}
      {above}
      {!!pickError && (
        <LiveText style={[styles.pickError, { color: t.danger }]} accessibilityRole="alert">
          {pickError}
        </LiveText>
      )}
      {(drafts.length > 0 || picks.pending.length > 0) && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.drafts} keyboardShouldPersistTaps="handled">
          {drafts.map((d) => (
            // One element for a screen reader, whose ✕ inside it cannot reach on iOS:
            // removing (and retrying a failed one) are the tile's own actions.
            <Pressable
              key={d.key}
              onPress={d.failed ? () => startUpload(d) : undefined}
              accessibilityLabel={d.failed ? tp.couldNotUpload(d.name) : d.name}
              accessibilityHint={d.failed ? tp.tapToRetry : undefined}
              accessibilityRole={d.failed ? "button" : "image"}
              accessibilityActions={[{ name: "remove", label: tc.remove(d.name) }]}
              onAccessibilityAction={(e) => e.nativeEvent.actionName === "remove" && removeDraft(d.key)}
              style={[styles.draft, { backgroundColor: t.surface, borderColor: d.failed ? t.danger : t.border }]}>
              {d.isVideo ? (
                <VideoDraftThumb uri={d.uri} duration={d.duration}>
                  <DraftOnTile draft={d} onRemove={() => removeDraft(d.key)} />
                </VideoDraftThumb>
              ) : d.isImage ? (
                <KeepColours>
                  <Image source={{ uri: d.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
                  <DraftOnTile draft={d} onRemove={() => removeDraft(d.key)} />
                </KeepColours>
              ) : (
                <>
                  <View style={styles.draftFile}>
                    <Ionicons name="document-outline" size={22} color={t.muted} />
                    <Text numberOfLines={2} style={{ color: t.text, fontSize: 10, textAlign: "center" }}>{d.name}</Text>
                  </View>
                  <DraftOnTile draft={d} onRemove={() => removeDraft(d.key)} />
                </>
              )}
            </Pressable>
          ))}
          {picks.pending.map((id) => (
            <View key={id} style={[styles.draft, styles.draftPending, { backgroundColor: t.surface, borderColor: t.border }]}>
              <ActivityIndicator color={t.muted} accessible accessibilityLabel={tp.picking} />
              <TileButton icon="close" small onPress={() => picks.end(id)} label={tp.stopPicking} style={styles.draftRemove} />
            </View>
          ))}
        </ScrollView>
      )}
      <AltTextFields drafts={drafts} onChange={(key, altText) => patchDraft(key, { altText, altEdited: true })} compact />
      {props.tools}
      <View style={styles.row}>
        {onUpload && !editing && (
          <Pressable onPress={togglePanel} style={styles.plus} hitSlop={6} accessibilityRole="button" accessibilityState={{ expanded: panel }} accessibilityLabel={panel ? tm.closeAttach : props.onFormat ? tm.attachEmojiOrFormat : props.onEmoji ? tm.attachOrEmoji : tm.attach}>
            {panelMoving ? (
              <Animated.View style={plusStyle}>
                <Ionicons name="add-circle" size={32} color={panel ? t.muted : t.primary} />
              </Animated.View>
            ) : (
              <Ionicons name="add-circle" size={32} color={t.primary} />
            )}
          </Pressable>
        )}
        <Animated.View style={[styles.pill, pillStyle]}>
          {/* Wrapped in edit mode too: a wrapper that came and went would remount the field. */}
          <KeyboardMedia onMedia={onUpload && fromKeyboard}>
            <TextInput
              ref={input}
              {...(runs ? {} : { value: text })}
              onChangeText={setText}
              onSelectionChange={props.onSelectionChange && ((e) => props.onSelectionChange!(e.nativeEvent.selection.end, e.nativeEvent.selection.start))}
              placeholder={props.placeholder ?? tm.messagePlaceholder}
              multiline
              // Web only: the textarea otherwise opens at two lines. On iOS/Android it
              // caps the field at one line, so there it grows up to maxHeight (OSO-912).
              numberOfLines={Platform.OS === "web" ? 1 : undefined}
              style={[styles.input, { color: t.text, maxHeight: inputMax }]}
              accessibilityLabel={props.inputLabel ?? tm.writeMessage}
              autoFocus={props.autoFocus}
              onPressIn={tapIn}
              onFocus={() => {
                setPanel(false);
                props.onFocus?.();
              }}
            >
              {runs}
            </TextInput>
          </KeyboardMedia>
          {!!bots?.length && <GreetingSparkle on={!!greeting} />}
        </Animated.View>
        {extra}
        <View style={styles.sendSlot}>
          <Pressable onPress={send} disabled={!hasText || uploading || props.sending} accessibilityRole="button" accessibilityState={{ disabled: !hasText || uploading || !!props.sending }} accessibilityLabel={editing ? tc.save : (props.sendLabel ?? tc.send)}>
            <Animated.View style={[styles.send, sendStyle, t.solidEdge ? { borderWidth: 1, borderColor: t.solidEdge } : null, { opacity: uploading || props.sending ? 0.5 : 1 }]}>
              <Ionicons name={editing ? "checkmark" : "arrow-up"} size={20} color="#fff" />
            </Animated.View>
          </Pressable>
        </View>
      </View>
      {onUpload && !editing && (
        <AttachPanel
          t={t}
          open={panel}
          mounted={panelMounted}
          setMounted={setPanelMounted}
          progress={panelP}
          bottomInset={bottomInset}
          selected={new Set(Object.keys(fromStrip))}
          full={drafts.length >= MAX_ATTACHMENTS}
          onToggleRecent={toggleRecent}
          onLibrary={() => fromPicker(() => pickPhotos(MAX_ATTACHMENTS - drafts.length))}
          onCamera={() => fromPicker(takePhoto)}
          onFile={() => fromPicker(pickFiles)}
          onEmoji={
            props.onEmoji &&
            (() => {
              setPanel(false);
              props.onEmoji!();
            })
          }
          onFormat={
            props.onFormat &&
            (() => {
              setPanel(false);
              props.onFormat!();
            })
          }
        />
      )}
      {/* The bottom inset, which an open panel takes over. */}
      {panelMoving ? <Animated.View style={insetStyle} /> : <View style={{ height: bottomInset + 6 }} />}
    </View>
  );
});

/** A picked video's tile: a frame from it, and how long it is. */
function VideoDraftThumb({ uri, duration, children }: { uri: string; duration: number | null; children?: ReactNode }) {
  const thumb = useVideoThumbnail(uri);
  return (
    <KeepColours>
      {thumb ? <Image source={thumb} style={StyleSheet.absoluteFill} contentFit="cover" /> : <View style={[StyleSheet.absoluteFill, { backgroundColor: "#1f2937" }]} />}
      <View style={styles.videoBadge}>
        <Ionicons name="videocam" size={10} color="#fff" />
        {duration != null && <Text style={styles.videoBadgeText}>{formatDuration(duration)}</Text>}
      </View>
      {children}
    </KeepColours>
  );
}

/**
 * What lies on a draft tile: the upload's scrim and bar, a failed upload's red
 * and the ✕. On a picture it goes inside the picture's KeepColours, as its
 * badges do: inverted alone, the white marks would turn black on the photo.
 */
function DraftOnTile({ draft: d, onRemove }: { draft: Draft; onRemove: () => void }) {
  const tc = useT(common);
  return (
    <>
      {d.uploadId === null && !d.failed && <UploadOverlay draft={d} compact />}
      {d.failed && (
        <View style={[styles.draftOverlay, { backgroundColor: "rgba(185,28,28,0.8)" }]}>
          <Ionicons name="refresh" size={20} color="#fff" />
        </View>
      )}
      <TileButton icon="close" small onPress={onRemove} label={tc.remove(d.name)} style={styles.draftRemove} />
    </>
  );
}

/** ~4 lines: Inter's line at 16 px is 19.4 px (hhea), plus the 18 px padding. */
const INPUT_MIN_MAX = 96;

const styles = StyleSheet.create({
  videoBadge: { position: "absolute", left: 4, bottom: 4, flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 6, backgroundColor: "rgba(0,0,0,0.55)" },
  videoBadgeText: { color: "#fff", fontSize: 10, fontWeight: "600" },
  wrap: { paddingHorizontal: 10, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  bar: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 6, paddingBottom: 8 },
  // The title is 13pt on an ~18pt line: a 16pt icon one point down sits on it.
  barIcon: { marginTop: 1 },
  // The ⓧ stays centred on the bar, as before.
  barClose: { alignSelf: "center" },
  barTitle: { fontSize: 13, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  pill: { flex: 1, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, minHeight: 38, justifyContent: "center" },
  sparkle: { position: "absolute", top: -10, left: 10, fontSize: 18, lineHeight: 22, pointerEvents: "none" },
  input: { fontSize: 16, paddingTop: 9, paddingBottom: 9 },
  plus: { height: 38, justifyContent: "center" },
  drafts: { gap: 8, paddingHorizontal: 4, paddingBottom: 8 },
  draft: { width: 64, height: 64, borderRadius: 12, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  draftFile: { flex: 1, alignItems: "center", justifyContent: "center", padding: 4, gap: 2 },
  draftOverlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.35)", alignItems: "center", justifyContent: "center" },
  draftRemove: { top: 0, right: 0 },
  draftPending: { alignItems: "center", justifyContent: "center" },
  pickError: { fontSize: 13, paddingHorizontal: 6, paddingBottom: 6 },
  sendSlot: { width: 36, height: 38, justifyContent: "center" },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
