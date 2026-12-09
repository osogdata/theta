"use client";

import { createContext, useContext, useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { thetaApi, dataOf } from "@/lib/api/theta";
import type { components } from "@theta/api-client";
import { isThetaError } from "@theta/api-client";
import { uploadFile, type Upload } from "@/lib/api/uploads";
import { Dialog, DialogHeader, DialogTitle } from "./ui/Dialog";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Checkbox } from "./ui/Checkbox";
import { CLIENT_INFO, describeClient } from "@/lib/clientInfo";
import { Segmented } from "./ui/Segmented";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import feedbackMessages from "@/lib/i18n/messages/cFeedback";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { FAQ_PATH, SUPPORT_EMAIL, USER_GUIDE_PATH } from "@/lib/support";

type Mode = "text" | "voice";
type RecordState = "idle" | "recording" | "recorded";

function fmt(s: number) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

interface FeedbackValue {
  /**
   * Open the feedback modal from anywhere — the mobile menu uses this.
   * `onClosed` runs once it is closed, sent or not (the /feedback page).
   * `clientInfo` is what the app said it is (the /feedback page's `?klient=`).
   */
  openFeedback: (onClosed?: () => void, clientInfo?: string | null) => void;
  /** False on /login and for signed-out visitors, where feedback is hidden. */
  feedbackAvailable: boolean;
}

const FeedbackContext = createContext<FeedbackValue | null>(null);

export function useFeedback(): FeedbackValue {
  return (
    useContext(FeedbackContext) ?? {
      openFeedback: () => {},
      feedbackAvailable: false,
    }
  );
}

export { FEEDBACK_GLYPH } from "./HeaderIcons";

