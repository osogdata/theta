// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { ThetaError } from "@theta/api-client";
import type * as apiModule from "../api";
import type { Call } from "../api";
import { CallSession, type CallSnapshot, type SessionDeps } from "../session";

const m = vi.hoisted(() => ({
  active: { value: true },
  getIncomingCall: vi.fn(),
  showNotice: vi.fn(),
  replace: vi.fn(),
  path: { value: "/beskeder/7" },
}));

vi.mock("@/experiments/core", () => ({
  useExperiment: () => ({ granted: m.active.value, active: m.active.value }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: m.replace }),
  usePathname: () => m.path.value,
}));
vi.mock("@/lib/hooks/useConversation", () => ({
  useConversation: () => ({
    data: {
      participants: [
        { isSelf: true, user: { id: 2, name: "Mig", avatar: { large: "/me.png" } } },
        { isSelf: false, user: { id: 1, name: "Mette", avatar: { large: "/mette.png" } } },
      ],
    },
  }),
}));
vi.mock("@/lib/notice", () => ({ showNotice: m.showNotice }));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), getIncomingCall: m.getIncomingCall }));

import { CallProvider, useCalls, type SessionFactory } from "../CallProvider";

function call(over: Partial<Record<keyof Call, unknown>> = {}): Call {
  return {
    id: 3,
    conversationId: 7,
    kind: "direct",
    media: "audio",
    ringMode: "ring",
    state: "ringing",
    endReason: null,
    createdBy: 1,
    createdAt: new Date().toISOString(),
    answeredAt: null,
    endedAt: null,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    participants: [],
    you: { state: "ringing", answeredHere: false },
    autoMuteAt: 8,
    ...over,
  } as Call;
}

class FakeSession {
  snap: CallSnapshot;
  listeners = new Set<(s: CallSnapshot) => void>();
  start = vi.fn(async () => {});
  answer = vi.fn();
  decline = vi.fn();
  hangUp = vi.fn();
  dispose = vi.fn();
  setCamera = vi.fn(async () => {});
  retryPlan: import("../session").RetryPlan | null = null;
  constructor(init: Partial<CallSnapshot>) {
    this.snap = { phase: "preflight", status: "connecting", call: null, conversationId: 7, media: "audio", isGroup: false, isCaller: true, connectedAt: null, micOn: true, cameraOn: false, remotes: [], localVideo: null, denied: null, ...init };
  }
  snapshot() { return this.snap; }
  subscribe(fn: (s: CallSnapshot) => void) { this.listeners.add(fn); return () => void this.listeners.delete(fn); }
  set(patch: Partial<CallSnapshot>) { this.snap = { ...this.snap, ...patch }; for (const fn of this.listeners) fn(this.snap); }
}

function fakeWorker() {
  const listeners: Array<(e: MessageEvent) => void> = [];
  Object.defineProperty(navigator, "serviceWorker", {
    value: { addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.push(fn), removeEventListener: vi.fn() },
    configurable: true,
  });
  return {
    ring: async (id: number) => {
      await act(async () => {
        for (const fn of listeners) fn({ data: { type: "theta.call_ring", call: { call_id: id } } } as MessageEvent);
      });
      await new Promise((r) => setTimeout(r, 50));
    },
    done: () => Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true }),
  };
}

const made: FakeSession[] = [];
const factory = {
  outgoing: (o: { conversationId: number; media: "audio" | "video"; isGroup: boolean }) => {
    const s = new FakeSession({ conversationId: o.conversationId, media: o.media, isGroup: o.isGroup });
    made.push(s);
    return s as unknown as CallSession;
  },
  incoming: (c: Call) => {
    const s = new FakeSession({ phase: "incoming", call: c, conversationId: c.conversationId, isCaller: false });
    made.push(s);
    return s as unknown as CallSession;
  },
  joining: (_id: number, conversationId: number) => {
    const s = new FakeSession({ conversationId, isCaller: false });
    made.push(s);
    return s as unknown as CallSession;
  },
  lobby: (o: { conversationId: number }) => {
    const s = new FakeSession({ phase: "lobby", conversationId: o.conversationId });
    made.push(s);
    return s as unknown as CallSession;
  },
};

