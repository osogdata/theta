// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { CallSnapshot } from "../session";

const m = vi.hoisted(() => ({ detail: { data: null as unknown }, showNotice: vi.fn(), asked: [] as Array<number | null> }));
vi.mock("@/lib/notice", () => ({ showNotice: m.showNotice }));
vi.mock("../useCallQueries", () => ({ useCallDetail: (id: number | null) => (m.asked.push(id), m.detail) }));

import { Lobby } from "../Lobby";
import type { CallRoster } from "../useCallPeer";

const names = ["Anna", "Bo", "Cy"];
function roster(memberCount: number): CallRoster {
  return {
    name: "Naboerne",
    avatar: null,
    memberCount,
    others: names,
    self: { name: "Mig", avatar: null },
    person: (id) => ({ name: id === 1 ? "Anna" : id === 2 ? "Bo" : `Bruger ${id}`, avatar: null }),
  };
}
function snap(over: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    phase: "lobby", status: null, call: null, conversationId: 7, media: "video", isGroup: true, isCaller: true,
    connectedAt: null, micOn: true, cameraOn: true, remotes: [], localVideo: null, denied: null, ...over,
  };
}
const actions = () => ({
  hangUp: vi.fn(), setMic: vi.fn(), setCamera: vi.fn(), flipCamera: vi.fn(), start: vi.fn(() => Promise.resolve()),
});
const joined = (ids: number[]) => ({ participants: ids.map((userId) => ({ userId, state: "joined" })) });

beforeEach(() => {
  vi.clearAllMocks();
  m.detail = { data: null };
  m.asked.length = 0;
});

describe("Lobby", () => {
  it("ringing status for ≤8 members", () => {
    const a = actions();
    render(<Lobby snapshot={snap()} roster={roster(8)} actions={a} />);
    expect(screen.getByText("Theta ringer til Anna, Bo og Cy")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start opkald" }));
    expect(a.start).toHaveBeenCalledWith({ ring: true });
  });

  it("the ring switch drives start({ ring })", () => {
    const a = actions();
    render(<Lobby snapshot={snap()} roster={roster(5)} actions={a} />);
    fireEvent.click(screen.getByRole("button", { name: "Ringer til alle" }));
    expect(screen.getByText("Anna, Bo og Cy får besked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start opkald" }));
    expect(a.start).toHaveBeenCalledWith({ ring: false });
  });

  it("notified status for 9 members", () => {
    render(<Lobby snapshot={snap()} roster={roster(9)} actions={actions()} />);
    expect(screen.getByText("Anna, Bo og Cy får besked")).toBeTruthy();
  });

  it("Deltag when a call is running", () => {
    m.detail = { data: joined([1, 2]) };
    const a = actions();
    render(<Lobby snapshot={snap({ isCaller: false, activeCallId: 31 })} roster={roster(5)} actions={a} />);
    expect(screen.getByText("Anna og Bo er i opkaldet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deltag" }));
    expect(a.start).toHaveBeenCalledWith({});
  });

  it("a running call says nothing while its names load", () => {
    const { container } = render(<Lobby snapshot={snap({ isCaller: false, activeCallId: 31 })} roster={roster(5)} actions={actions()} />);
    expect(container.textContent).not.toContain("er i opkaldet");
    expect(screen.getByRole("button", { name: "Deltag" })).toBeTruthy();
  });

  it("call full shows the toast for 8 s", () => {
    m.detail = { data: joined(Array.from({ length: 16 }, (_, i) => i + 1)) };
    const a = actions();
    render(<Lobby snapshot={snap({ isCaller: false, activeCallId: 31 })} roster={roster(20)} actions={a} />);
    fireEvent.click(screen.getByRole("button", { name: "Opkaldet er fuldt" }));
    expect(a.start).not.toHaveBeenCalled();
    expect(m.showNotice).toHaveBeenCalledWith("Der kan højst være 16 i opkaldet. Prøv igen senere.", undefined, { ms: 8000 });
  });

  it("while joining the button is a spinner and does nothing", () => {
    const a = actions();
    render(<Lobby snapshot={snap({ phase: "connecting" })} roster={roster(5)} actions={a} />);
    const btn = screen.getByRole("button", { name: "Forbinder…" });
    fireEvent.click(btn);
    expect(a.start).not.toHaveBeenCalled();
  });

  it("a lost connection shows the notice", () => {
    render(<Lobby snapshot={snap({ call: {} as CallSnapshot["call"] })} roster={roster(5)} actions={actions()} />);
    expect(screen.getByText(/Forbindelsen til opkaldet blev afbrudt/)).toBeTruthy();
  });

  it("the camera preview sits behind the lobby, out of the layout flow", () => {
    vi.stubGlobal("MediaStream", class {});
    try {
      const { container } = render(
        <Lobby snapshot={snap({ localVideo: {} as MediaStreamTrack })} roster={roster(5)} actions={actions()} />,
      );
      // In flow, the full-size <video> pushed the name, controls and Start below the viewport.
      expect(container.ownerDocument.querySelector("video")?.className).toMatch(/\babsolute\b.*\binset-0\b/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("camera off shows the text over the avatar", () => {
    render(<Lobby snapshot={snap({ cameraOn: false })} roster={roster(5)} actions={actions()} />);
    expect(screen.getByText("Dit kamera er slukket")).toBeTruthy();
  });

  it("reads the call from the session: its activeCallId, else the call it lost", () => {
    const { unmount } = render(<Lobby snapshot={snap({ activeCallId: 44 })} roster={roster(5)} actions={actions()} />);
    expect(m.asked.at(-1)).toBe(44);
    unmount();
    render(<Lobby snapshot={snap({ call: { id: 55 } as unknown as CallSnapshot["call"] })} roster={roster(5)} actions={actions()} />);
    expect(m.asked.at(-1)).toBe(55);
  });
});
