import { useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { useRouter, useSegments } from "expo-router";
import { NavigationRouteContext } from "expo-router/react-navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuthMaybe, type Me } from "../auth/AuthProvider";
import { sessionCookieScript, type BridgeMessage } from "../bridge";
import { dockSpace as dockSpaceFor } from "../Dock";
import { DOCKLESS_SCREENS } from "../tabs";
import { conversationsKey } from "../dm/hooks";
import { useLiveGroupCounts } from "../groups/hooks";
import { useMarkPushRead } from "../notifications/hooks";
import { tappedPath } from "../push";
import { useMitidFlow } from "../settings/mitid";
import { gateBlocks } from "../verification/gate";
import "../verification/quietAlerts";
import { VerificationSheet } from "../verification/VerificationSheet";
import { StepUpSheet } from "../auth/StepUpSheet";
import { TwoStepOfferHost } from "../settings/TwoStepSetup";
import { apiFetch } from "../auth/http";
import { isTwoStepRequired } from "../auth/twoStep";
import type { TabWebViewHandle } from "../TabWebView";
import { useIncomingShares } from "../share/incoming";
import { CallFeedbackSheet } from "../experiments/calls/CallFeedbackSheet";
import { minimiseCall, useCallsBridge } from "../experiments/calls/useCallsBridge";
import { noteOutsideOpen, OtaUpdates, UPDATES_ON } from "./OtaUpdates";
import {
  beskederStackRoute,
  heldLink,
  holdLink,
  incomingLink,
  isWebMitidStart,
  onHeldLink,
  nativeRouteFor,
  rootHref,
  rootPageTab,
  sameScreen,
  stackHref,
  stackTabOf,
  takeOverPattern,
  targetFor,
  type ScreenStack,
  type StackTab,
} from "./routes";

/**
 * A WebView, as the shell sees it: a pushed web screen. `id` — its route key —
 * keys its current path in `paths`; `pop` says how it closes itself.
 */
export type WebHost = { id: string; tab: ScreenStack; start: string; view: TabWebViewHandle | null; pop?: () => void };

/**
 * What the tabs share: the moves between native and web — all decided by the
 * route table (routes.ts). Every function here is stable; what changes often
 * (each pushed WebView's path) is in `useShellPaths`, for the dock alone.
 *
 * NAVIGATING FROM A SCREEN: `openPath(path)` for any web path (a native screen
 * if there is one, else a pushed web screen), `openWeb(path)` when it must be
 * the web (the directory's map, a group's Statistik). Both push a fresh screen
 * on the tab the reader is in; a tab's own root page (`/grupper/mine`, your
 * own profile, …) opens as that tab, popped to its root.
 */
type ShellApi = {
  me: Me | null;
  /**
   * The room to leave under a screen's content: the dock's, or, on a screen the
   * dock hides on (DOCKLESS_SCREENS, read from the screen's own route by
   * `useShell`), the safe area's alone. A form that kept the dock's room had an
   * empty band at its foot where the dock no longer is (OSO-1560).
   */
  dockSpace: number;
  /** The safe area's bottom inset: a dockless screen's `dockSpace`. */
  bottomInset: number;
  /** Link paths a page hands to the app instead of following (bridge.ts). */
  takeOver: RegExp;
  /** A stack tab's way to come to the front, keeping its stack (its layout registers it). */
  registerStack: (tab: StackTab, jump: (() => void) | null) => void;
  /** Any web path: its native screen if it has one, otherwise a pushed web screen — on the tab in front. */
  openPath: (path: string) => void;
  /** Always the web, as a pushed screen — what the native screens leave to it. */
  openWeb: (path: string) => void;
  /**
   * Back to the tab that opened the Beskeder screen in front (a group card's
   * "Ny gruppebesked"), with its stack as it was. False when Beskeder was
   * reached from nowhere else.
   */
  returnToOpener: () => boolean;
  onWebMessage: (host: WebHost, msg: BridgeMessage) => void;
  /** MitID in the system's auth session (src/settings/mitid.ts): one flow for the whole app. */
  mitid: ReturnType<typeof useMitidFlow>;
};

/**
 * Opret gruppe, Opret begivenhed, Ny besked, and the web's new-invitation-link
 * page: nothing on them for an account that cannot write yet. Only what goes
 * through `openPath`; a web page moving on by itself is not stopped here.
 */
const WRITES_ONLY = /^\/(grupper\/opret|begivenheder\/opret|beskeder\/ny|inviter\/nyt-link)(\/|\?|$)/;

const ShellContext = createContext<ShellApi | null>(null);
/** The web path each WebView is on, by `WebHost.id`. */
const PathsContext = createContext<Record<string, string>>({});

export function useShell(): ShellApi {
  const s = useContext(ShellContext);
  if (!s) throw new Error("ShellProvider missing");
  // The screen asking, by its route name in its stack as DockBar reads it; none outside a screen (the dock itself).
  const dockless = useDockless();
  // The inset comes with the context, not from useSafeAreaInsets here: every
  // card calls useShell, and a top inset change (the lightbox hiding the
  // status bar) would re-render them all.
  return useMemo(() => (dockless ? { ...s, dockSpace: s.bottomInset } : s), [s, dockless]);
}

function useDockless(): boolean {
  const route = useContext(NavigationRouteContext);
  return !!route && DOCKLESS_SCREENS.has(route.name);
}

/**
 * `useShell().dockSpace` for code that may render outside the shell (a
 * loader): undefined there, so it falls back to its own guess.
 */
export function useDockSpaceMaybe(): number | undefined {
  const s = useContext(ShellContext);
  const dockless = useDockless();
  if (!s) return undefined;
  return dockless ? s.bottomInset : s.dockSpace;
}

export function useShellPaths(): Record<string, string> {
  return useContext(PathsContext);
}

/** `token` is null in fixture mode (no session); `me` is then the fixture user. */
export function ShellProvider({ me, token, children }: { me: Me | null; token: string | null; children: ReactNode }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const auth = useAuthMaybe();
  const authRef = useRef(auth);
  authRef.current = auth;
  const meRef = useRef(me);
  meRef.current = me;
  const [paths, setPaths] = useState<Record<string, string>>({});
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  const stacks = useRef<Partial<Record<StackTab, () => void>>>({});
  // WebViews that already had the session cookie handed over once.
  const cookieRescued = useRef<Set<string>>(new Set());
  const loggingOut = useRef(false);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  // The stack tab in front: `["(tabs)", "(feed)", "opslag", "[id]"]` → "feed";
  // undefined in Beskeder. Under a root modal (the post composer, app/skriv.tsx)
  // it stays the tab beneath it.
  const segments = useSegments() as string[];
  const inTabs = segments[0] === "(tabs)";
  const inTabsRef = useRef(inTabs);
  inTabsRef.current = inTabs;
  const frontRef = useRef(segments[0]);
  frontRef.current = segments[0];
  const activeTab = useRef<StackTab | undefined>(undefined);
  if (inTabs) activeTab.current = stackTabOf(segments[1]);
  const inBeskeder = useRef(false);
  if (inTabs) inBeskeder.current = segments[1] === "beskeder";
  // What was opened while the tabs were not in front — a notification tap or
  // a theta:// link while the composer is up, or before the tabs have
  // mounted. A push then would stack a second set of tabs over the composer; so
  // it waits, the draft stays, and it opens on its tab once the composer is closed.
  const waiting = useRef<{ path: string; tab: ScreenStack | undefined; webOnly: boolean; outside: boolean } | null>(null);

  // Android's bar sits on the bottom edge, over its buttons; iOS's pill floats above it.
  const dockSpace = dockSpaceFor(insets.bottom);
  const ownProfile = me ? `/profil/${me.id}` : undefined;
  const takeOver = useMemo(() => takeOverPattern(ownProfile), [ownProfile]);

  const own = () => (meRef.current ? `/profil/${meRef.current.id}` : undefined);

  /**
   * Brings a tab to the front with its stack as it is. A stack that is not
   * mounted yet has nothing to keep; then the caller's href mounts it.
   */
  const opener = useRef<StackTab | undefined>(undefined);
  const returnToOpener = useCallback(() => {
    const tab = opener.current;
    opener.current = undefined;
    return !!tab && bringToFront(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bringToFront = useCallback((tab: StackTab) => {
    if (tab === activeTab.current) return true;
    const jump = stacks.current[tab];
    jump?.();
    return !!jump;
  }, []);

  /**
   * Opens a web path (spec §1 Navigation): a tab's own root page as that tab,
   * popped to its root — never a second copy of it — with the page's query as
   * the root's params (`/profil/12?mitid=verified`); anything else as a FRESH
   * screen on the tab the reader is in (feed → post 5 → group → post 5 is
   * three screens) or, from Beskeder, on the tab the path
   * belongs to (a profile, a post, a group or an event, and what those lead
   * to: on Beskeder's own stack). `outside`: a link from outside the app
   * (Mail, one held through sign-in), which opens on its own tab even with
   * Beskeder in front.
   */
  const open = useCallback(
    (path: string, tab: ScreenStack | undefined, webOnly: boolean, outside = false) => {
      // The sheet it opens is already in front (`/kontakter`, or a push of
      // several contact requests, over Kontakter): held, it would open a
      // second one once this one is closed.
      const asked = targetFor(path, { ownProfile: own(), webOnly });
      if (asked.kind === "modal" && asked.href === `/${frontRef.current}`) return;
      if (!inTabsRef.current) {
        waiting.current = { path, tab, webOnly, outside };
        return;
      }
      const fromBeskeder = !outside && (tab === "beskeder" || (!tab && inBeskeder.current));
      const t = targetFor(path, { ownProfile: own(), tab: tab === "beskeder" ? undefined : (tab ?? activeTab.current), webOnly });
      // Someone's profile, a post, a group or an event from a conversation
      // (its "…" › Profil, a sender's name, a message's link or card,
      // OSO-1163), and what a screen there opens in turn (a group's admin, an
      // event's Diskussion): on Beskeder's own stack, over the conversation,
      // so back is the conversation. On the tab it belongs to, back was that
      // tab's root under it: your own profile (Thea, 2026-10-14), the Grupper
      // list (OSO-1150).
      const overThread = t.kind === "push" && fromBeskeder ? beskederStackRoute(t.route) : null;
      if (overThread) {
        router.push(overThread as never);
      } else if (t.kind === "beskeder") {
        // Who sent the reader here, for a way straight back (returnToOpener).
        opener.current = activeTab.current ?? opener.current;
        // Inbox under the thread — see beskeder/_layout.tsx (OSO-848).
        router.navigate(t.href as never, { withAnchor: true });
      } else if (t.kind === "modal") {
        router.push(t.href as never);
      } else if (t.kind === "root") {
        // POP_TO REPLACES the root's params: a plain `/profil/12` clears a
        // `?mitid=` the last arrival left, a new one sets its own.
        if (bringToFront(t.tab)) router.dismissTo(rootHref(t.tab, path) as never);
        else router.navigate(rootHref(t.tab, path) as never);
      } else {
        const href = stackHref(t.tab, t.route);
        // A stack in front (or brought there) takes a plain push. One not mounted
        // yet gets `withAnchor`, so its root is under the screen and back lands there.
        if (bringToFront(t.tab)) router.push(href as never);
        else router.push(href as never, { withAnchor: true });
      }
    },
    [router, bringToFront],
  );

  useEffect(() => {
    const w = waiting.current;
    if (!inTabs || !w) return;
    waiting.current = null;
    open(w.path, w.tab, w.webOnly, w.outside);
  }, [inTabs, open]);

  const openPath = useCallback(
    (path: string) => {
      // A page whose only business is a write (OSO-1577): a read-only account gets the sheet, not the form.
      if (WRITES_ONLY.test(path) && gateBlocks()) return;
      minimiseCall();
      open(path, undefined, false);
    },
    [open],
  );
  const openWeb = useCallback((path: string) => (minimiseCall(), open(path, undefined, true)), [open]);
  const openOutside = useCallback((path: string) => (minimiseCall(), noteOutsideOpen(), open(path, undefined, false, true)), [open]);
  // The thread of a call answered outside the app opens UNDER the full-screen call: no minimise.
  const openUnderCall = useCallback((path: string) => open(path, undefined, false), [open]);
  const mitid = useMitidFlow(me, openWeb, openPath);
  // Calls (OSO-1657): the native session copy, the VoIP token, a call CallKit opened.
  useCallsBridge({ me, openPath: openUnderCall });
  const startMitid = mitid.start;

  // No welcome screen for a newcomer any more (2026-11-30): the feed welcomes
  // them, with two posts at their sign-up (screens/WelcomePosts.tsx). A link
  // that came with no shell up — the app starting, or signed out — opens now
  // (OSO-1011).
  useEffect(() => {
    const take = () => {
      const path = heldLink.path;
      if (!path) return;
      holdLink(null);
      openOutside(path);
    };
    take();
    return onHeldLink(take);
  }, [openOutside]);

  // Pictures and videos shared to Theta from another app (OSO-1585).
  useIncomingShares(token !== null);

  // A theta:// link while the app runs (app/+native-intent.tsx).
  useEffect(() => {
    incomingLink.open = (path) => openOutside(path);
    return () => {
      incomingLink.open = null;
    };
  }, [openOutside]);

  // A tapped notification — including the one that launched the app — opens on
  // the Notifikationer stack, over the list the reader would have found it in;
  // a conversation opens in Beskeder. Handled once: cleared, or the next sign-in
  // would open the launch notification again. (Keyed on `signedIn`, not `me`:
  // every /me poll is a new `me`, and each one used to re-open it.)
  // The tapped notification is read, as a tap on its bell row (OSO-905).
  const signedIn = token !== null;
  const markPushRead = useMarkPushRead();
  useEffect(() => {
    if (!signedIn) return;
    const onTap = (r: Notifications.NotificationResponse) => {
      noteOutsideOpen();
      Notifications.clearLastNotificationResponse();
      const id = r.notification.request.content.data?.notification_id;
      if (typeof id === "number") markPushRead(id);
      const path = tappedPath(r);
      if (path) open(path, "notifikationer", false);
    };
    Notifications.getLastNotificationResponseAsync()
      .then((r) => r && onTap(r))
      .catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(onTap);
    return () => sub.remove();
  }, [signedIn, open, markPushRead]);

  // The inbox reads again whenever /me's unread counts GROW (OSO-986): its own
  // poll waits out an interval, and the dock's badge said "1" for seconds over
  // an inbox without the row. `unreadMessageCount` grows with every message,
  // also in a conversation already unread. A count going down is a reading
  // the inbox already patched in itself. `exact`: not a search's or Ulæste's list.
  const qc = useQueryClient();
  const unreadConversations = me?.badges.unreadConversationCount ?? 0;
  const unreadMessages = me?.badges.unreadMessageCount ?? 0;
  const unreadBefore = useRef({ conversations: unreadConversations, messages: unreadMessages });
  useEffect(() => {
    const before = unreadBefore.current;
    unreadBefore.current = { conversations: unreadConversations, messages: unreadMessages };
    if (unreadConversations > before.conversations || unreadMessages > before.messages) {
      void qc.invalidateQueries({ queryKey: conversationsKey, exact: true });
    }
  }, [qc, unreadConversations, unreadMessages]);

  // Mine grupper's counts follow /me's poll and the app coming to the front.
  useLiveGroupCounts(me?.groupActivity, signedIn);

  // The app icon's badge: everything unread, the same total the web's setAppBadge shows.
  // Set on EVERY /me answer, not only when the total changes (OSO-887): a push
  // sets the badge behind the app's back (push.ts), so an unchanged total can
  // still be a stale icon. Coming to the front refreshes /me (AuthProvider),
  // and that answer puts the icon right.
  useEffect(() => {
    if (!me || !token) return;
    const total = me.badges.unreadNotificationCount + me.badges.unreadConversationCount;
    Notifications.setBadgeCountAsync(total).catch(() => {});
  }, [me, token]);

  /**
   * Whether a path this WebView went to (or a link in it asked for) is the
   * app's to open: a tab's root page, or a native screen — but not the screen
   * the WebView already is (a pushed page standing in for a native screen).
   */
  const takesOver = useCallback((host: WebHost, path: string) => {
    // The page's own start — /admin, from its Feedback log —
    // is the page moving within itself, not somewhere the app opens: taking
    // it over stepped the page back to where it was (Thea, 2026-10-07).
    if (path.split(/[?#]/)[0] === host.start.split(/[?#]/)[0]) return false;
    if (rootPageTab(path, own())) return true;
    const native = nativeRouteFor(path);
    return !!native && !sameScreen(native, nativeRouteFor(host.start));
  }, []);

  const onWebMessage = useCallback(
    (host: WebHost, msg: BridgeMessage) => {
      if (msg.type === "logout") {
        loggingOut.current = true;
        authRef.current?.logout();
        return;
      }
      if (msg.type === "accountDeleted") {
        loggingOut.current = true;
        authRef.current?.accountDeleted();
        return;
      }
      // A tapped link the page left to the app — it has not moved. If the app
      // does not want it after all (the screen it already is), the page goes.
      if (msg.type === "open") {
        // A page's MitID button (MitidButton, the banner): MitID cannot run in a
        // WebView. Its path is the fallback; the page reloads after a success.
        // The web's "Verificér med navn" (components/MitidChoice.tsx) says so as `navn=ja`.
        if (isWebMitidStart(msg.path))
          return void startMitid({ path: msg.path, reload: () => host.view?.reload() }, "verify", /[?&]navn=ja(?:[&#]|$)/.test(msg.path));
        if (takesOver(host, msg.path)) open(msg.path, host.tab, false);
        else host.view?.go(msg.path);
        return;
      }
      // A page that is done (an event page after its "Ja"): its pushed screen goes.
      if (msg.type === "close") {
        host.pop?.();
        return;
      }
      // A long-press menu is the page's host's own to draw (WebPage).
      if (msg.type !== "route") return;
      const path = msg.path;

      // A WebView on /login while the app HAS a session means the session
      // cookie did not reach it. Hand it over once (a script-set cookie: the
      // server reads `_t` regardless of HttpOnly) and reload; if that does not
      // take either, start over from the native login.
      const rescue = () => {
        if (!tokenRef.current || loggingOut.current) return;
        if (!cookieRescued.current.has(host.id)) {
          cookieRescued.current.add(host.id);
          host.view?.inject(sessionCookieScript(tokenRef.current, host.start));
        } else {
          loggingOut.current = true;
          authRef.current?.logout("loginBroken");
        }
      };
      // The web's two-step page (OSO-2225): the session MAY be pending (the
      // owner turned two-step on elsewhere), or the page lost its cookie and
      // landed there. The server says which: pending, the app's own card asks
      // for the factor (OSO-2226), on the same session, so the cookie passes with it.
      if (path.startsWith("/login/totrin") && tokenRef.current && !loggingOut.current) {
        const token = tokenRef.current;
        void apiFetch("/me", { token }).then(
          // No line (status 0): nothing is known, so nothing is done.
          (res) => (res.status === 0 ? undefined : isTwoStepRequired(res.status, res.body) ? authRef.current?.twoStepRequired() : rescue()),
          () => {},
        );
        return;
      }
      if (path.startsWith("/login") && tokenRef.current && !loggingOut.current) {
        rescue();
        return;
      }

      // The page went somewhere the app opens itself — a navigation of its own
      // (a router.push after an action, a server redirect); taps never get
      // here. The page is put back where it was and the app opens the path:
      // - a pushed screen whose very first page is it (its start redirected,
      //   e.g. a gone post to /feed) is dropped — sending it back to its
      //   start would redirect again;
      // - a push is undone by the page's own history.back(), which knows the
      //   entry is there even when the WebView's canGoBack has not caught up;
      // - a replace overwrote the entry the reader was on, so there is nothing
      //   to step back to: it is replaced by where the page was;
      // - a load or back/forward steps back if it can, else is replaced too.
      if (takesOver(host, path)) {
        const prev = pathsRef.current[host.id];
        if (prev === undefined && host.pop) host.pop();
        else if (msg.nav === "push") host.view?.historyBack();
        else if (msg.nav === "replace" || !host.view?.goBack()) host.view?.replace(prev ?? host.start);
        open(path, host.tab, false);
        return;
      }
      // Kept simple: a pushed screen's entry stays after it is popped — a few
      // strings a session; forget them on unmount if that ever matters.
      setPaths((p) => (p[host.id] === path ? p : { ...p, [host.id]: path }));
    },
    [open, takesOver, startMitid],
  );

  const registerStack = useCallback((tab: StackTab, jump: (() => void) | null) => {
    if (jump) stacks.current[tab] = jump;
    else delete stacks.current[tab];
  }, []);

  const api = useMemo<ShellApi>(
    () => ({ me, dockSpace, bottomInset: insets.bottom, takeOver, registerStack, openPath, openWeb, returnToOpener, onWebMessage, mitid }),
    [me, dockSpace, insets.bottom, takeOver, registerStack, openPath, openWeb, returnToOpener, onWebMessage, mitid],
  );

  return (
    <ShellContext.Provider value={api}>
      <PathsContext.Provider value={paths}>{children}</PathsContext.Provider>
      {/* Read-only until verified (OSO-1577): the one sheet every gated press opens. */}
      <VerificationSheet />
      {/* Totrinsbekræftelse (OSO-2226): an act that needs a fresh second factor asks here. */}
      <StepUpSheet />
      {/* "Beskyt din konto" once after a sign-in, when the server offers two-step (OSO-2226, decision 6). */}
      {signedIn && <TwoStepOfferHost />}
      {/* After a call that connected: "Hvordan var opkaldet?" (calls telemetry). Nothing without the native module. */}
      {signedIn && <CallFeedbackSheet />}
      {/* EAS Updates while the app stays alive (OSO-1683). */}
      {UPDATES_ON && signedIn && <OtaUpdates mitidBusy={mitid.busy} />}
    </ShellContext.Provider>
  );
}
