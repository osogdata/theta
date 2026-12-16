import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConnectionState, RoomEvent, DisconnectReason } from "livekit-client";
import { ThetaError } from "@theta/api-client";
import type * as apiModule from "../api";
import type { Call, CallJoin } from "../api";
import { CallSession, type RoomLike, type RemoteParticipantLike, type SessionDeps } from "../session";
import {
  CALLEE_POLL_MS,
  CALLER_POLL_MS,
  END_HOLD_MS,
  FINAL_STATS_TIMEOUT_MS,
  RING_SECONDS,
  RINGBACK_DELAY_MS,
  SIGNAL_TOPIC,
} from "../constants";

type Handler = (...args: never[]) => void;

class FakeRoom implements RoomLike {
  handlers = new Map<string, Set<Handler>>();
  localVideoTrack = { id: "local-video" } as unknown as MediaStreamTrack;
  connect = vi.fn<(url: string, token: string) => Promise<void>>(async () => {});
  disconnect = vi.fn(async () => {});
  localParticipant = {
    setMicrophoneEnabled: vi.fn<(on: boolean) => Promise<undefined>>(async () => undefined),
    setCameraEnabled: vi.fn(async (on: boolean) =>
      on ? { isMuted: false, track: { kind: "video", mediaStreamTrack: this.localVideoTrack } } : undefined,
    ),
    trackPublications: new Map(),
  };
  remoteParticipants = new Map<string, RemoteParticipantLike>();
  state: ConnectionState = ConnectionState.Connected;
  on(event: string, fn: Handler) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(fn);
    return this;
  }
  off(event: string, fn: Handler) {
    this.handlers.get(event)?.delete(fn);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of [...(this.handlers.get(event) ?? [])]) (fn as (...a: unknown[]) => void)(...args);
  }
  join(userId: number): RemoteParticipantLike {
    const p: RemoteParticipantLike = {
      identity: String(userId),
      isMicrophoneEnabled: true,
      videoTrackPublications: new Map(),
      trackPublications: new Map(),
    };
    this.remoteParticipants.set(p.identity, p);
    this.emit(RoomEvent.ParticipantConnected, p);
    return p;
  }
  /** What livekit-client does on a full restart: Reconnecting first, then every remote unwound and re-added. */
  restart() {
    this.state = ConnectionState.Reconnecting;
    this.emit(RoomEvent.Reconnecting);
    const all = [...this.remoteParticipants.values()];
    for (const p of all) this.emit(RoomEvent.ParticipantDisconnected, p);
    for (const p of all) this.emit(RoomEvent.ParticipantConnected, p);
  }
  reconnected() {
    this.state = ConnectionState.Connected;
    this.emit(RoomEvent.Reconnected);
  }
  leave(userId: number) {
    const p = this.remoteParticipants.get(String(userId))!;
    this.remoteParticipants.delete(p.identity);
    this.emit(RoomEvent.ParticipantDisconnected, p);
  }
  signal(type: string) {
    const payload = new TextEncoder().encode(JSON.stringify({ type }));
    this.emit(RoomEvent.DataReceived, payload, undefined, undefined, SIGNAL_TOPIC);
  }
}

function makeCall(over: Partial<Record<keyof Call, unknown>> = {}): Call {
  return {
    id: 3,
    conversationId: 7,
    kind: "direct",
    media: "audio",
    ringMode: "ring",
    state: "ringing",
    endReason: null,
    createdBy: 1,
    createdAt: new Date(Date.now()).toISOString(),
    answeredAt: null,
    endedAt: null,
    expiresAt: new Date(Date.now() + RING_SECONDS * 1000).toISOString(),
    participants: [
      { userId: 1, state: "joined" },
      { userId: 2, state: "ringing" },
    ],
    you: { state: "joined", answeredHere: true },
    autoMuteAt: 8,
    ...over,
  } as Call;
}

function joinOf(call: Call): CallJoin {
  return { call, connection: { url: "wss://livekit.invalid", token: "tok" } };
}

const problem = (code: string) =>
  new ThetaError({ code: code as ThetaError["code"], message: code, status: 409 });

