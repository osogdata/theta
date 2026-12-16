"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { ThetaError } from "@theta/api-client";
import { useExperiment } from "@/experiments/core";
import { useT } from "@/lib/i18n/client";
import { showNotice } from "@/lib/notice";
import type { Call } from "./api";
import { CALL_FULL_TOAST_MS, CALL_MAX_PARTICIPANTS } from "./constants";
import messages from "./messages";
import type { Denied } from "./media";
import { CallSession, type CallSnapshot, type RetryPlan } from "./session";
import { CallScreen } from "./CallScreen";
import { GroupGrid } from "./GroupGrid";
import { Lobby } from "./Lobby";
import type { CallPeer } from "./CallLayer";
import { IncomingScreen } from "./IncomingScreen";
import { MiniWindow } from "./MiniWindow";
import { PermissionSheet } from "./PermissionSheet";
import { useCallPeer, useCallRoster } from "./useCallPeer";
import { flashTitle } from "./titleFlash";
import { useIncomingRing } from "./useIncomingRing";

export interface CallContextValue {
  snapshot: CallSnapshot | null;
  minimised: boolean;
  startCall(conversationId: number, media: "audio" | "video", isGroup: boolean): void;
  joinCall(callId: number, conversationId: number): void;
  /** The group lobby; `activeCallId` is the call already running there, to join it. */
  openLobby(conversationId: number, activeCallId?: number | null): void;
  answer(withVideo: boolean): void;
  decline(): void;
  hangUp(): void;
  setMinimised(v: boolean): void;
  session: CallSession | null;
  /** Inside the Expo app's WebView: no calls there, so no call buttons (the thread items keep their text). */
  inApp: boolean;
}

const NOOP: CallContextValue = {
  snapshot: null,
  minimised: false,
  startCall: () => {},
  joinCall: () => {},
  openLobby: () => {},
  answer: () => {},
  decline: () => {},
  hangUp: () => {},
  setMinimised: () => {},
  session: null,
  inApp: false,
};
const IN_APP: CallContextValue = { ...NOOP, inApp: true };

const Ctx = createContext<CallContextValue>(NOOP);

/** A no-op value when the experiment is off, in the app (and outside the provider). */
export function useCalls(): CallContextValue {
  return useContext(Ctx);
}

export interface SessionFactory {
  outgoing(opts: { conversationId: number; media: "audio" | "video"; isGroup: boolean }): CallSession;
  incoming(call: Call): CallSession;
  joining(callId: number, conversationId: number): CallSession;
  lobby(opts: { conversationId: number; activeCallId: number | null; cameraOn?: boolean }): CallSession;
}

const realFactory: SessionFactory = {
  outgoing: (o) => CallSession.outgoing(o),
  incoming: (c) => CallSession.incoming(c),
  joining: (id, conversationId) => CallSession.joining(id, conversationId),
  lobby: (o) => CallSession.lobby(o),
};

const noopSubscribe = () => () => {};

/** Which screen the call is on. */
function CallOverlay({
  snapshot,
  peer,
  session,
  minimised,
  setMinimised,
}: {
  snapshot: CallSnapshot;
  peer: CallPeer;
  session: CallSession | null;
  minimised: boolean;
  setMinimised(v: boolean): void;
}) {
  const roster = useCallRoster(snapshot.conversationId);
  // A denied check ends the session, except a lobby's blocked camera: the lobby stays under the sheet.
  if (!session || (snapshot.denied && snapshot.phase !== "lobby")) return null;
  const { phase, isGroup } = snapshot;
  if (phase === "incoming") {
    return (
      <IncomingScreen
        media={isGroup ? "video" : snapshot.media}
        isGroup={isGroup}
        groupName={roster.name}
        peer={peer}
        answer={(withVideo) => void session.answer(withVideo)}
        decline={() => void session.decline()}
      />
    );
  }
  // A group stays on the lobby while it joins (the button spins) and falls back to it when the connection is lost.
  if (isGroup && (phase === "lobby" || phase === "preflight" || phase === "connecting") && !minimised) {
    return <Lobby snapshot={snapshot} roster={roster} actions={session} />;
  }
  if (minimised) return <MiniWindow snapshot={snapshot} peer={peer} onRestore={() => setMinimised(false)} />;
  if (isGroup && (phase === "ringing" || phase === "active" || phase === "reconnecting" || phase === "ending")) {
    return <GroupGrid snapshot={snapshot} roster={roster} actions={session} onBack={() => setMinimised(true)} />;
  }
  return <CallScreen snapshot={snapshot} peer={peer} actions={session} onBack={() => setMinimised(true)} />;
}

