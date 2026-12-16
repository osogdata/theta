// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
const m = vi.hoisted(() => ({ showNotice: vi.fn() }));
vi.mock("@/lib/notice", () => ({ showNotice: m.showNotice }));

import { CallScreen } from "../CallScreen";
import { PermissionSheet } from "../PermissionSheet";
import type { CallSnapshot } from "../session";

function snap(over: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    phase: "ringing", status: "ringing", call: null, conversationId: 7, media: "audio", isGroup: false,
    isCaller: true, connectedAt: null, micOn: true, cameraOn: false, remotes: [], localVideo: null, denied: null,
    ...over,
  };
}

const actions = () => ({ hangUp: vi.fn(), setMic: vi.fn(), setCamera: vi.fn(), flipCamera: vi.fn() });
const peer = { name: "Mette", avatar: null };

function setup(over: Partial<CallSnapshot> = {}) {
  const a = actions();
  const onBack = vi.fn();
  const view = render(<CallScreen snapshot={snap(over)} peer={peer} actions={a} onBack={onBack} />);
  return { a, onBack, ...view };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("CallScreen", () => {
  it("shows Ringer… while ringing and the timer once active", () => {
    vi.setSystemTime(1_000_000);
    const { rerender } = setup();
    expect(screen.getByText("Mette")).toBeTruthy();
    expect(screen.getByText("Ringer…")).toBeTruthy();
    rerender(
      <CallScreen snapshot={snap({ phase: "active", status: null, connectedAt: Date.now() })} peer={peer} actions={actions()} onBack={() => {}} />,
    );
    act(() => void vi.advanceTimersByTime(65_000));
    expect(screen.getByText("01:05")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(3600_000));
    expect(screen.getByText("1:01:05")).toBeTruthy();
  });

  it("control order is audio-output?, video, mic, hang up", () => {
    setup({ phase: "active", status: null, connectedAt: Date.now() });
    const labels = [...document.querySelectorAll("[data-call-controls] button")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["Kamera til", "Mikrofon fra", "Læg på"]);
  });

  it("hang up calls hangUp, mic and camera toggle", () => {
    const { a, onBack } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Læg på" }));
    expect(a.hangUp).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Mikrofon fra" }));
    expect(a.setMic).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Kamera til" }));
    expect(a.setCamera).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("reconnecting blinks via the data-reconnecting attribute", () => {
    const { rerender } = setup({ phase: "reconnecting", status: "reconnecting", connectedAt: Date.now() });
    expect(screen.getByText("Genopretter forbindelse…").getAttribute("data-reconnecting")).toBe("true");
    rerender(
      <CallScreen snapshot={snap({ phase: "active", status: null, connectedAt: Date.now() })} peer={peer} actions={actions()} onBack={() => {}} />,
    );
    expect(document.querySelector("[data-reconnecting]")).toBeNull();
  });

  it("flip camera is in the control row only before connect", () => {
    setup({ cameraOn: true, media: "video" });
    expect(screen.getByRole("button", { name: "Skift kamera" })).toBeTruthy();
  });

  it("clicking the PiP does not toggle the chrome, clicking the background does", () => {
    vi.stubGlobal("MediaStream", class {});
    const track = {} as MediaStreamTrack;
    setup({
      phase: "active", status: null, connectedAt: Date.now(), cameraOn: true, localVideo: track,
      remotes: [{ userId: 1, identity: "1", video: { attach: vi.fn(), detach: vi.fn() }, audioOn: true, hasMedia: true, speaking: false, lastSpokeAt: 0, joinedAt: 0 }],
    });
    const hidden = () => document.querySelector("[data-call-controls]")!.parentElement!.className.includes("opacity-0");
    fireEvent.click(document.querySelector("[data-call-pip]")!);
    expect(hidden()).toBe(false);
    fireEvent.click(screen.getByRole("dialog"));
    expect(hidden()).toBe(true);
    vi.unstubAllGlobals();
  });

  it("without a microphone the mic button is disabled, says so, and explains when tapped", () => {
    const { a } = setup({ micAvailable: false, micOn: false });
    const btn = screen.getByRole("button", { name: "Ingen mikrofon" });
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(btn);
    expect(a.setMic).not.toHaveBeenCalled();
    expect(m.showNotice).toHaveBeenCalledWith("Theta kan ikke finde en mikrofon. Du kan lytte med, men ikke tale.");
  });

  it("no microphone: the mic going off at preflight shows no 'Mikrofon fra' pill", () => {
    const { rerender } = setup({ phase: "preflight", status: "connecting" });
    rerender(<CallScreen snapshot={snap({ phase: "connecting", status: "connecting", micOn: false, micAvailable: false })} peer={peer} actions={actions()} onBack={() => {}} />);
    expect(screen.queryByText("Mikrofon fra")).toBeNull();
    expect(screen.getByRole("button", { name: "Ingen mikrofon" })).toBeTruthy();
  });

  it("permission sheet on denied", () => {
    const onClose = vi.fn();
    render(<PermissionSheet denied={{ device: "camera", reason: "blocked" }} onClose={onClose} onRetry={vi.fn()} />);
    expect(screen.getByText("Theta har ikke adgang til kameraet")).toBeTruthy();
    expect(screen.getByText("Giv adgang i browserens indstillinger for siden, og prøv igen.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(onClose).toHaveBeenCalled();
  });
});
