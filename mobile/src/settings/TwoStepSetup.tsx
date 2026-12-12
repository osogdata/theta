import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import * as Device from "expo-device";
import { Image } from "expo-image";
import { Stack, useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, BackHandler, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuthMaybe } from "../auth/AuthProvider";
import { biometry, makePasskey, passkeysAvailable, type Biometry } from "../auth/passkeys";
import { offerAfterSignIn, offerSettled, TWO_STEP_KEY, useOfferDue, type TwoStep } from "../auth/twoStep";
import { serverMessage } from "../comments/hooks";
import { FormScroll } from "../dm/keyboard";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import settings from "../i18n/messages/settings";
import m from "../i18n/messages/twoStep";
import * as Application from "expo-application";
import { stackHref } from "../shell/routes";
import { useShell } from "../shell/Shell";
import { StackTabContext } from "../shell/WebScreen";
import { AppModal } from "../ui/AppModal";
import { Button } from "../ui/Button";
import { Ionicons } from "../ui/icons";
import { LiveText } from "../ui/LiveText";
import { Loader } from "../ui/Loading";
import { FieldName, Text } from "../ui/Text";
import { TextButton } from "../ui/TextButton";
import { TextField } from "../ui/TextField";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useTheme } from "../ui/theme";
import type { AccountProof, FactorAdded } from "./api";

const wordmark = require("../../assets/wordmark.png");

/**
 * SLÅ TOTRINSBEKRÆFTELSE TIL (OSO-2226; the setup UX of 2026-12-10, decisions
 * 1-7): a wizard of pushed screens in the sign-in steps' look, one thing on
 * each, the web's /indstillinger/totrinsbekraeftelse/opsaet.
 *
 *   (Er det dig?)  only when the session signed in 15+ minutes ago (`setupProofRequired`)
 *   Trin 1 af 2    a passkey, named by the phone's way in ("Brug Face ID"), when the
 *                  phone can make one; else, or by "Brug en godkendelsesapp i stedet",
 *                  the authenticator app (the `otpauth://` link, "Vis nøglen", the code)
 *   Trin 2 af 2    the recovery codes, "Jeg har gemt koderne …", and "Slå … til":
 *                  only that press turns two-step on (`POST /me/two-step/activate`)
 *   Færdig         what it now has, and "Tilføj en metode mere"
 *
 * The same route with `?trin=` is each screen (`adgangsnoegle`, `app`, `2`,
 * `faerdig`); without it, the first: the proof or Trin 1. With two-step on
 * already (Indstillinger's "Tilføj …", Færdig's "Tilføj en metode") a method's
 * screen adds it at once and goes back.
 */
export const SETUP_PATH = "/indstillinger/totrinsbekraeftelse/opsaet";
/** The wizard's route name in a tab's stack (DOCKLESS_SCREENS, and finding its first screen). */
const SETUP_ROUTE = "indstillinger/totrinsbekraeftelse/opsaet";
type Step = "adgangsnoegle" | "app" | "2" | "faerdig";
/** How long issued passkey options are tried again: under the server's five minutes. */
const OPTIONS_FRESH_MS = 4.5 * 60 * 1000;

/* ── what the screens hand on: the proof, the codes. Emptied when the wizard's first screen goes. ── */

type SetupState = {
  /**
   * "Er det dig?"'s answer, sent until a call accepts it: the server then counts
   * the session as proven for 15 minutes, and `{}` goes from there on.
   */
  proof: AccountProof | undefined;
  /**
   * The server asked for the proof (again): the first screen is "Er det dig?" for the
   * wizard's life. Never back to false: a first screen that turned into Trin 1 would
   * start a new setup, and the server would drop the method waiting on Trin 2.
   */
  proofAsked: boolean;
  /** Why, when the proof sent was refused; null when it was asked for anew (the 15 minutes passed). */
  proofError: string | null;
  /** The authenticator app's secret and setup token, kept while the token lives: a proof asked again does not lose what the app holds. */
  totp: { setup: TotpSetup; at: number; userId: number } | null;
  /** The ten codes the first method answered, for Trin 2. */
  codes: string[] | null;
  /** The method's screen a proof was refused on: "Er det dig?" goes back to it. */
  refusedOn: "adgangsnoegle" | "app" | null;
};
const EMPTY: SetupState = { proof: undefined, proofAsked: false, proofError: null, totp: null, codes: null, refusedOn: null };
/** How long a setup token is used: under the server's 15 minutes. */
const ENROLMENT_FRESH_MS = 14 * 60 * 1000;
let setup = EMPTY;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
function patchSetup(patch: Partial<SetupState>) {
  setup = { ...setup, ...patch };
  listeners.forEach((l) => l());
}
const useSetup = () => useSyncExternalStore(subscribe, () => setup);