function setup() {
  const order: string[] = [];
  const room = new FakeRoom();
  const stops = { ringback: vi.fn(), busy: vi.fn(), incoming: vi.fn() };
  const tones = {
    ringback: vi.fn(() => stops.ringback),
    busy: vi.fn(() => stops.busy),
    incoming: vi.fn(() => stops.incoming),
    end: vi.fn(),
  };
  const api = {
    startCall: vi.fn<typeof apiModule.startCall>(async () => {
      order.push("startCall");
      return joinOf(makeCall());
    }),
    getCall: vi.fn<typeof apiModule.getCall>(async () => ({
      unchanged: true as const,
      state: "s",
      pollAfterMs: null,
    })),
    getIncomingCall: vi.fn(),
    answerCall: vi.fn<typeof apiModule.answerCall>(async () => joinOf(makeCall({ state: "active" }))),
    joinCall: vi.fn<typeof apiModule.joinCall>(async () => joinOf(makeCall({ kind: "group", state: "active" }))),
    declineCall: vi.fn<typeof apiModule.declineCall>(async () => {}),
    cancelCall: vi.fn<typeof apiModule.cancelCall>(async () => {}),
    sendCallStats: vi.fn<typeof apiModule.sendCallStats>(async () => {
      order.push("sendCallStats");
    }),
  };
  room.connect.mockImplementation(async () => {
    order.push("connect");
  });
  room.disconnect.mockImplementation(async () => {
    order.push("disconnect");
  });
  const probe = { stop: vi.fn() };
  const getUserMedia = vi.fn<(c?: MediaStreamConstraints) => Promise<MediaStream>>(async () => {
    order.push("getUserMedia");
    return {
      getTracks: () => [probe],
      getVideoTracks: () => [probe],
    } as unknown as MediaStream;
  });
  const deps: SessionDeps = {
    api: api as unknown as typeof apiModule,
    createRoom: () => room,
    getUserMedia,
    now: () => Date.now(),
    tones,
  };
  return { deps, api, room, tones, stops, getUserMedia, order };
}

/** Lets awaited fakes settle without moving the clock. */
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CallSession, outgoing 1:1", () => {
  it("start preflights before any API call; a denied mic sets denied and calls nothing", async () => {
    const t = setup();
    t.getUserMedia.mockRejectedValue(new DOMException("no", "NotAllowedError"));
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    const createRoom = vi.spyOn(t.deps, "createRoom");
    await s.start();
    expect(s.snapshot().denied).toMatchObject({ device: "microphone", reason: "blocked" });
    expect(s.snapshot().phase).toBe("ended");
    expect(t.api.startCall).not.toHaveBeenCalled();
    expect(createRoom).not.toHaveBeenCalled();
    expect(t.tones.ringback).not.toHaveBeenCalled();
  });

  it("start runs preflight, startCall, connect; then Ringer… and ringback after 200 ms", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    const phases: string[] = [];
    s.subscribe((snap) => phases.push(snap.phase));
    await s.start();
    expect(t.order).toEqual(["getUserMedia", "startCall", "connect"]);
    expect(t.api.startCall).toHaveBeenCalledWith(7, "audio", undefined);
    expect(t.room.connect).toHaveBeenCalledWith("wss://livekit.invalid", "tok");
    expect(phases).toContain("connecting");
    expect(s.snapshot().phase).toBe("ringing");
    expect(s.snapshot().status).toBe("ringing");
    expect(t.room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(t.room.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    expect(t.tones.ringback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RINGBACK_DELAY_MS);
    expect(t.tones.ringback).toHaveBeenCalledTimes(1);
  });

  it("answer arrives as a participant", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    await vi.advanceTimersByTimeAsync(RINGBACK_DELAY_MS);
    t.room.join(2);
    const snap = s.snapshot();
    expect(snap.phase).toBe("active");
    expect(snap.status).toBeNull();
    expect(snap.connectedAt).toBe(Date.now());
    expect(snap.remotes.map((r) => r.userId)).toEqual([2]);
    expect(t.stops.ringback).toHaveBeenCalled();
  });

  it("each signal maps to its status and holds 1.5 s", async () => {
    const cases = [
      ["busy", "busy"],
      ["declined", "ended"],
      ["expired", "noAnswer"],
      ["cancelled", "ended"],
    ] as const;
    for (const [signal, status] of cases) {
      const t = setup();
      const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
      await s.start();
      await vi.advanceTimersByTimeAsync(RINGBACK_DELAY_MS);
      t.room.signal(signal);
      expect(s.snapshot().status).toBe(status);
      expect(s.snapshot().phase).toBe("ending");
      expect(t.stops.ringback).toHaveBeenCalled();
      expect(t.tones.busy).toHaveBeenCalledTimes(signal === "busy" ? 1 : 0);
      await vi.advanceTimersByTimeAsync(END_HOLD_MS - 1);
      expect(s.snapshot().phase).toBe("ending");
      await vi.advanceTimersByTimeAsync(1);
      expect(s.snapshot().phase).toBe("ended");
      expect(s.snapshot().status).toBe(status);
    }
  });

  it("a hidden tab ends at once, without the hold", async () => {
    vi.stubGlobal("document", { hidden: true });
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.signal("declined");
    expect(s.snapshot().phase).toBe("ended");
    expect(s.snapshot().status).toBe("ended");
  });

  it("poll fallback ends the call when the signal was lost", async () => {
    const cases = [
      ["busy", "busy"],
      ["unanswered", "noAnswer"],
      ["missed", "noAnswer"],
      ["failed", "failed"],
      ["declined", "ended"],
      ["cancelled", "ended"],
      ["completed", "ended"],
    ] as const;
    for (const [endReason, status] of cases) {
      const t = setup();
      const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
      await s.start();
      await vi.advanceTimersByTimeAsync(CALLER_POLL_MS);
      expect(t.api.getCall).toHaveBeenCalledWith(3, undefined);
      expect(s.snapshot().phase).toBe("ringing");
      t.api.getCall.mockResolvedValueOnce({
        unchanged: false,
        data: makeCall({ state: "ended", endReason }),
        state: "s2",
        pollAfterMs: null,
      } as never);
      await vi.advanceTimersByTimeAsync(CALLER_POLL_MS);
      expect(t.api.getCall).toHaveBeenLastCalledWith(3, "s");
      expect(s.snapshot().phase).toBe("ending");
      expect(s.snapshot().status).toBe(status);
      expect(t.room.disconnect).toHaveBeenCalled();
    }
  });

  it("a 1:1 caller still ringing at RING_SECONDS cancels, swallowing callEnded, with noAnswer", async () => {
    const t = setup();
    t.api.cancelCall.mockRejectedValue(problem("callEnded"));
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    await vi.advanceTimersByTimeAsync(RING_SECONDS * 1000 - 1);
    expect(t.api.cancelCall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.api.cancelCall).toHaveBeenCalledWith(3);
    expect(s.snapshot().status).toBe("noAnswer");
    expect(s.snapshot().phase).toBe("ending");
    await vi.advanceTimersByTimeAsync(END_HOLD_MS);
    expect(s.snapshot().phase).toBe("ended");
  });

  it("the remote hanging up ends with the end tone", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.join(2);
    t.room.leave(2);
    expect(s.snapshot().status).toBe("ended");
    expect(s.snapshot().phase).toBe("ending");
    expect(t.tones.end).toHaveBeenCalled();
  });
});

