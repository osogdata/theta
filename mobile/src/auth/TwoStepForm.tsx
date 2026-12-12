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
 * THE SECOND FACTOR, ASKED (OSO-2226, decision 9): the login's two-step card
 * and the step-up sheet both draw this. ONE field takes the code from the
 * authenticator app and a recovery code alike: six digits go by themselves, a
 * recovery code with Bekræft. "Sæt ind" is there only while the clipboard
 * holds text (`hasStringAsync`, which does not raise iOS's paste prompt); it
 * reads and sends. The account's passkey, when this build can use it, is a
 * link under the field, or the main button when the account has no app.
 *
 * One check at a time: a ref, not `busy`, so a second tap before the next
 * render is refused too. A refusal is said aloud (LiveText) and felt.
 */
export function TwoStepForm({
  methods,
  verify,
}: {
  methods: TwoStep["methods"] | null;
  verify: (method: TwoStepMethod, code?: string) => Promise<VerifyRefusal | null>;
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
  const submit = (typed: string) => {
    const read = readCode(typed, hasApp);
    if (read) void run(read.method, read.code);
  };

  const change = (text: string) => {
    const typed = text.replace(/\s+/g, "");
    setCode(typed);
    setError(null);
    // Six digits go by themselves (the keyboard's suggested code too); a recovery code waits for Bekræft.
    if (readCode(typed, hasApp)?.method === "totp") submit(typed);
  };

  const paste = async () => {
    const text = (await Clipboard.getStringAsync().catch(() => "")).trim();
    if (!text) return;
    const found = codeIn(text, hasApp);
    if (!found) return setError(tm.pasteNoCode);
    change(found);
    if (readCode(found, hasApp)?.method === "recoveryCode") submit(found);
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
        <FieldName style={[styles.label, { color: t.text }]}>{tm.codeLabel}</FieldName>
        <View style={styles.row}>
          <TextField
            value={code}
            onChangeText={change}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={24}
            returnKeyType="go"
            onSubmitEditing={() => submit(code)}
            editable={busy === null}
            accessibilityLabel={tm.codeLabel}
            autoFocus={!passkeyFirst}
            style={styles.input}
          />
          {canPaste && (
            <Button label={tm.paste} variant="secondary" onPress={() => void paste()} disabled={busy !== null} />
          )}
        </View>
        <Text style={[styles.hint, { color: t.muted }]}>{hasApp ? tm.codeHint : tm.recoveryOnlyHint}</Text>
      </View>
      {error && <LiveText style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{error}</LiveText>}
      <Button
        label={codeBusy ? tm.checking : tm.confirm}
        variant={passkeyFirst ? "secondary" : "primary"}
        onPress={() => submit(code)}
        busy={codeBusy}
        disabled={!readCode(code, hasApp) || (busy !== null && !codeBusy)}
      />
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
  row: { flexDirection: "row", gap: 8, alignItems: "stretch" },
  input: { flex: 1 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  hint: { fontSize: 12, lineHeight: 16 },
  error: { fontSize: 14, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, overflow: "hidden" },
  link: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
});
