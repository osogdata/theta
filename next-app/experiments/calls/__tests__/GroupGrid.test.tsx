// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { CallSnapshot, RemotePeer } from "../session";
import type { CallRoster } from "../useCallPeer";
import { GroupGrid } from "../GroupGrid";

const roster: CallRoster = {
  name: "Naboerne", avatar: null, memberCount: 5, others: ["Anna", "Bo"],
  self: { name: "Mig", avatar: null },
  person: (id) => ({ name: id === 1 ? "Anna" : id === 2 ? "Bo" : `Bruger ${id}`, avatar: null }),
};
const peer = (i: number, over: Partial<RemotePeer> = {}): RemotePeer => ({
  userId: i, identity: String(i), video: null, audioOn: true, hasMedia: true, speaking: false, lastSpokeAt: 0, joinedAt: i, ...over,
});
function snap(over: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    phase: "active", status: null, call: null, conversationId: 7, media: "video", isGroup: true, isCaller: true,
    connectedAt: 1, micOn: true, cameraOn: false, remotes: [], localVideo: null, denied: null, ...over,
  };
}
const actions = () => ({ hangUp: vi.fn(), setMic: vi.fn(), setCamera: vi.fn(), flipCamera: vi.fn() });
const show = (s: CallSnapshot) => render(<GroupGrid snapshot={s} roster={roster} actions={actions()} onBack={() => {}} />);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("GroupGrid", () => {
  it("no-media tile switches to the text after 5 s", () => {
    show(snap({ remotes: [peer(1, { hasMedia: false }), peer(2)] }));
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect(screen.queryByText("Kan ikke modtage lyd og video fra Anna")).toBeNull();
    act(() => void vi.advanceTimersByTime(4999));
    expect(screen.queryByText("Kan ikke modtage lyd og video fra Anna")).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.getAllByText("Kan ikke modtage lyd og video fra Anna").length).toBeGreaterThan(0);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("ringing alone names the people being rung, with no timer", () => {
    show(snap({
      phase: "ringing", status: "ringing", connectedAt: null,
      call: { participants: [{ userId: 9, state: "joined" }, { userId: 1, state: "ringing" }, { userId: 2, state: "invited" }] } as unknown as CallSnapshot["call"],
    }));
    expect(screen.getByText("Ringer til Anna og Bo")).toBeTruthy();
  });

  it("6 remotes fill the grid and the rest sit in the strip", () => {
    show(snap({ remotes: Array.from({ length: 8 }, (_, i) => peer(i + 1)) }));
    expect(document.querySelectorAll("[data-grid-tile]")).toHaveLength(6);
    expect(document.querySelectorAll("[data-overflow-tile]")).toHaveLength(2);
  });

  it("the speaker page and its hint only with two remotes", () => {
    const { unmount } = show(snap({ remotes: [peer(1)] }));
    expect(document.querySelector("[data-speaker-page]")).toBeNull();
    unmount();
    show(snap({ remotes: [peer(1), peer(2, { lastSpokeAt: 5 })] }));
    expect(document.querySelector("[data-speaker-page]")).not.toBeNull();
    expect(screen.queryByText("Stryg op for at skifte visning")).toBeNull();
    act(() => void vi.advanceTimersByTime(3000));
    expect(screen.getByText("Stryg op for at skifte visning")).toBeTruthy();
    fireEvent.scroll(document.querySelector("[data-pager]")!);
    expect(screen.queryByText("Stryg op for at skifte visning")).toBeNull();
    expect(localStorage.getItem("theta:calls:swiped")).toBe("1");
  });

  it("the participant sheet lists you and the others", () => {
    show(snap({ micOn: false, remotes: [peer(1), peer(2, { audioOn: false })] }));
    fireEvent.click(screen.getByRole("button", { name: "Deltagere" }));
    expect(screen.getByText("I opkaldet (3)")).toBeTruthy();
    expect(screen.getAllByText("Bo").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Færdig" }));
    expect(screen.queryByText("I opkaldet (3)")).toBeNull();
  });

  it("a peer with nothing published (mic and camera off) never gets the no-media text", () => {
    show(snap({ remotes: [peer(1)] }));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.queryByText(/Kan ikke modtage/)).toBeNull();
  });

  it("the ending hold stays on the group screen with the end status", () => {
    show(snap({ phase: "ending", status: "ended", remotes: [peer(1)] }));
    expect(screen.getByText("Opkald afsluttet")).toBeTruthy();
  });

  it("a tile keeps its element when membership changes, and the moved one animates", () => {
    const animate = vi.fn();
    Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true, writable: true });
    // Where a tile sits depends on how many there are.
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const n = document.querySelectorAll("[data-flip]").length;
      const i = Number((this as HTMLElement).dataset.flip ?? 0);
      return { left: i * (100 / n), top: 0, width: 100 / n, height: 50 } as DOMRect;
    });
    const a = actions();
    const ui = (remotes: RemotePeer[]) => <GroupGrid snapshot={snap({ remotes })} roster={roster} actions={a} onBack={() => {}} />;
    const { rerender } = render(ui([peer(1), peer(2)]));
    const first = document.querySelector('[data-flip="1"]');
    animate.mockClear();
    rerender(ui([peer(1), peer(2), peer(3)]));
    expect(document.querySelector('[data-flip="1"]')).toBe(first);
    expect(animate).toHaveBeenCalled();
    expect(animate.mock.calls[0]![1]).toMatchObject({ duration: 300, easing: "cubic-bezier(0.32,0.72,0,1)" });
    rect.mockRestore();
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });
});