describe("CallSession, review round 1", () => {
  it("startCall that comes back busy shows busy with the busy tone and the hold", async () => {
    for (const [endReason, status] of [
      ["busy", "busy"],
      ["failed", "failed"],
    ] as const) {
      const t = setup();
      t.api.startCall.mockResolvedValue({ call: makeCall({ state: "ended", endReason }), connection: null });
      const createRoom = vi.spyOn(t.deps, "createRoom");
      const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
      await s.start();
      expect(s.snapshot().status).toBe(status);
      expect(s.snapshot().phase).toBe("ending");
      expect(t.tones.busy).toHaveBeenCalledTimes(status === "busy" ? 1 : 0);
      expect(createRoom).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(END_HOLD_MS);
      expect(s.snapshot().phase).toBe("ended");
    }
  });

  it("dispose during a pending startCall builds no room and cancels the call once", async () => {
    const t = setup();
    let resolve!: (j: CallJoin) => void;
    t.api.startCall.mockImplementation(() => new Promise<CallJoin>((r) => (resolve = r)));
    const createRoom = vi.spyOn(t.deps, "createRoom");
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    const started = s.start();
    await flush();
    expect(t.api.startCall).toHaveBeenCalled();
    s.dispose();
    resolve(joinOf(makeCall()));
    await started;
    await vi.advanceTimersByTimeAsync(RING_SECONDS * 1000);
    expect(createRoom).not.toHaveBeenCalled();
    expect(t.api.cancelCall).toHaveBeenCalledTimes(1);
    expect(t.api.cancelCall).toHaveBeenCalledWith(3);
    expect(t.tones.ringback).not.toHaveBeenCalled();
  });

  it("a lobby preview that arrives after dispose is stopped", async () => {
    const t = setup();
    let resolve!: (m: MediaStream) => void;
    t.getUserMedia.mockImplementation(() => new Promise<MediaStream>((r) => (resolve = r)));
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    s.dispose();
    const track = { stop: vi.fn() };
    resolve({ getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream);
    await flush();
    expect(track.stop).toHaveBeenCalled();
  });

  it("an offline callee stops ringing after RING_SECONDS", async () => {
    const t = setup();
    t.api.getCall.mockRejectedValue(new Error("offline"));
    const s = CallSession.incoming(
      makeCall({
        expiresAt: new Date(Date.now() + 10 * RING_SECONDS * 1000).toISOString(),
        you: { state: "ringing", answeredHere: false },
      }),
      t.deps,
    );
    await vi.advanceTimersByTimeAsync(RING_SECONDS * 1000 - 1);
    expect(s.snapshot().phase).toBe("incoming");
    await vi.advanceTimersByTimeAsync(1);
    expect(s.snapshot().phase).toBe("ended");
    expect(s.snapshot().status).toBeNull();
    expect(t.stops.incoming).toHaveBeenCalled();
  });

  it("an answer that lands during a reconnect activates on Reconnected", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    await vi.advanceTimersByTimeAsync(RINGBACK_DELAY_MS);
    t.room.emit(RoomEvent.Reconnecting);
    t.room.join(2);
    expect(s.snapshot().phase).toBe("reconnecting");
    t.room.emit(RoomEvent.Reconnected);
    expect(s.snapshot().phase).toBe("active");
    expect(s.snapshot().connectedAt).toBe(Date.now());
    expect(t.stops.ringback).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RING_SECONDS * 1000);
    expect(t.api.cancelCall).not.toHaveBeenCalled();
    expect(s.snapshot().phase).toBe("active");
  });

  it("hang-up stats include a remote track's inbound loss, from a final sample", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    const stats = (entries: Array<Record<string, unknown>>) => async () =>
      new Map(entries.map((e) => [e.id, e])) as unknown as RTCStatsReport;
    t.room.localParticipant.trackPublications.set("mic", {
      isMuted: false,
      track: {
        kind: "audio",
        mediaStreamTrack: {} as MediaStreamTrack,
        getRTCStatsReport: stats([
          { id: "o1", type: "outbound-rtp", packetsSent: 200 },
          { id: "ri1", type: "remote-inbound-rtp", packetsLost: 2, jitter: 0.004 },
        ]),
      },
    });
    const remote = t.room.join(2);
    remote.trackPublications.set("a", {
      isMuted: false,
      track: {
        kind: "audio",
        mediaStreamTrack: {} as MediaStreamTrack,
        getRTCStatsReport: stats([{ id: "i1", type: "inbound-rtp", packetsLost: 3, packetsReceived: 97 }]),
      },
    });
    await s.hangUp(); // well inside the first 5 s sample
    expect(t.api.sendCallStats).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ lossInPct: 3, lossOutPct: 1, jitterMsP95: 4 }),
    );
    expect(t.order.slice(-2)).toEqual(["disconnect", "sendCallStats"]);
  });

  it("a final stats sample that never answers holds the leave back FINAL_STATS_TIMEOUT_MS at most", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.join(2);
    t.room.localParticipant.trackPublications.set("mic", {
      isMuted: false,
      track: { kind: "audio", mediaStreamTrack: {} as MediaStreamTrack, getRTCStatsReport: () => new Promise<RTCStatsReport>(() => {}) },
    });
    const left = s.hangUp();
    s.dispose();
    await vi.advanceTimersByTimeAsync(FINAL_STATS_TIMEOUT_MS - 1);
    expect(t.room.disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.room.disconnect).toHaveBeenCalled();
    await left;
    expect(t.api.sendCallStats).toHaveBeenCalled();
  });
});

