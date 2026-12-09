import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useState } from "react";
import { AccessibilityInfo, Alert } from "react-native";

import { useAuthMaybe } from "../auth/AuthProvider";
import { serverMessage } from "../comments/hooks";
import { ExperimentsSection } from "../experiments/news/NewsSettings";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import m from "../i18n/messages/settings";
import twoStepMessages from "../i18n/messages/twoStep";
import { TWO_STEP_KEY } from "../auth/twoStep";
import { SettingsTabs } from "./SettingsTabs";
import { useShell } from "../shell/Shell";
import { ButtonRow, CheckRow, FieldRow, ListScreen, NavRow, Section, ValueRow } from "../ui/List";
import { Loader } from "../ui/Loading";
import { useSaveHeader } from "../ui/useSaveHeader";
import { useSettingsPush } from "./hooks";
import { passwordReady } from "./logic";

/**
 * Konto (next-app/app/indstillinger/konto/page.tsx): read-only profile facts,
 * the password and the account's deletion; for someone granted an experiment
 * the app has, its switch (the web's /indstillinger/eksperimentelt, OSO-1075).
 */
export function AccountScreen() {
  const { dockSpace, me, openPath } = useShell();
  const push = useSettingsPush();
  const tm = useT(m);
  const tt = useT(twoStepMessages);
  const api = useApi();
  // Before THETA_TWO_STEP_FROM only staff may turn it on, and members see nothing of it (D13).
  const twoStep = useQuery({ queryKey: TWO_STEP_KEY, queryFn: async () => (await api.twoStep()).data, enabled: !!me });
  const offered = !!twoStep.data && (twoStep.data.mayEnrol || twoStep.data.enabled);
  if (!me) return null;
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.title }} />
      <SettingsTabs active="konto" />
      <Section title={tm.profileHeading}>
        {/* The name is edited on the profile, in its card, as on the web: your profile, editing. */}
        <NavRow label={tm.name} value={me.name ?? ""} accessibilityHint={tm.editName} onPress={() => openPath(`/profil/${me.id}?rediger=1`)} />
        <NavRow label={tm.email} value={me.email} accessibilityHint={tm.changeEmail} onPress={() => push("/indstillinger/email")} />
        <ValueRow label={tm.userId} value={String(me.id)} />
      </Section>
      <Section title={tm.security}>
        <NavRow label={me.hasPassword === false ? tm.choosePassword : tm.changePassword} onPress={() => push("/indstillinger/adgangskode")} />
        {/* OSO-2226: the web's two rows, back in Sikkerhed. */}
        {offered && <NavRow label={tt.settingsHeading} onPress={() => push("/indstillinger/totrinsbekraeftelse")} />}
        <NavRow label={tt.sessionsHeading} onPress={() => push("/indstillinger/sessioner")} />
      </Section>
      <ExperimentsSection />
      <Section title={tm.dangerZone} footer={tm.deleteAccountHint}>
        <NavRow label={tm.deleteAccount} onPress={() => push("/indstillinger/slet-konto")} />
      </Section>
    </ListScreen>
  );
}

/**
 * Skift adgangskode — the web's PasswordModal as a pushed form (§0.3: Skift in
 * the header). The confirmation never leaves the phone; the server revokes
 * every OTHER session and keeps this one, so the app stays signed in. An
 * account with no password (OSO-1081) CHOOSES one, with a code mailed to its
 * own address in place of the current password: the session alone must not.
 */
export function PasswordScreen() {
  const api = useApi();
  const auth = useAuthMaybe();
  const { dockSpace, me } = useShell();
  const tm = useT(m);
  // An older server omits the field; its accounts all have a password.
  const hasPassword = me?.hasPassword !== false;
  const [current, setCurrent] = useState("");
  const [code, setCode] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = again.length > 0 && next !== again;
  const proof = hasPassword ? current : code.trim();

  const onSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.changePassword(hasPassword ? { currentPassword: current } : { emailCode: proof }, next);
      Alert.alert(hasPassword ? tm.passwordChanged : tm.passwordChosen, tm.passwordChangedBody);
      if (!hasPassword) auth?.refreshMe();
      close();
    } catch (e) {
      // A wrong current password is a field-level 422, not a 401 (which would sign out).
      const wrong = hasPassword ? tm.checkCurrent : tm.checkCode;
      setError(e instanceof ApiError && e.status === 422 ? serverMessage(e, wrong) : tm.changeFailed);
    } finally {
      setSaving(false);
    }
  };

  const { close } = useSaveHeader({
    dirty: !!(current || next || again),
    valid: passwordReady(proof, next, again),
    saving,
    onSave,
    label: hasPassword ? tm.change : tm.choose,
  });

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: hasPassword ? tm.changePassword : tm.choosePassword }} />
      {!hasPassword && (
        <>
          <Section footer={tm.choosePasswordIntro} />
          <AccountCodeSection intro={tm.passwordCodeIntro(me?.email ?? "")} code={code} onCode={setCode} />
        </>
      )}
      <Section footer={error ?? undefined}>
        {hasPassword && (
          <FieldRow
            label={tm.current}
            placeholder={tm.currentPlaceholder}
            value={current}
            onChangeText={setCurrent}
            secureTextEntry
            sending={saving}
            textContentType="password"
            autoComplete="current-password"
            autoFocus
          />
        )}
        <FieldRow
          label={tm.new}
          placeholder={tm.newPlaceholder}
          value={next}
          onChangeText={setNext}
          secureTextEntry
          sending={saving}
          textContentType="newPassword"
          autoComplete="new-password"
        />
        <FieldRow
          label={tm.confirmNew}
          placeholder={tm.confirmPlaceholder}
          value={again}
          onChangeText={setAgain}
          secureTextEntry
          sending={saving}
          textContentType="newPassword"
          autoComplete="new-password"
          error={mismatch ? tm.mismatch : null}
          errorQuietOnIos
        />
      </Section>
    </ListScreen>
  );
}

