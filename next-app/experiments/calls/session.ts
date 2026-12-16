import { ConnectionState, DisconnectReason, Room, RoomEvent } from "livekit-client";
import { ThetaError } from "@theta/api-client";
import * as callsApi from "./api";
import type { Call, CallJoin } from "./api";
import {
  CALLEE_POLL_MS,
  CALLER_POLL_MS,
  END_HOLD_MS,
  FINAL_STATS_TIMEOUT_MS,
  RING_SECONDS,
  RINGBACK_DELAY_MS,
  SIGNAL_TOPIC,
} from "./constants";
import { diagnose, isBlocked, preflight, type Denied, type GetUserMedia } from "./media";
import { StatsSampler, type StatsSource } from "./stats";
import { webTones, type Stop, type Tones } from "./tones";

export type Phase =
  | "preflight"
  | "connecting"
  | "ringing"
  | "incoming"
  | "lobby"
  | "active"
  | "reconnecting"
  | "ending"
  | "ended";

/** null = show the timer. */
export type StatusKey =
  | "connecting"
  | "ringing"
  | "busy"
  | "noAnswer"
  | "ended"
  | "failed"
  | "reconnecting"
  | "answeredElsewhere"
  | "declinedElsewhere"
  | null;

export interface RemotePeer {
  userId: number;
  identity: string;
  /** Their camera, null when off; played only through `attach()` (`VideoTile`). */
  video: RemoteVideo | null;
  audioOn: boolean;
  /** Something they publish has a track, or they publish nothing (mic and camera off): false only while a publication has no track yet. */
  hasMedia: boolean;
  speaking: boolean;
  lastSpokeAt: number;
  joinedAt: number;
}

export interface CallSnapshot {
  phase: Phase;
  status: StatusKey;
  call: Call | null;
  conversationId: number;
  media: "audio" | "video";
  isGroup: boolean;
  isCaller: boolean;
  connectedAt: number | null;
  micOn: boolean;
  cameraOn: boolean;
  /** By join time. */
  remotes: RemotePeer[];
  localVideo: MediaStreamTrack | null;
  /** The running call a lobby would join (the session's own, so the UI cannot disagree with `start()`). */
  activeCallId?: number | null;
  /** Set when the permission check failed: no call was made (F13). */
  denied: Denied | null;
  /** false = this machine has no microphone: listen-only (undefined counts as true). */
  micAvailable?: boolean;
}

/** What the last refused permission check was for, so "Prøv igen" can run it again. */
export type RetryPlan = { kind: "start"; ring: boolean | undefined; lobbyCamera?: boolean } | { kind: "answer"; withVideo: boolean } | { kind: "camera" };

// --- The slice of livekit-client the session uses (a fake one in tests) ---

export interface TrackLike extends Partial<StatsSource> {
  kind: string;
  mediaStreamTrack: MediaStreamTrack;
  attach?(): HTMLMediaElement;
  restartTrack?(options: { facingMode: "user" | "environment" }): Promise<void>;
}

/** A remote video track: adaptiveStream plays and sizes it for the elements it is attached to. */
export interface RemoteVideo {
  attach(element: HTMLMediaElement): HTMLMediaElement | void;
  detach(element: HTMLMediaElement): HTMLMediaElement | void;
}

export interface PublicationLike {
  isMuted: boolean;
  track?: TrackLike;
}

export interface RemoteParticipantLike {
  /** The user's id as a string (the backend's `mintCallToken`). */
  identity: string;
  joinedAt?: Date;
  isMicrophoneEnabled: boolean;
  videoTrackPublications: Map<string, { isMuted: boolean; track?: RemoteVideo }>;
  trackPublications: Map<string, PublicationLike>;
}

export interface RoomLike {
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  on(event: RoomEvent, fn: (...args: never[]) => void): unknown;
  off(event: RoomEvent, fn: (...args: never[]) => void): unknown;
  localParticipant: {
    setMicrophoneEnabled(on: boolean): Promise<unknown>;
    setCameraEnabled(on: boolean): Promise<PublicationLike | undefined>;
    trackPublications: Map<string, PublicationLike>;
  };
  remoteParticipants: Map<string, RemoteParticipantLike>;
  state: ConnectionState;
}

export interface SessionDeps {
  api: typeof callsApi;
  createRoom: () => RoomLike;
  getUserMedia: GetUserMedia;
  now: () => number;
  tones: Tones;
}