describe("CallSession, incoming", () => {
  it("answered elsewhere stops the ring", async () => {
    const t = setup();
    const call = makeCall({ you: { state: "ringing", answeredHere: false } });
    const s = CallSession.incoming(call, t.deps);
    expect(s.snapshot().phase).toBe("incoming");
    expect(t.tones.incoming).toHaveBeenCalledTimes(1);
    t.api.getCall.mockResolvedValueOnce({
      unchanged: false,
      data: makeCall({ state: "active", you: { state: "joined", answeredHere: false } }),
      state: "s2",
      pollAfterMs: null,
    } as never);
    await vi.advanceTimersByTimeAsync(CALLEE_POLL_MS);
    expect(t.api.getCall).toHaveBeenCalledWith(3, undefined);
    expect(t.stops.incoming).toHaveBeenCalled();
    expect(s.snapshot().status).toBe("answeredElsewhere");
    expect(s.snapshot().phase).toBe("ending");
    await vi.advanceTimersByTimeAsync(END_HOLD_MS);
    expect(s.snapshot().phase).toBe("ended");
    const polls = t.api.getCall.mock.calls.length;
    await vi.advanceTimersByTimeAsync(CALLEE_POLL_MS * 3);
    expect(t.api.getCall.mock.calls.length).toBe(polls);
  });

  it("declined elsewhere shows declinedElsewhere", async () => {
    const t = setup();
    const s = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), t.deps);
    t.api.getCall.mockResolvedValueOnce({
      unchanged: false,
      data: makeCall({ you: { state: "declined", answeredHere: false } }),
      state: "s2",
      pollAfterMs: null,
    } as never);
    await vi.advanceTimersByTimeAsync(CALLEE_POLL_MS);
    expect(s.snapshot().status).toBe("declinedElsewhere");
    expect(t.stops.incoming).toHaveBeenCalled();
  });

  it("an ended or expired call ends at once with status null", async () => {
    const t = setup();
    const s = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), t.deps);
    t.api.getCall.mockResolvedValueOnce({
      unchanged: false,
      data: makeCall({ state: "ended", endReason: "cancelled", you: { state: "missed", answeredHere: false } }),
      state: "s2",
      pollAfterMs: null,
    } as never);
    await vi.advanceTimersByTimeAsync(CALLEE_POLL_MS);
    expect(s.snapshot().phase).toBe("ended");
    expect(s.snapshot().status).toBeNull();

    const u = setup();
    const expiring = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), u.deps);
    await vi.advanceTimersByTimeAsync(RING_SECONDS * 1000);
    expect(expiring.snapshot().phase).toBe("ended");
    expect(expiring.snapshot().status).toBeNull();
    expect(u.stops.incoming).toHaveBeenCalled();
  });

  it("no microphone: start connects listen-only, never publishes the mic, micAvailable false", async () => {
    const t = setup();
    t.getUserMedia.mockRejectedValue(new DOMException("none", "NotFoundError"));
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    expect(t.api.startCall).toHaveBeenCalled();
    expect(t.room.connect).toHaveBeenCalled();
    expect(t.room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
    expect(s.snapshot()).toMatchObject({ micOn: false, micAvailable: false, denied: null });
    await s.setMic(true);
    expect(t.room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
    expect(s.snapshot().micOn).toBe(false);
  });

  it("no microphone: answer connects listen-only", async () => {
    const t = setup();
    t.getUserMedia.mockRejectedValue(new DOMException("none", "NotFoundError"));
    const s = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), t.deps);
    await s.answer(false);
    expect(t.api.answerCall).toHaveBeenCalledWith(3);
    expect(t.room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
    expect(s.snapshot()).toMatchObject({ micOn: false, micAvailable: false, denied: null });
  });

  it("answer without video publishes mic only", async () => {
    const t = setup();
    const s = CallSession.incoming(makeCall({ media: "video", you: { state: "ringing", answeredHere: false } }), t.deps);
    await s.answer(false);
    expect(t.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(t.api.answerCall).toHaveBeenCalledWith(3);
    expect(t.room.connect).toHaveBeenCalled();
    expect(t.room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(t.room.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    expect(t.stops.incoming).toHaveBeenCalled();
    const snap = s.snapshot();
    expect(snap.phase).toBe("active");
    expect(snap.connectedAt).toBe(Date.now());
    expect(snap.cameraOn).toBe(false);
    expect(snap.localVideo).toBeNull();
  });

  it("answer with video publishes the camera too", async () => {
    const t = setup();
    const s = CallSession.incoming(makeCall({ media: "video", you: { state: "ringing", answeredHere: false } }), t.deps);
    await s.answer(true);
    expect(t.getUserMedia).toHaveBeenCalledWith({ audio: true, video: true });
    expect(t.room.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true);
    expect(s.snapshot().localVideo).toBe(t.room.localVideoTrack);
  });

  it("answer that lost the race ends answeredElsewhere", async () => {
    const t = setup();
    t.api.answerCall.mockRejectedValue(problem("callAlreadyAnswered"));
    const s = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), t.deps);
    await s.answer(false);
    expect(s.snapshot().status).toBe("answeredElsewhere");
    expect(t.room.connect).not.toHaveBeenCalled();

    const u = setup();
    u.api.answerCall.mockRejectedValue(problem("callEnded"));
    const v = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), u.deps);
    await v.answer(false);
    expect(v.snapshot().status).toBe("ended");
  });

  it("decline stops the ring, calls declineCall and ends at once", async () => {
    const t = setup();
    const s = CallSession.incoming(makeCall({ you: { state: "ringing", answeredHere: false } }), t.deps);
    await s.decline();
    expect(t.stops.incoming).toHaveBeenCalled();
    expect(t.api.declineCall).toHaveBeenCalledWith(3);
    expect(s.snapshot().phase).toBe("ended");
  });
});