/**
 * Skift e-mailadresse (OSO-902) — the web's EmailChangeModal as a pushed form:
 * the new address (header "Send kode"), then the code mailed to it (header
 * "Skift"). Nothing changes until the code is back; the server's sentence is
 * shown for a wrong code and for a taken address, which only the confirm says.
 * The ask carries the CURRENT owner's proof (OSO-1081): the password, or for an
 * account with none a code to the current address.
 */
export function EmailScreen() {
  const api = useApi();
  const auth = useAuthMaybe();
  const { dockSpace, me } = useShell();
  const tm = useT(m);
  const hasPassword = me?.hasPassword !== false;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [proofCode, setProofCode] = useState("");
  const proof = hasPassword ? password : proofCode.trim();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSave = async () => {
    setSaving(true);
    setError(null);
    try {
      if (!sentTo) {
        await api.requestEmailChange(email.trim(), hasPassword ? { currentPassword: password } : { emailCode: proof });
        setSentTo(email.trim());
      } else {
        await api.confirmEmailChange(code);
        auth?.refreshMe();
        Alert.alert(tm.emailChanged);
        close();
      }
    } catch (e) {
      setError(serverMessage(e, tm.emailChangeFailed));
    } finally {
      setSaving(false);
    }
  };

  const { close } = useSaveHeader({
    dirty: !!email,
    valid: sentTo ? code.trim().length > 0 : email.includes("@") && proof.length > 0,
    saving,
    onSave,
    label: sentTo ? tm.change : tm.sendCode,
  });

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.changeEmail }} />
      <Section footer={error ?? (sentTo ? tm.emailCodeSent(sentTo) : tm.emailIntro)}>
        {sentTo ? (
          <FieldRow
            key="code"
            label={tm.emailCode}
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={32}
            autoFocus
          />
        ) : (
          <FieldRow
            key="email"
            label={tm.newEmail}
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={320}
            autoFocus
          />
        )}
      </Section>
      {!sentTo &&
        (hasPassword ? (
          <Section>
            <FieldRow
              label={tm.current}
              placeholder={tm.currentPlaceholder}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              sending={saving}
              textContentType="password"
              autoComplete="current-password"
            />
          </Section>
        ) : (
          <AccountCodeSection
            intro={tm.emailProofIntro(me?.email ?? "")}
            sendLabel={tm.sendProofCode}
            code={proofCode}
            onCode={setProofCode}
          />
        ))}
    </ListScreen>
  );
}

/**
 * Slet konto — the web's DeleteAccountDialog as a pushed screen (OSO-692):
 * what goes (GET /me/deletion-preview, never cached), the last-site-admin
 * refusal up front, and the password the server checks. The groups the member
 * is the only admin of go too: named, each opening the group so another admin
 * can be chosen instead, and the delete waits for a tick on the list as
 * drawn. The button is never greyed out for what is missing: pressed early,
 * it names the missing tick or proof under its row and says it aloud. On success the session is gone server-side; the app forgets its
 * copy and says so on the login screen. An account with no password
 * (OSO-1081) confirms with a code mailed to its own address
 * (`AccountCodeSection`), then the same delete button.
 */
