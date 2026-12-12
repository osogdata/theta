import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import authMessages from "../i18n/messages/auth";
import m from "../i18n/messages/twoStep";
import { Button } from "../ui/Button";
import { LiveText } from "../ui/LiveText";
import { FieldName, Text } from "../ui/Text";
import { TextButton } from "../ui/TextButton";
import { TextField } from "../ui/TextField";
import { useTheme } from "../ui/theme";
import * as Haptics from "../ui/haptics";
import { CODE_LENGTH, CodeBoxes } from "./CodeBoxes";
import { biometry, passkeysAvailable } from "./passkeys";
import type { TwoStep, TwoStepMethod, VerifyRefusal } from "./twoStep";

/** A recovery code without its hyphen (backend recovery-codes.ts): ten characters. */
const RECOVERY_LENGTH = 10;

/**
 * What was typed, as sent (decision 9), spaces dropped. Six digits, or three and
 * three with a hyphen between (as some apps show them), are the app's code, when
 * the account has the app. Anything else of a recovery code's length is one,
 * spaces dropped (the server reads it generously).
 */
export function readCode(typed: string, totp = true): { method: "totp" | "recoveryCode"; code: string } | null {
  const code = typed.replace(/\s+/g, "");
  if (totp && /^\d{3}-?\d{3}$/.test(code)) return { method: "totp", code: code.replace(/-/g, "") };
  return code.replace(/-/g, "").length === RECOVERY_LENGTH ? { method: "recoveryCode", code } : null;
}

/**
 * The code in pasted text: all of it, or else a line or word in it of a code's
 * exact shape ("Kopiér koderne" copies a heading line and ten codes; a mail or
 * message has words around a code). Only the exact shapes, so a word that
 * merely has ten letters is never sent as a recovery code (and spends a try):
 * three and three digits, or five and five letters and digits with a hyphen,
 * as Theta writes its recovery codes. The app's code first, when the account has the app.
 */
const PASTED_TOTP = /^\d{3}[ -]?\d{3}$/;
const PASTED_RECOVERY = /^[0-9a-z]{5}-[0-9a-z]{5}$/i;
export function codeIn(text: string, totp = true): string | null {
  if (readCode(text, totp)) return text;
  const parts = [
    ...text.split(/\n/).map((line) => line.trim()),
    ...text.split(/\s+/).map((word) => word.replace(/^[^0-9a-z]+|[^0-9a-z]+$/gi, "")),
  ];
  return (totp ? parts.find((p) => PASTED_TOTP.test(p)) : undefined) ?? parts.find((p) => PASTED_RECOVERY.test(p)) ?? null;
}

/**
 * THE SECOND FACTOR, ASKED (OSO-2226): the login's two-step card and the
 * step-up sheet both draw this. The authenticator app's code goes in six
 * boxes, as the mail's code does, and is sent at the sixth digit; "Brug en
 * reservekode" swaps them for a field of its own (one field read as a
 * password), sent with Bekræft. An account with no app starts there. "Sæt
 * ind" is there only while the clipboard holds text (`hasStringAsync`, which
 * does not raise iOS's paste prompt); it finds the code in it, either kind,
 * and sends it. The account's passkey, when this build can use it, is a
 * link under the field, or the main button when the account has no app.
 *
 * One check at a time: a ref, not `busy`, so a second tap before the next
 * render is refused too. A refusal is said aloud (LiveText) and felt.
 */