describe("CallSession, groups", () => {
  const joined = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ userId: i + 1, state: "joined" as const }));

  it("auto-mutes at 8 joined", async () => {
    const t = setup();
    t.api.joinCall.mockResolvedValue(joinOf(makeCall({ kind: "group", state: "active", participants: joined(8) })));
    const s = CallSession.joining(3, 7, t.deps);
    await s.start();
    expect(s.snapshot().micOn).toBe(false);
    expect(t.room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);

    const u = setup();
    u.api.joinCall.mockResolvedValue(joinOf(makeCall({ kind: "group", state: "active", participants: joined(7) })));
    const few = CallSession.joining(3, 7, u.deps);
    await few.start();
    expect(few.snapshot().micOn).toBe(true);
  });

  it("a mic toggled before connecting beats the auto-mute", async () => {
    const t = setup();
    t.api.joinCall.mockResolvedValue(joinOf(makeCall({ kind: "group", state: "active", participants: joined(9) })));
    const s = CallSession.lobby({ conversationId: 7, activeCallId: 3, deps: t.deps });
    await s.setMic(true);
    await s.start();
    expect(s.snapshot().micOn).toBe(true);
    expect(t.room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
  });

  it("lobby start without activeCallId creates with ring flag", async () => {
    for (const ring of [true, false]) {
      const t = setup();
      const ringMode = ring ? "ring" : "notify";
      t.api.startCall.mockResolvedValue(joinOf(makeCall({ kind: "group", state: "active", ringMode })));
      const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
      await flush();
      expect(s.snapshot().phase).toBe("lobby");
      expect(s.snapshot().cameraOn).toBe(true);
      expect(s.snapshot().localVideo).not.toBeNull();
      await s.start({ ring });
      expect(t.api.startCall).toHaveBeenCalledWith(7, "video", ring);
      expect(t.api.joinCall).not.toHaveBeenCalled();
      expect(s.snapshot().phase).toBe(ring ? "ringing" : "active");
    }
  });

  it("a blocked mic in the lobby ends the lobby with denied, preview stopped", async () => {
    const t = setup();
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    await flush();
    t.getUserMedia.mockRejectedValue(new DOMException("no", "NotAllowedError"));
    await s.start({ ring: true });
    expect(s.snapshot().denied).toMatchObject({ device: "microphone", reason: "blocked" });
    expect(s.snapshot().phase).toBe("ended");
    expect(s.snapshot().localVideo).toBeNull();
    expect(t.api.startCall).not.toHaveBeenCalled();
  });

  /** The camera blocked, the mic allowed. */
  const cameraBlocked = (t: ReturnType<typeof setup>) => {
    const ok = t.getUserMedia.getMockImplementation()!;
    t.getUserMedia.mockImplementation(async (c) => {
      if (c?.video) throw new DOMException("no", "NotAllowedError");
      return ok(c);
    });
  };

  it("a blocked camera on opening the lobby keeps it open, camera off, with denied camera", async () => {
    const t = setup();
    cameraBlocked(t);
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    await flush();
    expect(s.snapshot()).toMatchObject({ phase: "lobby", cameraOn: false, denied: expect.objectContaining({ device: "camera" }), localVideo: null });
  });

  it("a lobby preview with no camera at all turns the camera off without denied", async () => {
    const t = setup();
    t.getUserMedia.mockRejectedValue(new DOMException("none", "NotFoundError"));
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    await flush();
    expect(s.snapshot()).toMatchObject({ phase: "lobby", cameraOn: false, denied: null });
  });

  it("a preview that fails after Start was pressed leaves the call's camera alone", async () => {
    const t = setup();
    let fail: (e: unknown) => void = () => {};
    t.getUserMedia.mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }));
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    t.getUserMedia.mockResolvedValue({ getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream);
    await s.start({ ring: true });
    fail(new DOMException("late", "NotAllowedError"));
    await flush();
    expect(s.snapshot().cameraOn).toBe(true);
    expect(s.snapshot().denied).toBeNull();
  });

  it("a blocked camera on Start keeps the lobby, camera off; the next Start joins with the mic only", async () => {
    const t = setup();
    t.api.startCall.mockResolvedValue(joinOf(makeCall({ kind: "group", state: "active", ringMode: "ring" })));
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    await flush();
    expect(s.snapshot().localVideo).not.toBeNull();
    cameraBlocked(t);
    await s.start({ ring: true });
    expect(s.snapshot()).toMatchObject({ phase: "lobby", status: null, cameraOn: false, micOn: true, denied: expect.objectContaining({ device: "camera" }), localVideo: null });
    expect(t.api.startCall).not.toHaveBeenCalled();
    await s.start({ ring: true });
    expect(t.getUserMedia).toHaveBeenLastCalledWith({ audio: true });
    expect(t.api.startCall).toHaveBeenCalledWith(7, "video", true);
    expect(s.snapshot()).toMatchObject({ denied: null, cameraOn: false, micOn: true });
    expect(t.room.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    expect(t.room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
  });

  it("turning the camera on again in the lobby asks again, and a second block says denied again", async () => {
    const t = setup();
    cameraBlocked(t);
    const s = CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps });
    await flush();
    const seen: Array<string | null> = [];
    s.subscribe((snap) => seen.push(snap.denied?.device ?? null));
    await s.setCamera(true);
    expect(t.getUserMedia).toHaveBeenCalledTimes(2);
    expect(s.snapshot()).toMatchObject({ phase: "lobby", cameraOn: false, denied: expect.objectContaining({ device: "camera" }) });
    expect(seen).toContain(null);
  });

  it("lobby start with activeCallId joins", async () => {
    const t = setup();
    const s = CallSession.lobby({ conversationId: 7, activeCallId: 3, deps: t.deps });
    await s.start({ ring: true });
    expect(t.api.joinCall).toHaveBeenCalledWith(3);
    expect(t.api.startCall).not.toHaveBeenCalled();
    expect(s.snapshot().phase).toBe("active");
  });

  it("a lost connection in a group returns to the lobby", async () => {
    const t = setup();
    const s = CallSession.joining(3, 7, t.deps);
    await s.start();
    t.room.emit(RoomEvent.Disconnected, DisconnectReason.SIGNAL_CLOSE);
    expect(s.snapshot().phase).toBe("lobby");
    expect(s.snapshot().status).toBeNull();
    expect(s.snapshot().call).not.toBeNull();
    expect(s.snapshot().activeCallId).toBe(3);
  });

  it("the lobby's snapshot carries the call it would join, and a lost incoming group call is rejoined, not another", async () => {
    const t = setup();
    expect(CallSession.lobby({ conversationId: 7, activeCallId: 3, deps: t.deps }).snapshot().activeCallId).toBe(3);
    expect(CallSession.lobby({ conversationId: 7, activeCallId: null, deps: t.deps }).snapshot().activeCallId).toBeNull();
    const call = makeCall({ id: 9, kind: "group", you: { state: "ringing", answeredHere: false } });
    const s = CallSession.incoming(call, t.deps);
    await s.answer(true);
    t.room.emit(RoomEvent.Disconnected, DisconnectReason.SIGNAL_CLOSE);
    expect(s.snapshot().phase).toBe("lobby");
    expect(s.snapshot().activeCallId).toBe(s.snapshot().call!.id);
  });

  it("a peer's audio element goes when its track is unsubscribed", async () => {
    // A stale, paused <audio data-call-audio> made the "tap to enable sound" pill show for the rest of the call.
    const appended: Array<{ remove: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal("document", { body: { appendChild: (el: { remove: ReturnType<typeof vi.fn> }) => appended.push(el) } });
    try {
      const t = setup();
      const s = CallSession.joining(3, 7, t.deps);
      await s.start();
      const p = t.room.join(2);
      const track = { kind: "audio", mediaStreamTrack: {}, attach: () => ({ dataset: {}, hidden: false, remove: vi.fn() }) };
      t.room.emit(RoomEvent.TrackSubscribed, track, {}, p);
      expect(appended).toHaveLength(1);
      t.room.emit(RoomEvent.TrackUnsubscribed, track, {}, p);
      expect(appended[0]!.remove).toHaveBeenCalledTimes(1);
      await s.hangUp();
      expect(appended[0]!.remove).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a peer's video is the LiveKit track itself (played through attach), none while muted", async () => {
    const t = setup();
    const s = CallSession.joining(3, 7, t.deps);
    await s.start();
    const p = t.room.join(2);
    const track = { kind: "video", mediaStreamTrack: {} as MediaStreamTrack, attach: vi.fn(), detach: vi.fn() };
    const pub = { isMuted: false, track };
    p.videoTrackPublications.set("v", pub);
    p.trackPublications.set("v", pub);
    t.room.emit(RoomEvent.TrackSubscribed, track, pub, p);
    expect(s.snapshot().remotes[0]!.video).toBe(track);
    pub.isMuted = true;
    t.room.emit(RoomEvent.TrackMuted, pub, p);
    expect(s.snapshot().remotes[0]!.video).toBeNull();
  });

  it("hasMedia: a peer publishing nothing has media, one with a track-less publication waits", async () => {
    const t = setup();
    const s = CallSession.joining(3, 7, t.deps);
    await s.start();
    t.room.join(2);
    expect(s.snapshot().remotes[0]!.hasMedia).toBe(true);
    const p = t.room.join(4);
    p.trackPublications.set("a", { isMuted: false });
    t.room.emit(RoomEvent.TrackMuted, null, p);
    expect(s.snapshot().remotes.find((r) => r.userId === 4)!.hasMedia).toBe(false);
  });
});