const seen: { api: ReturnType<typeof useCalls> | null } = { api: null };
function Probe() {
  const value = useCalls();
  useEffect(() => {
    seen.api = value;
  });
  return null;
}

function wrap(children: ReactNode = <Probe />, sessionFactory: SessionFactory = factory, inApp = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (kids: ReactNode) => (
    <QueryClientProvider client={qc}>
      <CallProvider sessionFactory={sessionFactory} inApp={inApp}>{kids}</CallProvider>
    </QueryClientProvider>
  );
  return { ...render(tree(children)), tree };
}

/** REAL sessions on fake deps, the mic and camera blocked: what the browser does after "Block". */
function blockedDeps(): SessionDeps & { getUserMedia: ReturnType<typeof vi.fn> } {
  const noop = () => {};
  return {
    api: {
      getCall: vi.fn(async () => ({ unchanged: true, state: "s", pollAfterMs: null })),
      startCall: vi.fn(),
      joinCall: vi.fn(),
      answerCall: vi.fn(),
      declineCall: vi.fn(async () => {}),
      cancelCall: vi.fn(async () => {}),
      sendCallStats: vi.fn(async () => {}),
    } as unknown as typeof apiModule,
    createRoom: () => {
      throw new Error("no room without permission");
    },
    getUserMedia: vi.fn(async () => {
      throw new DOMException("blocked", "NotAllowedError");
    }),
    now: () => Date.now(),
    tones: { ringback: () => noop, busy: () => noop, incoming: () => noop, end: noop },
  };
}
function realFactory(deps: SessionDeps) {
  const sessions: CallSession[] = [];
  const keep = (s: CallSession) => (sessions.push(s), s);
  return {
    sessions,
    outgoing: (o: { conversationId: number; media: "audio" | "video"; isGroup: boolean }) => keep(CallSession.outgoing({ ...o, deps })),
    incoming: (c: Call) => keep(CallSession.incoming(c, deps)),
    joining: (id: number, conversationId: number) => keep(CallSession.joining(id, conversationId, deps)),
    lobby: (o: { conversationId: number; activeCallId: number | null; cameraOn?: boolean }) => keep(CallSession.lobby({ ...o, deps })),
  };
}

const hit = (c: Call | null) => m.getIncomingCall.mockResolvedValue({ unchanged: false, data: c, state: "t1", pollAfterMs: null });

beforeEach(() => {
  made.length = 0;
  seen.api = null;
  m.active.value = true;
  m.path.value = "/beskeder/7";
  m.getIncomingCall.mockReset();
  m.showNotice.mockReset();
  m.replace.mockReset();
  hit(null);
  window.history.replaceState({}, "", "/beskeder/7");
});
afterEach(() => {
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
});