function useTwoStepDoc() {
  const api = useApi();
  return useQuery({ queryKey: TWO_STEP_KEY, queryFn: async () => (await api.twoStep()).data, staleTime: 0 });
}

/** Moving between the wizard's screens on the stack it was opened on. */
function useSetupNav() {
  const router = useRouter();
  const tab = useContext(StackTabContext);
  const navigation = useNavigation();
  const href = (step: Step) => stackHref(tab, `${SETUP_PATH}?trin=${step}`) as never;
  /** How many screens are above the wizard's first one. */
  const aboveFirst = () => {
    const routes = navigation.getState()?.routes ?? [];
    const first = routes.findIndex((r) => r.name === SETUP_ROUTE);
    return first < 0 ? 0 : routes.length - 1 - first;
  };
  return {
    push: (step: Step) => router.push(href(step)),
    replace: (step: Step) => router.replace(href(step)),
    /** Back to the first screen (the proof asked again). */
    toFirst: () => {
      const n = aboveFirst();
      if (n > 0) router.dismiss(n);
    },
    /** Out of the wizard, to where it was opened from. */
    leave: () => {
      const n = aboveFirst() + 1;
      if (router.canDismiss()) router.dismiss(n);
      else router.back();
    },
    back: () => router.back(),
  };
}

/** The proof's refusal (`422` on `currentPassword` or `emailCode`), as opposed to the method's own. */
function proofRefusal(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.status !== 422) return null;
  const path = (e.body as { error?: { fields?: { path?: string }[] } } | null)?.error?.fields?.[0]?.path;
  return path === "currentPassword" || path === "emailCode" ? serverMessage(e, "") : null;
}

/**
 * One write at a time (a ref: a second tap before the next render is refused
 * too), its refusal shown (and said, by ErrorLine's LiveText). A refused proof
 * goes back to "Er det dig?": with the server's reason when a proof was sent,
 * without one when `{}` was (the session's 15 proven minutes ran out).
 */
/** `on`: the method's screen this is, for the way back after "Er det dig?". */
const DEV_BUILD = Application.applicationId?.endsWith(".dev") ?? false;

function useStep(on?: "adgangsnoegle" | "app") {
  const tm = useT(m);
  const qc = useQueryClient();
  const nav = useSetupNav();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const act = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      const refused = proofRefusal(e);
      if (refused !== null) {
        patchSetup({ proof: undefined, proofAsked: true, proofError: setup.proof ? refused || tm.failed : null, refusedOn: on ?? null });
        void qc.invalidateQueries({ queryKey: TWO_STEP_KEY });
        nav.toFirst();
        return;
      }
      if (e instanceof ApiError && (e.status === 422 || e.status === 409 || e.status === 429)) setError(serverMessage(e, tm.failed));
      // The dev build ("Theta dev") also says what the phone answered, so a tester can report it.
      else setError(DEV_BUILD && e instanceof Error ? `${tm.failed} (${e.message})` : tm.failed);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, setError, act };
}

/** A method was added: the first goes on to its codes (Trin 2); one more, with two-step on, is done. */
function useAdded() {
  const qc = useQueryClient();
  const nav = useSetupNav();
  /** True when it went on to Trin 2: back from there, the method's screen starts over (the server drops what waits). */
  return (res: FactorAdded): boolean => {
    void qc.invalidateQueries({ queryKey: TWO_STEP_KEY });
    // The proof went with it and was taken: the session is proven, `{}` from here.
    patchSetup({ proof: undefined, proofError: null, totp: null });
    if (res.recoveryCodes) {
      patchSetup({ codes: res.recoveryCodes });
      nav.push("2");
      return true;
    }
    nav.back();
    return false;
  };
}