export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const t = useT(feedbackMessages);
  const tc = useT(common);
  const { data: user } = useCurrentUser();
  const pathname = usePathname();

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("text");
  const [text, setText] = useState("");
  /**
   * THE UPLOAD ID IS WHAT GETS SENT; THE URL IS ONLY FOR THE THUMBNAIL.
   *
   * `POST /feedback` takes `imageUploadIds` and `voiceUploadId`, not URLs
   * (§1.11) — each is checked to be owned by the submitter and scoped
   * `feedback`, so the row has an ACL before anything points at it. It also
   * removes a real hazard the old payload had: a media URL is signed and
   * hour-rounded, so a URL persisted into a Linear issue expires, while an
   * upload id does not.
   */
  const [images, setImages] = useState<{ id: Upload["id"]; url: string }[]>([]);
  const [uploadingImages, setUploadingImages] = useState(0);
  const [recordState, setRecordState] = useState<RecordState>("idle");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Off until the member ticks it, every time (OSO-794). The app says what it
  // is through /feedback's `?klient=`; a browser gets a guess from its UA.
  const [sendClientInfo, setSendClientInfo] = useState(false);
  const [appClientInfo, setAppClientInfo] = useState<string | null>(null);
  const clientInfo = !open
    ? null
    : appClientInfo && CLIENT_INFO.test(appClientInfo)
      ? appClientInfo
      : describeClient(navigator.userAgent);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /**
   * THE RESET FENCES ITS STRAGGLERS. `handleClose` resets synchronous state,
   * but three continuations can still be in flight when it runs: an image
   * `uploadFile` promise, `MediaRecorder.onstop`, and the submit POST. Left
   * unfenced they land ON the reset provider — the upload re-adds its ghost
   * image and its `finally` decrements the counter to -1 (which disables
   * "Send feedback" forever, since this provider never unmounts), `onstop`
   * resurrects the discarded recording, and a late `setDone` greets the next
   * opening with a thank-you for feedback that was never typed. Each
   * continuation captures this generation when it starts and drops its state
   * writes if a close has bumped it since.
   */
  const closeGenRef = useRef(0);
  const onClosedRef = useRef<(() => void) | null>(null);

  const handleClose = useCallback(() => {
    closeGenRef.current += 1;
    if (timerRef.current) clearInterval(timerRef.current);
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; }
    setOpen(false);
    setText("");
    setMode("text");
    setRecordState("idle");
    // Revoke, or every discarded recording leaks its blob URL for the life of
    // the page. Inside the updater because this callback is identity-stable
    // (`[]`) and would otherwise close over a stale URL; revoking an
    // already-revoked URL is a no-op, so a double-invoked updater is harmless.
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setAudioBlob(null);
    setSeconds(0);
    setSubmitting(false);
    setDone(false);
    setError(null);
    setImages([]);
    setUploadingImages(0);
    setConfirmDiscard(false);
    setSendClientInfo(false);
    setAppClientInfo(null);
    const onClosed = onClosedRef.current;
    onClosedRef.current = null;
    onClosed?.();
  }, []);

  /**
   * A DISMISSAL THAT WOULD LOSE WORK ASKS FIRST (OSO-679, same rule as
   * EventComposer's OSO-404). Escape, the backdrop and the ✕ all land on
   * `requestClose`: instant for an empty modal, a `ConfirmDialog` when it
   * holds unsent content — `window.confirm` is ratcheted out (ratchets.json).
   * After `done` the feedback IS sent, so nothing is lost by closing.
   * NOT `useDraft`: the ticket asks for a warning, not persistence.
   */
  const isDirty =
    !done &&
    (text.trim().length > 0 ||
      images.length > 0 ||
      uploadingImages > 0 ||
      recordState !== "idle");

  // A plain function, deliberately: `useCallback` bought nothing here — its
  // deps churn on every keystroke, and `useModalSurface` reads `onClose`
  // through a ref, so a fresh identity never re-registers the escape layer.
  function requestClose() {
    // A POST in flight is neither "sent" nor safely discardable, so the
    // confirm's wording would be wrong either way; sending takes a beat, and
    // the close waits for it.
    if (submitting) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    handleClose();
  }

  const available = Boolean(user) && !pathname?.startsWith("/login");

  // Session expiry (the polled /me) or landing on /login while the modal is
  // open unmounts both dialogs WITHOUT unmounting this provider: nothing
  // stopped the mic stream (the browser's recording indicator stayed on) and
  // `open`/`confirmDiscard` survived, so both dialogs popped back the moment
  // `available` returned. The full close, not just `setOpen(false)`, is the
  // cleanup that covers both.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the close stops the mic stream and recorder (external systems), and its state resets ride along
    if (!available && open) handleClose();
  }, [available, open, handleClose]);

  async function uploadImage(file: File) {
    const gen = closeGenRef.current;
    setUploadingImages(n => n + 1);
    try {
      const result = await uploadFile(file, {
        scope: { type: "feedback" },
        fallbackMessage: t.imageUploadFailed,
      });
      if (gen !== closeGenRef.current) return;
      setImages(prev => [...prev, { id: result.id, url: result.url }]);
    } catch (e) {
      if (gen !== closeGenRef.current) return;
      setError(e instanceof Error ? e.message : t.imageUploadFailed);
    } finally {
      // The close already zeroed the counter; decrementing past it would pin
      // `canSubmit`'s `uploadingImages === 0` false for good.
      if (gen === closeGenRef.current) setUploadingImages(n => n - 1);
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const imageItems = Array.from(e.clipboardData.items).filter(i => i.type.startsWith("image/"));
    if (imageItems.length === 0) return;
    e.preventDefault();
    imageItems.forEach(item => { const f = item.getAsFile(); if (f) uploadImage(f); });
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    Array.from(e.target.files ?? []).forEach(uploadImage);
    e.target.value = "";
  }

  async function startRecording() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/ogg";
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      const gen = closeGenRef.current;
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      recorder.onstop = () => {
        // The hardware cleanup runs unconditionally; a close mid-recording
        // has already done it, and these are no-ops then.
        if (timerRef.current) clearInterval(timerRef.current);
        streamRef.current?.getTracks().forEach(t => t.stop());
        streamRef.current = null;
        // `stop()` from `handleClose` lands here AFTER the reset — without
        // the fence it resurrected the discarded recording as fresh state.
        if (gen !== closeGenRef.current) return;
        const blob = new Blob(chunksRef.current, { type: mimeType });
        setAudioBlob(blob);
        setAudioUrl(URL.createObjectURL(blob));
        setRecordState("recorded");
      };

      recorder.start();
      setRecordState("recording");
      setSeconds(0);
      timerRef.current = setInterval(() => setSeconds(s => s + 1), 1000);
    } catch {
      setError(t.microphoneDenied);
    }
  }

  function stopRecording() {
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    if (timerRef.current) clearInterval(timerRef.current);
  }

  function resetRecording() {
    setRecordState("idle");
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setAudioBlob(null);
    setSeconds(0);
  }

  async function handleSubmit() {
    const gen = closeGenRef.current;
    setSubmitting(true);
    setError(null);
    try {
      let body: components["schemas"]["CreateFeedbackInput"];

      if (mode === "text") {
        body = { message: text.trim() || null, imageUploadIds: images.map(i => i.id) };
      } else if (audioBlob) {
        // `weba`, not `webm`: the server classes `.webm` as VIDEO, and with
        // Bunny on it refuses video bytes on this route (OSO-851).
        const ext = audioBlob.type.includes("ogg") ? "ogg" : "weba";
        const upload = await uploadFile(
          new File([audioBlob], `feedback.${ext}`, { type: audioBlob.type }),
          { scope: { type: "feedback" }, fallbackMessage: t.voiceUploadFailed }
        );
        body = { voiceUploadId: upload.id };
      } else {
        body = {};
      }
      if (sendClientInfo && clientInfo) body.clientInfo = clientInfo;

      // `Idempotency-Key` is REQUIRED here (D13 names `feedback` explicitly)
      // and the client mints one per POST.
      dataOf<components["schemas"]["FeedbackReceipt"]>(
        await thetaApi.http.POST("/feedback", { body }),
      );
      if (gen !== closeGenRef.current) return;
      setDone(true);
    } catch (e) {
      if (gen !== closeGenRef.current) return;
      if (isThetaError(e, "bodyEmpty")) {
        setError(t.bodyEmpty);
      } else if (isThetaError(e, "attachmentNotOwned")) {
        setError(t.attachmentNotOwned);
      } else if (isThetaError(e, "rateLimited")) {
        setError(t.rateLimited);
      } else {
        setError(e instanceof Error ? e.message : t.sendFailed);
      }
    } finally {
      if (gen === closeGenRef.current) setSubmitting(false);
    }
  }

  const canSubmit = !submitting && uploadingImages === 0 && (
    mode === "text"
      ? text.trim().length >= 3 || images.length > 0
      : recordState === "recorded"
  );

  const contextValue = useMemo(
    () => ({
      openFeedback: (onClosed?: () => void, clientInfo?: string | null) => {
        onClosedRef.current = onClosed ?? null;
        setAppClientInfo(clientInfo ?? null);
        setOpen(true);
      },
      feedbackAvailable: available,
    }),
    [available],
  );

  return (
    <FeedbackContext.Provider value={contextValue}>
      {children}

      {available && (
        <>
        <Dialog open={open} onClose={requestClose}>
          {/* The ✕ shares the TITLE's row, so it centres on the title line, not
              on title and subtitle together. */}
          <DialogHeader onClose={requestClose}>
            <DialogTitle>{t.giveFeedback}</DialogTitle>
            <p className="text-xs text-subtle-foreground">{t.underDevelopment}</p>
          </DialogHeader>

            <div className="px-8 pt-4 pb-6 space-y-4">
              {done ? (
                <div className="text-center py-6">
                  <div className="text-4xl mb-3">🙏</div>
                  <p className="font-semibold text-foreground">{t.thanks}</p>
                  <p className="text-sm text-muted-foreground mt-1">{t.thanksBody}</p>
                  <button
                    onClick={handleClose}
                    className={`mt-5 px-5 py-2.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-xl hover:bg-primary-solid-hover transition-colors`}
                  >
                    {tc.close}
                  </button>
                </div>
              ) : (
                <>
                  {/* A question is better answered by the FAQ, the guide or the
                      support desk than by feedback. Following a link closes the
                      dialog, or asks first when there is a draft to lose. */}
                  <p className="text-sm text-muted-foreground">
                    {t.help(
                      <Link key="faq" href={FAQ_PATH} onClick={requestClose} className="text-primary underline">{t.faqLink}</Link>,
                      <Link key="guide" href={USER_GUIDE_PATH} onClick={requestClose} className="text-primary underline">{t.guideLink}</Link>,
                      <a key="mail" href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a>,
                    )}
                  </p>

                  {/* The site's one grey switch (`ui/Segmented`), full width. */}
                  <Segmented
                    fill
                    label={t.giveFeedback}
                    value={mode}
                    onChange={(m) => { setMode(m); setError(null); }}
                    options={[
                      { value: "text", label: t.modeText },
                      { value: "voice", label: t.modeVoice },
                    ]}
                  />

                  {/* BOTH IN ONE PLACE, one over the other, the hidden one
                      invisible: the place is as tall as the taller of the two,
                      so switching between Tekst and Stemme moves nothing
                      below it. */}
                  <div className="grid">
                    <div
                      className={`[grid-area:1/1] space-y-2 ${mode === "text" ? "" : "invisible"}`}
                      inert={mode !== "text"}
                    >
                      <textarea
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        onPaste={handlePaste}
                        // Named by the same words, which stay once you type.
                        aria-label={t.placeholder}
                        placeholder={t.placeholder}
                        rows={4}
                        autoFocus
                        className="w-full px-4 py-3 text-sm bg-surface-2 border border-border rounded-xl text-foreground placeholder-subtle-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent resize-none"
                      />

                      {(images.length > 0 || uploadingImages > 0) && (
                        <div className="flex flex-wrap gap-2">
                          {images.map((img, i) => (
                            <div key={i} className="relative">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={img.url} alt="" className="h-16 w-16 object-cover rounded-lg border border-border" />
                              {/* Always shown, not on hover: a hover-only × covered the picture's
                                  corner with no way to dismiss it (WCAG 1.4.13), and a keyboard or a
                                  finger never saw it. */}
                              <button
                                type="button"
                                onClick={() => setImages(prev => prev.filter((_, j) => j !== i))}
                                aria-label={t.removePhoto(i + 1)}
                                className="absolute -top-2 -right-2 w-6 h-6 bg-gray-800 dark:bg-gray-600 text-white rounded-full flex items-center justify-center text-xs leading-none forced-colors:border forced-colors:border-[ButtonText]"
                              ><span aria-hidden="true">×</span></button>
                            </div>
                          ))}
                          {Array.from({ length: uploadingImages }).map((_, i) => (
                            <div key={`uploading-${i}`} className="h-16 w-16 rounded-lg border border-border bg-muted flex items-center justify-center">
                              <svg className="animate-spin w-4 h-4 text-subtle-foreground" viewBox="0 0 24 24" fill="none">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/>
                              </svg>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="flex items-center gap-1.5 text-xs text-subtle-foreground hover:text-foreground transition-colors"
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/>
                            <polyline points="21 15 16 10 5 21"/>
                          </svg>
                          {t.addImage}
                        </button>
                        <span className="text-xs text-subtle-foreground">{t.orPaste}</span>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={handleFileChange}
                        />
                      </div>
                    </div>
                    <div
                      className={`[grid-area:1/1] flex flex-col items-center justify-center gap-3 py-4 ${mode === "voice" ? "" : "invisible"}`}
                      inert={mode !== "voice"}
                    >
                      {recordState === "idle" && (
                        <>
                          <button
                            onClick={startRecording}
                            className="w-20 h-20 rounded-full bg-primary-muted/40 hover:bg-violet-200 dark:hover:bg-violet-800/60 flex items-center justify-center transition-colors"
                          >
                            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary">
                              <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                              <line x1="12" y1="19" x2="12" y2="23" />
                              <line x1="8" y1="23" x2="16" y2="23" />
                            </svg>
                          </button>
                          <p className="text-sm text-muted-foreground">{t.tapToRecord}</p>
                        </>
                      )}

                      {recordState === "recording" && (
                        <>
                          <button
                            onClick={stopRecording}
                            className="w-20 h-20 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center transition-colors animate-pulse"
                          >
                            <span className="w-8 h-8 rounded-md bg-white" />
                          </button>
                          <p className="text-lg font-mono tabular-nums text-gray-800 dark:text-gray-200">{fmt(seconds)}</p>
                          <p className="text-xs text-muted-foreground">{t.recording}</p>
                        </>
                      )}

                      {recordState === "recorded" && audioUrl && (
                        <>
                          {/* eslint-disable-next-line jsx-a11y/media-has-caption -- playback of the sender's own just-recorded voice note; no caption track exists */}
                          <audio src={audioUrl} controls className="w-full rounded-lg" />
                          <button
                            onClick={resetRecording}
                            className="text-xs text-primary hover:text-primary-hover transition-colors"
                          >
                            {t.recordAgain}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {clientInfo && (
                    <Checkbox
                      label={t.sendClientInfo(clientInfo)}
                      checked={sendClientInfo}
                      onChange={(e) => setSendClientInfo(e.target.checked)}
                    />
                  )}

                  {error && (
                    <p className="text-sm text-destructive bg-red-50 dark:bg-red-950 border border-red-100 dark:border-red-900 rounded-xl px-4 py-3">
                      {error}
                    </p>
                  )}

                  <button
                    onClick={handleSubmit}
                    disabled={!canSubmit}
                    className="w-full py-3 text-sm font-medium text-primary-solid-foreground bg-primary-solid rounded-xl hover:bg-primary-solid-hover disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    {submitting ? t.sending : uploadingImages > 0 ? t.uploading : t.sendFeedback}
                  </button>
                </>
              )}
            </div>
          {/* Inside the Dialog: its next step (ui/Dialog), so Escape steps
              back to the form rather than closing it. */}
          <ConfirmDialog
            open={confirmDiscard}
            title={t.discardTitle}
            description={t.discardBody}
            confirmLabel={t.discard}
            cancelLabel={t.keepWriting}
            // `handleClose` resets every field, so the next opening starts blank.
            onConfirm={handleClose}
            onCancel={() => setConfirmDiscard(false)}
          />
        </Dialog>

        </>
      )}
    </FeedbackContext.Provider>
  );
}
