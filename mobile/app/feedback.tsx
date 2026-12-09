import { RecordingPresets, type RecordingStatus, requestRecordingPermissionsAsync, setAudioModeAsync, type AudioRecorder, useAudioRecorder, useAudioRecorderState } from "expo-audio";
import { useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Keyboard, Linking, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CLIENT_INFO } from "../../next-app/lib/clientInfo";
import { errorCode } from "../src/auth/http";
import { AttachmentGrid, useUploads } from "../src/compose/Attachments";
import { APP_CLIENT_INFO, FIXTURES } from "../src/config";
import { pickPhotos } from "../src/dm/attachments";
import { formatDuration } from "../src/dm/format";
import { useApi } from "../src/dm/hooks";
import { useKeyboardLift } from "../src/dm/keyboard";
import { useTheme } from "../src/ui/theme";
import { TextField } from "../src/ui/TextField";
import { ApiError } from "../src/dm/transport";
import { Segmented } from "../src/ui/Segmented";
import { useT } from "../src/i18n";
import common from "../src/i18n/messages/common";
import m from "../src/i18n/messages/feedback";
import profile from "../src/i18n/messages/profile";
import { AudioChip } from "../src/post/Media";
import { useConfirm } from "../src/ui/confirm";
import { GradientButton } from "../src/ui/GradientButton";
import { Text } from "../src/ui/Text";
import { useToast } from "../src/ui/Toast";
import { useShell } from "../src/shell/Shell";
import { FAQ_PATH, SUPPORT_EMAIL, USER_GUIDE_PATH } from "../../next-app/lib/support";
import { Ionicons } from "../src/ui/icons";

// Speech for a transcriber, not music: mono at 64 kbps, half the preset's bytes.
const MEMO = { ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, bitRate: 64000 };

// What the backend accepts (a "?" for an unknown version does not pass): no
// box at all rather than one whose text the server would refuse. The web
// preview knows no versions, so fixture mode shows a phone's.
const clientInfo = FIXTURES ? "iOS 26.0 · app 1.0.0 (16)" : CLIENT_INFO.test(APP_CLIENT_INFO) ? APP_CLIENT_INFO : null;

/**
 * GIV FEEDBACK, NATIVE (OSO-953) — the web's dialog (next-app/components/
 * FeedbackButton.tsx) drawn by the app, so it is there the moment it is
 * opened: it was the web's /feedback in a WebView, a skeleton for as long as
 * the page took. Still a see-through modal over the screen the reader was on
 * (app/_layout.tsx), the card centred on its dimmed backdrop, as on the web.
 *
 * Tekst (text and screenshots) or Stemme (a voice memo, expo-audio's
 * recorder), as on the web, and the unticked "Send teknisk info med" box. The
 * memo is an AAC `.m4a`: the server files it as audio and ffmpeg transcribes
 * it like the browser's WebM. It is uploaded on Send, as on the web.
 *
 * Sent, it closes with a toast instead of the web's thank-you card — a modal
 * that stays open only to be closed again is a step the reader did not need.
 */