/**
 * The real room. `adaptiveStream` pauses a remote video it does not see
 * attached, and sizes it to its elements: remote video must go through
 * `RemoteVideoTrack.attach()` (`VideoTile`), never a raw MediaStreamTrack.
 */
export const createLiveKitRoom = (): RoomLike => new Room({ adaptiveStream: true, dynacast: true });

function defaultDeps(): SessionDeps {
  return {
    api: callsApi,
    createRoom: createLiveKitRoom,
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    now: () => Date.now(),
    tones: webTones(),
  };
}

type Mode = "outgoing" | "lobby" | "incoming" | "joining";
type Signal = "declined" | "busy" | "expired" | "cancelled";

const SIGNAL_STATUS: Record<Signal, StatusKey> = {
  busy: "busy",
  declined: "ended",
  expired: "noAnswer",
  cancelled: "ended",
};

function endStatus(reason: Call["endReason"]): StatusKey {
  switch (reason) {
    case "busy":
      return "busy";
    case "unanswered":
    case "missed":
      return "noAnswer";
    case "failed":
      return "failed";
    default:
      return "ended";
  }
}

const isProblem = (err: unknown, ...codes: string[]) =>
  err instanceof ThetaError && codes.includes(err.code);
const tabHidden = () => typeof document !== "undefined" && document.hidden === true;
const noop = () => {};

/** Senders (rtt, jitter, loss out) and receivers (loss in): local and remote tracks. */
function statsSources(room: RoomLike): StatsSource[] {
  const pubs = [
    ...room.localParticipant.trackPublications.values(),
    ...[...room.remoteParticipants.values()].flatMap((p) => [...p.trackPublications.values()]),
  ];
  const sources: StatsSource[] = [];
  for (const { track } of pubs) {
    if (track?.getRTCStatsReport) sources.push({ getRTCStatsReport: () => track.getRTCStatsReport!() });
  }
  return sources;
}

/**
 * One call, from the permission check to the end-of-call hold, on a LiveKit
 * room. The UI reads `snapshot()` (a new object on each change, so it suits
 * `useSyncExternalStore`) and calls the actions. Errors from `start()` (a
 * `ThetaError` such as `alreadyInCall` or `callFull`) are rethrown after the
 * session has settled, for the caller to show.
 */
export class CallSession {
  private readonly deps: SessionDeps;
  private readonly mode: Mode;
  private snap: CallSnapshot;
  private readonly listeners = new Set<(s: CallSnapshot) => void>();
  private room: RoomLike | null = null;
  private readonly unwire: Array<() => void> = [];
  private readonly peers = new Map<string, RemotePeer>();
  private readonly audioElements = new Map<TrackLike, HTMLMediaElement>();
  private sampler: StatsSampler | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private pollGen = 0;
  private pollToken: string | undefined;
  private stopRingback: Stop = noop;
  private stopIncoming: Stop = noop;
  private stopBusy: Stop = noop;
  private preview: MediaStream | null = null;
  private facing: "user" | "environment" = "user";
  private micTouched = false;
  private starting = false;
  private plan: RetryPlan | null = null;
  private disposed = false;
  private activeCallId: number | null;
  private beforeReconnect: Phase = "active";

  private constructor(
    mode: Mode,
    init: Partial<CallSnapshot> & { conversationId: number },
    deps?: SessionDeps,
    activeCallId: number | null = null,
  ) {
    this.mode = mode;
    this.deps = deps ?? defaultDeps();
    this.activeCallId = activeCallId;
    this.snap = {
      phase: "preflight",
      status: "connecting",
      call: null,
      media: "audio",
      isGroup: false,
      isCaller: true,
      connectedAt: null,
      micOn: true,
      cameraOn: false,
      remotes: [],
      localVideo: null,
      denied: null,
      activeCallId,
      ...init,
    };
  }

  static outgoing(opts: {
    conversationId: number;
    media: "audio" | "video";
    isGroup: boolean;
    deps?: SessionDeps;
  }): CallSession {
    return new CallSession(
      "outgoing",
      {
        conversationId: opts.conversationId,
        media: opts.media,
        isGroup: opts.isGroup,
        cameraOn: opts.media === "video",
      },
      opts.deps,
    );
  }

