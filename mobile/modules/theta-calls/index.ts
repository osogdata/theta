import { requireOptionalNativeModule } from "expo";

/**
 * Calls (OSO-1657): CallKit, PushKit and LiveKit on iOS; FCM, a foreground
 * service and LiveKit on Android (OSO-1658), the same surface (A3). The native side keeps its own copy of the session
 * (R1) so a VoIP push can answer on a locked phone.
 *
 * Null where there is no native side: the web, Expo Go and a binary from
 * before the module. Ask `callsAvailable()` (src/experiments/calls/available.ts),
 * never this module directly.
 */
export type CallMedia = "audio" | "video";
export type CallsSession = {
  token: string;
  apiBase: string;
  locale: "da" | "en" | "kl";
  haptics: boolean;
  /** Your own picture's path (Android's camera-off self-PiP); iOS ignores it. */
  avatar: string | null;
};
/** `answeredOutside`: answered on the lock screen or in CallKit's banner; its thread opens under the call. */
export type CallStateEvent = {
  callId: number;
  conversationId: number;
  state: "ringing" | "active" | "ended";
  answeredOutside?: boolean;
};
export type VoipTokenEvent = { token: string; env: "sandbox" | "production" };
/** A call that reached ACTIVE and ended: `seconds` it lasted, `endedAt` in epoch ms. For the feedback sheet. */
export type EndedCall = { callId: number; media: CallMedia; seconds: number; endedAt: number };

type ThetaCallsModule = {
  setSession(session: CallsSession | null): void;
  // Both bring the live call back for its own conversation, and reject with the code "alreadyInCall"
  // for any other while a call is live (`callRefusal` in src/experiments/calls/bridge.ts).
  /** A 1:1 call, or a group's lobby (camera on, "Start opkald"). */
  startCall(opts: { conversationId: number; media: CallMedia; isGroup: boolean }): Promise<void>;
  /** "Tilbage" to the live call, else the group's lobby with "Deltag" for the running call `callId`. */
  joinCall(opts: { callId: number; conversationId: number }): Promise<void>;
  /** The app navigated while the call is full screen: it shrinks to its floating window (spec §6.7). No-op otherwise. */
  minimise(): Promise<void>;
  callCapabilities(): string[]; // ["calls"]
  currentCall(): CallStateEvent | null; // what is live now (JS reloads, OTA)
  currentVoipToken(): VoipTokenEvent | null; // a token that came before any listener
  // Android only (A3, A11); absent on iOS and on builds from before them.
  /** What keeps the ring from showing: app notifications off, the `calls` channel not high, or no full-screen intent. */
  callHealth?(): "notifications" | "channel" | "fullScreenIntent" | null;
  /** Opens the system screen for a `callHealth` problem. */
  openCallSettings?(what: "notifications" | "channel" | "fullScreenIntent"): void;
  /** true only in a debug APK: the spike's tools (android-lockscreen-spike §5). */
  debugTools?: boolean;
  /** Debug APKs: kills this process (not Force stop, so FCM still reaches it: spike T3). */
  debugKill?(): void;
  /**
   * The last call that reached ACTIVE, if it ended under 30 minutes ago, and forgets it: asked once, answered
   * once, also after a process that ended before JS booted. Absent on builds from before 1.0.14.
   */
  takeEndedCall?(): EndedCall | null;
  addListener(e: "callState", f: (e: CallStateEvent) => void): { remove(): void };
  /** Sent when a call that reached ACTIVE ends; only by builds that have `takeEndedCall`. */
  addListener(e: "callEnded", f: (e: EndedCall) => void): { remove(): void };
  addListener(e: "voipToken", f: (e: VoipTokenEvent) => void): { remove(): void };
  addListener(e: "openConversation", f: (e: { conversationId: number }) => void): { remove(): void };
};

export default requireOptionalNativeModule<ThetaCallsModule>("ThetaCalls");