export default function Feedback() {
  const t = useTheme();
  const tm = useT(m);
  const { openPath } = useShell();
  const tc = useT(common);
  const tp = useT(profile);
  const api = useApi();
  const toast = useToast();
  const { confirm } = useConfirm();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const lift = useKeyboardLift();
  // The box stops growing at a quarter of the screen (the composer's, OSO-1566) and
  // scrolls inside, where the phone keeps the caret in sight. Grown without end, the
  // text ran on below the card's scroll, which does not follow a caret (OSO-1548).
  const inputMax = Math.max(styles.input.minHeight, Math.round(useWindowDimensions().height * 0.25));
  const [text, setText] = useState("");
  // Off until the member ticks it, every time (OSO-794).
  const [sendClientInfo, setSendClientInfo] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [mode, setMode] = useState<"text" | "voice">("text");
  // expo-audio subscribes the first render's listener for good; this ref
  // hands it the latest one (set below, once `phase` exists).
  const onStatus = useRef<(s: RecordingStatus) => void>(() => {});
  const recorder = useAudioRecorder(MEMO, (s) => onStatus.current(s));
  // Ours, not the recorder's polled `isRecording`: that one lags the tap. The
  // mic button does nothing while starting or stopping, so taps cannot overlap.
  const [phase, setPhase] = useState<"idle" | "starting" | "recording" | "stopping">("idle");
  const recording = phase === "recording" || phase === "stopping";
  const [memo, setMemo] = useState<string | null>(null);
  const startedAt = useRef(0);
  // Uploaded the moment they are picked, as on the web; `feedback`-scoped, so
  // `POST /feedback` accepts their ids. A file still climbing when the modal
  // goes is stopped (useUploads' unmount).
  const uploads = useUploads((d, onProgress, signal) => api.uploadFile(d, { type: "feedback" }, onProgress, signal));

  const typed = text.trim();
  const canSubmit = !submitting && (mode === "voice" ? !!memo && phase === "idle" : !uploads.uploading && (typed.length >= 3 || uploads.uploadIds.length > 0));

  /**
   * Recording needs the iOS session in record mode, which also sends playback
   * to the earpiece — so it goes back the moment the recording stops, and when
   * the modal goes mid-recording (the recorder itself stops on unmount).
   */
  const releaseMic = () => void setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
  useEffect(() => releaseMic, []);

  // Arriving without a page change, so said aloud as well (role alert alone is not, on iOS).
  const fail = (said: string) => {
    setError(said);
    AccessibilityInfo.announceForAccessibility(said);
  };

  const startRecording = async () => {
    setError(null);
    setPhase("starting");
    try {
      if (!(await requestRecordingPermissionsAsync()).granted) {
        setPhase("idle");
        Alert.alert(tm.noMic, tm.noMicBody, [
          { text: tc.cancel, style: "cancel" },
          { text: tp.openSettings, onPress: () => void Linking.openSettings() },
        ]);
        return;
      }
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      startedAt.current = Date.now();
      setPhase("recording");
    } catch {
      setPhase("idle");
      releaseMic();
      fail(tm.recordFailed);
    }
  };

  const stopRecording = async () => {
    setPhase("stopping");
    const stopped = await recorder.stop().then(() => true, () => false);
    releaseMic();
    setPhase("idle");
    // Under a second is a tap and a tap, not a memo — and Android's recorder
    // leaves an unplayable file for it while saying all went well.
    if (Date.now() - startedAt.current < 1000) return;
    if (stopped && recorder.uri) setMemo(recorder.uri);
    else fail(tm.recordLost);
  };

  /**
   * An encoder error, or iOS resetting its media services (which re-prepares
   * the recorder on an EMPTY file), loses a running recording. Android's stop
   * resolves even when the file could not be finished, and says so only here,
   * after the memo is set — so an error also takes the memo back. An
   * interruption (a call, Siri) loses nothing: expo-audio resumes after it.
   */
  onStatus.current = (s) => {
    if (!s.hasError && !(s.mediaServicesDidReset && phase === "recording")) return;
    void recorder.stop().catch(() => {});
    setMemo(null);
    setPhase("idle");
    releaseMic();
    fail(tm.recordLost);
  };

  /**
   * Every way out — ✕, the backdrop, Android's back — asks first while there
   * is something to lose (the web's OSO-679). While it is being sent, nothing
   * closes it: the send itself closes it, or says why not.
   */
  const dirty = typed.length > 0 || uploads.drafts.length > 0 || phase !== "idle" || !!memo || submitting;
  usePreventRemove(dirty && !leaving, ({ data }) => {
    if (submitting) return;
    confirm(tm.discardTitle, tm.discardBody, tm.discard, () => navigation.dispatch(data.action));
  });
  // After the guard is down: going back in the same tick would still hit it.
  useEffect(() => {
    if (leaving) navigation.goBack();
  }, [leaving, navigation]);

  // A help link (the FAQ, the guide): close, then open the page — asking first when a draft would be lost.
  const leaveFor = (path: string) => {
    if (submitting) return;
    const go = () => (setLeaving(true), openPath(path));
    if (dirty) confirm(tm.discardTitle, tm.discardBody, tm.discard, go);
    else go();
  };

  const send = async () => {
    setSubmitting(true);
    setError(null);
    try {
      // Only what the chosen tab holds is sent, as on the web.
      const content =
        mode === "voice"
          ? { voiceUploadId: (await api.uploadFile({ uri: memo!, name: "feedback.m4a", type: "audio/mp4" }, { type: "feedback" })).id as never }
          : { message: typed || null, imageUploadIds: uploads.uploadIds as never };
      await api.sendFeedback({ ...content, ...(sendClientInfo && clientInfo ? { clientInfo } : {}) });
      toast(tm.thanks);
      setLeaving(true);
    } catch (e) {
      const code = e instanceof ApiError ? errorCode(e.body) : null;
      const said = code === "bodyEmpty" ? tm.bodyEmpty : code === "attachmentNotOwned" ? tm.attachmentNotOwned : code === "rateLimited" ? tm.rateLimited : tm.sendFailed;
      fail(said);
      setSubmitting(false);
    }
  };

  // The card sits centred in what the keyboard leaves of the screen.
  const bottom = insets.bottom + 16;
  const above = useAnimatedStyle(() => ({ paddingBottom: Math.max(bottom, -lift.value + 16) }));
  // A screenshot's failed upload belongs to the Tekst tab.
  const shownError = mode === "voice" ? error : (error ?? uploads.error);

  return (
    <Animated.View style={[styles.root, { paddingTop: insets.top + 16 }, above]}>
      {/* The ✕ is the screen reader's way out; a second "Luk" here only repeated it (WCAG 2.4.6). */}
      <Pressable style={[StyleSheet.absoluteFill, styles.scrim]} onPress={() => navigation.goBack()} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
      <View style={[styles.card, { backgroundColor: t.card }]} accessibilityViewIsModal>
        <View style={[styles.header, { borderBottomColor: t.border }]}>
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
              {tm.giveFeedback}
            </Text>
            <Text style={[styles.subtitle, { color: t.muted }]}>{tm.underDevelopment}</Text>
          </View>
          <Pressable onPress={() => navigation.goBack()} style={styles.close} accessibilityRole="button" accessibilityLabel={tc.close}>
            <Ionicons name="close" size={22} color={t.muted} />
          </Pressable>
        </View>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* The web's help line: a question is better answered by the FAQ, the guide or the
              support desk. */}
          <Text style={[styles.help, { color: t.muted }]}>
            {tm.help(
              <Text key="faq" accessibilityRole="link" style={{ color: t.link, textDecorationLine: "underline" }} onPress={() => leaveFor(FAQ_PATH)}>{tm.faqLink}</Text>,
              <Text key="guide" accessibilityRole="link" style={{ color: t.link, textDecorationLine: "underline" }} onPress={() => leaveFor(USER_GUIDE_PATH)}>{tm.guideLink}</Text>,
              <Text key="mail" accessibilityRole="link" style={{ color: t.link, textDecorationLine: "underline" }} onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)}>{SUPPORT_EMAIL}</Text>,
            )}
          </Text>
          <Segmented
            fill
            options={[
              { key: "text", label: tm.modeText },
              { key: "voice", label: tm.modeVoice },
            ]}
            accessibilityLabel={tm.modeLabel}
            value={mode}
            onChange={(k) => {
              if (k === mode || submitting || phase === "starting" || phase === "stopping") return;
              // Leaving Stemme mid-recording stops it, as on the web: the mic is never on with its controls hidden.
              if (phase === "recording") void stopRecording();
              if (k === "voice") Keyboard.dismiss();
              setMode(k);
              setError(null);
            }}
          />
          {mode === "voice" ? (
            <View style={styles.voice}>
              {memo ? (
                <>
                  <View style={{ alignSelf: "stretch" }}>
                    <AudioChip a={{ url: memo, filename: tm.voiceMemo, durationSeconds: null, waveform: null }} active t={t} />
                  </View>
                  <Pressable onPress={() => setMemo(null)} disabled={submitting} hitSlop={8} accessibilityRole="button" accessibilityState={{ disabled: submitting }}>
                    <Text style={{ color: t.primary, fontSize: 14 }}>{tm.recordAgain}</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => void (phase === "recording" ? stopRecording() : startRecording())}
                    disabled={phase === "starting" || phase === "stopping"}
                    style={[styles.mic, { backgroundColor: recording ? t.danger : t.primaryMuted }]}
                    accessibilityRole="button"
                    accessibilityLabel={recording ? tm.recording : tm.tapToRecord}
                    accessibilityState={{ disabled: phase === "starting" || phase === "stopping" }}
                  >
                    {recording ? <View style={styles.stop} /> : <Ionicons name="mic-outline" size={34} color={t.primary} />}
                  </Pressable>
                  {recording && <Timer recorder={recorder} color={t.text} />}
                  <Text style={{ color: t.muted, fontSize: 14 }}>{recording ? tm.recording : tm.tapToRecord}</Text>
                </>
              )}
            </View>
          ) : (
            <>
              <TextField
                value={text}
                onChangeText={setText}
                placeholder={tm.placeholder}
                accessibilityLabel={tm.giveFeedback}
                multiline
                autoFocus
                textAlignVertical="top"
                style={[styles.input, { maxHeight: inputMax }]}
              />
              <View>
                <AttachmentGrid uploads={uploads} t={t} tileSize={64} />
                <Pressable
                  onPress={() => void uploads.add((room) => pickPhotos(room, true))}
                  disabled={uploads.full}
                  style={[styles.row, uploads.full && { opacity: 0.5 }]}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: uploads.full }}
                >
                  <Ionicons name="image-outline" size={18} color={t.muted} />
                  <Text style={{ color: t.muted, fontSize: 14 }}>{tm.addImage}</Text>
                </Pressable>
              </View>
            </>
          )}
          {clientInfo && (
            <Pressable
              onPress={() => setSendClientInfo((v) => !v)}
              style={styles.row}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: sendClientInfo }}
            >
              <Ionicons name={sendClientInfo ? "checkbox" : "square-outline"} size={22} color={sendClientInfo ? t.primary : t.muted} />
              <Text style={{ flex: 1, color: t.text, fontSize: 14 }}>{tm.sendClientInfo(clientInfo)}</Text>
            </Pressable>
          )}
          {shownError && (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: t.danger, fontSize: 14 }}>
              {shownError}
            </Text>
          )}
          <GradientButton
            label={submitting ? tm.sending : mode === "text" && uploads.uploading ? tm.uploading : tm.sendFeedback}
            onPress={() => void send()}
            disabled={!canSubmit}
            busy={submitting}
          />
        </ScrollView>
      </View>
    </Animated.View>
  );
}

