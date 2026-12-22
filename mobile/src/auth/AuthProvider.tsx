import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Platform } from "react-native";

import { forgetEverything, ME, readStored, writeStored } from "../cache";
import ThetaCalls from "../../modules/theta-calls";
import { forgetVoipSubscription } from "../experiments/calls/voip";
import { forgetDmNotifications, getPushToken, pushCapabilities, pushProblem } from "../push";
import { takeOldLoginLinks } from "../shell/routes";
import { apiFetch, errorCode } from "./http";
import { isTwoStepRequired, offerAfterSignIn, serverSentence, verifyTwoStep, type TwoStep, type TwoStepMethod, type VerifyRefusal } from "./twoStep";
import { afterRead, readStoredSession } from "./storedSession";
import { noSavedLoginsSheet } from "./savedLogins";
import { forgetDockCounts, freshCounts, waitForFreshCounts } from "../shell/dockCounts";

/**
 * The app owns the session (theta-internal/plans/superpowers/specs/2026-09-23-native-app-revised.md §1).
 *
 * Login is `POST /sessions`; its token goes to SecureStore (Keychain /
 * Keystore) and every native call carries it as a bearer. The same response's
 * `Set-Cookie: _t` lands in the native cookie store the WebViews read, and the
 * shell mounts only after login — so the web tabs start logged in on the SAME
 * session row, and "Mine aktive logins" shows one device.
 */

export type Me = {
  id: number;
  name: string | null;
  email: string;
  avatar: { small: string; medium: string; large: string } | null;
  /** `unreadMessageCount` moves with every new message, also in a conversation already unread (optional: older servers omit it). */
  badges: { unreadNotificationCount: number; unreadConversationCount: number; unreadMessageCount?: number };
  /** `invite`: may make personal invitation links (OSO-454; optional: older servers omit it). */
  can: { administerSite: boolean; handleReports?: boolean; invite?: boolean };
  /** The UI language the person chose (Udseende, in the app or on the web); null until they choose (optional: older servers omit it). */
  locale?: string | null;
  /** The colour theme the person chose (Udseende, in the app or on the web); null until they choose (optional: older servers omit it). */
  theme?: string | null;
  /** The rest of Udseende (OSO-1243/1244/1245): Tekststørrelse, Ekstra tydelig tekst, Høj kontrast; null until chosen (optional: older servers omit them). */
  textSize?: string | null;
  boldText?: boolean | null;
  highContrast?: boolean | null;
  /** Show the welcome screen (OSO-974): a new account, never welcomed, in no group (optional: older servers omit it). */
  welcome?: boolean;
  /** Moves when somebody else posts in one of your groups; only compared (optional: older servers omit it). */
  groupActivity?: string | null;
  /** False for an account with no password (OSO-1081: an event sign-up's); older servers omit it, read as true. */
  hasPassword?: boolean;
  /** "Hvem kan skrive til dig" as two levels (OSO-1341): true = anything but Alle (optional: older servers omit it). */
  dmSharedGroupsOnly?: boolean;
  /** "Hvem kan skrive til dig", three levels (Kontakter R13); optional: older servers omit it. */
  whoCanMessage?: "everyone" | "contacts_and_groups" | "contacts";
  /** The experiments granted to this person on /admin (optional: older servers omit it). */
  experiments?: string[];
  /** Granted AND switched on by the person, on every device (OSO-1075; optional: older servers omit it). */
  enabledExperiments?: string[];
  /**
   * Verification is required to take part (OSO-1577): whether this account is verified and how, the date the
   * rule starts (null: no rule) and whether it has started. Read-only is `enforced && !isVerified`
   * (src/verification/gate.ts). Optional: older servers omit it.
   */
  verification?: { isVerified: boolean; method: "mitid" | "theta" | null; requiredFrom: string | null; enforced: boolean };
  /**
   * Offer two-step after a sign-in and in the welcome (the server decides: live, none on, MitID-verified,
   * not turned down twice, the last time 30+ days ago). Optional: older servers omit it.
   */
  twoStepOffer?: boolean;
  /**
   * How many more times a name already set may change (drizzle/0201): one free change per account, and
   * support may give another. 0: the name fields are read-only. Optional: older servers omit it.
   */
  nameChangesLeft?: number;
  /**
   * "Navn bekræftet" (tier 2): the legal name, from MitID or typed by Theta from an ID, while the
   * person shows a confirmed name; null when off. Only on Me and the profile (optional: older servers omit it).
   */
  verifiedName?: VerifiedName | null;
  /** Signed in AS an organisation (drizzle/0216), or null for a person (optional: older servers omit it). */
  organisation?: { id: number } | null;
  /** The organisations that vouch for this person (drizzle/0217; optional: older servers omit it). */
  vouchedBy?: { id: number; name: string }[];
};