/** Closes the ring notification the service worker showed for a call. */
function closeRingNotification(callId: number) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !navigator.serviceWorker) return;
  const ready = navigator.serviceWorker.ready;
  if (!ready) return;
  ready
    .then((r) => r.getNotifications({ tag: `call-${callId}` }))
    .then((ns) => ns.forEach((n) => n.close()))
    .catch(() => {});
}

/**
 * THE ONE CALL SESSION OF THIS TAB. It sits in the root layout so a call
 * outlives navigation: the session lives in a ref-backed slot that
 * `children` re-rendering never touches. With the experiment off, or inside
 * the Expo app (`inApp`, the root layout's `data-native-shell` signal), it
 * renders `children` and nothing else, and polls nothing.
 */
export function CallProvider({
  children,
  inApp = false,
  sessionFactory = realFactory,
}: {
  children: ReactNode;
  inApp?: boolean;
  sessionFactory?: SessionFactory;
}) {
  const active = useExperiment("calls").active && !inApp;
  const t = useT(messages);
  const [session, setSession] = useState<CallSession | null>(null);
  const sessionRef = useRef<CallSession | null>(null);
  const unsubscribe = useRef<() => void>(() => {});
  const dismissed = useRef(new Set<number>());
  const [minimised, setMinimised] = useState(false);
  const [ringName, setRingName] = useState<string | undefined>(undefined);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);

  const snapshot = useSyncExternalStore(
    useCallback((cb) => (session ? session.subscribe(cb) : noopSubscribe()), [session]),
    () => session?.snapshot() ?? null,
    () => null,
  );

  // A route change while the call screen is open minimises it (F8); the lobby closes instead (below).
  const pathname = usePathname();
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    if (session && snapshot?.phase !== "incoming" && snapshot?.phase !== "lobby") setMinimised(true);
  }

  const clear = useCallback((s: CallSession) => {
    if (sessionRef.current !== s) return;
    const id = s.snapshot().call?.id;
    if (id !== undefined) dismissed.current.add(id);
    unsubscribe.current();
    sessionRef.current = null;
    s.dispose();
    setSession(null);
    setMinimised(false);
    setRingName(undefined);
  }, []);

  // The permission sheet outlives the session that found the block (F13).
  // With what it was doing, so "Prøv igen" can do it again.
  // `make` is how the refused session was made, kept with it: another ring may come and go meanwhile.
  type DeniedState = { denied: Denied; plan: RetryPlan | null; from: CallSession; make: () => CallSession };
  const [denied, setDeniedState] = useState<DeniedState | null>(null);
  // Read by `retry` so a double click retries once.
  const deniedRef = useRef<DeniedState | null>(null);
  const setDenied = useCallback((d: DeniedState | null) => {
    deniedRef.current = d;
    setDeniedState(d);
  }, []);

  // A lobby is not a call: leaving the page closes it, camera preview and all.
  useEffect(() => {
    const s = sessionRef.current;
    if (s?.snapshot().phase === "lobby") clear(s);
  }, [pathname, clear]);

  const adopt = useCallback(
    (s: CallSession, make: () => CallSession) => {
      sessionRef.current = s;
      // Taken here, not at render: a refused check ends the session in the same tick. Once per
      // change, so "Luk" holds across the end hold; a lobby asking again clears it first.
      let last: CallSnapshot["denied"] = null;
      unsubscribe.current = s.subscribe((snap) => {
        if (snap.denied !== last) {
          last = snap.denied;
          if (snap.denied) setDenied({ denied: snap.denied, plan: s.retryPlan, from: s, make });
        }
        if (snap.phase === "ended") clear(s);
      });
      setSession(s);
      setMinimised(false);
    },
    [clear, setDenied],
  );

  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ThetaError && err.code === "alreadyInCall") showNotice(t.alreadyInCall);
      else if (err instanceof ThetaError && err.code === "callFull") showNotice(t.callFullToast(CALL_MAX_PARTICIPANTS), undefined, { ms: CALL_FULL_TOAST_MS });
      else showNotice(t.failed);
    },
    [t],
  );

  /** Starts a new session unless one is live; the same conversation just un-minimises it. */
  const begin = useCallback(
    (conversationId: number, make: () => CallSession, run: boolean) => {
      const live = sessionRef.current;
      if (live) {
        if (live.snapshot().conversationId === conversationId) setMinimised(false);
        return;
      }
      const s = make();
      adopt(s, make);
      if (run) s.start().catch(fail);
    },
    [adopt, fail],
  );

  const onRing = useCallback(
    (call: Call, name?: string) => {
      // No clock check: the poll and `?opkald=` read the server, which drops a run-out ring itself.
      if (sessionRef.current || dismissed.current.has(call.id)) return;
      const make = () => sessionFactory.incoming(call);
      adopt(make(), make);
      setRingName(name);
    },
    [adopt, sessionFactory],
  );

  useIncomingRing(active, onRing, session === null);

  /** "Prøv igen": the refused action again, on the same session if it is a lobby still open, else on a new one. */
  const retry = useCallback(() => {
    const d = deniedRef.current;
    setDenied(null);
    const plan = d?.plan;
    if (!d || !plan) return;
    const live = sessionRef.current;
    if (live && live !== d.from) return;
    if (live) {
      const phase = live.snapshot().phase;
      // A lobby that stayed (a blocked camera) tries the camera again.
      if (phase === "lobby") void live.setCamera(true);
      // Anything else live moved on: leave it alone. Only a refused, ending session is cleared.
      if (phase !== "ending" && phase !== "ended") return;
      clear(live);
    }
    if (plan.kind === "camera") return;
    const was = d.from.snapshot();
    let make = d.make;
    if (plan.kind === "start" && plan.lobbyCamera !== undefined) {
      // A lobby whose mic was refused: the lobby again, camera as it was, for the person to press Start.
      const { conversationId, activeCallId = null } = was;
      const cameraOn = plan.lobbyCamera;
      make = () => sessionFactory.lobby({ conversationId, activeCallId, cameraOn });
      adopt(make(), make);
      return;
    }
    const s = make();
    adopt(s, make);
    if (plan.kind === "answer") s.answer(plan.withVideo).catch(fail);
    else s.start(plan.ring === undefined ? {} : { ring: plan.ring }).catch(fail);
  }, [adopt, clear, fail, sessionFactory, setDenied]);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const peer = useCallPeer(snapshot);

  // The ring notification goes when the call leaves `incoming`, however it does.
  const ringingId = snapshot?.phase === "incoming" ? snapshot.call?.id : undefined;
  useEffect(() => {
    if (ringingId !== undefined) return () => closeRingNotification(ringingId);
  }, [ringingId]);

  // No microphone: said once per call, when it connects (the mic button explains on a tap).
  const noMicNoticed = useRef<CallSession | null>(null);
  const connected = snapshot?.phase === "ringing" || snapshot?.phase === "active";
  const noMic = snapshot?.micAvailable === false;
  useEffect(() => {
    if (!noMic || !connected || !session || noMicNoticed.current === session) return;
    noMicNoticed.current = session;
    showNotice(t.noMicNotice);
  }, [noMic, connected, session, t]);

  const flashing = snapshot?.phase === "incoming" && hidden;
  const flashText = t.tabRinging(peer.known ? peer.name : ringName || "Theta");
  useEffect(() => {
    if (flashing) return flashTitle(flashText);
  }, [flashing, flashText]);

  /** Leaves the call; a ring is only dropped here, so it keeps ringing on the other devices. */
  const leave = useCallback(
    (s: CallSession) => {
      if (s.snapshot().phase === "incoming") clear(s);
      else void s.hangUp();
    },
    [clear],
  );

  // The experiment switched off (or the grant revoked) mid-call: no invisible call stays connected.
  useEffect(() => {
    if (!active && sessionRef.current) leave(sessionRef.current);
  }, [active, leave]);

  useEffect(() => {
    const onUnload = () => {
      if (sessionRef.current) leave(sessionRef.current);
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [leave]);

  const value = useMemo<CallContextValue>(
    () =>
      active
        ? {
            snapshot,
            minimised,
            session,
            setMinimised,
            startCall: (conversationId, media, isGroup) =>
              begin(conversationId, () => sessionFactory.outgoing({ conversationId, media, isGroup }), true),
            joinCall: (callId, conversationId) =>
              begin(conversationId, () => sessionFactory.joining(callId, conversationId), true),
            openLobby: (conversationId, activeCallId = null) =>
              begin(conversationId, () => sessionFactory.lobby({ conversationId, activeCallId }), false),
            answer: (withVideo) => void sessionRef.current?.answer(withVideo),
            decline: () => void sessionRef.current?.decline(),
            hangUp: () => void sessionRef.current?.hangUp(),
            inApp: false,
          }
        : inApp
          ? IN_APP
          : NOOP,
    [active, inApp, snapshot, minimised, session, begin, sessionFactory],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {active && snapshot ? (
        <CallOverlay snapshot={snapshot} peer={peer} session={session} minimised={minimised} setMinimised={setMinimised} />
      ) : null}
      {active && denied ? <PermissionSheet key={denied.denied.device + denied.denied.reason} denied={denied.denied} onClose={() => setDenied(null)} onRetry={retry} /> : null}
    </Ctx.Provider>
  );
}