/** Its own component, so only the timer polls the recorder and re-renders, and only while recording. */
function Timer({ recorder, color }: { recorder: AudioRecorder; color: string }) {
  const { durationMillis } = useAudioRecorderState(recorder);
  return <Text style={[styles.timer, { color }]}>{formatDuration(durationMillis / 1000)}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "center", paddingHorizontal: 16 },
  // The web dialog's backdrop (ui/Dialog: black at half).
  scrim: { backgroundColor: "rgba(0,0,0,0.5)" },
  // `max-w-md`, rounded-2xl, as the web's.
  card: { width: "100%", maxWidth: 448, maxHeight: "100%", alignSelf: "center", borderRadius: 16, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 24, paddingRight: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 18, fontWeight: "600" },
  subtitle: { fontSize: 12, marginTop: 2 },
  help: { fontSize: 14, lineHeight: 20 },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  body: { padding: 24, paddingTop: 20, gap: 16 },
  input: { minHeight: 110 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
  // About as tall as the text tab, so switching moves little below it.
  voice: { minHeight: 170, alignItems: "center", justifyContent: "center", gap: 12 },
  mic: { width: 80, height: 80, borderRadius: 40, alignItems: "center", justifyContent: "center" },
  stop: { width: 30, height: 30, borderRadius: 6, backgroundColor: "#fff" },
  timer: { fontSize: 18, fontVariant: ["tabular-nums"] },
});
