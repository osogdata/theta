import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import authMessages from "../i18n/messages/auth";
import m from "../i18n/messages/twoStep";
import { Button } from "../ui/Button";
import { LiveText } from "../ui/LiveText";
import { FieldName } from "../ui/Text";
import { TextField } from "../ui/TextField";
import { useTheme } from "../ui/theme";
import * as Haptics from "../ui/haptics";
import { CODE_LENGTH, CodeBoxes } from "./CodeBoxes";
import { passkeysAvailable } from "./passkeys";
import type { TwoStep, TwoStepMethod, VerifyRefusal } from "./twoStep";

/**
 * THE SECOND FACTOR, ASKED (OSO-2226): the login's two-step card and the
 * step-up sheet both draw this. `kind` "factor": the passkey (when the account
 * has one and this build can use it) and the authenticator app's six digits in
 * boxes; "recovery": one recovery code. `verify` asks the server and answers
 * why it did not pass; the caller moves on when it did.
 *
 * One check at a time: a ref, not `busy`, so a second tap before the next
 * render is refused too. A refusal is said aloud (LiveText) and felt.
 */
export function TwoStepForm({
  kind,
  methods,
  verify,
}: {
  kind: "factor" | "recovery";
  methods: TwoStep["methods"] | null;
  verify: (method: TwoStepMethod, code?: string) => Promise<VerifyRefusal | null>;
}) {
  const t = useTheme();
  const tm = useT(m);
  const ta = useT(authMessages);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<TwoStepMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  // Before the server has said which (an older answer, the line slow): the app's code, as most will have.
  const totp = kind === "factor" && (methods?.totp ?? true);
  const passkey = kind === "factor" && !!methods?.passkey && passkeysAvailable();

  const run = async (method: TwoStepMethod) => {
    if (running.current) return;
    if (method !== "passkey" && !code.trim()) return;
    running.current = true;
    setBusy(method);
    setError(null);
    try {
      const refused = await verify(method, method === "passkey" ? undefined : code);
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

  const errorLine = error && <LiveText style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{error}</LiveText>;
  const codeMethod: TwoStepMethod = kind === "recovery" ? "recoveryCode" : "totp";
  const ready = kind === "recovery" ? code.trim().length >= 10 : code.length === CODE_LENGTH;

  return (
    <View style={styles.stack}>
      {passkey && (
        <Button
          label={busy === "passkey" ? tm.checking : tm.usePasskey}
          icon="key-outline"
          variant={totp ? "secondary" : "primary"}
          onPress={() => void run("passkey")}
          busy={busy === "passkey"}
          disabled={busy !== null && busy !== "passkey"}
        />
      )}
      {(totp || kind === "recovery") && (
        <>
          <View style={styles.field}>
            <FieldName style={[styles.label, { color: t.text }]}>{kind === "recovery" ? tm.recoveryLabel : tm.codeLabel}</FieldName>
            {kind === "recovery" ? (
              <TextField
                value={code}
                onChangeText={(text) => {
                  setCode(text);
                  setError(null);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                maxLength={32}
                returnKeyType="go"
                onSubmitEditing={() => void run(codeMethod)}
                editable={busy === null}
                accessibilityLabel={tm.recoveryLabel}
                autoFocus
              />
            ) : (
              <CodeBoxes
                value={code}
                onChangeText={(text) => {
                  setCode(text);
                  setError(null);
                }}
                onSubmit={() => void run(codeMethod)}
                label={tm.codeLabel}
                disabled={busy !== null}
              />
            )}
          </View>
          {errorLine}
          <Button
            label={busy === codeMethod ? tm.checking : tm.confirm}
            onPress={() => void run(codeMethod)}
            busy={busy === codeMethod}
            disabled={!ready || (busy !== null && busy !== codeMethod)}
          />
        </>
      )}
      {!totp && kind === "factor" && errorLine}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  field: { gap: 4 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  error: { fontSize: 14, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, overflow: "hidden" },
});