/** A confirmed name's legal name and where it came from. */
export type VerifiedName = { legalName: string; source: "mitid" | "theta" };

/** Why the login screen is showing, when it is not a plain launch: worded in src/i18n/messages/auth.ts. */
export type SignedOutNotice = "loggedOut" | "loginBroken" | "accountDeleted" | "linkRetired";
export type LoginError = "invalidCredentials" | "invalidCode" | "rateLimited" | "offline" | "unknown" | "appUpdateRequired" | "twoStepRequired" | SignupCodeRefusal;
/**
 * Why open sign-up's code was refused (2026-12-08): the 401's `fields[0].code`
 * (backend signup-requests.ts). A server that gives none is `invalidCode`.
 */
export type SignupCodeRefusal = "signupCodeWrong" | "signupCodeExpired" | "signupCodeTooManyTries";
const SIGNUP_REFUSALS: readonly SignupCodeRefusal[] = ["signupCodeWrong", "signupCodeExpired", "signupCodeTooManyTries"];
/** What open sign-up's form can be refused for, beyond a login's: a field the server named (`422`). */
export type SignupError = LoginError | { field: "firstName" | "lastName" | "email" | "password" | null; message: string };

export type AuthState =
  | { status: "loading" }
  /** A stored session that could not be checked — no network. Not a logout. */
  | { status: "offline" }
  | { status: "signedOut"; notice?: SignedOutNotice }
  | { status: "signedIn"; token: string; me: Me }
  /**
   * TOTRINSBEKRÆFTELSE (OSO-2226, spec D4): a session of an account with
   * two-step that has not passed it. The token is stored (it IS the session),
   * but the server answers nothing but the two-step routes and Log ud: the
   * login screen shows its two-step card. A sign-in lands here, and so does a
   * signed-in app whose owner turned two-step on somewhere else (a `403
   * twoStepRequired` from any call): never signed out for it.
   */
  | { status: "pending"; token: string; email: string | null };

type AuthApi = {
  state: AuthState;
  /** Signed in on what was kept (src/cache.ts) while the server does not answer (OSO-1068). */
  offline: boolean;
  /** Resolves to what went wrong, or null on success. */
  login: (login: string, password: string) => Promise<LoginError | null>;
  /**
   * Mail a login link and its code (OSO-866, OSO-1056) — the link opens this
   * app, which redeems it. The server answers 202 whether or not the address
   * has an account, so null here means "sent, if there is one".
   */
  requestCode: (email: string) => Promise<LoginError | null>;
  /** Sign in with the code from that mail. Every refusal is `invalidCode`. */
  loginWithCode: (email: string, code: string) => Promise<LoginError | null>;
  /**
   * OPEN SIGN-UP (2026-11-27), step one: the name, the address and a password.
   * The server answers 202 for every address and mails a code; this answers
   * this phone's key for the request (the code is spent only with it), or what
   * went wrong. No account exists until `signupWithCode`.
   */
  requestSignup: (input: { firstName: string; lastName: string; email: string; password: string; confirmedAdult: true; request?: string }) => Promise<{ request: string } | { error: SignupError }>;
  /**
   * Open sign-up, step two: the code makes the account (or signs the address's account in). A refusal is
   * why, when the server says (`SignupCodeRefusal`), else `invalidCode`.
   */
  signupWithCode: (email: string, code: string, request: string) => Promise<LoginError | null>;
  /**
   * "Jeg har glemt min adgangskode": a mail with a link to set a new one
   * (`POST /password-resets`). The server answers 202 for every address, so
   * only a refusal about the caller (too many, offline) comes back.
   */
  requestPasswordReset: (email: string) => Promise<LoginError | null>;
  logout: (notice?: SignedOutNotice) => Promise<void>;
  /** The session died somewhere else (a 401 from any call): back to the login screen. */
  expired: () => void;
  /** The account was deleted (from the web's settings): forget the session locally, say so. */
  accountDeleted: () => void;
  /** Check the stored session again (from the offline screen). */
  retry: () => void;
  /** Read /me now, not at the next poll — after a write that moves a badge (mark read). */
  refreshMe: () => Promise<void>;
  /** Register this device for push if it is not yet (after the phone's permission was granted). */
  registerPush: () => void;
  /**
   * The guard `registerPush` keeps (OSO-839), for a registration made elsewhere
   * (calls' VoIP row): taken when it starts, it answers false once a logout has
   * begun or the session was signed out since.
   */
  sessionGuard: () => () => boolean;
  /** A call was refused with `403 twoStepRequired`: this session is pending (the two-step card). */
  twoStepRequired: () => void;
  /** The pending session's second factor; null once it passed and the app is signed in. */
  passTwoStep: (method: TwoStepMethod, code?: string, onPassed?: (doc: TwoStep | null) => void) => Promise<VerifyRefusal | null>;
  /** The pending session has passed some other way (MitID took two-step off): read `/me` and sign in. */
  twoStepDone: () => Promise<boolean>;
  /** The passkey sign-in (D3): the credential answering `POST /sessions/passkey/options`. */
  loginWithPasskey: (credential: Record<string, unknown>) => Promise<LoginError | null>;
};