  /** The group lobby, camera preview on. `start()` joins `activeCallId`, or makes the call. */
  static lobby(opts: { conversationId: number; activeCallId: number | null; cameraOn?: boolean; deps?: SessionDeps }): CallSession {
    const s = new CallSession(
      "lobby",
      {
        conversationId: opts.conversationId,
        phase: "lobby",
        status: null,
        media: "video",
        isGroup: true,
        isCaller: opts.activeCallId === null,
        cameraOn: opts.cameraOn ?? true,
      },
      opts.deps,
      opts.activeCallId,
    );
    if (s.snap.cameraOn) void s.startPreview();
    return s;
  }

  static incoming(call: Call, deps?: SessionDeps): CallSession {
    const s = new CallSession(
      "incoming",
      {
        conversationId: call.conversationId,
        phase: "incoming",
        status: null,
        call,
        media: call.media,
        isGroup: call.kind === "group",
        isCaller: false,
      },
      deps,
    );
    s.stopIncoming = s.deps.tones.incoming();
    s.poll(CALLEE_POLL_MS, (c) => s.onCalleePoll(c));
    // Stops the ring even when no poll gets through (offline).
    s.later(RING_SECONDS * 1000, () => {
      if (s.snap.phase === "incoming") void s.finish(null, false);
    });
    return s;
  }

  /** A group call already going (the Join pill or item): mic on, camera off. */
  static joining(callId: number, conversationId: number, deps?: SessionDeps): CallSession {
    return new CallSession(
      "joining",
      { conversationId, media: "video", isGroup: true, isCaller: false },
      deps,
      callId,
    );
  }

  // --- Store ---

  /** What the last refused check was doing (read when `denied` is set). */
  get retryPlan(): RetryPlan | null {
    return this.plan;
  }

  snapshot(): CallSnapshot {
    return this.snap;
  }

