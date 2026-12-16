import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AudioPlayer } from "../AudioPlayer";

class FakeAudio extends EventTarget {
  static last: FakeAudio;
  duration = 63;
  currentTime = 0;
  playbackRate = 1;
  constructor() {
    super();
    FakeAudio.last = this;
  }
  play = () => Promise.resolve();
  pause = () => {};
}

describe("AudioPlayer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("seeks with the keyboard, and says where it is (WCAG 2.1.1)", () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<AudioPlayer src="/a.m4a" filename="besked.m4a" />);
    act(() => void FakeAudio.last.dispatchEvent(new Event("loadedmetadata")));
    const slider = screen.getByRole("slider", { name: "Afspillet" });
    expect(slider).toHaveAttribute("tabindex", "0");
    expect(slider).toHaveAttribute("aria-valuetext", "0:00 af 1:03");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(FakeAudio.last.currentTime).toBe(5);
    expect(slider).toHaveAttribute("aria-valuetext", "0:05 af 1:03");
    fireEvent.keyDown(slider, { key: "End" });
    expect(FakeAudio.last.currentTime).toBe(63);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(FakeAudio.last.currentTime).toBe(0);
    expect(screen.getByRole("button", { name: "Hastighed 1×" })).toBeInTheDocument();
  });

  // Thea, 2026-11-30 (option A of "Lydbølge der indlæses").
  it("draws the made-up wave, runs a wave through it while loading, then the clip's own wave once it sounds", () => {
    vi.stubGlobal("Audio", FakeAudio);
    const measured = Array.from({ length: 60 }, (_, i) => (i < 30 ? 90 : 12));
    const { container } = render(<AudioPlayer src="/a.m4a" filename="besked.m4a" waveform={measured} durationSeconds={63} />);
    const heights = () => [...container.querySelectorAll<HTMLElement>("[aria-hidden] > div")].slice(0, 44).map((b) => b.style.height);
    const running = () => [...container.querySelectorAll<HTMLElement>("[aria-hidden] > div")].some((b) => b.style.animation.includes("audioRun"));

    expect(screen.getByText("1:03")).toBeInTheDocument();
    const before = heights();
    expect(running()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Afspil" }));
    expect(running()).toBe(true);
    expect(heights()).toEqual(before);

    act(() => void FakeAudio.last.dispatchEvent(new Event("playing")));
    expect(running()).toBe(false);
    expect(heights()[0]).toBe("90%");
    expect(heights()[43]).toBe("12%");
  });

  // Thea, 2026-12-01 (A of "Ødelagt lydklip"): the same layout, a flat line saying so, buttons off.
  it("draws a clip that cannot be played as one, with its buttons off and 0:00", () => {
    vi.stubGlobal("Audio", FakeAudio);
    render(<AudioPlayer src="/a.mp3" filename="oedelagt-klip.mp3" durationSeconds={12} unplayable />);
    expect(screen.getByText("Kan ikke afspilles")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Afspil" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hastighed 1×" })).toBeDisabled();
    expect(screen.getAllByText("0:00")).toHaveLength(2);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  /** A clip the browser has not loaded yet, whose start can be made to fail. */
  class LoadingAudio extends EventTarget {
    static playResult: () => Promise<void> = () => Promise.resolve();
    duration = NaN;
    currentTime = 0;
    playbackRate = 1;
    play = () => LoadingAudio.playResult();
    pause = () => {};
  }
  const lengthShown = () => screen.getAllByText(/^\d+:\d\d$/).at(-1)!.textContent;

  it("shows the server's length when it arrives after the player is drawn (a clip just sent)", () => {
    vi.stubGlobal("Audio", LoadingAudio);
    const { rerender } = render(<AudioPlayer src="/a.mp3" filename="a.mp3" durationSeconds={null} />);
    expect(lengthShown()).toBe("0:00");
    rerender(<AudioPlayer src="/a.mp3" filename="a.mp3" durationSeconds={63} />);
    expect(lengthShown()).toBe("1:03");
  });

  it("a pause before the sound came does not draw the clip as broken", async () => {
    vi.stubGlobal("Audio", LoadingAudio);
    LoadingAudio.playResult = () => Promise.reject(new DOMException("interrupted", "AbortError"));
    render(<AudioPlayer src="/a.mp3" filename="a.mp3" durationSeconds={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Afspil" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await act(async () => {});
    expect(screen.queryByText("Kan ikke afspilles")).toBeNull();
    expect(screen.getByRole("button", { name: "Afspil" })).toBeEnabled();
  });

  it("a file the browser cannot play is drawn broken", async () => {
    vi.stubGlobal("Audio", LoadingAudio);
    LoadingAudio.playResult = () => Promise.reject(new DOMException("no", "NotSupportedError"));
    render(<AudioPlayer src="/a.mp3" filename="a.mp3" durationSeconds={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Afspil" }));
    await act(async () => {});
    expect(screen.getByText("Kan ikke afspilles")).toBeInTheDocument();
  });
});