const TOKEN_KEY = "theta.session";
const PUSH_KEY = "theta.push-subscription";
/** How long a logout waits for a push registration still on its way (OSO-839). */
const PUSH_SETTLE_MS = 5000;
/** How long, past that, the old session is kept for a slow registration to take its row back. */
const PUSH_LATE_MS = 60_000;
const wait = <T,>(ms: number, value: T) => new Promise<T>((done) => setTimeout(() => done(value), ms));

/**
 * This device's push registration (OSO-839): the Expo token it was made with,
 * the server's id for it, and whose it is. A build before OSO-839 stored the
 * id alone (`legacy`): this session's own (a sign-out deletes it), made again
 * once with its token.
 */
type SavedPush = { id: string; deviceToken?: string; userId?: number; legacy?: true };
async function savedPush(): Promise<SavedPush | null> {
  const raw = await SecureStore.getItemAsync(PUSH_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<SavedPush> | null;
    if (v && typeof v === "object" && v.id !== undefined) return { id: String(v.id), deviceToken: v.deviceToken, userId: v.userId };
  } catch {
    // The old bare id.
  }
  return { id: raw, legacy: true };
}
/** What the stored registration said this build draws; a build that says more registers again (OSO-1028). */
const PUSH_CAPABILITIES_KEY = "theta.push-capabilities";
const ME_POLL_MS = 15_000;
/** How long a launch on the kept `/me` waits for the real one before saying it is offline. */
const CHECK_PATIENCE_MS = 8000;

const AuthContext = createContext<AuthApi | null>(null);

export function useAuth(): AuthApi {
  const a = useContext(AuthContext);
  if (!a) throw new Error("AuthProvider missing");
  return a;
}

/** Auth, or null where there is none (fixture mode). */
export function useAuthMaybe(): AuthApi | null {
  return useContext(AuthContext);
}

/** Signed in on what was kept, with no answer from the server (OSO-1068); never in fixture mode. */
export function useOffline(): boolean {
  return useContext(AuthContext)?.offline ?? false;
}

/** The token, for callers outside React (the DM transport). */
export function useSessionToken(): string | null {
  const { state } = useAuth();
  return state.status === "signedIn" ? state.token : null;
}

/**
 * The server's own sentence for `appUpdateRequired` (D13: this app is too old
 * for the account's two-step), shown in place of ours when it sent one.
 */
let updateSentence: string | null = null;
export const appUpdateSentence = () => updateSentence;