/* ── the screen ── */

export function TwoStepSetupScreen() {
  const { trin } = useLocalSearchParams<{ trin?: string }>();
  const ts = useT(settings);
  const tm = useT(m);
  const doc = useTwoStepDoc();
  // The first screen owns what the screens hand on: gone with it, whichever way the wizard was left.
  const isFirst = !trin;
  useEffect(() => (isFirst ? () => patchSetup(EMPTY) : undefined), [isFirst]);

  if (trin === "2") return <CodesStep />;
  // The first screen decides from a read made now, not a kept one: whether "Er det dig?" is asked.
  if (!doc.data || (isFirst && !doc.isFetchedAfterMount)) {
    return <SetupPage>{doc.isError ? <Titled heading={tm.settingsHeading} intro={ts.loadFailed} /> : <Loader fill={false} label={ts.loading} />}</SetupPage>;
  }
  if (trin === "faerdig") return <DoneStep doc={doc.data} />;
  if (trin === "app") return <AppStep doc={doc.data} />;
  if (trin === "adgangsnoegle") return <PasskeyStep doc={doc.data} />;
  if (!doc.data.enabled && !doc.data.mayEnrol) {
    return (
      <SetupPage>
        <Titled heading={tm.settingsHeading} intro={tm.notOpen} />
      </SetupPage>
    );
  }
  return <FirstStep doc={doc.data} />;
}

/** The proof when it is asked (or was refused), else Trin 1. */
function FirstStep({ doc }: { doc: TwoStep }) {
  const state = useSetup();
  // Decided as the wizard opens: once the proof is taken the server says it is not needed, and this screen stays what it was.
  const [askedAtStart] = useState(() => !doc.enabled && (doc.setupProofRequired ?? true));
  if (askedAtStart || state.proofAsked) return <ProofStep />;
  return passkeysAvailable() ? <PasskeyStep doc={doc} /> : <AppStep doc={doc} />;
}

/* ── the frame: the sign-in steps' look, on a pushed screen ── */

function SetupPage({ step, done, children }: { step?: 1 | 2; done?: boolean; children: ReactNode }) {
  const t = useTheme();
  const tm = useT(m);
  const { dockSpace } = useShell();
  return (
    <FormScroll
      bottomOffset={24}
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: t.bg }}
      contentContainerStyle={[styles.page, { paddingBottom: dockSpace + 32 }]}
    >
      <Stack.Screen
        options={{
          title: "",
          headerStyle: { backgroundColor: t.bg },
          // Færdig: two-step is on, and the way out is its button (Android's Back too), not back into the setup.
          ...(done ? { headerLeft: () => null, headerBackVisible: false, gestureEnabled: false } : {}),
        }}
      />
      {step && (
        <View style={styles.progress}>
          <Text style={[styles.stepOf, { color: t.muted }]}>{tm.stepOf(step)}</Text>
          <View style={[styles.track, { backgroundColor: t.surface2 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={[styles.bar, { backgroundColor: t.primary, width: step === 1 ? "50%" : "100%" }]} />
          </View>
        </View>
      )}
      {children}
    </FormScroll>
  );
}

function Titled({ heading, intro }: { heading: string; intro?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.titled}>
      <Text accessibilityRole="header" style={[styles.heading, { color: t.text }]}>
        {heading}
      </Text>
      {intro ? <Text style={[styles.intro, { color: t.text }]}>{intro}</Text> : null}
    </View>
  );
}

function ErrorLine({ text }: { text: string | null }) {
  const t = useTheme();
  if (!text) return null;
  return <LiveText style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{text}</LiveText>;
}

/** Words that fold out under a link ("Hvad er en adgangsnøgle?", "Vis nøglen"). */
function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.disclosure}>
      <Pressable
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={12}
        style={({ pressed }) => [styles.disclosureHead, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={[styles.linkText, { color: t.link }]}>{label}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={t.link} />
      </Pressable>
      {open && children}
    </View>
  );
}

/* ── Er det dig? ── */

