import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Stack } from "expo-router";
import { useRef, useState } from "react";
import { AccessibilityInfo, Platform, Share, StyleSheet, View } from "react-native";

import { passkeysAvailable } from "../auth/passkeys";
import { TWO_STEP_KEY, type TwoStepFactor } from "../auth/twoStep";
import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useIntlTag, useT } from "../i18n";
import m from "../i18n/messages/twoStep";
import settings from "../i18n/messages/settings";
import { useShell } from "../shell/Shell";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, ListScreen, Section, ValueRow } from "../ui/List";
import { Loader } from "../ui/Loading";
import { Text } from "../ui/Text";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useTheme } from "../ui/theme";
import { useSettingsPush } from "./hooks";
import { SETUP_PATH } from "./TwoStepSetup";

const SESSIONS_KEY = ["me", "sessions"] as const;

/**
 * INDSTILLINGER › KONTO › TOTRINSBEKRÆFTELSE (OSO-2226), the web's
 * /indstillinger/konto/totrinsbekraeftelse (OSO-2225) as a native screen: the
 * status, the methods (each removable), the Reservekoder (new ones shown once,
 * copied or shared), and turning it off.
 *
 * Turning it on, and adding a method, is the setup's (TwoStepSetup.tsx): its
 * pushed screens. Removing a method, new codes and turning it off need a
 * fresh second factor: the transport's step-up sheet asks, and the call goes
 * once more.
 */
export function TwoStepScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const { dockSpace, me } = useShell();
  const push = useSettingsPush();
  const tm = useT(m);
  const ts = useT(settings);
  const t = useTheme();
  const intlTag = useIntlTag();
  const toast = useToast();
  const { confirm } = useConfirm();
  const doc = useQuery({ queryKey: TWO_STEP_KEY, queryFn: async () => (await api.twoStep()).data, staleTime: 0 });
  const data = doc.data;
  /** The ten new codes, shown once. */
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One write at a time: a second tap before the next render is refused too.
  const running = useRef(false);

  const act = async (name: string, work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (e) {
      const said = e instanceof ApiError && (e.status === 422 || e.status === 409 || e.status === 429) ? serverMessage(e, tm.failed) : tm.failed;
      setError(said);
      AccessibilityInfo.announceForAccessibility(said);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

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

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.settingsHeading }} />
      {doc.isError && <Section footer={ts.loadFailed} />}
      {data && (
        <>
          <Section footer={[tm.intro, "", data.enabled ? tm.statusOn : data.mayEnrol ? tm.statusOff : tm.notOpen, tm.mailNote].join("\n")} />
          {!data.enabled && data.mayEnrol && (
            <Section>
              <ButtonRow label={tm.turnOn} icon="shield-checkmark-outline" onPress={() => push(SETUP_PATH)} />
            </Section>
          )}
          {data.enabled && (
            <Section title={tm.methodsHeading} footer={error ?? undefined}>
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
              {passkeysAvailable() && <ButtonRow label={tm.addPasskey} icon="key-outline" onPress={() => push(`${SETUP_PATH}?trin=adgangsnoegle`)} />}
              {!data.methods.totp && <ButtonRow label={tm.addApp} icon="phone-portrait-outline" onPress={() => push(`${SETUP_PATH}?trin=app`)} />}
            </Section>
          )}
          {data.enabled && (
            <Section title={tm.recoveryHeadingSettings} footer={data.recoveryCodesLeft === 0 ? tm.recoveryNone : undefined}>
              {data.recoveryCodesLeft !== null && data.recoveryCodesLeft > 0 && <ValueRow label={tm.recoveryLeft(data.recoveryCodesLeft)} />}
              <ButtonRow label={tm.newCodes} busy={busy === "codes"} onPress={newCodes} />
            </Section>
          )}
          {data.enabled && (
            <Section>
              <ButtonRow label={tm.turnOff} destructive busy={busy === "off"} onPress={turnOff} />
            </Section>
          )}
        </>
      )}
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