function loginError(status: number, body: unknown): LoginError {
  const code = errorCode(body);
  if (code === "invalidCredentials") return "invalidCredentials";
  if (code === "appUpdateRequired") {
    updateSentence = serverSentence(body);
    return "appUpdateRequired";
  }
  if (code === "twoStepRequired") return "twoStepRequired";
  if (code === "rateLimited" || status === 429) return "rateLimited";
  if (status === 0) return "offline";
  return "unknown";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const [offline, setOffline] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  // The `/me` last written for the next launch (below).
  const keptMe = useRef<string | null>(null);
  // /me reads overlap (the launch check, the poll, a mark-read's refresh):
  // only the newest ASKED may land, or an older answer puts a stale badge back.
  const meAsked = useRef(0);
  const meApplied = useRef(0);
  // The poll's reads in a row without an answer: one alone is a blip (iOS's
  // first request after the background often fails), two are a line gone.
  const meMisses = useRef(0);

  // The session a push registration belongs to (OSO-839): every sign-out
  // starts the next, so a registration answered after it stores nothing.
  const pushSession = useRef(0);
  // The registrations on their way, chained: each waits for the one before it,
  // so a logout waiting for the last waits for them all.
  const pushRun = useRef<Promise<void> | null>(null);
  // A logged-out session (OSO-839): no registration starts from the logout on,
  // not even in the render before the state says signed out; the next sign-in
  // ends it.
  const loggingOut = useRef(false);

  const signOutLocally = useCallback(async (notice?: SignedOutNotice) => {
    pushSession.current++;
    const s = stateRef.current;
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
    await SecureStore.deleteItemAsync(PUSH_KEY).catch(() => {});
    // Calls (OSO-1657): the native copy of the session goes, and the VoIP row with
    // the token that made it, best-effort and not waited for (a logout already took it, before the revoke).
    ThetaCalls?.setSession(null);
    // The call kept for "Hvordan var opkaldet?" was this account's: the next one must not be asked about it.
    if (typeof ThetaCalls?.takeEndedCall === "function") ThetaCalls.takeEndedCall();
    void forgetVoipSubscription(s.status === "signedIn" ? s.token : null);
    // forgetEverything removes the file: the next sign-in writes it again.
    keptMe.current = null;
    forgetDockCounts();
    setOffline(false);
    setState({ status: "signedOut", notice });
  }, []);

  // Signed out, by any path — logout, expiry, "Slet konto", or a launch with
  // no session: the last user's cache and drafts go (src/cache.ts), and the
  // faces of their conversations with them (OSO-951: shortcuts, Siri's
  // suggestions, message notifications).
  useEffect(() => {
    if (state.status !== "signedOut") return;
    forgetEverything();
    forgetDmNotifications();
  }, [state.status]);

  // The stored session could not be read on a locked phone (OSO-1657): how many
  // launches waited for the front, and whether one waits now.
  const lockedRetries = useRef(0);
  const unreadable = useRef(false);

  // A stored token is only a session if the server still agrees. No answer at
  // all is "offline", not "logged out": the token stays, and logging in again
  // would only make a second session.
  // With the last `/me` kept (src/cache.ts), the app opens on it at once and
  // asks the server meanwhile (OSO-1068): no wait at launch, and no network is
  // a toast over what was kept, not "Ingen forbindelse". Without it (the first
  // launch after an update), the launch waits for the answer, as before.
  const check = useCallback(async () => {
    setState({ status: "loading" });
    const stored = await readStoredSession(TOKEN_KEY);
    // A locked phone (a VoIP push launched the app in the background, OSO-1657):
    // not signed out. It stays loading and reads again when the app comes to the
    // front; any other refused read is a sign-out, as before.
    const next = afterRead(stored, { os: Platform.OS, appState: AppState.currentState, retries: lockedRetries.current });
    if (next === "wait") {
      lockedRetries.current++;
      unreadable.current = true;
      return;
    }
    if (stored.status !== "found") return setState({ status: "signedOut" });
    lockedRetries.current = 0;
    const token = stored.token;
    const kept = readStored<Me>(ME);
    if (kept) {
      // The dock waits for the server's counts before it compares (OSO-1339).
      waitForFreshCounts();
      setState({ status: "signedIn", token, me: kept });
    }
    // A slow line is said to be one, but its answer still counts when it comes —
    // unless a newer read answered first, or this session is over.
    const asked = ++meAsked.current;
    const patience = kept
      ? setTimeout(() => {
          const s = stateRef.current;
          if (s.status === "signedIn" && s.token === token && meApplied.current < asked) setOffline(true);
        }, CHECK_PATIENCE_MS)
      : null;
    const res = await apiFetch("/me", { token });
    if (patience) clearTimeout(patience);
    // Signed out meanwhile (a 401 from another call, Log ud): this answer is too late.
    const now = stateRef.current;
    if (kept && (now.status !== "signedIn" || now.token !== token)) return;
    const me = (res.body as { data?: Me | null } | null)?.data;
    // Kept: the shell's own /me reads may have answered meanwhile, and the newest wins.
    if (res.status === 200 && me) {
      if (asked < meApplied.current) return;
      meApplied.current = asked;
      freshCounts(me);
      setOffline(false);
      return setState({ status: "signedIn", token, me });
    }
    if (res.status === 0 || res.status >= 500) {
      if (!kept) return setState({ status: "offline" });
      if (asked > meApplied.current) setOffline(true);
      return;
    }
    // Two-step was turned on elsewhere, or the app was closed on the two-step card: not signed out.
    if (isTwoStepRequired(res.status, res.body)) {
      setOffline(false);
      return setState({ status: "pending", token, email: kept?.email ?? null });
    }
    // Kept, the member was looking at the app: say why it went.
    await signOutLocally(kept ? "loggedOut" : undefined);
  }, [signOutLocally]);

  // The `/me` the next launch opens with.
  useEffect(() => {
    if (state.status !== "signedIn") return;
    const text = JSON.stringify(state.me);
    if (text === keptMe.current) return;
    keptMe.current = text;
    writeStored(ME, state.me);
  }, [state]);

  useEffect(() => {
    check();
  }, [check]);

  // The session could not be read at launch (locked): again once the app is in front.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active" || !unreadable.current) return;
      unreadable.current = false;
      check();
    });
    return () => sub.remove();
  }, [check]);

  const refreshMe = useCallback(async () => {
    const s = stateRef.current;
    if (s.status !== "signedIn") return;
    const token = s.token;
    const asked = ++meAsked.current;
    const res = await apiFetch("/me", { token });
    // Only if still signed in: a poll in flight when the session ended some
    // other way (logout, "Slet konto") must not replace that notice with its own.
    const now = stateRef.current;
    if (now.status !== "signedIn" || now.token !== token) return;
    if (res.status === 401) return signOutLocally("loggedOut");
    if (isTwoStepRequired(res.status, res.body)) return setState({ status: "pending", token, email: now.me.email });
    // The poll is also how the app learns the line is gone, or back — not a
    // server error (a deploy), and not an older read than one that answered.
    if (res.status === 0) {
      if (asked > meApplied.current && ++meMisses.current >= 2) setOffline(true);
      return;
    }
    const me = (res.body as { data?: Me | null } | null)?.data;
    if (res.status !== 200 || !me || asked < meApplied.current) return;
    meApplied.current = asked;
    freshCounts(me);
    meMisses.current = 0;
    setOffline(false);
    // The same answer keeps the same state: a new object every poll (15 s)
    // changed this context for everything under it, and every row and message
    // on screen was drawn again for nothing (Thea, 2026-12-03).
    if (JSON.stringify(now.me) === JSON.stringify(me)) return;
    setState({ status: "signedIn", token, me });
  }, [signOutLocally]);

  // /me for the dock's badges and avatar, while the app is in front.
  useEffect(() => {
    if (state.status !== "signedIn") return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (!timer) timer = setInterval(refreshMe, ME_POLL_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    start();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        refreshMe();
        start();
      } else stop();
    });
    return () => {
      stop();
      sub.remove();
    };
    // Re-arm only when the session changes, not on every /me answer.
  }, [state.status === "signedIn" ? state.token : null, refreshMe]); // eslint-disable-line react-hooks/exhaustive-deps

  // Push: register this device once per session, natively — and from
  // Indstillinger → Notifikationer when the phone's permission was just granted.
  // Once more after a store update whose build draws more (pushCapabilities):
  // the session outlives the update, and the server only learns it here.
  // And again when the phone's Expo token is not the one registered (OSO-839):
  // a rotated token's row is deleted on the server (DeviceNotRegistered), and
  // the phone stood without push.
  const registerPush = useCallback(() => {
    const s = stateRef.current;
    if (s.status !== "signedIn" || loggingOut.current) return;
    const token = s.token;
    const userId = s.me.id;
    const session = pushSession.current;
    // The one before settles first (PUSH_LATE_MS at most): an old session's late
    // answer DELETEs its row, and the server upserts by Expo token, so after
    // this POST that row would be this session's, and push dead until the token
    // rotates.
    const prev = pushRun.current;
    const run = (async () => {
      if (prev) await Promise.race([prev, wait(PUSH_LATE_MS, null)]);
      const capabilities = pushCapabilities();
      const said = (await SecureStore.getItemAsync(PUSH_CAPABILITIES_KEY).catch(() => null)) ?? "";
      const saved = await savedPush();
      const known = !!saved && (saved.legacy || saved.userId === userId) && said === capabilities.join(",");
      // Registered already: the token is only compared, without a prompt or a
      // report. Also a build's before OSO-839, so the update prompts no one.
      const deviceToken = await getPushToken({ quiet: known });
      if (!deviceToken || pushSession.current !== session) return;
      if (known && saved.deviceToken === deviceToken) return;
      const register = (said: string[]) =>
        apiFetch("/me/push-subscriptions", {
          method: "POST",
          token,
          body: { kind: "expo", deviceToken, platform: Platform.OS, ...(said.length > 0 ? { capabilities: said } : {}) },
          headers: { "Idempotency-Key": `push-${deviceToken.slice(-24)}-${Date.now()}` },
        });
      let registered = capabilities;
      let res = await register(registered);
      // A server from before OSO-1028 refuses the unknown field: register without
      // it, once — a plain push beats none. Not stored as said, so the next
      // launch tries again.
      if ((res.status === 400 || res.status === 422) && registered.length > 0) {
        registered = [];
        res = await register(registered);
      }
      const id = (res.body as { data?: { id?: string | number } } | null)?.data?.id;
      if (id === undefined) {
        pushProblem("register", `registration not accepted (HTTP ${res.status})`, { status: res.status });
        return;
      }
      // Signed out while it was on its way (OSO-839): stored, it would outlive
      // the session and keep the next one from registering. Taken back with
      // the old session, which a logout keeps until this has settled.
      if (pushSession.current !== session) {
        await apiFetch(`/me/push-subscriptions/${encodeURIComponent(String(id))}`, { method: "DELETE", token }).catch(() => {});
        return;
      }
      await SecureStore.setItemAsync(PUSH_KEY, JSON.stringify({ id: String(id), deviceToken, userId })).catch(() => {});
      await SecureStore.setItemAsync(PUSH_CAPABILITIES_KEY, registered.join(",")).catch(() => {});
    })().catch(() => {});
    pushRun.current = run;
  }, []);
  useEffect(() => {
    registerPush();
  }, [state.status === "signedIn" ? state.token : null, registerPush]); // eslint-disable-line react-hooks/exhaustive-deps

  const sessionGuard = useCallback(() => {
    const session = pushSession.current;
    return () => !loggingOut.current && pushSession.current === session;
  }, []);

  // A password, a code and a link end the same way: an AuthenticatedSession whose
  // bearer token goes to SecureStore.
  /** `refusal`: what a refusal is, when the caller reads more of the answer than `loginError` does. */
  const signIn = useCallback(
    async (path: string, body: unknown, refusal: (status: number, body: unknown) => LoginError = loginError): Promise<LoginError | null> => {
      const res = await apiFetch(path, { method: "POST", body });
      const data = (res.body as { data?: { token?: string; user?: Me; twoStepRequired?: boolean } } | null)?.data;
      if (res.status >= 200 && res.status < 300 && data?.token && data.user) {
        await SecureStore.setItemAsync(TOKEN_KEY, data.token);
        loggingOut.current = false;
        // One factor of two (OSO-2226): its `user` is the identity alone; `/me` is read once it passes.
        if (data.twoStepRequired) setState({ status: "pending", token: data.token, email: data.user.email ?? null });
        else {
          offerAfterSignIn();
          setState({ status: "signedIn", token: data.token, me: data.user });
        }
        return null;
      }
      return refusal(res.status, res.body);
    },
    [],
  );

  const login = useCallback(
    (loginName: string, password: string) => signIn("/sessions", { login: loginName.trim(), password }),
    [signIn],
  );

  const requestCode = useCallback(async (email: string): Promise<LoginError | null> => {
    const res = await apiFetch("/login-codes", { method: "POST", body: { email: email.trim() } });
    return res.status >= 200 && res.status < 300 ? null : loginError(res.status, res.body);
  }, []);

  const requestPasswordReset = useCallback(async (email: string): Promise<LoginError | null> => {
    const res = await apiFetch("/password-resets", { method: "POST", body: { login: email.trim() } });
    return res.status >= 200 && res.status < 300 ? null : loginError(res.status, res.body);
  }, []);

  const loginWithCode = useCallback(
    async (email: string, code: string): Promise<LoginError | null> => {
      const error = await signIn("/login-codes/redeem", { email: email.trim(), code });
      return error === "invalidCredentials" ? "invalidCode" : error;
    },
    [signIn],
  );

  const requestSignup = useCallback(
    async (input: { firstName: string; lastName: string; email: string; password: string; confirmedAdult: true; request?: string }): Promise<{ request: string } | { error: SignupError }> => {
      const res = await apiFetch("/signup-requests", {
        method: "POST",
        body: {
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          email: input.email.trim(),
          password: input.password,
          confirmedAdult: input.confirmedAdult,
          // The key this phone already holds: its earlier codes keep working (backend signup-requests.ts).
          ...(input.request ? { request: input.request } : {}),
        },
      });
      const body = res.body as { data?: { request?: string }; error?: { code?: string; message?: string; fields?: { path?: string; message?: string }[] | null } } | null;
      if (res.status >= 200 && res.status < 300 && body?.data?.request) return { request: body.data.request };
      // A field the server named (a short password, a malformed address): said under it, in the server's words.
      const field = body?.error?.code === "validationFailed" ? body.error.fields?.[0] : undefined;
      if (field?.message) {
        const known = ["firstName", "lastName", "email", "password"] as const;
        const name = known.find((k) => k === field.path) ?? null;
        return { error: { field: name, message: field.message } };
      }
      return { error: loginError(res.status, res.body) };
    },
    [],
  );

  const signupWithCode = useCallback(
    async (email: string, code: string, request: string): Promise<LoginError | null> => {
      return signIn("/signup-requests/redeem-code", { email: email.trim(), code, request }, (status, body) => {
        const error = loginError(status, body);
        if (error !== "invalidCredentials") return error;
        const fields = (body as { error?: { fields?: { path?: string; code?: string }[] | null } } | null)?.error?.fields;
        const reason = fields?.find((f) => f.path === "code")?.code;
        return SIGNUP_REFUSALS.find((r) => r === reason) ?? "invalidCode";
      });
    },
    [signIn],
  );

  // An old login mail's link that opened the app (src/shell/routes.ts
  // `isOldLoginLink`): the mail is code-only since 2026-12-01 and nothing
  // redeems it. Signed out, the login screen says the link is gone; signed in,
  // the app has just opened. Taken once the stored session is checked, so a
  // cold start knows which.
  useEffect(() => {
    if (state.status === "loading") return;
    return takeOldLoginLinks(() => {
      if (stateRef.current.status === "signedOut") setState({ status: "signedOut", notice: "linkRetired" });
    });
  }, [state.status]);

  // Unregister the device BEFORE the session goes: afterwards nothing can
  // authenticate the removal, and the phone would keep the last user's pushes.
  const logout = useCallback(
    async (notice?: SignedOutNotice) => {
      // Signed out on purpose (another account, the phone handed over): no sheet of saved logins.
      noSavedLoginsSheet();
      const s = stateRef.current;
      if (s.status === "signedIn") {
        loggingOut.current = true;
        // A registration still on its way (OSO-839) stores nothing from here
        // on: it takes its own row back, with this session. So the session
        // goes only once that has settled: a quick one is waited for; a slow
        // one does not hold the logout up, and the session goes when it has
        // answered (PUSH_LATE_MS at most), not before, or its DELETE is a 401.
        pushSession.current++;
        const pending = pushRun.current;
        const late = !!pending && !(await Promise.race([pending.then(() => true), wait(PUSH_SETTLE_MS, false)]));
        const pushId = (await savedPush())?.id;
        if (pushId) await apiFetch(`/me/push-subscriptions/${encodeURIComponent(pushId)}`, { method: "DELETE", token: s.token });
        await forgetVoipSubscription(s.token, { wait: true });
        const revoke = () => apiFetch("/sessions/current", { method: "DELETE", token: s.token });
        if (late) void Promise.race([pending, wait(PUSH_LATE_MS, null)]).then(revoke);
        else await revoke();
      } else if (s.status === "pending") {
        // As signed in: this phone's push and VoIP rows go BEFORE the session
        // (a signed-in app the server made pending still has them). A server
        // from before the pending session could remove them answers 403: the
        // rows then go with the session's end on the server, as before.
        loggingOut.current = true;
        pushSession.current++;
        const pushId = (await savedPush())?.id;
        if (pushId) await apiFetch(`/me/push-subscriptions/${encodeURIComponent(pushId)}`, { method: "DELETE", token: s.token }).catch(() => {});
        await forgetVoipSubscription(s.token, { wait: true });
        // A pending session may always sign out (D4).
        await apiFetch("/sessions/current", { method: "DELETE", token: s.token }).catch(() => {});
      }
      await signOutLocally(notice);
    },
    [signOutLocally],
  );

  const twoStepRequired = useCallback(() => {
    const s = stateRef.current;
    if (s.status === "signedIn") setState({ status: "pending", token: s.token, email: s.me.email });
  }, []);

  /**
   * The pending session whose factor has passed: a code is spent once it has,
   * so the next Bekræft after a `/me` that did not answer only reads `/me` again.
   * Cleared once `/me` answers, either way: signed in, or pending once more
   * (two-step turned off and on again elsewhere), when a code is asked again.
   */
  const passedToken = useRef<string | null>(null);

  // Calls (OSO-1657): a pending session is no session to ring. The native copy
  // goes; the shell's calls bridge sets it again when the app is signed in.
  useEffect(() => {
    if (state.status === "pending") ThetaCalls?.setSession(null);
  }, [state.status]);

  /** The pending session's `/me`, once it has passed: signed in, with what the account holds. */
  const twoStepDone = useCallback(async (): Promise<boolean> => {
    const s = stateRef.current;
    if (s.status !== "pending") return false;
    const res = await apiFetch("/me", { token: s.token });
    const now = stateRef.current;
    if (now.status !== "pending" || now.token !== s.token) return false;
    const me = (res.body as { data?: Me | null } | null)?.data;
    if (res.status === 200 && me) {
      passedToken.current = null;
      meApplied.current = ++meAsked.current;
      freshCounts(me);
      setState({ status: "signedIn", token: s.token, me });
      return true;
    }
    if (isTwoStepRequired(res.status, res.body)) passedToken.current = null;
    if (res.status === 401) await signOutLocally("loggedOut");
    return false;
  }, [signOutLocally]);

  /**
   * After a pass: the `/me` the shell opens with, a few times over a bad line.
   * "again": the server says the session is pending (the pass was undone), so the factor is asked again.
   */
  const settlePass = useCallback(
    async (token: string): Promise<VerifyRefusal | null | "again"> => {
      for (const pause of [0, 800, 2000]) {
        if (pause) await wait(pause, null);
        if (await twoStepDone()) return null;
        if (stateRef.current.status !== "pending") return null;
        if (passedToken.current !== token) return "again";
      }
      return { kind: "offline", message: null };
    },
    [twoStepDone],
  );

  const passTwoStep = useCallback(
    async (method: TwoStepMethod, code?: string, onPassed?: (doc: TwoStep | null) => void): Promise<VerifyRefusal | null> => {
      const s = stateRef.current;
      if (s.status !== "pending") return null;
      // Passed before, `/me` not read: only `/me` again, unless the server asks for the factor once more.
      if (passedToken.current === s.token) {
        const settled = await settlePass(s.token);
        if (settled !== "again") return settled;
      }
      const refused = await verifyTwoStep(s.token, method, code, onPassed);
      // Two-step was taken off meanwhile (a reset): nothing is asked any more.
      if (refused?.kind === "notOn") return (await twoStepDone()) ? null : { kind: "offline", message: null };
      if (refused?.kind === "signedOut") {
        await signOutLocally("loggedOut");
        return null;
      }
      if (refused) return refused;
      passedToken.current = s.token;
      const settled = await settlePass(s.token);
      return settled === "again" ? { kind: "unknown", message: null } : settled;
    },
    [twoStepDone, settlePass, signOutLocally],
  );

  const loginWithPasskey = useCallback(
    async (credential: Record<string, unknown>) => {
      // Every refusal is one `401 invalidCredentials`, whose words are about a password.
      const error = await signIn("/sessions/passkey", { credential });
      return error === "invalidCredentials" ? "unknown" : error;
    },
    [signIn],
  );

  const expired = useCallback(() => {
    if (stateRef.current.status === "signedIn") signOutLocally("loggedOut");
  }, [signOutLocally]);

  // The account is gone (the web's "Slet konto", OSO-692/782): its session and
  // push subscriptions went with it on the server, so there is nothing to
  // revoke — only the local copies to forget.
  const accountDeleted = useCallback(() => {
    Notifications.setBadgeCountAsync(0).catch(() => {});
    noSavedLoginsSheet();
    signOutLocally("accountDeleted");
  }, [signOutLocally]);

  const api = useMemo(
    () => ({ state, offline, login, requestCode, loginWithCode, requestSignup, signupWithCode, requestPasswordReset, logout, expired, accountDeleted, retry: check, refreshMe, registerPush, sessionGuard, twoStepRequired, passTwoStep, twoStepDone, loginWithPasskey }),
    [state, offline, login, requestCode, loginWithCode, requestSignup, signupWithCode, requestPasswordReset, logout, expired, accountDeleted, check, refreshMe, registerPush, sessionGuard, twoStepRequired, passTwoStep, twoStepDone, loginWithPasskey],
  );
  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>;
}