export function TwoStepForm({
  methods,
  verify,
  recovery: shownRecovery,
  onRecovery,
}: {
  methods: TwoStep["methods"] | null;
  verify: (method: TwoStepMethod, code?: string) => Promise<VerifyRefusal | null>;
  /** The recovery code's field rather than the boxes, when the caller keeps it (the login card: its help's "Brug en reservekode", and the intro above). */
  recovery?: boolean;
  onRecovery?: (recovery: boolean) => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const ta = useT(authMessages);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<TwoStepMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [canPaste, setCanPaste] = useState(false);
  const [unlock] = useState(biometry);
  const running = useRef(false);
  const passkey = !!methods?.passkey && passkeysAvailable();
  // Only passkeys (and the recovery codes): the passkey is the way, the field the way out.
  const passkeyFirst = passkey && methods?.totp === false;

  // Whether there is anything to paste: now, and each time the app comes back (from the authenticator app).
  useEffect(() => {
    let gone = false;
    const look = () =>
      void Clipboard.hasStringAsync().then(
        (has) => !gone && setCanPaste(has),
        () => {},
      );
    look();
    const sub = AppState.addEventListener("change", (now) => now === "active" && look());
    return () => {
      gone = true;
      sub.remove();
    };
  }, []);

  const run = async (method: TwoStepMethod, typed?: string) => {
    if (running.current) return;
    running.current = true;
    setBusy(method);
    setError(null);
    try {
      const refused = await verify(method, typed);
      if (!refused || refused.kind === "cancelled") return;
      // Not the code's fault (the line, or the passed check's `/me`): kept for Bekræft again.
      if (method !== "passkey" && refused.kind !== "offline") setCode("");
      setError(
        refused.message ??
          (refused.kind === "noPasskey" ? tm.noPasskey : refused.kind === "offline" ? ta.error("offline") : method === "passkey" ? tm.passkeyFailed : tm.failed),
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  // Before the server has said (a slow line): the app's code, as most will have.
  const hasApp = methods?.totp !== false;
  const hasCodes = methods?.recoveryCode !== false;
  // The recovery code's field instead of the boxes: the caller's, else this form's own (the step-up sheet).
  const [ownRecovery, setOwnRecovery] = useState(false);
  const recovery = shownRecovery ?? ownRecovery;
  const setRecovery = (on: boolean) => (onRecovery ? onRecovery(on) : setOwnRecovery(on));
  const showRecovery = recovery || !hasApp;
  const switchTo = (toRecovery: boolean) => {
    setRecovery(toRecovery);
    setCode("");
    setError(null);
  };

  /** The boxes' digits as the app's code; the field's text as a recovery code. */
  const submit = (typed: string) => {
    const read = readCode(typed, !showRecovery);
    if (read && (read.method === "totp") === !showRecovery) void run(read.method, read.code);
  };

  const change = (text: string) => {
    const typed = text.replace(/\s+/g, "");
    setCode(typed);
    setError(null);
    // The sixth digit sends (the keyboard's suggested code too); a recovery code waits for Bekræft.
    if (!showRecovery && typed.length === CODE_LENGTH) void run("totp", typed);
  };

  const paste = async () => {
    const text = (await Clipboard.getStringAsync().catch(() => "")).trim();
    if (!text) return;
    const found = codeIn(text, hasApp);
    const read = found ? readCode(found, hasApp) : null;
    // A recovery code where none is left (an old copied list) would only spend a try.
    if (!read || (read.method === "recoveryCode" && !hasCodes)) return setError(tm.pasteNoCode);
    // Either kind, wherever it was pasted: shown where it belongs, and sent.
    setRecovery(read.method === "recoveryCode");
    setCode(read.method === "totp" ? read.code : (found ?? "").replace(/\s+/g, ""));
    setError(null);
    void run(read.method, read.code);
  };

  const codeBusy = busy === "totp" || busy === "recoveryCode";
  const passkeyButton = passkey && (
    <Button
      label={busy === "passkey" ? tm.checking : tm.usePasskey(unlock)}
      icon="key-outline"
      onPress={() => void run("passkey")}
      busy={busy === "passkey"}
      disabled={busy !== null && busy !== "passkey"}
    />
  );

  return (
    <View style={styles.stack}>
      {passkeyFirst && passkeyButton}
      <View style={styles.field}>
        <FieldName style={[styles.label, { color: t.text }]}>{showRecovery ? tm.recoveryLabel : tm.appCodeLabel}</FieldName>
        {showRecovery ? (
          <TextField
            value={code}
            onChangeText={change}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            autoComplete="off"
            maxLength={24}
            returnKeyType="go"
            onSubmitEditing={() => submit(code)}
            editable={busy === null}
            accessibilityLabel={tm.recoveryLabel}
            accessibilityHint={tm.recoveryOnlyHint}
            autoFocus={!passkeyFirst}
          />
        ) : (
          <CodeBoxes
            value={code}
            onChangeText={change}
            onSubmit={() => submit(code)}
            label={tm.appCodeLabel}
            disabled={busy !== null}
            autoFocus={!passkeyFirst}
          />
        )}
        {showRecovery && <Text style={[styles.hint, { color: t.muted }]}>{tm.recoveryOnlyHint}</Text>}
        {canPaste && (
          <TextButton label={tm.paste} onPress={() => void paste()} disabled={busy !== null} hitSlop={12} style={styles.link} />
        )}
      </View>
      {error && <LiveText style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{error}</LiveText>}
      <Button
        label={codeBusy ? tm.checking : tm.confirm}
        variant={passkeyFirst ? "secondary" : "primary"}
        onPress={() => submit(code)}
        busy={codeBusy}
        disabled={!readCode(code, !showRecovery) || (busy !== null && !codeBusy)}
      />
      {hasApp && (hasCodes || showRecovery) && (
        <TextButton
          label={showRecovery ? tm.useAppCode : tm.useRecoveryCode}
          onPress={() => switchTo(!showRecovery)}
          disabled={busy !== null}
          hitSlop={12}
          style={styles.link}
        />
      )}
      {passkey && !passkeyFirst && (
        <TextButton
          label={busy === "passkey" ? tm.checking : tm.usePasskeyInstead(unlock)}
          onPress={() => void run("passkey")}
          disabled={busy !== null}
          hitSlop={12}
          style={styles.link}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  field: { gap: 4 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  hint: { fontSize: 12, lineHeight: 16 },
  error: { fontSize: 14, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, overflow: "hidden" },
  link: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
});
