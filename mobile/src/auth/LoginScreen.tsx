import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "../ui/haptics";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Alert, AppState, Keyboard, Linking, Platform, ScrollView, StyleSheet, View, useColorScheme } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { THETA_URL } from "../config";
import { heldLink, holdLink, isEventSignup, isInvitation, onHeldLink, publicLinkKind } from "../shell/routes";
import { GradientButton } from "../ui/GradientButton";
import { PasswordInput } from "../ui/PasswordInput";
import { DISPLAY, FieldName, Text, TextInput } from "../ui/Text";
import { TextButton } from "../ui/TextButton";
import { Sheet } from "../ui/Sheet";
import { DrawerPressable, SheetTitle } from "../ui/SheetRow";
import { Ionicons } from "../ui/icons";
import { TextField, fieldStyle } from "../ui/TextField";
import { CheckRow } from "../ui/List";
import { useToast } from "../ui/Toast";
import { useTheme } from "../ui/theme";
import { translate, useT, type Locale } from "../i18n";
import m from "../i18n/messages/auth";
import settings from "../i18n/messages/settings";
import { Button } from "../ui/Button";
import common from "../i18n/messages/common";
import { appUpdateSentence, useAuth, type LoginError } from "./AuthProvider";
import { AuthSheet } from "./AuthSheet";
import { CODE_LENGTH, CodeBoxes } from "./CodeBoxes";
import { PitchSlider } from "./PitchSlider";
import ThetaCredentials from "../../modules/theta-credentials";
import { noSavedLoginsSheet, savedLoginsSheetDue } from "./savedLogins";
import { credentialOf, passkeysAvailable } from "./passkeys";
import { passkeySignInOptions, readTwoStep, type TwoStep, type TwoStepMethod } from "./twoStep";
import { TwoStepForm } from "./TwoStepForm";
import { resetTwoStepWithMitid } from "./mitidReset";
import twoStepMessages from "../i18n/messages/twoStep";
import { APP_STORE_URL, PLAY_STORE_URL } from "../../../next-app/lib/getTheApp";
import { codeStillGood, loginCodeKey, type SentCode } from "../../../next-app/lib/codeStillGood";
import { SUPPORT_EMAIL } from "../../../next-app/lib/support";

/** Opret konto's "Send igen" waits this long after each mail, as the web's (app/login/opret-konto). */
const RESEND_COOLDOWN_MS = 60_000;

const mark = require("../../assets/splash-icon.png");
const markDark = require("../../assets/splash-icon-dark.png");
/** "Theta" in Neureal with the brand gradient, as the web's login sets it — an image, the font is not ours to embed. */
const wordmark = require("../../assets/wordmark.png");

/**
 * One of our pages in the browser, from a signed-out app: an invitation's or an
 * event signup's, for someone with no account yet. Android gives an app link
 * to the app that claims it even when a browser is asked for (a Custom Tab is
 * just a VIEW intent), and this app claims `/invitationer`, `/grupper`,
 * `/opslag` and `/begivenheder`, so the browser is named outright.
 */
async function openInBrowser(url: string): Promise<void> {
  let browserPackage: string | undefined;
  if (Platform.OS === "android") {
    // The preferred one is the user's default when it does Custom Tabs fully.
    const browsers = await WebBrowser.getCustomTabsSupportingBrowsersAsync();
    browserPackage = browsers.preferredBrowserPackage ?? browsers.browserPackages[0];
  }
  await WebBrowser.openBrowserAsync(url, { browserPackage });
}

/**
 * The last event signup sent to the browser, and when (OSO-1249). A browser
 * that hands the link straight back does so within a second; the same link
 * tapped again later is a new try and goes to the browser again.
 */
let lastSentToBrowser: { path: string; at: number } | null = null;
const BOUNCE_MS = 5000;

/** next-app/app/globals.css, the tokens the web's login uses: the offline and language screens'. */
const LIGHT = {
  page: "#f3f4f6", // gray-100
  surface: "#ffffff",
  surface2: "#f9fafb",
  border: "#e5e7eb",
  text: "#111827",
  subtle: "#444c5a",
  link: "#5d17e0", // --primary
  danger: "#991b1b", // --destructive
  dangerBg: "#fef2f2", // red-50
};
const DARK: typeof LIGHT = {
  page: "#030712", // gray-950
  surface: "#111827",
  surface2: "#1f2937",
  border: "#374151",
  text: "#f3f4f6",
  subtle: "#b4bac5",
  link: "#b4affe", // --primary
  danger: "#fca5a5", // --destructive
  dangerBg: "#450a0a", // red-950
};

const PRIVACY_URL = `${THETA_URL}/privatlivspolitik`;
const TERMS_URL = `${THETA_URL}/vilkaar-for-brug`;
/** How long a saved login's filling may pause before it signs in by itself. */
const FILL_SETTLE_MS = 150;
/** The least a new password is (the server's rule, said before the first try). */
const MIN_PASSWORD = 10;

/**
 * The card over the front door, and which step of it: the login, the code
 * asked for without an address, "Tjek din mail" after either, the sign-up and
 * its "Tjek din mail". `null`: the welcome screen alone.
 */
type Card = "login" | "askCode" | "loginSent" | "reset" | "resetSent" | "signup" | "signupSent" | TwoStepCard | null;
/**
 * TOTRINSBEKRÆFTELSE (OSO-2226): the steps after a sign-in whose session is
 * pending (AuthProvider's `pending`): the factor (one field for the app's code
 * and a recovery code, and the passkey), and "Jeg kan ikke …" (a recovery
 * code, MitID, Kontakt os).
 */
type TwoStepCard = "twoStep" | "twoStepHelp";
/** How long Android's sheet of saved logins waits for the passkey options before it opens with passwords alone. */
const OPTIONS_WAIT_MS = 1500;
/** iOS's passkey autofill asks for fresh options this often (their challenge lives five minutes). */
const AUTOFILL_REFRESH_MS = 4 * 60 * 1000;
const TWO_STEP_CARDS: readonly Card[] = ["twoStep", "twoStepHelp"];
/** How far in each step is: on Android a step further in slides in from the right, one back from the left (AuthSheet). */
const STEP_DEPTH: Record<NonNullable<Card>, number> = { login: 0, signup: 0, askCode: 1, reset: 1, signupSent: 1, loginSent: 2, resetSent: 2, twoStep: 3, twoStepHelp: 4 };
type FieldError = { field: "firstName" | "lastName" | "email" | "password" | null; message: string };

