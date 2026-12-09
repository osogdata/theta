import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import * as Device from "expo-device";
import { Stack } from "expo-router";
import { useRef, useState } from "react";
import { AccessibilityInfo, Alert, Linking, Platform, Share, StyleSheet, View } from "react-native";

import { makePasskey, passkeysAvailable } from "../auth/passkeys";
import { TWO_STEP_KEY, type TwoStepFactor } from "../auth/twoStep";
import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useIntlTag, useT } from "../i18n";
import m from "../i18n/messages/twoStep";
import settings from "../i18n/messages/settings";
import { useShell } from "../shell/Shell";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, FieldRow, ListScreen, Section, ValueRow } from "../ui/List";
import { Loader } from "../ui/Loading";
import { QrSheet } from "../ui/QrSheet";
import { Text } from "../ui/Text";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useTheme } from "../ui/theme";
import type { AccountProof, FactorAdded } from "./api";
import { AccountCodeSection } from "./AccountScreens";

const SESSIONS_KEY = ["me", "sessions"] as const;
/** How long issued passkey options are tried again: under the server's five minutes. */
const OPTIONS_FRESH_MS = 4.5 * 60 * 1000;

/**
 * INDSTILLINGER › KONTO › TOTRINSBEKRÆFTELSE (OSO-2226), the web's
 * /indstillinger/konto/totrinsbekraeftelse (OSO-2225) as a native screen: the
 * status, the methods (each removable), adding an Adgangsnøgle (the phone's
 * own) or a Godkendelsesapp, the Reservekoder (shown once, copied or shared),
 * and turning it off.
 *
 * A Godkendelsesapp on this phone takes Theta straight from the `otpauth://`
 * link ("Åbn i godkendelsesapp"); one on another device scans the QR code; the
 * key can be typed in by hand. The FIRST method turns two-step on, so it
 * proves the account first, as Skift adgangskode does (the password, or a
 * mailed code for an account with none). Removing a method, new codes and
 * turning it off need a fresh second factor: the transport's step-up sheet
 * asks, and the call goes once more.
 */
