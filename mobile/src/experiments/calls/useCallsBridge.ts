import * as Application from "expo-application";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import ThetaCalls, { type CallStateEvent, type VoipTokenEvent } from "../../../modules/theta-calls";
import { useAuthMaybe, type Me } from "../../auth/AuthProvider";
import { useLocale } from "../../i18n";
import { hapticsOn } from "../../ui/haptics";
import { callsOn } from "./available";
import { sessionFor } from "./bridge";
import { registerVoip } from "./voip";

// Calls whose thread was opened for a CallKit answer: once each, also when JS
// starts after the call did (a locked cold launch).
const opened = new Set<number>();

// The call this phone is in, for the RN surfaces (Task 7). Null when none.
let current: CallStateEvent | null = null;
const listeners = new Set<() => void>();
function setCurrent(e: CallStateEvent | null) {
  current = e && e.state !== "ended" ? e : null;
  listeners.forEach((f) => f());
}
function subscribe(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

export function useCurrentCall(): CallStateEvent | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** A call ringing or live on this phone: no update reload under it (src/shell/OtaUpdates.tsx, OSO-1683). */
export function inCall(): boolean {
  return current !== null;
}

/**
 * The app navigated (a link, a notification tap) while the call is full screen: it shrinks to its
 * floating window (spec §6.7). Nothing without a call; a build from before `minimise` ignores it.
 */
export function minimiseCall(): void {
  if (current === null || typeof ThetaCalls?.minimise !== "function") return;
  ThetaCalls.minimise().catch(() => {});
}

/**
 * The JS half of calls (OSO-1657), mounted once by the shell: the session copy
 * (R1), the VoIP token's registration while `calls` is on (R7), the call that
 * CallKit opened, and the current call.
 */
export function useCallsBridge({ me, openPath }: { me: Me | null; openPath: (path: string) => void }): void {
  const auth = useAuthMaybe();
  const state = auth?.state ?? { status: "signedOut" as const };
  const locale = useLocale();
  const session = sessionFor(state, me, locale, hapticsOn());
  const sessionKey = session ? JSON.stringify(session) : null;

  // Only when it changes: every /me poll is a new `me`.
  useEffect(() => {
    ThetaCalls?.setSession(sessionKey ? (JSON.parse(sessionKey) as typeof session) : null);
  }, [sessionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const on = callsOn(me);
  const token = state.status === "signedIn" ? state.token : null;
  const userId = me?.id ?? null;
  const sessionGuard = auth?.sessionGuard;
  useEffect(() => {
    if (!ThetaCalls || !on || !token || userId === null || !sessionGuard) return;
    // Live while this run lasts and the session is not going (the guard registerPush has, OSO-839).
    let alive = true;
    const session = sessionGuard();
    const live = () => alive && session();
    const ask = (e: VoipTokenEvent | null) => {
      if (e) void registerVoip(e, { token, userId, bundleId: Application.applicationId, live });
    };
    ask(ThetaCalls.currentVoipToken());
    const sub = ThetaCalls.addListener("voipToken", ask);
    // A registration that did not get through (offline, a 5xx) is asked again when the app comes back.
    const app = AppState.addEventListener("change", (s) => {
      if (s === "active") ask(ThetaCalls?.currentVoipToken() ?? null);
    });
    return () => {
      alive = false;
      sub.remove();
      app.remove();
    };
  }, [on, token, userId, sessionGuard]);

  // A call answered on the lock screen or in CallKit's banner: its thread under
  // the call. The event while JS runs; `currentCall()` when JS started after it.
  useEffect(() => {
    if (!ThetaCalls) return;
    const live = ThetaCalls.currentCall();
    if (live?.state === "active" && live.answeredOutside && !opened.has(live.callId)) {
      opened.add(live.callId);
      openPath(`/beskeder/${live.conversationId}`);
    }
    const sub = ThetaCalls.addListener("openConversation", ({ conversationId }) => {
      const id = ThetaCalls?.currentCall()?.callId;
      if (id !== undefined) opened.add(id);
      openPath(`/beskeder/${conversationId}`);
    });
    return () => sub.remove();
  }, [openPath]);

  useEffect(() => {
    if (!ThetaCalls) return;
    setCurrent(ThetaCalls.currentCall());
    const sub = ThetaCalls.addListener("callState", setCurrent);
    return () => sub.remove();
  }, []);
}