function ProofStep() {
  const t = useTheme();
  const tm = useT(m);
  const ts = useT(settings);
  const api = useApi();
  const nav = useSetupNav();
  const { me } = useShell();
  const state = useSetup();
  const hasPassword = me?.hasPassword !== false;
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const step = useStep();

  const send = () =>
    step.act(async () => {
      await api.requestAccountCode();
      setSent(true);
      setCode("");
    });
  const next = () => {
    patchSetup({ proof: hasPassword ? { currentPassword: password } : { emailCode: code.trim() }, proofError: null });
    nav.push(setup.refusedOn ?? (passkeysAvailable() ? "adgangsnoegle" : "app"));
  };
  const ready = hasPassword ? password.length > 0 : sent && code.trim().length > 0;

  return (
    <SetupPage>
      <Titled heading={tm.proofHeading} intro={hasPassword ? tm.proofPassword : sent ? ts.emailCodeSent(me?.email ?? "") : tm.proofCode} />
      {(hasPassword || sent) && (
        <View style={styles.field}>
          <FieldName style={[styles.label, { color: t.text }]}>{hasPassword ? tm.passwordLabel : ts.proofCode}</FieldName>
          {hasPassword ? (
            <TextField
              value={password}
              onChangeText={(v) => {
                setPassword(v);
                if (state.proofError) patchSetup({ proofError: null });
              }}
              secureTextEntry
              textContentType="password"
              autoComplete="current-password"
              returnKeyType="next"
              onSubmitEditing={() => ready && next()}
              accessibilityLabel={tm.passwordLabel}
              invalid={!!state.proofError}
              autoFocus
            />
          ) : (
            <TextField
              value={code}
              onChangeText={(v) => {
                setCode(v.replace(/\s+/g, ""));
                if (state.proofError) patchSetup({ proofError: null });
              }}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              returnKeyType="next"
              onSubmitEditing={() => ready && next()}
              accessibilityLabel={ts.proofCode}
              invalid={!!state.proofError}
              autoFocus
            />
          )}
        </View>
      )}
      <ErrorLine text={state.proofError ?? step.error} />
      {hasPassword || sent ? (
        <Button label={tm.next} onPress={next} disabled={!ready} />
      ) : (
        <Button label={step.busy ? ts.sendingCode : ts.sendCode} onPress={() => void send()} busy={step.busy} />
      )}
      {!hasPassword && sent && <TextButton label={ts.sendCode} onPress={() => void send()} disabled={step.busy} hitSlop={12} style={styles.link} />}
    </SetupPage>
  );
}

/* ── Trin 1: a passkey ── */

function PasskeyStep({ doc }: { doc: TwoStep }) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const nav = useSetupNav();
  const added = useAdded();
  const step = useStep("adgangsnoegle");
  const [unlock] = useState(biometry);
  const first = !doc.enabled;
  /**
   * The passkey options issued, and when: the proof went with them (a mailed
   * code is spent by it), so a sheet closed without a passkey tries again on
   * the same options while their challenge lives (five minutes on the server).
   */
  const issued = useRef<{ options: unknown; at: number; first: boolean } | null>(null);

  const make = () =>
    step.act(async () => {
      const kept = issued.current;
      let options = kept && kept.first === first && Date.now() - kept.at < OPTIONS_FRESH_MS ? kept.options : null;
      if (!options) {
        issued.current = null;
        // The account's proof first: the phone makes no passkey the server would then refuse.
        options = (await api.passkeyOptions(first ? setup.proof : undefined)).data;
        issued.current = { options, at: Date.now(), first };
        // Taken: the session is proven for 15 minutes, and a mailed code is spent.
        if (first) patchSetup({ proof: undefined, proofError: null });
      }
      const made = await makePasskey(options);
      if ("error" in made) {
        if (made.error !== "cancelled") throw new Error(made.detail ? `${made.error}: ${made.detail}` : made.error);
        return;
      }
      // The save spends the challenge, whatever it answers.
      issued.current = null;
      added((await api.addPasskey(made.credential, Device.modelName ?? undefined)).data);
    });

  return (
    <SetupPage step={first ? 1 : undefined}>
      <Titled heading={tm.passkeyHeading(unlock)} intro={tm.passkeyBody} />
      <Disclosure label={tm.whatIsPasskey}>
        <Text style={[styles.intro, { color: t.text }]}>{tm.whatIsPasskeyBody(Platform.OS === "ios")}</Text>
      </Disclosure>
      <ErrorLine text={step.error} />
      <Button
        label={step.busy ? tm.saving : tm.usePasskey(unlock)}
        icon={iconFor(unlock)}
        onPress={() => void make()}
        busy={step.busy}
        style={styles.big}
      />
      {!doc.methods.totp && <TextButton label={tm.useAppInstead} onPress={() => nav.push("app")} disabled={step.busy} hitSlop={12} style={styles.link} />}
    </SetupPage>
  );
}