export function TwoStepScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const { dockSpace, me } = useShell();
  const tm = useT(m);
  const ts = useT(settings);
  const t = useTheme();
  const intlTag = useIntlTag();
  const toast = useToast();
  const { confirm } = useConfirm();
  const doc = useQuery({ queryKey: TWO_STEP_KEY, queryFn: async () => (await api.twoStep()).data, staleTime: 0 });
  const data = doc.data;
  const hasPassword = me?.hasPassword !== false;

  /** What is being added: the app's setup (its secret and token), or a passkey waiting for the account's proof. */
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string; enrolment: string } | null>(null);
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [proofCode, setProofCode] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  /** The ten codes, shown once: after turning it on, or after making new ones. */
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The app's setup refused (a wrong code, a wrong password): shown and said at the code field. */
  const [codeError, setCodeError] = useState<string | null>(null);
  // One write at a time: a second tap before the next render is refused too.
  const running = useRef(false);

  const first = !data?.enabled;
  const proof: AccountProof | undefined = !first ? undefined : hasPassword ? { currentPassword: password } : { emailCode: proofCode.trim() };
  const proofReady = !first || (hasPassword ? password.length > 0 : proofCode.trim().length > 0);

  /** `at`: where the refusal is shown instead of the footer (a field, which says it itself). */
  const act = async (name: string, work: () => Promise<void>, at?: (said: string | null) => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(name);
    setError(null);
    at?.(null);
    try {
      await work();
    } catch (e) {
      const said = e instanceof ApiError && (e.status === 422 || e.status === 409 || e.status === 429) ? serverMessage(e, tm.failed) : tm.failed;
      if (at) return at(said);
      setError(said);
      AccessibilityInfo.announceForAccessibility(said);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const added = (res: FactorAdded) => {
    setSetup(null);
    setAddingPasskey(false);
    setCode("");
    setPassword("");
    setProofCode("");
    if (res.recoveryCodes) setCodes(res.recoveryCodes);
    void qc.invalidateQueries({ queryKey: TWO_STEP_KEY });
  };

  const startApp = () =>
    act("startApp", async () => {
      setAddingPasskey(false);
      setSetup((await api.startTotp()).data);
    });

  const confirmApp = () =>
    act(
      "confirmApp",
      async () => {
        if (!setup) return;
        added((await api.confirmTotp(setup.enrolment, code.trim(), proof)).data);
      },
      setCodeError,
    );

  /**
   * The passkey options issued, and when: the proof went with them (a mailed
   * code is spent by it), so a sheet closed without a passkey tries again on
   * the same options while their challenge lives (five minutes on the server).
   */
  const issued = useRef<{ options: unknown; at: number; first: boolean; code: string } | null>(null);

  const addPasskey = () =>
    act("passkey", async () => {
      const kept = issued.current;
      // Only options made for the same case: a first passkey's carry the proof, a later one's do not.
      let options = kept && kept.first === first && Date.now() - kept.at < OPTIONS_FRESH_MS ? kept.options : null;
      if (!options) {
        issued.current = null;
        // The mailed code went with options that are now too old, and it is still the one typed: a new one is needed.
        if (kept && kept.first && first && !hasPassword && proofCode.trim() === kept.code) {
          setProofCode("");
          setError(tm.codeUsed);
          AccessibilityInfo.announceForAccessibility(tm.codeUsed);
          return;
        }
        // The account's proof first: the phone makes no passkey the server would then refuse.
        options = (await api.passkeyOptions(proof)).data;
        issued.current = { options, at: Date.now(), first, code: first && !hasPassword ? proofCode.trim() : "" };
      }
      const made = await makePasskey(options);
      if ("error" in made) {
        if (made.error !== "cancelled") throw new Error(made.error);
        return;
      }
      // The save spends the challenge, whatever it answers.
      issued.current = null;
      added((await api.addPasskey(made.credential, Device.modelName ?? undefined)).data);
    });

  const remove = (f: TwoStepFactor) =>
    confirm(tm.removeTitle(f.name), (data?.factors.length ?? 0) <= 1 ? tm.removeLastBody : tm.removeBody, tm.remove, () =>
      void act(`remove-${f.id}`, async () => {
        await api.removeTwoStepFactor(f.id);
        await qc.invalidateQueries({ queryKey: TWO_STEP_KEY });
      }),
    );

  const newCodes = () =>
    confirm(tm.newCodesTitle, tm.newCodesBody, tm.newCodesConfirm, () =>
      void act("codes", async () => {
        setCodes((await api.newRecoveryCodes()).data.recoveryCodes);
        await qc.invalidateQueries({ queryKey: TWO_STEP_KEY });
      }),
    );

  const turnOff = () =>
    confirm(tm.turnOffTitle, tm.turnOffBody, tm.turnOffConfirm, () =>
      void act("off", async () => {
        await api.turnOffTwoStep();
        await qc.invalidateQueries({ queryKey: TWO_STEP_KEY });
      }),
    );

  const copy = (text: string) =>
    void Clipboard.setStringAsync(text).then(
      () => SYSTEM_SAYS_COPIED || toast(tm.copied),
      () => {},
    );

  const date = (iso: string) => new Date(iso).toLocaleDateString(intlTag, { day: "numeric", month: "short", year: "numeric" });

  if (doc.isLoading) return <Loader label={ts.loading} />;

  // The codes first and alone: they are shown once, and nothing else should pull the eye away.
  if (codes) {
    const text = `${tm.codesFile(me?.email ?? "")}\n${codes.join("\n")}\n`;
    return (
      <ListScreen dockSpace={dockSpace}>
        <Stack.Screen options={{ title: tm.codesTitle }} />
        <Section footer={tm.codesIntro}>
          <View style={styles.codes} accessible accessibilityLabel={codes.join(", ")}>
            {codes.map((c) => (
              <Text key={c} selectable style={[styles.code, { color: t.text }]}>
                {c}
              </Text>
            ))}
          </View>
        </Section>
        <Section>
          <ButtonRow label={tm.copyCodes} icon="copy-outline" onPress={() => copy(text)} />
          <ButtonRow label={tm.shareCodes} icon={Platform.OS === "ios" ? "share-outline" : "share-social-outline"} onPress={() => void Share.share({ message: text }).catch(() => {})} />
          <ButtonRow label={tm.codesDone} onPress={() => setCodes(null)} />
        </Section>
      </ListScreen>
    );
  }

  const proofSection = first && (setup || addingPasskey) && (
    hasPassword ? (
      <Section footer={tm.proofPassword}>
        <FieldRow label={tm.passwordLabel} value={password} onChangeText={setPassword} secureTextEntry sending={busy !== null} textContentType="password" autoComplete="current-password" />
      </Section>
    ) : (
      <AccountCodeSection intro={tm.proofCode} code={proofCode} onCode={setProofCode} />
    )
  );

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.settingsHeading }} />
      {doc.isError && <Section footer={ts.loadFailed} />}
      {data && (
        <>
          <Section footer={[tm.intro, "", data.enabled ? tm.statusOn : data.mayEnrol ? tm.statusOff : tm.notOpen, tm.mailNote].join("\n")} />
          {data.factors.length > 0 && (
            <Section title={tm.methodsHeading}>
              {data.factors.map((f) => (
                <View key={f.id}>
                  <ValueRow
                    label={f.name}
                    value={(f.kind === "passkey" ? tm.kindPasskey : tm.kindTotp) === f.name ? undefined : f.kind === "passkey" ? tm.kindPasskey : tm.kindTotp}
                    hint={[tm.added(date(f.createdAt)), f.lastUsedAt ? tm.lastUsed(date(f.lastUsedAt)) : tm.neverUsed].join(" · ")}
                  />
                  <ButtonRow label={tm.removeLabel(f.name)} destructive busy={busy === `remove-${f.id}`} onPress={() => remove(f)} />
                </View>
              ))}
            </Section>
          )}
          {data.mayEnrol && !setup && !addingPasskey && (
            <Section footer={error ?? undefined}>
              {passkeysAvailable() && (
                <ButtonRow label={tm.addPasskey} icon="key-outline" busy={busy === "passkey"} onPress={first ? () => setAddingPasskey(true) : () => void addPasskey()} />
              )}
              {!data.methods.totp && <ButtonRow label={tm.addApp} icon="phone-portrait-outline" busy={busy === "startApp"} onPress={() => void startApp()} />}
            </Section>
          )}
          {addingPasskey && (
            <>
              {proofSection}
              <Section footer={error ?? undefined}>
                <ButtonRow label={busy === "passkey" ? tm.saving : tm.enable} busy={busy === "passkey"} disabled={!proofReady} onPress={() => void addPasskey()} />
                <ButtonRow label={tm.cancel} onPress={() => setAddingPasskey(false)} />
              </Section>
            </>
          )}
          {setup && (
            <>
              <Section title={tm.setupTitle}>
                <ButtonRow
                  label={tm.openInApp}
                  icon="open-outline"
                  accessibilityHint={tm.openInAppHint}
                  onPress={() => void Linking.openURL(setup.otpauthUri).catch(() => Alert.alert(tm.noAppFound))}
                />
                <ButtonRow label={tm.showQr} icon="qr-code-outline" accessibilityHint={tm.showQrHint} onPress={() => setQr(setup.otpauthUri)} />
              </Section>
              <Section title={tm.setupKey}>
                <ValueRow label={setup.secret.replace(/(.{4})/g, "$1 ").trim()} />
                <ButtonRow label={tm.copyKey} icon="copy-outline" onPress={() => copy(setup.secret)} />
              </Section>
              <Section footer={tm.setupCode}>
                <FieldRow
                  label={tm.codeLabel}
                  value={code}
                  onChangeText={(v) => {
                    setCode(v.replace(/\D/g, "").slice(0, 6));
                    setCodeError(null);
                  }}
                  error={codeError}
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="one-time-code"
                  maxLength={6}
                />
              </Section>
              {proofSection}
              <Section>
                <ButtonRow
                  label={busy === "confirmApp" ? tm.saving : first ? tm.enable : tm.add}
                  busy={busy === "confirmApp"}
                  disabled={code.length !== 6 || !proofReady}
                  onPress={() => void confirmApp()}
                />
                <ButtonRow
                  label={tm.cancel}
                  onPress={() => {
                    setSetup(null);
                    setCodeError(null);
                  }}
                />
              </Section>
            </>
          )}
          {data.enabled && (
            <Section title={tm.recoveryHeadingSettings} footer={data.recoveryCodesLeft === 0 ? tm.recoveryNone : undefined}>
              {data.recoveryCodesLeft !== null && data.recoveryCodesLeft > 0 && <ValueRow label={tm.recoveryLeft(data.recoveryCodesLeft)} />}
              <ButtonRow label={tm.newCodes} busy={busy === "codes"} onPress={newCodes} />
            </Section>
          )}
          {data.enabled && (
            <Section footer={setup || addingPasskey ? undefined : (error ?? undefined)}>
              <ButtonRow label={tm.turnOff} destructive busy={busy === "off"} onPress={turnOff} />
            </Section>
          )}
        </>
      )}
      <QrSheet url={qr} name={tm.setupTitle} onClose={() => setQr(null)} />
    </ListScreen>
  );
}