describe("CallSession, connection and hang-up", () => {
  it("Reconnecting and Reconnected go there and back", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.join(2);
    t.room.emit(RoomEvent.Reconnecting);
    expect(s.snapshot().phase).toBe("reconnecting");
    expect(s.snapshot().status).toBe("reconnecting");
    t.room.emit(RoomEvent.Reconnected);
    expect(s.snapshot().phase).toBe("active");
    expect(s.snapshot().status).toBeNull();
  });

  it("a restart that unwinds the remote does not end a 1:1 call", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.join(2);
    t.room.restart();
    expect(s.snapshot().phase).toBe("reconnecting");
    expect(s.snapshot().remotes).toHaveLength(1);
    t.room.reconnected();
    expect(s.snapshot().phase).toBe("active");
    expect(s.snapshot().remotes).toHaveLength(1);
  });

  it("a remote that left during a restart is pruned on Reconnected, and one still there keeps its slot", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: true, deps: t.deps });
    await s.start();
    t.room.join(2);
    t.room.join(3);
    t.room.state = ConnectionState.Reconnecting;
    t.room.emit(RoomEvent.Reconnecting);
    t.room.emit(RoomEvent.ParticipantDisconnected, t.room.remoteParticipants.get("2"));
    t.room.remoteParticipants.delete("3");
    t.room.emit(RoomEvent.ParticipantDisconnected, { identity: "3" });
    expect(s.snapshot().remotes).toHaveLength(2);
    t.room.reconnected();
    expect(s.snapshot().remotes.map((r) => r.userId)).toEqual([2]);
  });

  it("a Disconnected the user did not cause fails after the hold", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.join(2);
    t.room.emit(RoomEvent.Disconnected, DisconnectReason.SIGNAL_CLOSE);
    expect(s.snapshot().status).toBe("failed");
    expect(s.snapshot().phase).toBe("ending");
    await vi.advanceTimersByTimeAsync(END_HOLD_MS);
    expect(s.snapshot().phase).toBe("ended");
  });

  it("hangUp while ringing cancels and ends at once", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    await s.hangUp();
    expect(t.api.cancelCall).toHaveBeenCalledWith(3);
    expect(s.snapshot().phase).toBe("ended");
    expect(t.api.sendCallStats).not.toHaveBeenCalled();
  });

  it("hangUp in a call disconnects, then sends stats, and ends at once", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    await s.start();
    t.room.join(2);
    await s.hangUp();
    expect(t.api.cancelCall).not.toHaveBeenCalled();
    expect(s.snapshot().phase).toBe("ended");
    expect(t.order.slice(-2)).toEqual(["disconnect", "sendCallStats"]);
    expect(t.api.sendCallStats).toHaveBeenCalledWith(3, expect.objectContaining({ platform: "web" }));
  });

  it("remotes are ordered by join; speaking comes from ActiveSpeakersChanged", async () => {
    const t = setup();
    const s = CallSession.joining(3, 7, t.deps);
    await s.start();
    const a = t.room.join(5);
    await vi.advanceTimersByTimeAsync(1000);
    t.room.join(4);
    expect(s.snapshot().remotes.map((r) => r.userId)).toEqual([5, 4]);
    await vi.advanceTimersByTimeAsync(1000);
    t.room.emit(RoomEvent.ActiveSpeakersChanged, [a]);
    const [five, four] = s.snapshot().remotes;
    expect(five).toMatchObject({ userId: 5, speaking: true, lastSpokeAt: Date.now() });
    expect(four).toMatchObject({ userId: 4, speaking: false, lastSpokeAt: 0 });
    t.room.emit(RoomEvent.ActiveSpeakersChanged, []);
    expect(s.snapshot().remotes[0]).toMatchObject({ speaking: false, lastSpokeAt: Date.now() });
  });

  it("subscribers hear every change until they unsubscribe", async () => {
    const t = setup();
    const s = CallSession.outgoing({ conversationId: 7, media: "audio", isGroup: false, deps: t.deps });
    const seen = vi.fn();
    const off = s.subscribe(seen);
    await s.start();
    const calls = seen.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    off();
    t.room.join(2);
    expect(seen.mock.calls.length).toBe(calls);
  });
});