export function DeleteAccountScreen() {
  const api = useApi();
  const auth = useAuthMaybe();
  const { openPath, dockSpace, me } = useShell();
  const tm = useT(m);
  const hasPassword = me?.hasPassword !== false;
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery({ queryKey: ["me", "deletionPreview"], queryFn: async () => (await api.deletionPreview()).data, staleTime: 0, gcTime: 0 });
  const [confirmedGroups, setConfirmedGroups] = useState<string | null>(null);
  const data = preview.data;
  const blocked = !!data?.lastSiteAdmin;
  const groups = data?.soleAdminGroups ?? [];
  const groupsKey = groups.map((g) => g.id).join(",");
  const groupsConfirmed = groups.length === 0 || confirmedGroups === groupsKey;
  const proof = hasPassword ? password : code.trim();
  const [missing, setMissing] = useState<"groups" | "proof" | null>(null);
  // Shown only while still true, so ticking the row or typing clears it.
  const groupsMissing = missing === "groups" && !groupsConfirmed;
  const proofMissing = missing === "proof" && proof.length === 0;

  const remove = async () => {
    if (!groupsConfirmed || proof.length === 0) {
      setMissing(groupsConfirmed ? "proof" : "groups");
      AccessibilityInfo.announceForAccessibility(
        !groupsConfirmed ? tm.confirmGroupsFirst(groups.length) : hasPassword ? tm.enterPassword : tm.enterCode,
      );
      return;
    }
    setMissing(null);
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(
        hasPassword ? { currentPassword: password } : { emailCode: code.trim() },
        groups.length > 0 ? groups.map((g) => g.id) : undefined,
      );
      auth?.accountDeleted();
    } catch (e) {
      const wrong = hasPassword ? tm.checkPassword : tm.checkCode;
      setError(e instanceof ApiError && e.status === 422 ? serverMessage(e, wrong) : serverMessage(e, tm.deleteFailed));
      // A group became the member's alone after the list was drawn: show the new one.
      if (e instanceof ApiError && e.status === 409) void preview.refetch();
      setBusy(false);
    }
  };

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.deleteTitle }} />
      {preview.isLoading && <Loader fill={false} label={tm.loading} />}
      {preview.isError && <Section footer={tm.loadFailed} />}
      {data && blocked && (
        <>
          <Section footer={tm.blocked} />
          <Section footer={tm.lastSiteAdmin} />
        </>
      )}
      {data && !blocked && (
        <>
          <Section
            footer={[
              tm.immediate,
              "",
              `• ${tm.postsAndMessages(data.posts, data.messages)}`,
              `• ${tm.documentsAndEvents(data.documents, data.events)}`,
              `• ${tm.filesRemoved}`,
            ].join("\n")}
          />
          {groups.length > 0 && (
            <>
              <Section title={tm.groupsDeleted(groups.length)} footer={tm.soleAdminDeleted} />
              <Section>
                {groups.map((g) => (
                  <NavRow key={g.id} label={g.name} onPress={() => openPath(`/grupper/${encodeURIComponent(g.slug)}`)} />
                ))}
              </Section>
              <Section footer={groupsMissing ? tm.confirmGroupsFirst(groups.length) : undefined}>
                <CheckRow
                  label={tm.confirmGroupsDeleted(groups.length)}
                  checked={groupsConfirmed}
                  onPress={() => setConfirmedGroups(groupsConfirmed ? null : groupsKey)}
                />
              </Section>
            </>
          )}
          {hasPassword ? (
            <Section footer={error ?? (proofMissing ? tm.enterPassword : undefined)}>
              <FieldRow
                label={tm.confirmPassword}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                sending={busy}
                textContentType="password"
                autoComplete="current-password"
              />
            </Section>
          ) : (
            <AccountCodeSection intro={tm.deletionCodeIntro(me?.email ?? "")} code={code} onCode={setCode} error={error ?? (proofMissing ? tm.enterCode : null)} />
          )}
          <Section>
            <ButtonRow
              label={busy ? tm.deleting : tm.deleteMyAccount}
              destructive
              busy={busy}
              onPress={remove}
            />
          </Section>
        </>
      )}
    </ListScreen>
  );
}

/**
 * THE OWNER'S PROOF FOR AN ACCOUNT WITH NO PASSWORD (OSO-1081), the web's
 * AccountCodeField: "Send kode" mails a code to the account's own address
 * (POST /me/account-code), then the field for it and "Send igen". Choosing a
 * first password, deleting the account and changing its address each take it
 * in place of the password, and the act the screen saves spends it.
 */
export function AccountCodeSection({ intro, sendLabel, code, onCode, error }: {
  intro: string;
  sendLabel?: string;
  code: string;
  onCode: (code: string) => void;
  /** The screen's own failure, shown here when this section is where it is about. */
  error?: string | null;
}) {
  const api = useApi();
  const { me } = useShell();
  const tm = useT(m);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const send = async () => {
    setSending(true);
    setFailed(null);
    try {
      await api.requestAccountCode();
      setSent(true);
      onCode("");
    } catch (e) {
      setFailed(serverMessage(e, tm.sendCodeFailed));
    } finally {
      setSending(false);
    }
  };

  if (!sent) {
    return (
      <Section footer={failed ?? error ?? intro}>
        <ButtonRow label={sending ? tm.sendingCode : (sendLabel ?? tm.sendCode)} busy={sending} onPress={send} />
      </Section>
    );
  }
  return (
    <Section footer={failed ?? error ?? tm.emailCodeSent(me?.email ?? "")}>
      <FieldRow
        label={tm.proofCode}
        value={code}
        onChangeText={onCode}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={32}
        autoFocus
      />
      <ButtonRow label={sending ? tm.sendingCode : tm.sendAgain} busy={sending} onPress={send} />
    </Section>
  );
}