/** "Theta-appen (iOS)", "Chrome på Android": what a person recognises, from the raw User-Agent the server keeps. */
function deviceName(ua: string | null, tm: (typeof m)["da"]): string {
  if (!ua) return tm.unknownDevice;
  if (/^Theta-app\//.test(ua)) return `${tm.app} (${/\bios\b/i.test(ua) ? "iOS" : /android/i.test(ua) ? "Android" : "?"})`;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  const system = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  if (browser && system) return tm.browserOn(browser, system);
  return browser ?? system ?? tm.unknownDevice;
}

/**
 * INDSTILLINGER › KONTO › AKTIVE SESSIONER (OSO-2226, spec D11), the web's
 * /indstillinger/konto/sessioner: where the account is signed in, "Log ud" on
 * each, and "Log ud alle andre steder" (this phone stays signed in).
 */
export function SessionsScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const { dockSpace } = useShell();
  const tm = useT(m);
  const ts = useT(settings);
  const intlTag = useIntlTag();
  const toast = useToast();
  const { confirm, sayFailed } = useConfirm();
  const list = useQuery({ queryKey: SESSIONS_KEY, queryFn: async () => (await api.sessions()).data, staleTime: 0 });
  const [busy, setBusy] = useState<number | "others" | null>(null);
  const when = (iso: string) => new Date(iso).toLocaleString(intlTag, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  const signOut = async (which: number | "others") => {
    if (busy !== null) return;
    setBusy(which);
    try {
      if (which === "others") await api.revokeOtherSessions();
      else await api.revokeSession(which);
      toast(which === "others" ? tm.signedOutOthers : tm.signedOutOne);
      await qc.invalidateQueries({ queryKey: SESSIONS_KEY });
    } catch {
      sayFailed(tm.failed);
    } finally {
      setBusy(null);
    }
  };

  const rows = list.data ?? [];
  const others = rows.filter((s) => !s.isCurrent);
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.sessionsHeading }} />
      <Section footer={tm.sessionsIntro} />
      {list.isLoading && <Loader fill={false} label={ts.loading} />}
      {list.isError && <Section footer={ts.loadFailed} />}
      {rows.map((s) => {
        const device = deviceName(s.userAgent, tm);
        return (
          <Section key={s.id}>
            <ValueRow
              label={device}
              value={s.isCurrent ? tm.thisDevice : undefined}
              hint={[s.lastSeenAt ? tm.lastSeen(when(s.lastSeenAt)) : null, tm.signedInAt(when(s.createdAt)), s.ipAddress ? tm.ipAddress(s.ipAddress) : null].filter(Boolean).join(" · ")}
            />
            {!s.isCurrent && s.can.revoke && (
              <ButtonRow
                label={tm.signOut}
                accessibilityHint={tm.signOutLabel(device)}
                destructive
                busy={busy === s.id}
                onPress={() => void signOut(s.id)}
              />
            )}
          </Section>
        );
      })}
      {others.length > 0 && (
        <Section>
          <ButtonRow
            label={tm.signOutOthers}
            destructive
            busy={busy === "others"}
            onPress={() => confirm(tm.signOutOthersTitle, tm.signOutOthersBody, tm.signOutOthers, () => void signOut("others"))}
          />
        </Section>
      )}
    </ListScreen>
  );
}

const styles = StyleSheet.create({
  codes: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  code: { width: "45%", fontSize: 17, lineHeight: 24, fontVariant: ["tabular-nums"], fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
});