const iconFor = (b: Biometry) => (b === "faceId" ? "scan-outline" : b === "touchId" || b === "fingerprint" ? "finger-print-outline" : "key-outline");

/* ── Trin 1: the authenticator app on this phone ── */

type TotpSetup = { secret: string; otpauthUri: string; enrolment: string };

/** The setup token itself is refused (`422` on `enrolment`: its 15 minutes are over). */
const enrolmentExpired = (e: unknown) =>
  e instanceof ApiError && e.status === 422 && (e.body as { error?: { fields?: { path?: string }[] } } | null)?.error?.fields?.[0]?.path === "enrolment";

function AppStep({ doc }: { doc: TwoStep }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const added = useAdded();
  const step = useStep("app");
  const toast = useToast();
  const first = !doc.enabled;
  const ios = Platform.OS === "ios";
  /** The secret and setup token: the setup's, so a screen opened again (after "Er det dig?") goes on with the one the app has. */
  const { me } = useShell();
  const userId = me?.id ?? 0;
  // Another account's (signed out and in again within the app's life): not this one's.
  const stored = useSetup().totp;
  const kept = stored?.userId === userId ? stored : null;
  const totp = kept?.setup ?? null;
  const [code, setCode] = useState("");
  /** The token's 15 minutes are over: "Start forfra" gets a new secret. */
  const [expired, setExpired] = useState(false);
  const asked = useRef(false);
  /** Its secret went into a method waiting on Trin 2: coming back here is a new start. */
  const spent = useRef(false);

  const start = () =>
    step.act(async () => {
      setExpired(false);
      patchSetup({ totp: { setup: (await api.startTotp()).data, at: Date.now(), userId } });
    });
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    if (!kept || Date.now() - kept.at > ENROLMENT_FRESH_MS) void start();
    // Once, as the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useFocusEffect(
    useCallback(() => {
      if (!spent.current) return;
      spent.current = false;
      patchSetup({ totp: null });
      void start();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const confirm = (typed: string) =>
    step.act(async () => {
      if (!totp) return;
      try {
        spent.current = added((await api.confirmTotp(totp.enrolment, typed, first ? setup.proof : undefined)).data);
      } catch (e) {
        if (enrolmentExpired(e)) setExpired(true);
        throw e;
      } finally {
        setCode("");
      }
    });

  const copyKey = () =>
    totp &&
    void Clipboard.setStringAsync(totp.secret).then(
      () => SYSTEM_SAYS_COPIED || toast(tm.copied),
      () => {},
    );

  return (
    <SetupPage step={first ? 1 : undefined}>
      <Titled heading={tm.appHeading} intro={tm.appIntro} />
      {!totp ? (
        step.busy ? (
          <Loader fill={false} />
        ) : (
          <>
            <ErrorLine text={step.error} />
            <Button label={tc.tryAgain} variant="secondary" onPress={() => void start()} />
          </>
        )
      ) : (
        <>
          <Numbered n={1}>
            <Text style={[styles.intro, { color: t.text }]}>{tm.appStep1(ios)}</Text>
            <Button
              label={ios ? tm.openInPasswords : tm.openInApp}
              icon="open-outline"
              onPress={() => void Linking.openURL(totp.otpauthUri).catch(() => Alert.alert("", tm.noAppFound))}
            />
            <Disclosure label={tm.showKey}>
              <Text style={[styles.intro, { color: t.text }]}>{tm.setupKey}</Text>
              <Text selectable style={[styles.key, { color: t.text }]}>
                {totp.secret.replace(/(.{4})/g, "$1 ").trim()}
              </Text>
              <Button label={tm.copyKey} icon="copy-outline" variant="secondary" size="small" onPress={copyKey} />
            </Disclosure>
          </Numbered>
          <Numbered n={2}>
            <Text style={[styles.intro, { color: t.text }]}>{tm.appStep2}</Text>
            <View style={styles.field}>
              <FieldName style={[styles.label, { color: t.text }]}>{tm.codeLabel}</FieldName>
              <TextField
                value={code}
                onChangeText={(v) => {
                  const digits = v.replace(/\D/g, "").slice(0, 6);
                  setCode(digits);
                  step.setError(null);
                  if (digits.length === 6) void confirm(digits);
                }}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                maxLength={7}
                editable={!step.busy && !expired}
                invalid={!!step.error}
                accessibilityLabel={tm.codeLabel}
              />
            </View>
            <ErrorLine text={step.error} />
            {expired ? (
              <Button
                label={tm.startOver}
                onPress={() => {
                  patchSetup({ totp: null });
                  void start();
                }}
              />
            ) : (
              <Button label={step.busy ? tm.checking : tm.confirm} onPress={() => void confirm(code)} busy={step.busy} disabled={code.length !== 6} />
            )}
          </Numbered>
        </>
      )}
    </SetupPage>
  );
}

function Numbered({ n, children }: { n: number; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.numbered}>
      <View style={[styles.number, { backgroundColor: t.primaryMuted, borderColor: t.primaryBorder }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={[styles.numberText, { color: t.primary }]}>{n}</Text>
      </View>
      <View style={styles.numberedBody}>{children}</View>
    </View>
  );
}

/* ── Trin 2: the recovery codes, and turning it on ── */

function CodesStep() {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const qc = useQueryClient();
  const auth = useAuthMaybe();
  const nav = useSetupNav();
  const toast = useToast();
  const { me } = useShell();
  const { codes } = useSetup();
  const step = useStep();
  const [saved, setSaved] = useState(false);
  /** `409`: no method waits on this session any more (it expired): back to the method's screen, which starts over. */
  const [expired, setExpired] = useState(false);
  if (!codes) return <SetupPage step={2}>{null}</SetupPage>;
  const text = `${tm.codesFile(me?.email ?? "")}\n${codes.join("\n")}\n`;

  const turnOn = () =>
    step.act(async () => {
      // From this session, the one that stored the method; the answer is two-step as it now is.
      try {
        qc.setQueryData(TWO_STEP_KEY, (await api.activateTwoStep()).data);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        // On already (an answer lost on the way, a second tap): Færdig. Else the waiting method expired.
        const now = (await api.twoStep()).data;
        qc.setQueryData(TWO_STEP_KEY, now);
        if (!now.enabled) {
          setExpired(true);
          throw e;
        }
      }
      void auth?.refreshMe();
      nav.replace("faerdig");
    });

  return (
    <SetupPage step={2}>
      <Titled heading={tm.codesTitle} intro={tm.codesIntro} />
      <View style={[styles.codes, { backgroundColor: t.surface }]} accessible accessibilityLabel={codes.join(", ")}>
        {codes.map((c) => (
          <Text key={c} selectable style={[styles.code, { color: t.text }]}>
            {c}
          </Text>
        ))}
      </View>
      <View style={styles.row}>
        <Button
          label={tm.copyCodes}
          icon="copy-outline"
          variant="secondary"
          style={styles.half}
          onPress={() =>
            void Clipboard.setStringAsync(text).then(
              () => SYSTEM_SAYS_COPIED || toast(tm.copied),
              () => {},
            )
          }
        />
        <Button
          label={tm.shareCodes}
          icon={Platform.OS === "ios" ? "share-outline" : "share-social-outline"}
          variant="secondary"
          style={styles.half}
          onPress={() => void Share.share({ message: text }).catch(() => {})}
        />
      </View>
      <Pressable
        onPress={() => setSaved(!saved)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: saved }}
        style={({ pressed }) => [styles.check, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Ionicons name={saved ? "checkbox" : "square-outline"} size={24} color={saved ? t.primary : t.subtle} />
        <Text style={[styles.checkText, { color: t.text }]}>{tm.codesSaved}</Text>
      </Pressable>
      <ErrorLine text={step.error} />
      {expired ? (
        <Button label={tm.startOver} onPress={nav.back} style={styles.big} />
      ) : (
        <Button label={step.busy ? tm.turningOn : tm.turnOn} onPress={() => void turnOn()} busy={step.busy} disabled={!saved} style={styles.big} />
      )}
    </SetupPage>
  );
}

/* ── Færdig ── */

function DoneStep({ doc }: { doc: TwoStep }) {
  const t = useTheme();
  const tm = useT(m);
  const nav = useSetupNav();
  // Android's Back is the way out too, while this is the screen in front (not under "Tilføj en metode").
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => (nav.leave(), true));
      return () => sub.remove();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );
  // What this phone can add next: the app, or a passkey when the app came first.
  const other: Step | null = !doc.methods.totp ? "app" : passkeysAvailable() && !doc.methods.passkey ? "adgangsnoegle" : null;
  const kind = (k: "passkey" | "totp") => (k === "passkey" ? tm.kindPasskey : tm.kindTotp);
  const lines = [
    ...doc.factors.map((f) => (f.name === kind(f.kind) ? f.name : `${kind(f.kind)}: ${f.name}`)),
    ...(doc.recoveryCodesLeft ? [tm.recoveryCount(doc.recoveryCodesLeft)] : []),
  ];

  return (
    <SetupPage done>
      <Titled heading={tm.doneHeading} intro={tm.doneIntro} />
      <View style={styles.methods}>
        {lines.map((line) => (
          <View key={line} style={styles.method}>
            <Ionicons name="checkmark-circle" size={20} color={t.green} />
            <Text style={[styles.methodText, { color: t.text }]}>{line}</Text>
          </View>
        ))}
      </View>
      {other && (
        <View style={[styles.card, { borderColor: t.fieldBorder }]}>
          <Text accessibilityRole="header" style={[styles.subheading, { color: t.text }]}>
            {tm.addMoreHeading}
          </Text>
          <Text style={[styles.intro, { color: t.text }]}>{tm.addMoreBody}</Text>
          <Button label={tm.addMore} variant="secondary" onPress={() => nav.push(other)} />
        </View>
      )}
      <Button label={tm.finish} onPress={nav.leave} style={styles.big} />
    </SetupPage>
  );
}

/* ── the offer: after a sign-in (decision 6) ── */

/**
 * "Beskyt din konto", once per sign-in, when the server offers it
 * (`Me.twoStepOffer`), and once after a MitID verification in the app: over
 * the app, in the sign-in's look. "Slå … til" opens
 * the setup; "Ikke nu" tells the server (shown again in 30 days, once).
 * Android's Back closes it as not decided: the next sign-in asks again.
 */
export function TwoStepOfferHost() {
  const { me, openPath } = useShell();
  const tm = useT(m);
  const due = useOfferDue();
  const open = due && me?.twoStepOffer === true;
  // A newcomer is not verified at the sign-in, so it offers nothing then: verified with MitID in this
  // app's session, the offer is due once more (the welcome's last step offers it too).
  const mitidVerified = me?.verification?.isVerified === true && me.verification.method === "mitid";
  const wasVerified = useRef(mitidVerified);
  useEffect(() => {
    if (mitidVerified && !wasVerified.current) offerAfterSignIn();
    wasVerified.current = mitidVerified;
  }, [mitidVerified]);
  // Mounted while signed in: signing out leaves nothing of the setup (a secret) for the next account.
  useEffect(
    () => () => {
      patchSetup(EMPTY);
      declined = false;
    },
    [],
  );
  const dismiss = useDismissOffer();
  // The sign-in's `Me` says no (a server without the field says nothing): not until the next sign-in.
  useEffect(() => {
    if (due && me?.twoStepOffer === false) offerSettled();
  }, [due, me?.twoStepOffer]);

  return (
    <AppModal visible={open} animationType="slide" onRequestClose={offerSettled}>
      <OfferPage
        intro={tm.offerIntro}
        noLabel={tm.notNow}
        onYes={() => {
          offerSettled();
          openPath(SETUP_PATH);
        }}
        onNo={() => {
          offerSettled();
          dismiss();
        }}
      />
    </AppModal>
  );
}

/** Turned down in this session, before `/me` has said so: the welcome does not offer it again meanwhile. */
let declined = false;
export const offerDeclined = () => declined;

/** "Ikke nu" / "Spring over": the server counts it, and `/me` is read again. */
export function useDismissOffer() {
  const api = useApi();
  const auth = useAuthMaybe();
  return () => {
    declined = true;
    void api.dismissTwoStepOffer().then(
      () => auth?.refreshMe(),
      () => {},
    );
  };
}

/** "Beskyt din konto": the offer's page, over the app after a sign-in or as the welcome's last step (`inScreen`, under its header). */
export function OfferPage({ intro, noLabel, onYes, onNo, inScreen = false }: { intro: string; noLabel: string; onYes: () => void; onNo: () => void; inScreen?: boolean }) {
  const t = useTheme();
  const tm = useT(m);
  const insets = useSafeAreaInsets();
  const { dockSpace } = useShell();
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: t.bg }}
      contentContainerStyle={[styles.page, styles.offer, inScreen ? { paddingTop: 24, paddingBottom: dockSpace + 24 } : { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}
    >
      {!inScreen && (
        <Image accessibilityIgnoresInvertColors source={wordmark} style={styles.wordmark} contentFit="contain" accessibilityLabel="Theta" accessibilityRole="image" />
      )}
      <Titled heading={tm.offerHeading} intro={intro} />
      <OfferPoints />
      <View style={styles.actions}>
        <Button label={tm.turnOn} onPress={onYes} style={styles.big} />
        <Button label={noLabel} variant="secondary" onPress={onNo} style={styles.big} />
      </View>
    </ScrollView>
  );
}

function OfferPoints() {
  const t = useTheme();
  const tm = useT(m);
  const [unlock] = useState(() => (passkeysAvailable() ? biometry() : null));
  return (
    <View style={styles.methods}>
      {[tm.offerPoint1, tm.offerPoint2(unlock, passkeysAvailable()), tm.offerPoint3].map((point) => (
        <View key={point} style={styles.method}>
          <Ionicons name="checkmark-circle" size={20} color={t.green} />
          <Text style={[styles.methodText, { color: t.text }]}>{point}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 24, paddingTop: 8, gap: 24, width: "100%", maxWidth: 560, alignSelf: "center" },
  offer: { flexGrow: 1 },
  wordmark: { width: 46, height: 22 },
  progress: { gap: 8 },
  stepOf: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  bar: { height: 4, borderRadius: 2 },
  titled: { gap: 8 },
  heading: { fontSize: 22, lineHeight: 28, fontWeight: "600" },
  subheading: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  intro: { fontSize: 15, lineHeight: 21 },
  field: { gap: 4 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  error: { fontSize: 14, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, overflow: "hidden" },
  big: { minHeight: 48 },
  link: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
  linkText: { fontSize: 14, fontWeight: "600" },
  disclosure: { gap: 12 },
  disclosureHead: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 32, alignSelf: "flex-start" },
  numbered: { flexDirection: "row", gap: 12 },
  number: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  numberText: { fontSize: 14, fontWeight: "600" },
  numberedBody: { flex: 1, gap: 12 },
  key: { fontSize: 17, lineHeight: 24, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
  codes: { flexDirection: "row", flexWrap: "wrap", padding: 16, borderRadius: 12, rowGap: 8 },
  code: { width: "50%", fontSize: 17, lineHeight: 24, fontVariant: ["tabular-nums"], fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
  row: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
  check: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  checkText: { flex: 1, fontSize: 15, lineHeight: 21 },
  methods: { gap: 10 },
  method: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  methodText: { flex: 1, fontSize: 15, lineHeight: 21 },
  card: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 12 },
  actions: { gap: 12, marginTop: 8 },
});