  subscribe(fn: (s: CallSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private set(patch: Partial<CallSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of [...this.listeners]) fn(this.snap);
  }

  private get over(): boolean {
    return this.disposed || this.snap.phase === "ending" || this.snap.phase === "ended";
  }

  private later(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  // --- Actions ---

  /** Outgoing, lobby or joining: check permissions, make or join the call, connect. */
  async start(opts: { ring?: boolean } = {}): Promise<void> {
    if (this.over || this.room || this.starting) return;
    this.starting = true;
    try {
      await this.dial(opts.ring);
    } finally {
      this.starting = false;
    }
  }

  private async dial(ring: boolean | undefined): Promise<void> {
    const media = this.snap.cameraOn ? "video" : "audio";
    const fromLobby = this.snap.phase === "lobby";
    this.stopPreview();
    this.plan = { kind: "start", ring, ...(fromLobby ? { lobbyCamera: this.snap.cameraOn } : {}) };
    this.set({ phase: "preflight", status: "connecting", denied: null });
    const check = await preflight(media, this.deps.getUserMedia);
    if (this.over) return;
    if (check !== "ok" && check !== "noMic" && check.device === "camera" && fromLobby) {
      // Only the camera: the lobby stays, camera off, for a join with the mic alone (the sheet goes over it).
      this.set({ phase: "lobby", status: null, cameraOn: false, denied: check });
      return;
    }
    if (check === "noMic") this.set({ micOn: false, micAvailable: false });
    else if (check !== "ok") {
      // A blocked mic ends a lobby too: the permission sheet replaces it (F13).
      this.set({ denied: check });
      void this.finish(null, false);
      return;
    }
    this.set({ phase: "connecting" });
    let join: CallJoin;
    try {
      join =
        this.activeCallId !== null
          ? await this.deps.api.joinCall(this.activeCallId)
          : await this.deps.api.startCall(
              this.snap.conversationId,
              this.snap.media,
              this.mode === "lobby" ? ring : undefined,
            );
    } catch (err) {
      if (this.mode === "lobby") this.backToLobby();
      else void this.finish("failed", true);
      throw err;
    }
    if (this.over) {
      // Hung up or disposed while the call was being made.
      if (this.oneToOneCaller) void this.cancelQuietly(join.call.id);
      return;
    }
    this.set({ call: join.call });
    // A group the server will only notify (ring off, or too big) has no ringback.
    const ringing = this.activeCallId === null && (!this.snap.isGroup || join.call.ringMode === "ring");
    await this.connect(join, ringing);
  }

  async answer(withVideo: boolean): Promise<void> {
    const call = this.snap.call;
    if (this.mode !== "incoming" || this.snap.phase !== "incoming" || !call) return;
    this.stopPoll();
    this.stopIncoming();
    this.plan = { kind: "answer", withVideo };
    this.set({ phase: "connecting", status: "connecting", cameraOn: withVideo });
    const check = await preflight(withVideo ? "video" : "audio", this.deps.getUserMedia);
    if (this.over) return;
    if (check === "noMic") this.set({ micOn: false, micAvailable: false });
    else if (check !== "ok") {
      this.set({ denied: check });
      void this.finish(null, false);
      return;
    }
    let join: CallJoin;
    try {
      join = await this.deps.api.answerCall(call.id);
    } catch (err) {
      const status = isProblem(err, "callAlreadyAnswered")
        ? "answeredElsewhere"
        : isProblem(err, "callEnded")
          ? "ended"
          : "failed";
      void this.finish(status, true);
      return;
    }
    if (this.over) return;
    this.set({ call: join.call });
    await this.connect(join, false);
  }

  async decline(): Promise<void> {
    const call = this.snap.call;
    if (this.mode !== "incoming" || this.over) return;
    void this.finish(null, false);
    if (call) await this.deps.api.declineCall(call.id).catch(noop);
  }

  async hangUp(): Promise<void> {
    if (this.over) return;
    if (this.snap.phase === "incoming") return this.decline();
    const call = this.snap.call;
    // A 1:1 caller nobody has answered yet cancels; everyone else just leaves.
    const cancelled =
      call && this.oneToOneCaller && this.snap.connectedAt === null ? this.cancelQuietly(call.id) : null;
    await Promise.all([cancelled, this.finish("ended", false)]);
  }

  async setMic(on: boolean): Promise<void> {
    if (this.snap.micAvailable === false) return;
    if (!this.room) {
      this.micTouched = true;
      this.set({ micOn: on });
      return;
    }
    try {
      await this.room.localParticipant.setMicrophoneEnabled(on);
      this.set({ micOn: on });
    } catch {
      /* the mic stays as it was */
    }
  }

  async setCamera(on: boolean): Promise<void> {
    if (!this.room) {
      this.set({ cameraOn: on });
      if (this.snap.phase === "lobby") {
        if (on) await this.startPreview();
        else this.stopPreview();
      }
      return;
    }
    try {
      const pub = await this.room.localParticipant.setCameraEnabled(on);
      this.set({ cameraOn: on, localVideo: on ? (pub?.track?.mediaStreamTrack ?? null) : null });
    } catch {
      /* the camera stays as it was */
    }
  }

  async flipCamera(): Promise<void> {
    this.facing = this.facing === "user" ? "environment" : "user";
    if (!this.room) {
      if (this.preview) {
        this.stopPreview();
        await this.startPreview();
      }
      return;
    }
    const track = this.cameraTrack();
    if (!track?.restartTrack) return;
    try {
      await track.restartTrack({ facingMode: this.facing });
      this.set({ localVideo: track.mediaStreamTrack });
    } catch {
      /* keeps the camera it had */
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopBusy();
    void this.teardown();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.listeners.clear();
  }

  // --- Connecting ---

  private get oneToOneCaller(): boolean {
    return this.snap.isCaller && !this.snap.isGroup;
  }

  private async connect(join: CallJoin, ringing: boolean): Promise<void> {
    if (!join.connection || join.call.state === "ended") {
      // The server ended it before anyone joined: busy (its signal went to an empty room) or a failed room.
      this.remoteEnd(endStatus(join.call.endReason));
      return;
    }
    if (this.snap.isGroup && !this.micTouched) {
      const joined = join.call.participants.filter((p) => p.state === "joined").length;
      if (joined >= join.call.autoMuteAt) this.set({ micOn: false });
    }
    const room = this.deps.createRoom();
    this.room = room;
    this.wire(room);
    try {
      await room.connect(join.connection.url, join.connection.token);
    } catch {
      if (this.room === room) void this.finish("failed", true);
      return;
    }
    if (this.room !== room) return;
    for (const p of room.remoteParticipants.values()) this.upsert(p);
    this.sampler = new StatsSampler(() => statsSources(room));
    this.sampler.start();
    await this.publish(room);
    if (this.room !== room) return;
    if (ringing && this.peers.size === 0) this.ring();
    else this.becomeActive();
  }

  private async publish(room: RoomLike): Promise<void> {
    if (this.snap.micOn) {
      await room.localParticipant.setMicrophoneEnabled(true).catch(() => this.set({ micOn: false }));
    }
    if (this.snap.cameraOn) {
      try {
        const pub = await room.localParticipant.setCameraEnabled(true);
        this.set({ localVideo: pub?.track?.mediaStreamTrack ?? null });
      } catch {
        this.set({ cameraOn: false });
      }
    }
  }

  private ring(): void {
    this.set({ phase: "ringing", status: "ringing" });
    this.later(RINGBACK_DELAY_MS, () => {
      if (this.snap.phase === "ringing") this.stopRingback = this.deps.tones.ringback();
    });
    this.later(RING_SECONDS * 1000, () => {
      if (this.snap.phase !== "ringing" && this.snap.phase !== "reconnecting") return;
      if (this.snap.connectedAt !== null) return;
      if (this.oneToOneCaller) {
        const call = this.snap.call;
        if (call) void this.cancelQuietly(call.id);
        void this.finish("noAnswer", true);
      } else {
        // A group call stays up: only the ringback stops.
        this.becomeActive();
      }
    });
    this.poll(CALLER_POLL_MS, (c) => {
      if (this.snap.phase !== "ringing") return;
      if (!c || c.state === "ended") this.remoteEnd(endStatus(c?.endReason ?? null));
      else this.set({ call: c });
    });
  }

  private becomeActive(): void {
    this.stopRingback();
    this.stopRingback = noop;
    this.stopPoll();
    this.set({ phase: "active", status: null, connectedAt: this.snap.connectedAt ?? this.deps.now() });
  }

  private async cancelQuietly(callId: number): Promise<void> {
    // callAlreadyAnswered and callEnded are expected races; nothing else is worth surfacing either.
    await this.deps.api.cancelCall(callId).catch(noop);
  }

  // --- Room events ---

  private wire(room: RoomLike): void {
    const on = (event: RoomEvent, fn: (...args: never[]) => void) => {
      room.on(event, fn);
      this.unwire.push(() => room.off(event, fn));
    };
    on(RoomEvent.ParticipantConnected, (p: RemoteParticipantLike) => {
      this.upsert(p);
      if (this.snap.phase === "ringing") this.becomeActive();
    });
    on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipantLike) => {
      // livekit-client unwinds every remote while it restarts (and before a final
      // `Disconnected`): not a hang-up. Keep the peer so no banner churns; the
      // `Reconnected` handler prunes whoever really left.
      if (room.state !== ConnectionState.Connected || this.snap.phase === "reconnecting") return;
      this.peers.delete(p.identity);
      this.publishPeers();
      if (!this.snap.isGroup && this.snap.connectedAt !== null) {
        this.deps.tones.end();
        void this.finish("ended", true);
      }
    });
    const refresh = (_t: unknown, _pub: unknown, p: RemoteParticipantLike) => {
      if (p && room.remoteParticipants.has(p.identity)) this.upsert(p);
    };
    on(RoomEvent.TrackSubscribed, (track: TrackLike, pub: unknown, p: RemoteParticipantLike) => {
      if (track.kind === "audio") this.playAudio(track);
      refresh(track, pub, p);
    });
    on(RoomEvent.TrackUnsubscribed, (track: TrackLike, pub: unknown, p: RemoteParticipantLike) => {
      // A stale, paused element would read as autoplay-blocked (`useSoundBlocked`).
      this.audioElements.get(track)?.remove();
      this.audioElements.delete(track);
      refresh(track, pub, p);
    });
    // A camera or mic turned off mutes its track rather than unpublishing it.
    on(RoomEvent.TrackMuted, (pub: unknown, p: RemoteParticipantLike) => refresh(null, pub, p));
    on(RoomEvent.TrackUnmuted, (pub: unknown, p: RemoteParticipantLike) => refresh(null, pub, p));
    on(RoomEvent.ActiveSpeakersChanged, (speakers: Array<{ identity: string }>) => {
      const ids = new Set(speakers.map((s) => s.identity));
      const now = this.deps.now();
      for (const [id, peer] of this.peers) {
        const speaking = ids.has(id);
        this.peers.set(id, { ...peer, speaking, lastSpokeAt: speaking ? now : peer.lastSpokeAt });
      }
      this.publishPeers();
    });
    on(RoomEvent.Reconnecting, () => {
      if (this.snap.phase !== "active" && this.snap.phase !== "ringing") return;
      this.beforeReconnect = this.snap.phase;
      this.set({ phase: "reconnecting", status: "reconnecting" });
    });
    on(RoomEvent.Reconnected, () => {
      if (this.snap.phase !== "reconnecting") return;
      const phase = this.beforeReconnect;
      // Peers kept through the restart who are not back in the room left meanwhile.
      let pruned = false;
      for (const id of [...this.peers.keys()]) {
        if (!room.remoteParticipants.has(id)) pruned = this.peers.delete(id) || pruned;
      }
      if (pruned) this.publishPeers();
      // Answered while we were reconnecting: the join came in under `reconnecting`.
      if (phase === "ringing" && this.peers.size > 0) return this.becomeActive();
      this.set({ phase, status: phase === "ringing" ? "ringing" : null });
    });
    on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      // Our own leaving unwires first, so this is always someone else's doing.
      if (reason === DisconnectReason.ROOM_DELETED) {
        if (!this.snap.isGroup && this.snap.connectedAt !== null) this.deps.tones.end();
        void this.finish("ended", true);
      } else if (this.snap.isGroup) {
        void this.lostToLobby();
      } else {
        void this.finish("failed", true);
      }
    });
    on(RoomEvent.DataReceived, (payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== SIGNAL_TOPIC) return;
      let type: unknown;
      try {
        type = (JSON.parse(new TextDecoder().decode(payload)) as { type?: unknown }).type;
      } catch {
        return;
      }
      if (typeof type === "string" && type in SIGNAL_STATUS) this.remoteEnd(SIGNAL_STATUS[type as Signal]);
    });
  }

  private upsert(p: RemoteParticipantLike): void {
    const prev = this.peers.get(p.identity);
    const pubs = [...p.trackPublications.values()];
    let video: RemoteVideo | null = null;
    for (const pub of p.videoTrackPublications.values()) {
      if (!pub.isMuted && pub.track) {
        video = pub.track;
        break;
      }
    }
    this.peers.set(p.identity, {
      userId: Number(p.identity),
      identity: p.identity,
      video,
      audioOn: p.isMicrophoneEnabled,
      hasMedia: pubs.length === 0 || pubs.some((pub) => pub.track !== undefined),
      speaking: prev?.speaking ?? false,
      lastSpokeAt: prev?.lastSpokeAt ?? 0,
      joinedAt: prev?.joinedAt ?? p.joinedAt?.getTime() ?? this.deps.now(),
    });
    this.publishPeers();
  }

  private publishPeers(): void {
    this.set({ remotes: [...this.peers.values()].sort((a, b) => a.joinedAt - b.joinedAt) });
  }

  /** Remote audio plays through hidden `<audio data-call-audio>` elements (the output picker sets their sink). */
  private playAudio(track: TrackLike): void {
    if (typeof document === "undefined" || !track.attach) return;
    const el = track.attach();
    el.dataset.callAudio = "";
    el.hidden = true;
    document.body.appendChild(el);
    this.audioElements.set(track, el);
  }

  private cameraTrack(): TrackLike | undefined {
    for (const pub of this.room?.localParticipant.trackPublications.values() ?? []) {
      if (pub.track?.kind === "video") return pub.track;
    }
    return undefined;
  }

  // --- Polling ---

  private poll(every: number, onCall: (c: Call | null) => void): void {
    const gen = ++this.pollGen;
    const tick = async () => {
      const call = this.snap.call;
      if (gen !== this.pollGen || !call) return;
      try {
        const r = await this.deps.api.getCall(call.id, this.pollToken);
        if (gen !== this.pollGen) return;
        this.pollToken = r.state ?? undefined;
        if (!r.unchanged) onCall(r.data);
        else if (this.mode === "incoming") onCall(this.snap.call);
      } catch {
        /* the next tick tries again */
      }
      if (gen === this.pollGen && !this.over) this.later(every, () => void tick());
    };
    this.later(every, () => void tick());
  }

  private stopPoll(): void {
    this.pollGen++;
  }

  private onCalleePoll(c: Call | null): void {
    if (this.snap.phase !== "incoming") return;
    if (c) this.set({ call: c });
    const you = c?.you.state;
    if (you === "joined" && !c?.you.answeredHere) return void this.finish("answeredElsewhere", true);
    if (you === "declined") return void this.finish("declinedElsewhere", true);
    const stillRinging = you === "invited" || you === "ringing";
    const expired = !c || Date.parse(c.expiresAt) <= this.deps.now();
    if (!c || c.state === "ended" || !stillRinging || expired) void this.finish(null, false);
  }

  // --- Ending ---

  private remoteEnd(status: StatusKey): void {
    if (this.over) return;
    if (status === "busy") this.stopBusy = this.deps.tones.busy();
    void this.finish(status, true);
  }

  /**
   * The end: a remote end, busy, no answer or failure holds the status for
   * END_HOLD_MS (none in a hidden tab); a local end closes at once.
   */
  private finish(status: StatusKey, hold: boolean): Promise<void> {
    if (this.over) return Promise.resolve();
    const left = this.teardown();
    if (hold && !tabHidden()) {
      this.set({ phase: "ending", status });
      this.later(END_HOLD_MS, () => this.set({ phase: "ended" }));
    } else {
      this.set({ phase: "ended", status });
    }
    return left;
  }

  /** Back to the lobby after a lost group connection; the UI shows `connectionLost`. */
  private async lostToLobby(): Promise<void> {
    const callId = this.snap.call?.id ?? this.activeCallId;
    const left = this.teardown();
    this.activeCallId = callId;
    this.set({ activeCallId: callId });
    this.backToLobby();
    await left;
  }

  private backToLobby(): void {
    this.set({
      phase: "lobby",
      status: null,
      connectedAt: null,
      remotes: [],
      localVideo: null,
      isCaller: this.activeCallId === null,
    });
    if (this.snap.cameraOn) void this.startPreview();
  }

  /** Stops sounds, timers and the poll, and leaves the room; stats go after the leave. */
  private teardown(): Promise<void> {
    this.stopPoll();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.stopRingback();
    this.stopRingback = noop;
    this.stopIncoming();
    this.stopIncoming = noop;
    this.stopPreview();
    this.sampler?.stop();
    for (const off of this.unwire.splice(0)) off();
    for (const el of this.audioElements.values()) el.remove();
    this.audioElements.clear();
    this.peers.clear();
    const room = this.room;
    this.room = null;
    if (!room) return Promise.resolve();
    const callId = this.snap.call?.id;
    const sampler = this.sampler;
    const connected = this.snap.connectedAt !== null;
    this.sampler = null;
    const report = connected && callId !== undefined && sampler;
    // One last sample while the transports are still open, so a short call still reports;
    // capped, so a hung stats call never keeps the mic published. A plain timer: dispose clears `later`'s.
    const lastSample = report
      ? Promise.race([
          sampler.sample().catch(noop),
          new Promise<void>((resolve) => setTimeout(resolve, FINAL_STATS_TIMEOUT_MS)),
        ])
      : Promise.resolve();
    return lastSample
      .then(() => room.disconnect())
      .catch(noop)
      .then(async () => {
        if (report) await this.deps.api.sendCallStats(callId, sampler.summary()).catch(noop);
      });
  }

  // --- Lobby preview ---

  private async startPreview(): Promise<void> {
    if (this.preview) return;
    // Asking again: a second block is a new `denied` (the provider shows the sheet on each change).
    if (this.snap.denied) this.set({ denied: null });
    try {
      const stream = await this.deps.getUserMedia({ video: { facingMode: this.facing } });
      if (this.disposed || this.snap.phase !== "lobby" || !this.snap.cameraOn || this.preview) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      this.preview = stream;
      this.set({ localVideo: stream.getVideoTracks()[0] ?? null });
    } catch (err) {
      // A blocked camera keeps the lobby (camera off) under the sheet; no camera at all just turns it off.
      // Not in the lobby any more (Start was pressed, or it is gone): the call's own check decides.
      if (this.disposed || this.snap.phase !== "lobby") return;
      this.set({ cameraOn: false });
      if (!isBlocked(err)) return;
      const denied = await diagnose(err, "camera");
      if (this.disposed || this.snap.phase !== "lobby") return;
      this.plan = { kind: "camera" };
      this.set({ denied });
    }
  }

  private stopPreview(): void {
    if (!this.preview) return;
    for (const t of this.preview.getTracks()) t.stop();
    this.preview = null;
    if (!this.room) this.set({ localVideo: null });
  }
}