/**
 * THE APP'S FRONT DOOR (Figma "Theta — Opslagskort", App 148:5586, 2026-11-27):
 * the brand and the pitch's headline, the pitch's three points in a slider
 * (PitchSlider), and "Log ind" and "Opret konto". Each opens a CARD from the
 * bottom (AuthSheet) — Login 148:5598, Get code 148:5613, Create account
 * 148:5742 — and the code from the mail is a step of the same card, "Tjek din
 * mail", as on the web (next-app/components/LoginCard.tsx, app/login/opret-konto).
 * The session is the app's own (theta-internal/plans/superpowers/specs/2026-09-23-native-app-revised.md §1).
 *
 * THE LOGIN: the address and the password in sight; "Log ind" with the
 * password, "Få tilsendt engangskode" for a code — without an address, a
 * step that asks for it first. A saved login the phone fills in signs in by itself (below).
 *
 * OPRET KONTO: open sign-up (2026-11-27, backend signup-requests.ts): the
 * name, the address and a password, then the code. The server answers every
 * address alike; the code makes the account, or signs the address's own in.
 */
export function LoginScreen() {
  const t = useTheme();
  const dark = useColorScheme() === "dark";
  const insets = useSafeAreaInsets();
  const tr = useT(m);
  const { state, login, requestCode, loginWithCode, requestSignup, signupWithCode, requestPasswordReset, logout, passTwoStep, twoStepDone, loginWithPasskey } = useAuth();
  const tt = useT(twoStepMessages);
  const [card, setCard] = useState<Card>(null);
  /** "Jeg har glemt min adgangskode" pressed: the drawer with its two ways in. */
  const [forgotOpen, setForgotOpen] = useState(false);
  // The two-step card shows the recovery code's field, not the app's boxes (kept across the help card).
  const [recoveryShown, setRecoveryShown] = useState(false);
  // Whether the sign-out notice fits the room above the buttons (styles.noticeRoom).
  const [noticeFits, setNoticeFits] = useState(true);
  /** Where "Tjek din mail" of the login steps back to: the login, or the step that asked for the address. */
  const [codeFrom, setCodeFrom] = useState<"login" | "askCode">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  /** "Jeg er fyldt 18 år": Theta is for adults, and the sign-up says so before it is sent. */
  const [adult, setAdult] = useState(false);
  const [code, setCode] = useState("");
  /** The key the sign-up's request was answered with: its code is spent only with it. */
  const [requestKey, setRequestKey] = useState("");
  const [busy, setBusy] = useState(false);
  /** A code is being mailed: "Log ind" and "Fortsæt" keep their words meanwhile (not "Logger ind…"). */
  const [sendingCode, setSendingCode] = useState(false);
  /**
   * The codes last mailed, so Back and on shows one again instead of mailing a
   * new one (`codeStillGood`). One each: a login code and a sign-up code are
   * different mails, and asking for one does not spend the other.
   */
  const lastLoginCode = useRef<SentCode | null>(null);
  const lastSignupCode = useRef<SentCode | null>(null);
  const [error, setError] = useState<LoginError | null>(null);
  const [fieldError, setFieldError] = useState<FieldError | null>(null);
  const [resent, setResent] = useState(false);
  /**
   * OPRET KONTO, ONE REQUEST AT A TIME (2026-12-08). `busy` stops a second
   * tap only once React has drawn it; a double tap before that sent the form
   * twice, and the phone kept the OLDER key while the newer mail's code was
   * typed. No sessionStorage as on the web: the app keeps its state while it
   * is in the background, so the key is still here after the mail app.
   */
  const signupInFlight = useRef(false);
  /** When the last sign-up code was mailed: "Send igen" waits `RESEND_COOLDOWN_MS` after it. */
  const [signupSentAt, setSignupSentAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const cooldownLeft = Math.max(0, Math.ceil((signupSentAt + RESEND_COOLDOWN_MS - now) / 1000));
  useEffect(() => {
    if (card !== "signupSent" || cooldownLeft <= 0) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [card, cooldownLeft]);
  // Read after a request: a card closed while it ran stays closed.
  const openCard = useRef<Card>(null);
  openCard.current = card;
  const passwordRef = useRef<TextInput>(null);
  // Opret konto's fields, in order: the return key moves on to the next.
  const lastNameRef = useRef<TextInput>(null);
  const signupEmailRef = useRef<TextInput>(null);
  const newPasswordRef = useRef<TextInput>(null);
  const notice = state.status === "signedOut" ? state.notice : undefined;
  // Measured afresh for every notice: another one may fit where the last did not.
  useEffect(() => setNoticeFits(true), [notice]);

  // PENDING (OSO-2226): the two-step card, from a sign-in or from a signed-in app the
  // server now asks; signed out from it (Log ud, Back), the login card with the address kept.
  const pendingToken = state.status === "pending" ? state.token : null;
  /** The auth state's status now, for what answers after a wait. */
  const statusRef = useRef(state.status);
  statusRef.current = state.status;
  const pendingRef = useRef(pendingToken);
  pendingRef.current = pendingToken;
  const [twoStep, setTwoStep] = useState<TwoStep | null>(null);
  const [resetting, setResetting] = useState(false);
  const twoStepRead = useRef(false);
  twoStepRead.current = twoStep !== null;
  useEffect(() => {
    // A new pending session (or none) starts from nothing: the last one's methods are not this one's.
    setTwoStep(null);
    twoStepRead.current = false;
    if (!pendingToken) {
      if (TWO_STEP_CARDS.includes(openCard.current)) show("login");
      return;
    }
    if (state.status === "pending" && state.email && !email) setEmail(state.email);
    if (!TWO_STEP_CARDS.includes(openCard.current)) {
      setRecoveryShown(false);
      show("twoStep");
    }
    let gone = false;
    const read = () => void readTwoStep(pendingToken).then((doc) => !gone && doc && setTwoStep(doc));
    read();
    // Not read (no line when the card opened): again when the app comes back to the front.
    const sub = AppState.addEventListener("change", (now) => now === "active" && !twoStepRead.current && read());
    return () => {
      gone = true;
      sub.remove();
    };
    // Once per pending session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingToken]);
  /** The check, and the methods read again when they were not: a refusal may have been the line. */
  const checkTwoStep = async (method: TwoStepMethod, code?: string) => {
    const passed = { left: null as number | null };
    const refused = await passTwoStep(method, code, (doc) => (passed.left = doc?.recoveryCodesLeft ?? null));
    // Spec D7: a recovery code spent, how many are left (none: make new ones).
    if (!refused && method === "recoveryCode" && passed.left !== null) Alert.alert(passed.left > 0 ? tt.recoveryLeft(passed.left) : tt.recoveryNone);
    const token = pendingToken;
    // Only into the session it was read for: a sign-out or another pending session meanwhile keeps its own.
    if (refused && !twoStep && token) void readTwoStep(token).then((doc) => doc && pendingRef.current === token && setTwoStep(doc));
    return refused;
  };
  const resettingNow = useRef(false);

  // A link that opened the app signed out opens after the login (OSO-1011).
  // An invitation is also the way in for someone with no account yet: they
  // sign up on its page, in the browser (OSO-1055).
  const held = useSyncExternalStore(onHeldLink, () => heldLink.path);
  const invitation = held && isInvitation(held) ? held : null;

  // An event's open signup is ONLY for someone new (OSO-1249): its page signs
  // them up and makes the account, so it goes straight on to the browser — this
  // login is a dead end for them. Dropped from the app, as an invitation is:
  // the login after it would open the signup again. Signed in, the shell opens
  // it like any page, and the page signs the member up.
  const signup = held && isEventSignup(held) ? held : null;
  useEffect(() => {
    if (!signup) return;
    holdLink(null);
    // A browser that hands the link back must not bounce it.
    const now = Date.now();
    if (lastSentToBrowser?.path === signup && now - lastSentToBrowser.at < BOUNCE_MS) return;
    lastSentToBrowser = { path: signup, at: now };
    openInBrowser(`${THETA_URL}${signup}`).catch(() => {});
  }, [signup]);

  // A group, a post or an event (OSO-1257): someone without an account (or
  // not signed in here) can read a public one in the browser, as on the web.
  // Said and offered, not dropped: logging in still opens it in the app.
  const publicKind = held && !invitation && !signup ? publicLinkKind(held) : null;

  /** Run one request with the busy flag and the error line around it. */
  const run = async (request: () => Promise<LoginError | null>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setFieldError(null);
    setResent(false);
    const message = await request();
    setBusy(false);
    if (message) fail(message);
    return !message;
  };
  const fail = (message: LoginError) => {
    setError(message);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  };

  const show = (next: Card) => {
    setCard(next);
    setError(null);
    setFieldError(null);
    setResent(false);
  };

  const submitLogin = async () => {
    if (!email.trim() || !password || busy) return;
    await run(() => login(email, password));
  };

  // ANDROID OPENS WITH ITS SHEET OF SAVED LOGINS (Credential Manager,
  // modules/theta-credentials): one tap and the fingerprint, and the login
  // card signs in by itself. Once per start of the app, and not after
  // signing out on purpose (./savedLogins.ts). iOS offers the saved login on
  // the login card's address field instead.
  // PASSKEYS, "AUTOFILL ONLY" (OSO-2226, D3): the account's passkeys come in the
  // same sheet, when the server offers them; one picked signs in with both factors.
  useEffect(() => {
    const creds = ThetaCredentials;
    if (!creds?.pickSavedLogin || !savedLoginsSheetDue() || state.status !== "signedOut") return;
    noSavedLoginsSheet();
    let gone = false;
    (async () => {
      // Not waited for long: a slow server leaves the sheet to the saved passwords.
      const options = creds.pickSavedLoginOrPasskey && passkeysAvailable() ? await Promise.race([passkeySignInOptions(), new Promise<null>((r) => setTimeout(() => r(null), OPTIONS_WAIT_MS))]) : null;
      // Signed in meanwhile (a login link, the card's own button): no sheet.
      if (gone || statusRef.current !== "signedOut") return;
      const saved = options && creds.pickSavedLoginOrPasskey ? await creds.pickSavedLoginOrPasskey(JSON.stringify(options)) : await creds.pickSavedLogin!();
      if (gone || !saved) return;
      show("login");
      Keyboard.dismiss();
      if ("passkey" in saved) {
        const credential = credentialOf(saved.passkey);
        if (credential) void run(() => loginWithPasskey(credential));
        return;
      }
      setEmail(saved.id);
      setPassword(saved.password);
      void run(() => login(saved.id, saved.password));
    })().catch(() => {});
    return () => {
      gone = true;
      // Optional: a build of the module from before cancelPick has none.
      creds.cancelPick?.();
    };
    // Once, at the start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // iOS: while the login card's address field is there, its keyboard offers the
  // account's passkeys (AutoFill-assisted requests); one picked signs in.
  const addressUp = card === "login" || card === "askCode";
  // Bumped to ask afresh: the options' challenge lives five minutes, and is spent by a sign-in that was refused.
  const [autofillRound, setAutofillRound] = useState(0);
  useEffect(() => {
    const creds = ThetaCredentials;
    if (!addressUp || !creds?.startPasskeyAutofill || !passkeysAvailable() || state.status !== "signedOut") return;
    let gone = false;
    const stale = setTimeout(() => setAutofillRound((n) => n + 1), AUTOFILL_REFRESH_MS);
    (async () => {
      const options = await passkeySignInOptions();
      if (gone || !options) return;
      const answer = await creds.startPasskeyAutofill!(JSON.stringify(options));
      if (gone || "error" in answer) return;
      const credential = credentialOf(answer.json);
      if (credential) {
        Keyboard.dismiss();
        const signedIn = await run(() => loginWithPasskey(credential));
        if (!signedIn) setAutofillRound((n) => n + 1);
      }
    })().catch(() => {});
    return () => {
      gone = true;
      clearTimeout(stale);
      creds.cancelPasskeyAutofill?.();
    };
    // The request lives while the field does; the rest is read when it answers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addressUp, autofillRound]);

  // A FILLED-IN LOGIN SIGNS IN BY ITSELF, as the phone's browser does (Thea,
  // 2026-11-06): the password arrives more than a character at once, with
  // the address in the same moment — the phone's saved login. Once the filling
  // has stopped. A paste brings no address and is left alone; one typed
  // before it waits for a tap on "Log ind".
  const emailChangedAt = useRef(0);
  const fillCheck = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(fillCheck.current), []);
  const latest = useRef({ email, password, busy });
  latest.current = { email, password, busy };

  /** The code by mail, from the login card: with no address yet, the step that asks for one. */
  const askForCode = () => {
    if (!email.trim()) {
      show("askCode");
      return;
    }
    setCodeFrom("login");
    void sendLoginCode();
  };

  const sendLoginCode = async (again = false) => {
    if (!email.trim() || busy) return;
    const key = loginCodeKey(email);
    // The same address with a code still good in its inbox: that step again, no new mail.
    if (!again && codeStillGood(lastLoginCode.current, key)) {
      show("loginSent");
      setCode("");
      return;
    }
    setSendingCode(true);
    const sent = await run(() => requestCode(email));
    setSendingCode(false);
    if (sent) {
      lastLoginCode.current = { key, at: Date.now() };
      setCode("");
      if (!again && openCard.current) show("loginSent");
      setResent(again);
    }
  };

  const submitLoginCode = async () => {
    if (!code.trim() || busy) return;
    await run(async () => {
      const refused = await loginWithCode(email, code);
      // The code may be spent, so Back and on mails a new one.
      if (refused === "invalidCode") lastLoginCode.current = null;
      return refused;
    });
  };

  /** "Jeg har glemt min adgangskode": the link by mail; it is opened, and the new password set, on the web. */
  const sendReset = async () => {
    if (!email.trim() || busy) return;
    if ((await run(() => requestPasswordReset(email))) && openCard.current) show("resetSent");
  };

  /** Opret konto, step one: the form to the server, which mails a code. `again`: "Send igen". */
  const sendSignup = async (again = false) => {
    if (busy || !adult || signupInFlight.current) return;
    if (newPassword.length < MIN_PASSWORD) {
      setFieldError({ field: "password", message: tr.passwordTooShort });
      return;
    }
    // The same form with its code still good: the code step again, no new mail.
    const key = JSON.stringify([loginCodeKey(email), firstName.trim(), lastName.trim(), newPassword]);
    if (!again && codeStillGood(lastSignupCode.current, key)) {
      show("signupSent");
      setCode("");
      return;
    }
    signupInFlight.current = true;
    setBusy(true);
    setSendingCode(true);
    setError(null);
    setFieldError(null);
    setResent(false);
    // The key this phone holds goes along: the codes it was mailed before keep working.
    let answer: Awaited<ReturnType<typeof requestSignup>>;
    try {
      answer = await requestSignup({ firstName, lastName, email, password: newPassword, confirmedAdult: true, request: requestKey || undefined });
    } finally {
      signupInFlight.current = false;
      setBusy(false);
      setSendingCode(false);
    }
    if ("request" in answer) {
      const at = Date.now();
      lastSignupCode.current = { key, at };
      setSignupSentAt(at);
      setNow(at);
      setRequestKey(answer.request);
      setCode("");
      if (!again && openCard.current) show("signupSent");
      setResent(again);
      // iOS has no live region: said aloud once, as the web's role=status. Android hears the line's own.
      if (again && Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(tr.signupCodeResent);
      return;
    }
    if (typeof answer.error === "object") {
      // A refusal about one field stands under it; on the code step, above the boxes.
      // Back to the form first: `show` clears the error line it then gets.
      if (again && openCard.current) show("signup");
      setFieldError(answer.error);
    } else fail(answer.error);
  };

  const submitSignupCode = async () => {
    if (!code.trim() || busy || signupInFlight.current) return;
    signupInFlight.current = true;
    try {
      await run(async () => {
        const refused = await signupWithCode(email, code, requestKey);
        // A refused code may be spent, so Back and on mails a new one; a typo leaves it good.
        if (refused && refused !== "signupCodeWrong" && refused !== "rateLimited" && refused !== "offline" && refused !== "unknown") {
          lastSignupCode.current = null;
        }
        return refused;
      });
    } finally {
      signupInFlight.current = false;
    }
  };

  const back =
    card === "askCode" || card === "reset" || card === "resetSent"
      ? () => show("login")
      : card === "loginSent"
        ? () => show(codeFrom)
        : card === "signupSent"
          ? () => show("signup")
          : card === "twoStepHelp"
            ? () => show("twoStep")
            : undefined;

  /**
   * Out of the two-step card, by its "Log ud" only (no ×, and Android's Back
   * does nothing on its first step): the pending session is signed out, and
   * the login card is back with the address. Once, however fast the taps.
   */
  const leaving = useRef(false);
  const leaveTwoStep = () => {
    if (busy || resetting || leaving.current) return;
    leaving.current = true;
    void logout()
      .then(() => {
        setPassword("");
        show("login");
      })
      .finally(() => (leaving.current = false));
  };

  const resetWithMitid = async () => {
    // A ref, not `resetting`: a second tap before the next render opens no second flow.
    if (!pendingToken || resettingNow.current) return;
    resettingNow.current = true;
    setResetting(true);
    setError(null);
    try {
      const outcome = await resetTwoStepWithMitid(pendingToken);
      if (outcome === "cancelled") return;
      if (outcome === "done") {
        Alert.alert(tt.mitidResetDone);
        if (!(await twoStepDone())) fail("offline");
        return;
      }
      if (outcome.message) Alert.alert(tt.mitidReset, outcome.message);
      else fail("unknown");
    } finally {
      resettingNow.current = false;
      setResetting(false);
    }
  };

  // A new two-step step is said by its heading: the screen reader's focus stays where it was otherwise.
  useEffect(() => {
    const said = card === "twoStep" ? tt.heading : card === "twoStepHelp" ? tt.helpHeading : null;
    if (said) AccessibilityInfo.announceForAccessibility(said);
  }, [card, tt]);

  // Said aloud as well as shown: a screen reader hears no haptic.
  const spoken = error ? errorText(error) : fieldError ? fieldError.message : notice ? tr.notice(notice) : null;
  useEffect(() => {
    if (spoken) AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken]);

  const open = (url: string) => openInBrowser(url).catch(() => {});

  const heading = (text: string) => (
    <Text accessibilityRole="header" style={[styles.heading, { color: t.text }]}>
      {text}
    </Text>
  );
  const intro = (text: ReactNode) => <Text style={[styles.intro, { color: t.text }]}>{text}</Text>;
  function errorText(e: LoginError): string {
    // The server's own sentence when it sent one (D13): the reason is its to word.
    return e === "appUpdateRequired" ? (appUpdateSentence() ?? tr.error(e)) : tr.error(e);
  }
  const errorLine = error && (
    <>
      <Text style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{errorText(error)}</Text>
      {error === "appUpdateRequired" && (
        <Button label={tt.updateApp} variant="secondary" onPress={() => void Linking.openURL(Platform.OS === "ios" ? APP_STORE_URL : PLAY_STORE_URL).catch(() => {})} />
      )}
    </>
  );
  const field = (name: string, input: ReactNode, which?: FieldError["field"]) => (
    <View style={styles.field}>
      <FieldName style={[styles.label, { color: t.text }]}>{name}</FieldName>
      {input}
      {which && fieldError?.field === which && <Text style={[styles.fieldError, { color: t.danger }]}>{fieldError.message}</Text>}
    </View>
  );
  /**
   * The address. On Opret konto (`signup`) it is a contact's e-mail, so the
   * phone's "Autoudfyld kontakt" fills it with the names; on the login it is
   * the saved login's name ("username", below).
   */
  const emailField = (onSubmit: () => void, which?: FieldError["field"], signup = false) =>
    field(
      tr.email,
      <TextField
        ref={signup ? signupEmailRef : undefined}
        value={email}
        onChangeText={(text) => {
          setEmail(text);
          emailChangedAt.current = Date.now();
          if (fieldError?.field === "email") setFieldError(null);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        textContentType={signup ? "emailAddress" : "username"}
        // "username", not "email": Android's autofill (Samsung Pass, Google)
        // offers a saved LOGIN only on a username field.
        autoComplete={signup ? "email" : "username"}
        returnKeyType={card === "login" || signup ? "next" : "go"}
        // Moving on keeps the keyboard up (the next field takes it).
        submitBehavior={card === "login" || signup ? "submit" : "blurAndSubmit"}
        onSubmitEditing={onSubmit}
        invalid={which ? fieldError?.field === which : false}
        accessibilityLabel={tr.email}
      />,
      which,
    );
  /**
   * "Tjek din mail": the six boxes, Fortsæt, and "Send igen". `signup`: Opret
   * konto's, with its minute between mails, its "Ny kode sendt" and the line
   * to support.
   */
  const codeStep = (sent: ReactNode, onSubmit: () => void, onAgain: () => void, signup = false) => (
    <>
      <View style={styles.titled}>
        {heading(tr.checkEmail)}
        {intro(sent)}
      </View>
      {field(tr.enterCode, <CodeBoxes value={code} onChangeText={setCode} onSubmit={onSubmit} label={tr.enterCode} disabled={busy} />)}
      {fieldError && !fieldError.field && <Text style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{fieldError.message}</Text>}
      {errorLine}
      <Button label={busy && !sendingCode ? tr.signingIn : tr.continueLabel} onPress={onSubmit} busy={busy && !sendingCode} disabled={code.length < CODE_LENGTH || sendingCode} />
      <View style={styles.again}>
        <Text style={[styles.againText, { color: t.text }]}>{tr.noMail} </Text>
        <TextButton
          // The seconds are seen, not read aloud every second: the name stays "Send igen", the state dimmed.
          label={signup && cooldownLeft > 0 ? `${tr.sendAgain} ${tr.resendIn(cooldownLeft)}` : tr.sendAgain}
          accessibilityLabel={tr.sendAgain}
          onPress={onAgain}
          disabled={busy || (signup && cooldownLeft > 0)}
          hitSlop={12}
          textStyle={styles.againText}
        />
      </View>
      {resent && (
        <Text accessibilityLiveRegion="polite" style={[styles.againText, { color: t.muted, textAlign: "center" }]}>
          {signup ? tr.signupCodeResent : tr.codeResent}
        </Text>
      )}
      {signup && (
        <View style={styles.again}>
          <Text style={[styles.againText, { color: t.text }]}>{tr.signupCodeHelp} </Text>
          <TextButton
            label={tr.writeTo(SUPPORT_EMAIL)}
            role="link"
            onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`).catch(() => {})}
            hitSlop={12}
            textStyle={styles.againText}
          />
        </View>
      )}
    </>
  );
  const bold = (text: string) => <Text style={{ fontWeight: "700", color: t.text }}>{text}</Text>;

  let content: ReactNode = null;
  if (card === "login") {
    content = (
      <>
        {heading(tr.signInHeading)}
        <View style={styles.stack}>
          {emailField(() => passwordRef.current?.focus())}
          {field(
            tr.password,
            <>
              <PasswordInput
                ref={passwordRef}
                value={password}
                onChangeText={(text) => {
                  const grew = text.length - password.length > 1;
                  setPassword(text);
                  if (!grew) return;
                  // The phone's saved login: the address in the same moment (above).
                  const at = Date.now();
                  clearTimeout(fillCheck.current);
                  fillCheck.current = setTimeout(() => {
                    const now = latest.current;
                    if (Math.abs(emailChangedAt.current - at) <= FILL_SETTLE_MS && now.email.trim() && now.password && !now.busy) {
                      Keyboard.dismiss();
                      void run(() => login(now.email, now.password));
                    }
                  }, FILL_SETTLE_MS);
                }}
                sending={busy}
                textContentType="password"
                autoComplete="password"
                returnKeyType="go"
                onSubmitEditing={submitLogin}
                style={[fieldStyle(t), { color: t.text }]}
                accessibilityLabel={tr.password}
              />
              {/* A button's words (14, semibold) in the link colour; 32pt drawn, 44pt to the finger (hitSlop). */}
              <TextButton label={tr.forgotPassword} onPress={() => setForgotOpen(true)} hitSlop={{ top: 6, bottom: 6, right: 8 }} style={styles.forgot} />
            </>,
          )}
          {errorLine}
          <Button label={busy && !sendingCode ? tr.signingIn : tr.signIn} onPress={submitLogin} busy={busy && !sendingCode} disabled={!email.trim() || !password || sendingCode} />
        </View>
        {/* Figma "Login -mobile" (2026-12-18): the way to the sign-up, under the form, in the link's violet. */}
        <TextButton label={tr.newHere} onPress={() => show("signup")} hitSlop={6} style={styles.newHere} />
      </>
    );
  } else if (card === "askCode") {
    content = (
      <>
        <View style={styles.titled}>
          {heading(tr.sendCode)}
          {intro(tr.askCodeIntro)}
        </View>
        <View style={styles.stack}>
          {emailField(() => {
            setCodeFrom("askCode");
            void sendLoginCode();
          })}
          {errorLine}
          <Button
            label={busy ? tr.sending : tr.continueLabel}
            onPress={() => {
              setCodeFrom("askCode");
              void sendLoginCode();
            }}
            busy={busy}
            disabled={!email.trim()}
          />
        </View>
      </>
    );
  } else if (card === "loginSent") {
    content = codeStep(tr.loginCodeSent(bold(email.trim())), submitLoginCode, () => sendLoginCode(true));
  } else if (card === "reset") {
    content = (
      <>
        <View style={styles.titled}>
          {heading(tr.resetHeading)}
          {intro(tr.resetIntro)}
        </View>
        <View style={styles.stack}>
          {emailField(() => void sendReset())}
          {errorLine}
          <Button label={busy ? tr.sending : tr.sendResetLink} onPress={() => void sendReset()} busy={busy} disabled={!email.trim()} />
        </View>
      </>
    );
  } else if (card === "resetSent") {
    content = (
      <>
        <View style={styles.titled}>
          {heading(tr.checkEmail)}
          {intro(tr.resetSent)}
        </View>
        <Button label={tr.goToLogin} variant="secondary" onPress={() => show("login")} />
      </>
    );
  } else if (card === "signup") {
    content = (
      <>
        <View style={styles.titled}>
          {heading(tr.createAccount)}
          {intro(tr.signupIntro)}
        </View>
        <View style={styles.stack}>
          {field(
            tr.firstNames,
            <TextField value={firstName} onChangeText={setFirstName} autoComplete="given-name" textContentType="givenName" autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => lastNameRef.current?.focus()} invalid={fieldError?.field === "firstName"} accessibilityLabel={tr.firstNames} />,
            "firstName",
          )}
          {field(
            tr.lastNames,
            <TextField ref={lastNameRef} value={lastName} onChangeText={setLastName} autoComplete="family-name" textContentType="familyName" autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => signupEmailRef.current?.focus()} invalid={fieldError?.field === "lastName"} accessibilityLabel={tr.lastNames} />,
            "lastName",
          )}
          <Text style={[styles.hint, { color: t.text }]}>{tr.realNameHint}</Text>
        </View>
        <View style={styles.stack}>
          {emailField(() => newPasswordRef.current?.focus(), "email", true)}
          {field(
            tr.newPasswordLabel,
            <PasswordInput
              ref={newPasswordRef}
              value={newPassword}
              onChangeText={(text) => {
                setNewPassword(text);
                if (fieldError?.field === "password") setFieldError(null);
              }}
              textContentType="newPassword"
              autoComplete="new-password"
              returnKeyType="go"
              onSubmitEditing={() => sendSignup()}
              style={[fieldStyle(t, fieldError?.field === "password"), { color: t.text }]}
              accessibilityLabel={tr.newPasswordLabel}
            />,
            "password",
          )}
        </View>
        {/* The row's own inset pulled back: its words line up with the fields', its tick with their right edge. */}
        <View style={styles.tickRow}>
          <CheckRow label={tr.confirmedAdult} checked={adult} onPress={() => setAdult((v) => !v)} />
        </View>
        <View style={styles.stack}>
          {fieldError && !fieldError.field && <Text style={[styles.error, { color: t.danger, backgroundColor: t.dangerBg }]}>{fieldError.message}</Text>}
          {errorLine}
          <Button
            label={busy ? tr.creatingAccount : tr.continueLabel}
            onPress={() => sendSignup()}
            busy={busy}
            disabled={!firstName.trim() || !lastName.trim() || !email.trim() || !newPassword || !adult}
          />
          <Text style={[styles.privacyNote, { color: t.text }]}>
            {tr.privacyNote(
              (text) => (
                <Text onPress={() => open(PRIVACY_URL)} accessibilityRole="link" style={{ color: t.link }}>
                  {text}
                </Text>
              ),
              (text) => (
                <Text onPress={() => open(TERMS_URL)} accessibilityRole="link" style={{ color: t.link }}>
                  {text}
                </Text>
              ),
            )}
          </Text>
        </View>
      </>
    );
  } else if (card === "signupSent") {
    content = codeStep(tr.signupCodeSent(bold(email.trim())), submitSignupCode, () => sendSignup(true), true);
  } else if (card === "twoStep") {
    // Only passkeys on the account: this build either uses them, or says it cannot.
    const passkeyOnly = !!twoStep && !twoStep.methods.totp && twoStep.methods.passkey;
    // No app either (a passkey kept while passkeys are off): the recovery codes are what is left.
    const codesOnly = !!twoStep && !twoStep.methods.totp && !twoStep.methods.passkey;
    const said = codesOnly || (recoveryShown && !passkeyOnly) ? tt.recoveryOnlyIntro : !passkeyOnly ? tt.codeIntro : passkeysAvailable() ? tt.passkeyIntro : tt.noMethodHere;
    content = (
      <>
        <View style={styles.titled}>
          {heading(tt.heading)}
          {intro(said)}
        </View>
        <TwoStepForm methods={twoStep?.methods ?? null} verify={checkTwoStep} recovery={recoveryShown} onRecovery={setRecoveryShown} />
        {errorLine}
        <View style={styles.links}>
          <TextButton label={tt.cantUse} onPress={() => show("twoStepHelp")} hitSlop={12} style={styles.link} />
          <TextButton label={tt.signOut} onPress={leaveTwoStep} hitSlop={12} style={styles.link} />
        </View>
      </>
    );
  } else if (card === "twoStepHelp") {
    content = (
      <>
        <View style={styles.titled}>
          {heading(tt.helpHeading)}
          {twoStep?.methods.recoveryCode !== false && intro(tt.helpIntro)}
        </View>
        {twoStep?.methods.recoveryCode !== false && (
          <Button label={tt.useRecoveryCode} variant="secondary" onPress={() => {
              setRecoveryShown(true);
              show("twoStep");
            }}
            disabled={resetting}
          />
        )}
        {twoStep?.methods.mitid && (
          <View style={styles.titled}>
            <Text accessibilityRole="header" style={[styles.subheading, { color: t.text }]}>{tt.mitidHeading}</Text>
            {intro(tt.mitidBody)}
            <Button label={tt.mitidReset} variant="secondary" onPress={() => void resetWithMitid()} busy={resetting} />
          </View>
        )}
        {errorLine}
        <View style={styles.titled}>
          <Text accessibilityRole="header" style={[styles.subheading, { color: t.text }]}>
            {/* "Har du ingen af delene?" only when both ways are above it. */}
            {twoStep?.methods.recoveryCode === false
              ? twoStep.methods.mitid
                ? tt.contactHeadingNoMitid
                : tt.contactHeadingAlone
              : twoStep?.methods.mitid
                ? tt.contactHeading
                : tt.contactHeadingNoCodes}
          </Text>
          {intro(tt.contactBody)}
          <Button label={tt.contactUs} variant="secondary" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`).catch(() => {})} disabled={resetting} />
        </View>
        <View style={styles.links}>
          <TextButton label={tt.signOut} onPress={leaveTwoStep} hitSlop={12} style={styles.link} />
        </View>
      </>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {/* The frame's ground: white, to the muted grey three quarters down. */}
      <LinearGradient colors={[t.bg, t.surface]} locations={[0, 0.7266]} style={StyleSheet.absoluteFill} />
      <ScrollView
        contentContainerStyle={[styles.door, { paddingTop: insets.top + 64, paddingBottom: insets.bottom + 40 }]}
        keyboardShouldPersistTaps="handled"
        bounces={false}
        overScrollMode="never"
        importantForAccessibility={card ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={!!card}
      >
        <View style={styles.top}>
          <View style={styles.brandRow}>
            <Image source={dark ? markDark : mark} style={styles.mark} contentFit="contain" accessibilityIgnoresInvertColors />
            <Text style={[DISPLAY, styles.brandName, { color: t.text }]}>Theta</Text>
          </View>
          <Text accessibilityRole="header" style={[DISPLAY, styles.headline, { color: t.accent }]}>
            {tr.pitchHeadline}
          </Text>
        </View>

        <PitchSlider bleed={DOOR_PADDING} />

        <View style={styles.actions}>
          {/*
           * A sign-out notice ("Din konto er slettet.", "Du er blevet logget ud …") stands
           * centred in the room just above the buttons, which the slider's bottom and the
           * page's gap leave anyway: the page keeps the plain front door's height, with nothing
           * to scroll. Text too tall for that room (large text, a long translation) takes a
           * row of its own instead, so it never covers the dots or the buttons.
           */}
          {notice && (
            <View style={noticeFits ? styles.noticeRoom : null}>
              <Text
                onLayout={(e) => setNoticeFits(e.nativeEvent.layout.height <= NOTICE_ROOM)}
                style={[styles.notice, { color: t.text }]}
              >
                {tr.notice(notice)}
              </Text>
            </View>
          )}
          {invitation && (
            <View style={[styles.noteBox, { backgroundColor: t.surface }]}>
              <Text style={{ color: t.text, fontSize: 14 }}>{tr.invitationHeld}</Text>
              <Text
                // The signup spends the invitation, so the login after it must not open it again ("already used").
                onPress={() => {
                  holdLink(null);
                  open(`${THETA_URL}${invitation}`);
                }}
                style={[styles.noteLink, { color: t.link }]}
                suppressHighlighting
              >
                {tr.invitationNewcomer}
              </Text>
            </View>
          )}
          {publicKind && held && (
            <View style={[styles.noteBox, { backgroundColor: t.surface }]}>
              <Text style={{ color: t.text, fontSize: 14 }}>{tr.publicLinkHeld(publicKind)}</Text>
              <Text onPress={() => open(`${THETA_URL}${held}`)} style={[styles.noteLink, { color: t.link }]} suppressHighlighting>
                {tr.readInBrowser}
              </Text>
            </View>
          )}
          <Button label={tr.signIn} onPress={() => show("login")} style={styles.big} />
          {/* The brand's outline, not the grey secondary: members missed it beside "Log ind" (2026-12-18). */}
          <Button label={tr.newHere} variant="outline" onPress={() => show("signup")} style={styles.big} />
        </View>
      </ScrollView>

      {/* The two-step card's page is white (or the dark ground): the clock and icons must show on it. */}
      {TWO_STEP_CARDS.includes(card) && <StatusBar style={dark ? "light" : "dark"} />}
      <AuthSheet
        open={card !== null}
        // Out of the two-step card is out of the pending session (OSO-2226): only its "Log ud" does that.
        onClose={TWO_STEP_CARDS.includes(card) ? () => {} : () => setCard(null)}
        closable={!TWO_STEP_CARDS.includes(card)}
        onBack={back}
        step={card ?? undefined}
        depth={card ? STEP_DEPTH[card] : 0}
        head={<Image accessibilityIgnoresInvertColors source={wordmark} style={styles.smallWordmark} contentFit="contain" accessibilityLabel="Theta" accessibilityRole="image" />}
      >
        {content}
      </AuthSheet>
      {/* "JEG HAR GLEMT MIN ADGANGSKODE" (Figma "Reset code modal", the web's dialog): the two ways in without the password, in the app's drawer. */}
      <Sheet open={forgotOpen} onClose={() => setForgotOpen(false)}>
        <SheetTitle>{tr.forgotPassword}</SheetTitle>
        <View style={styles.choices}>
          <ForgotChoice
            title={tr.resetHeading}
            text={tr.resetIntro}
            onPress={() => {
              setForgotOpen(false);
              show("reset");
            }}
          />
          <ForgotChoice
            title={tr.sendCode}
            text={tr.codeChoiceIntro}
            onPress={() => {
              setForgotOpen(false);
              askForCode();
            }}
          />
        </View>
      </Sheet>
    </View>
  );
}

/** A choice in the forgotten password's drawer: the pale violet card, its words and a ›. Edged where Høj kontrast asks for one (`solidEdge`). */
function ForgotChoice({ title, text, onPress }: { title: string; text: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <DrawerPressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${text}`}
      style={({ pressed }) => [styles.choice, { backgroundColor: t.primaryMuted, borderColor: t.solidEdge ?? t.primaryMuted, opacity: pressed ? 0.8 : 1 }]}
    >
      <View style={styles.choiceWords}>
        <Text style={[styles.choiceTitle, { color: t.text }]}>{title}</Text>
        <Text style={[styles.intro, { color: t.subtle }]}>{text}</Text>
      </View>
      <Ionicons name="chevron-forward" size={24} color={t.text} />
    </DrawerPressable>
  );
}

/**
 * Signed in on what was kept while the server does not answer (OSO-1068): said
 * once each time the line goes — at a launch without one, or when the /me
 * poll loses it — and the app stays usable on what it has. When it is back,
 * every page on screen reads again: what failed meanwhile ("Ikke gemt på
 * telefonen", src/ui/OfflineState.tsx) fills in by itself.
 */
export function OfflineToast() {
  const { offline } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const t = useT(m);
  const was = useRef(false);
  useEffect(() => {
    if (offline && !was.current) toast(t.offlineShowingKept);
    if (!offline && was.current) void qc.invalidateQueries();
    was.current = offline;
  }, [offline, toast, qc, t]);
  return null;
}

/** A stored session we could not check, and nothing kept to open on: no network. Not a logout. */
export function OfflineScreen() {
  const c = useColorScheme() === "dark" ? DARK : LIGHT;
  const { retry } = useAuth();
  const t = useT(m);
  const tc = useT(common);
  return (
    <View style={[styles.offline, { backgroundColor: c.page }]}>
      <Image accessibilityIgnoresInvertColors source={wordmark} style={[styles.wordmarkLarge, { marginBottom: 16 }]} contentFit="contain" accessibilityLabel="Theta" />
      <Text style={[styles.title, { color: c.text, marginBottom: 0 }]}>{t.noConnection}</Text>
      <Text style={{ color: c.subtle, textAlign: "center", fontSize: 14 }}>{t.serverUnreachable}</Text>
      <GradientButton label={tc.tryAgain} onPress={retry} style={{ alignSelf: "stretch", marginTop: 20 }} />
    </View>
  );
}

const LANGUAGE_NAME = { da: "languageDanish", en: "languageEnglish", kl: "languageGreenlandic" } as const;

/**
 * THE FIRST LAUNCH ON A PHONE NOT IN DANISH (OSO-1605): Dansk, or the phone's
 * own language as Theta has it (src/i18n/phone.ts), before the login. Said in
 * both, the phone's first, for whoever reads only the one: Udseende's heading
 * and intro, which carry it already. Each answer is its language's own name,
 * read in that voice. Asked once; Udseende changes it later.
 */
export function LanguageScreen({ other, onChoose }: { other: Locale; onChoose: (locale: Locale) => void }) {
  const c = useColorScheme() === "dark" ? DARK : LIGHT;
  const theirs = translate(settings, other);
  const da = translate(settings, "da");
  const insets = useSafeAreaInsets();
  // It scrolls, as the login does: in the largest text the two intros push the answers below the screen.
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      // As the login: no bounce (Thea, 2026-10-07).
      bounces={false}
      overScrollMode="never"
      style={{ backgroundColor: c.page }}
      contentContainerStyle={[styles.languagePage, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}
    >
      <Image accessibilityIgnoresInvertColors source={wordmark} style={[styles.wordmarkLarge, { marginBottom: 16 }]} contentFit="contain" accessibilityLabel="Theta" />
      <Text accessibilityRole="header" accessibilityLanguage={other} style={[styles.title, { color: c.text, marginBottom: 8, textAlign: "center" }]}>
        {theirs.languageHeading}
      </Text>
      <Text accessibilityLanguage={other} style={[styles.languageIntro, { color: c.subtle }]}>{theirs.languageIntro}</Text>
      <Text accessibilityLanguage="da" style={[styles.languageIntro, { color: c.subtle }]}>{da.languageIntro}</Text>
      {(["da", other] as const).map((l) => (
        <Button key={l} label={translate(settings, l)[LANGUAGE_NAME[l]]} lang={l} variant="secondary" onPress={() => onChoose(l)} style={styles.languageButton} />
      ))}
    </ScrollView>
  );
}

/** The welcome screen's side padding; the slider reaches out over it (PitchSlider's `bleed`). */
const DOOR_PADDING = 32;
/** The room above the buttons a sign-out notice may fill: `door`'s gap (32) and the slider's bottom padding (24). */
const NOTICE_ROOM = 56;

const styles = StyleSheet.create({
  // The welcome screen (Figma App 148:5586): brand and headline, the slider, the buttons.
  door: { flexGrow: 1, justifyContent: "space-between", alignItems: "center", paddingHorizontal: DOOR_PADDING, gap: 32, width: "100%", maxWidth: 500, alignSelf: "center" },
  top: { alignItems: "center", gap: 12, width: "100%" },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  mark: { width: 24, height: 24 },
  brandName: { fontSize: 16, lineHeight: 22, letterSpacing: -0.32 },
  headline: { fontSize: 32, lineHeight: 37, textAlign: "center" },
  actions: { width: "100%", maxWidth: 322, gap: 16 },
  big: { minHeight: 48 },
  // The 32 of `door`'s gap and the 24 under the slider's dots (PitchSlider): the notice fills them, out of the flow.
  noticeRoom: { position: "absolute", left: 0, right: 0, bottom: "100%", height: NOTICE_ROOM, justifyContent: "center" },
  notice: { fontSize: 14, lineHeight: 20, textAlign: "center" },
  noteBox: { padding: 12, borderRadius: 8 },
  noteLink: { fontSize: 14, fontWeight: "500", marginTop: 8 },
  // The cards (Login 148:5598, Get code 148:5613, Create account 148:5742).
  smallWordmark: { width: 46, height: 22 },
  titled: { gap: 8 },
  heading: { fontSize: 20, lineHeight: 28, fontWeight: "600" },
  intro: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  stack: { gap: 16 },
  tickRow: { marginHorizontal: -16, marginVertical: -8 },
  field: { gap: 4 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  fieldError: { fontSize: 12, marginTop: 2 },
  forgot: { alignSelf: "flex-start", minHeight: 32, justifyContent: "center", paddingRight: 4 },
  newHere: { alignSelf: "center", minHeight: 32, justifyContent: "center", marginTop: 48 },
  // The forgotten password's drawer (Figma "Reset code modal"): two cards, 8 apart.
  choices: { marginHorizontal: 16, marginBottom: 16, gap: 8 },
  choice: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 20, paddingLeft: 20, paddingRight: 12, borderRadius: 12, borderWidth: 1 },
  choiceWords: { flex: 1, gap: 2 },
  choiceTitle: { fontSize: 16, lineHeight: 24, fontWeight: "600" },
  hint: { fontSize: 12, lineHeight: 16, fontWeight: "400" },
  privacyNote: { fontSize: 12, lineHeight: 16, fontWeight: "400", textAlign: "center", marginTop: 8 },
  error: { fontSize: 14, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, overflow: "hidden" },
  again: { flexDirection: "row", justifyContent: "center", flexWrap: "wrap", marginTop: 16 },
  againText: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  subheading: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  // The two-step card's ways on: each a finger's height (44pt) with its hitSlop.
  links: { gap: 8, alignItems: "flex-start" },
  link: { minHeight: 32, justifyContent: "center" },
  // The offline and language screens, as they were.
  wordmarkLarge: { width: 147, height: 72 },
  title: { fontSize: 20, fontWeight: "600", marginBottom: 24 },
  offline: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 8 },
  languagePage: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 8 },
  languageIntro: { fontSize: 14, lineHeight: 20, textAlign: "center", maxWidth: 384 },
  languageButton: { width: "100%", maxWidth: 384, alignSelf: "center", marginTop: 8 },
});