describe("CallProvider", () => {
  it("poll hit opens the incoming screen", async () => {
    hit(call());
    const { container } = wrap();
    await waitFor(() => expect(container.querySelector("[role=dialog]")).not.toBeNull());
    expect(made).toHaveLength(1);
  });

  it("names the caller from the conversation", async () => {
    hit(call());
    wrap();
    await screen.findByText("Mette");
    expect(screen.getByText("Taleopkald…")).toBeTruthy();
  });

  it("closes the ring notification when the call leaves incoming", async () => {
    const close = vi.fn();
    const getNotifications = vi.fn(async () => [{ close }]);
    Object.defineProperty(navigator, "serviceWorker", {
      value: { ready: Promise.resolve({ getNotifications }), addEventListener: vi.fn(), removeEventListener: vi.fn() },
      configurable: true,
    });
    try {
      hit(call());
      wrap();
      await screen.findByText("Mette");
      act(() => made[0]!.set({ phase: "connecting", status: "connecting" }));
      await waitFor(() => expect(close).toHaveBeenCalled());
      expect(getNotifications).toHaveBeenCalledWith({ tag: "call-3" });
    } finally {
      Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
    }
  });

  it("permission sheet: Luk closes it for good, across the end hold; Escape closes it too", async () => {
    wrap();
    act(() => seen.api!.startCall(7, "video", false));
    act(() => made[0]!.set({ phase: "ending", denied: { device: "camera", reason: "blocked" } }));
    expect(screen.getByText("Theta har ikke adgang til kameraet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(screen.queryByText("Theta har ikke adgang til kameraet")).toBeNull();
    act(() => made[0]!.set({ status: "ended" }));
    expect(screen.queryByText("Theta har ikke adgang til kameraet")).toBeNull();
    act(() => made[0]!.set({ phase: "ended" }));
    expect(screen.queryByText("Theta har ikke adgang til kameraet")).toBeNull();

    act(() => seen.api!.startCall(7, "audio", false));
    act(() => made[1]!.set({ phase: "ending", denied: { device: "microphone", reason: "blocked" } }));
    expect(screen.getByText("Theta har ikke adgang til mikrofonen")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Theta har ikke adgang til mikrofonen")).toBeNull();
  });

  it("a blocked mic on a 1:1 call shows the sheet (real session)", async () => {
    const deps = blockedDeps();
    wrap(<Probe />, realFactory(deps));
    act(() => seen.api!.startCall(7, "audio", false));
    expect(await screen.findByText("Theta har ikke adgang til mikrofonen")).toBeTruthy();
    expect(deps.api.startCall).not.toHaveBeenCalled();
    expect(seen.api!.session).toBeNull();
  });

  it("a dismissed mic on a 1:1 start shows the dismissed sheet; Prøv igen starts the call once access is given (real session)", async () => {
    Object.defineProperty(navigator, "permissions", { value: { query: vi.fn(async () => ({ state: "prompt" })) }, configurable: true });
    try {
      const deps = blockedDeps();
      (deps.api.startCall as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      wrap(<Probe />, realFactory(deps));
      act(() => seen.api!.startCall(7, "audio", false));
      expect(await screen.findByText("Du lukkede browserens spørgsmål. Tryk Prøv igen, og vælg Tillad.")).toBeTruthy();
      expect(deps.api.startCall).not.toHaveBeenCalled();
      deps.getUserMedia.mockImplementation(async () => ({ getTracks: () => [] }) as unknown as MediaStream);
      fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
      await waitFor(() => expect(deps.api.startCall).toHaveBeenCalledTimes(1));
      expect(deps.api.startCall).toHaveBeenCalledWith(7, "audio", undefined);
      expect(screen.queryByText("Theta har ikke adgang til mikrofonen")).toBeNull();
    } finally {
      Object.defineProperty(navigator, "permissions", { value: undefined, configurable: true });
    }
  });

  it("a refused retry brings the sheet back", async () => {
    const deps = blockedDeps();
    wrap(<Probe />, realFactory(deps));
    act(() => seen.api!.startCall(7, "audio", false));
    await screen.findByText("Theta har ikke adgang til mikrofonen");
    deps.getUserMedia.mockImplementation(async () => {
      throw new DOMException("none", "NotReadableError");
    });
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(await screen.findByText("Mikrofonen er optaget")).toBeTruthy();
  });

  it("Prøv igen on a refused answer answers the same ring with the same video choice", async () => {
    const deps = blockedDeps();
    hit(call());
    wrap(<Probe />, realFactory(deps));
    fireEvent.click(await screen.findByRole("button", { name: "Besvar" }));
    await screen.findByText("Theta har ikke adgang til mikrofonen");
    (deps.api.answerCall as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    deps.getUserMedia.mockImplementation(async () => ({ getTracks: () => [] }) as unknown as MediaStream);
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    await waitFor(() => expect(deps.api.answerCall).toHaveBeenCalledWith(3));
  });

  it("Prøv igen after a refused retry: no second call, one new session; a double click retries once", async () => {
    const deps = blockedDeps();
    const f = realFactory(deps);
    wrap(<Probe />, f);
    act(() => seen.api!.startCall(7, "audio", false));
    await screen.findByText("Theta har ikke adgang til mikrofonen");
    const retry = screen.getByRole("button", { name: "Prøv igen" });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await screen.findByText("Theta har ikke adgang til mikrofonen");
    expect(f.sessions).toHaveLength(2);
    expect(deps.api.startCall).not.toHaveBeenCalled();
  });

  it("Prøv igen retries A, not a ring B that came and went while A's sheet was open", async () => {
    const sw = fakeWorker();
    try {
      const deps = blockedDeps();
      (deps.api.startCall as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      const f = realFactory(deps);
      wrap(<Probe />, f);
      act(() => seen.api!.startCall(7, "audio", false));
      await screen.findByText("Theta har ikke adgang til mikrofonen");
      hit(call({ id: 4, conversationId: 8 }));
      await sw.ring(4);
      await screen.findByRole("button", { name: "Besvar" });
      expect(f.sessions[1]!.snapshot().conversationId).toBe(8);
      act(() => seen.api!.decline());
      await waitFor(() => expect(seen.api!.session).toBeNull());
      deps.getUserMedia.mockImplementation(async () => ({ getTracks: () => [] }) as unknown as MediaStream);
      fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
      await waitFor(() => expect(deps.api.startCall).toHaveBeenCalledTimes(1));
      expect(deps.api.startCall).toHaveBeenCalledWith(7, "audio", undefined);
    } finally {
      sw.done();
    }
  });

  it("a refused mic in the lobby: Prøv igen shows the lobby again with the camera as it was, and starts nothing", async () => {
    const deps = blockedDeps();
    deps.getUserMedia.mockImplementation(async (c?: MediaStreamConstraints) => {
      if (c?.audio) throw new DOMException("blocked", "NotAllowedError");
      return { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
    });
    const f = realFactory(deps);
    wrap(<Probe />, f);
    act(() => seen.api!.openLobby(7));
    fireEvent.click(await screen.findByRole("button", { name: "Kamera fra" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start opkald" }));
    await screen.findByText("Theta har ikke adgang til mikrofonen");
    const asked = deps.getUserMedia.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(await screen.findByRole("button", { name: "Start opkald" })).toBeTruthy();
    expect(f.sessions).toHaveLength(2);
    expect(f.sessions[1]!.snapshot()).toMatchObject({ phase: "lobby", cameraOn: false });
    expect(deps.getUserMedia.mock.calls.length).toBe(asked);
    expect(deps.api.startCall).not.toHaveBeenCalled();
    expect(screen.queryByText("Theta har ikke adgang til mikrofonen")).toBeNull();
  });

  it("a camera retry on a session that is no longer the lobby leaves the call alone", async () => {
    wrap();
    act(() => seen.api!.openLobby(7));
    const s = made[0]!;
    s.retryPlan = { kind: "camera" };
    act(() => s.set({ denied: { device: "camera", reason: "blocked" } }));
    act(() => s.set({ phase: "active" }));
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(s.hangUp).not.toHaveBeenCalled();
    expect(s.dispose).not.toHaveBeenCalled();
    expect(s.setCamera).not.toHaveBeenCalled();
    expect(made).toHaveLength(1);
  });

  it("a camera retry in the open lobby asks for the camera again", async () => {
    wrap();
    act(() => seen.api!.openLobby(7));
    const s = made[0]!;
    s.retryPlan = { kind: "camera" };
    act(() => s.set({ denied: { device: "camera", reason: "blocked" } }));
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(s.setCamera).toHaveBeenCalledWith(true);
    expect(s.start).not.toHaveBeenCalled();
  });

  it("Prøv igen does nothing for a session that is not the live one", async () => {
    wrap();
    act(() => seen.api!.startCall(7, "audio", false));
    act(() => made[0]!.set({ phase: "ending", denied: { device: "microphone", reason: "blocked" } }));
    act(() => made[0]!.set({ phase: "ended" }));
    act(() => seen.api!.startCall(8, "audio", false));
    expect(made).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(made).toHaveLength(2);
    expect(made[1]!.dispose).not.toHaveBeenCalled();
  });

  it("a refused video answer retries with the same video choice, and the sheet closes", async () => {
    const deps = blockedDeps();
    hit(call({ media: "video" }));
    wrap(<Probe />, realFactory(deps));
    fireEvent.click(await screen.findByRole("button", { name: "Besvar" }));
    await screen.findByText("Theta har ikke adgang til mikrofonen");
    expect(deps.getUserMedia.mock.calls[0]).toEqual([{ audio: true, video: true }]);
    (deps.api.answerCall as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    deps.getUserMedia.mockImplementation(async () => ({ getTracks: () => [] }) as unknown as MediaStream);
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    await waitFor(() => expect(deps.api.answerCall).toHaveBeenCalledWith(3));
    expect(deps.getUserMedia).toHaveBeenLastCalledWith({ audio: true, video: true });
    expect(screen.queryByText("Theta har ikke adgang til mikrofonen")).toBeNull();
  });

  it("no microphone: the notice shows once, when the call connects", async () => {
    wrap();
    act(() => seen.api!.startCall(7, "audio", false));
    act(() => made[0]!.set({ phase: "connecting", micAvailable: false, micOn: false }));
    expect(m.showNotice).not.toHaveBeenCalledWith("Theta kan ikke finde en mikrofon. Du kan lytte med, men ikke tale.");
    act(() => made[0]!.set({ phase: "ringing" }));
    act(() => made[0]!.set({ phase: "active" }));
    expect(m.showNotice.mock.calls.filter((c) => String(c[0]).startsWith("Theta kan ikke finde en mikrofon"))).toHaveLength(1);
  });

  it("a blocked mic on answering shows the sheet (real session)", async () => {
    const deps = blockedDeps();
    hit(call());
    wrap(<Probe />, realFactory(deps));
    fireEvent.click(await screen.findByRole("button", { name: "Besvar" }));
    expect(await screen.findByText("Theta har ikke adgang til mikrofonen")).toBeTruthy();
    expect(deps.api.answerCall).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Besvar" })).toBeNull();
  });

  it("a blocked mic in the group lobby ends the lobby and shows the sheet; after Luk a new call starts (real session)", async () => {
    const deps = blockedDeps();
    const f = realFactory(deps);
    wrap(<Probe />, f);
    act(() => seen.api!.openLobby(7));
    fireEvent.click(await screen.findByRole("button", { name: "Start opkald" }));
    expect(await screen.findByText("Theta har ikke adgang til mikrofonen")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start opkald" })).toBeNull();
    expect(f.sessions[0]!.snapshot().phase).toBe("ended");
    expect(deps.api.startCall).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(screen.queryByText("Theta har ikke adgang til mikrofonen")).toBeNull();
    expect(seen.api!.session).toBeNull();
    act(() => seen.api!.startCall(7, "audio", false));
    expect(f.sessions).toHaveLength(2);
    expect(await screen.findByText("Theta har ikke adgang til mikrofonen")).toBeTruthy();
  });

  it("a blocked camera in the group lobby keeps it open with the sheet over it; Kamera til asks again; Start joins with the mic only (real session)", async () => {
    const deps = blockedDeps();
    deps.getUserMedia.mockImplementation(async (c?: MediaStreamConstraints) => {
      if (c?.video) throw new DOMException("blocked", "NotAllowedError");
      return { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
    });
    (deps.api.startCall as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    const f = realFactory(deps);
    // The lobby's back button is "Luk" too.
    const closeSheet = () => within(screen.getByRole("dialog", { name: "Theta har ikke adgang til kameraet" })).getByRole("button", { name: "Luk" });
    wrap(<Probe />, f);
    act(() => seen.api!.openLobby(7));
    expect(await screen.findByText("Theta har ikke adgang til kameraet")).toBeTruthy();
    expect(f.sessions[0]!.snapshot()).toMatchObject({ phase: "lobby", cameraOn: false });
    expect(screen.getByRole("button", { name: "Start opkald" })).toBeTruthy();
    expect(screen.getByText("Dit kamera er slukket")).toBeTruthy();
    fireEvent.click(closeSheet());
    expect(screen.queryByText("Theta har ikke adgang til kameraet")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Kamera til" }));
    expect(await screen.findByText("Theta har ikke adgang til kameraet")).toBeTruthy();
    fireEvent.click(closeSheet());
    expect(screen.queryByText("Theta har ikke adgang til kameraet")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Start opkald" }));
    await waitFor(() => expect(deps.api.startCall).toHaveBeenCalledWith(7, "video", true));
    expect(deps.getUserMedia).toHaveBeenLastCalledWith({ audio: true });
    expect(f.sessions[0]!.snapshot()).toMatchObject({ phase: "connecting", cameraOn: false, micOn: true });
    expect(screen.queryByText("Theta har ikke adgang til kameraet")).toBeNull();
    expect(f.sessions).toHaveLength(1);
  });

  it("a poll hit rings even when this clock says it has run out: the server filters by age", async () => {
    hit(call({ expiresAt: new Date(Date.now() - 1000).toISOString() }));
    const { container } = wrap();
    await waitFor(() => expect(container.querySelector("[role=dialog]")).not.toBeNull());
    expect(made).toHaveLength(1);
  });

  it("second ring while in a call is ignored", async () => {
    const sw = fakeWorker();
    try {
      wrap();
      act(() => seen.api!.startCall(9, "audio", false));
      hit(call({ id: 4, conversationId: 8 }));
      await sw.ring(4);
      expect(m.getIncomingCall).toHaveBeenCalled();
      expect(made).toHaveLength(1);
    } finally {
      sw.done();
    }
  });

  it("a polled ring that came during a call's end hold rings once the hold is over", async () => {
    hit(call({ id: 4, conversationId: 8 }));
    wrap();
    act(() => seen.api!.startCall(9, "audio", false));
    await waitFor(() => expect(m.getIncomingCall).toHaveBeenCalled());
    await act(async () => {});
    act(() => made[0].set({ phase: "ending", status: "ended" }));
    expect(made).toHaveLength(1);
    act(() => made[0].set({ phase: "ended" }));
    await waitFor(() => expect(made).toHaveLength(2));
    expect(made[1].snap.phase).toBe("incoming");
    expect(made[1].snap.call?.id).toBe(4);
  });

  it("a ring already dismissed in this tab does not come back", async () => {
    const sw = fakeWorker();
    try {
      hit(call());
      wrap();
      await waitFor(() => expect(made).toHaveLength(1));
      act(() => made[0].set({ phase: "ended" }));
      await sw.ring(3);
      expect(made).toHaveLength(1);
    } finally {
      sw.done();
    }
  });

  it("hidden tab flashes the title and restores it", async () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.title = "Beskeder";
    hit(call());
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      wrap();
      await waitFor(() => expect(document.title).toContain("ringer"));
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(document.title).toBe("Beskeder");
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(document.title).toContain("ringer");
      act(() => made[0].set({ phase: "ended" }));
      expect(document.title).toBe("Beskeder");
    } finally {
      vi.useRealTimers();
    }
  });

  it("session survives a route change", () => {
    const { rerender, tree } = wrap(<Probe />);
    act(() => seen.api!.startCall(7, "audio", false));
    const first = seen.api!.session;
    expect(first).not.toBeNull();
    rerender(tree(<><Probe />different page</>));
    expect(seen.api!.session).toBe(first);
    expect(made).toHaveLength(1);
  });

  it("a route change minimises a call but closes a lobby", () => {
    const { rerender, tree } = wrap();
    act(() => seen.api!.openLobby(7));
    m.path.value = "/feed";
    rerender(tree(<Probe />));
    expect(made[0].dispose).toHaveBeenCalled();
    expect(seen.api!.session).toBeNull();
    expect(seen.api!.minimised).toBe(false);

    act(() => seen.api!.startCall(7, "audio", false));
    m.path.value = "/grupper";
    rerender(tree(<Probe />));
    expect(made[1].dispose).not.toHaveBeenCalled();
    expect(seen.api!.minimised).toBe(true);
  });

  it("startCall in the same conversation un-minimises, in another does nothing", () => {
    wrap();
    act(() => seen.api!.startCall(7, "audio", false));
    act(() => seen.api!.setMinimised(true));
    expect(seen.api!.minimised).toBe(true);
    act(() => seen.api!.startCall(8, "audio", false));
    expect(made).toHaveLength(1);
    expect(seen.api!.minimised).toBe(true);
    act(() => seen.api!.startCall(7, "audio", false));
    expect(seen.api!.minimised).toBe(false);
    expect(made).toHaveLength(1);
  });

  it("answer, decline and hangUp go to the session", () => {
    wrap();
    act(() => seen.api!.startCall(7, "audio", false));
    act(() => seen.api!.answer(true));
    act(() => seen.api!.decline());
    act(() => seen.api!.hangUp());
    expect(made[0].answer).toHaveBeenCalledWith(true);
    expect(made[0].decline).toHaveBeenCalled();
    expect(made[0].hangUp).toHaveBeenCalled();
  });

  it("beforeunload hangs up an active session", () => {
    wrap();
    act(() => seen.api!.startCall(7, "audio", false));
    window.dispatchEvent(new Event("beforeunload"));
    expect(made[0].hangUp).toHaveBeenCalled();
  });

  it("beforeunload while ringing only drops the ring here: no decline", async () => {
    hit(call());
    wrap();
    await waitFor(() => expect(made).toHaveLength(1));
    act(() => void window.dispatchEvent(new Event("beforeunload")));
    expect(made[0].dispose).toHaveBeenCalled();
    expect(made[0].decline).not.toHaveBeenCalled();
    expect(made[0].hangUp).not.toHaveBeenCalled();
    expect(seen.api!.session).toBeNull();
  });

  it("the experiment turning off hangs up a live call", () => {
    const { rerender, tree } = wrap();
    act(() => seen.api!.startCall(7, "audio", false));
    m.active.value = false;
    rerender(tree(<Probe />));
    expect(made[0].hangUp).toHaveBeenCalled();
  });

  it("the experiment turning off drops a ring without declining it", async () => {
    hit(call());
    const { rerender, tree } = wrap();
    await waitFor(() => expect(made).toHaveLength(1));
    m.active.value = false;
    rerender(tree(<Probe />));
    expect(made[0].dispose).toHaveBeenCalled();
    expect(made[0].decline).not.toHaveBeenCalled();
    expect(made[0].hangUp).not.toHaveBeenCalled();
  });

  it("?opkald= fetches the call once and removes the parameter", async () => {
    window.history.replaceState({}, "", "/beskeder/7?opkald=3&x=1");
    hit(call());
    wrap();
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith("/beskeder/7?x=1"));
    await waitFor(() => expect(made).toHaveLength(1));
  });

  it("catches start() rejections and shows the matching notice", async () => {
    wrap();
    const reject = (code: "alreadyInCall" | "callFull" | "callInProgress") => {
      const s = factory.outgoing;
      factory.outgoing = (o) => {
        const f = s(o) as unknown as FakeSession;
        f.start = vi.fn(async () => {
          throw new ThetaError({ code, message: "x", status: 409 });
        });
        return f as unknown as CallSession;
      };
      return () => (factory.outgoing = s);
    };
    for (const [code, text] of [
      ["alreadyInCall", "Du er allerede i et opkald"],
      ["callFull", "Der kan højst være 16 i opkaldet. Prøv igen senere."],
      ["callInProgress", "Opkaldet mislykkedes"],
    ] as const) {
      const restore = reject(code);
      m.showNotice.mockClear();
      act(() => seen.api!.startCall(20 + made.length, "audio", false));
      await waitFor(() =>
        code === "callFull"
          ? expect(m.showNotice).toHaveBeenCalledWith(text, undefined, { ms: 8000 })
          : expect(m.showNotice).toHaveBeenCalledWith(text),
      );
      act(() => made[made.length - 1].set({ phase: "ended" }));
      restore();
    }
  });

  it("renders only children and polls nothing when the experiment is off", async () => {
    m.active.value = false;
    const { container } = wrap(<span data-kid />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelector("[data-kid]")).not.toBeNull();
    expect(m.getIncomingCall).not.toHaveBeenCalled();
    expect(screen).toBeDefined();
  });

  it("inside the Expo app: no poll, no service worker listener, no ring, a no-op context marked inApp", async () => {
    const listen = vi.fn();
    Object.defineProperty(navigator, "serviceWorker", { value: { addEventListener: listen, removeEventListener: vi.fn() }, configurable: true });
    try {
      window.history.replaceState({}, "", "/beskeder/7?opkald=3");
      hit(call());
      const { container } = wrap(<Probe />, factory, true);
      await new Promise((r) => setTimeout(r, 50));
      expect(m.getIncomingCall).not.toHaveBeenCalled();
      expect(listen).not.toHaveBeenCalled();
      expect(container.querySelector("[role=dialog]")).toBeNull();
      expect(seen.api!.inApp).toBe(true);
      act(() => seen.api!.startCall(7, "audio", false));
      expect(made).toHaveLength(0);
    } finally {
      Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
    }
  });
});
