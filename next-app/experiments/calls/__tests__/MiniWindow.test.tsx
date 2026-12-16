// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MiniWindow } from "../MiniWindow";
import type { CallSnapshot } from "../session";

function snap(over: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    phase: "active", status: null, call: null, conversationId: 7, media: "audio", isGroup: false,
    isCaller: true, connectedAt: 1, micOn: true, cameraOn: false, remotes: [], localVideo: null, denied: null,
    ...over,
  };
}
const peer = { name: "Mette", avatar: "/mette.png" };

describe("MiniWindow", () => {
  it("tap restores", () => {
    const onRestore = vi.fn();
    render(<MiniWindow snapshot={snap()} peer={peer} onRestore={onRestore} />);
    const win = screen.getByRole("button", { name: "Tilbage til opkald" });
    fireEvent.pointerDown(win, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.pointerUp(win, { clientX: 10, clientY: 10 });
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it("audio call shows avatar", () => {
    const { container } = render(<MiniWindow snapshot={snap()} peer={peer} onRestore={() => {}} />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/mette.png");
    expect(container.querySelector("video")).toBeNull();
  });

  it("fades in 0.2 s while position settles in 0.35 s", () => {
    const { container } = render(<MiniWindow snapshot={snap()} peer={peer} onRestore={() => {}} />);
    const outer = container.querySelector("[data-call-mini]")!;
    const fade = container.querySelector("[data-call-mini-fade]")!;
    expect(outer.className).toContain("motion-safe:duration-[350ms]");
    expect(outer.className).not.toContain("duration-200");
    expect(fade.className).toContain("motion-safe:duration-200");
    expect(fade.className).toContain("motion-safe:transition-opacity");
  });

  it("keeps clear of the composer at every width: anchored 60 px up, and a fling down rests above it", () => {
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
    const { container } = render(<MiniWindow snapshot={snap()} peer={peer} onRestore={() => {}} />);
    const win = container.querySelector<HTMLElement>("[data-call-mini]")!;
    expect(win.className).toContain("bottom-[60px]");
    expect(win.className).not.toContain("max-lg:");
    fireEvent.pointerDown(win, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(win, { clientX: 100, clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(win, { clientX: 100, clientY: 899, pointerId: 1 });
    fireEvent.pointerUp(win, { clientX: 100, clientY: 899, pointerId: 1 });
    // 900 - 56 (composer) - 90 (height) - 4 (inset)
    expect(win.style.top).toBe("750px");
  });
});
