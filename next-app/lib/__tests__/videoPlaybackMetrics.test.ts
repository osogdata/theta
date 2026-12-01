// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * OSO-1616 #20: what the player measured, and what it did NOT count. The
 * element is driven by its own events, the way a browser would fire them; the
 * request is mocked at `sendClientMetrics`.
 */
const send = vi.fn<(body: unknown) => Promise<boolean>>();
vi.mock("../api/clientMetrics", () => ({ sendClientMetrics: (body: unknown) => send(body) }));

const { flushVideoMetrics, resetVideoMetricsForTests, trackVideoPlayback } = await import(
  "../videoPlaybackMetrics"
);

let clock = 0;
let video: HTMLVideoElement;

function fire(type: string, currentTime?: number) {
  if (currentTime !== undefined) Object.defineProperty(video, "currentTime", { value: currentTime, configurable: true });
  video.dispatchEvent(new Event(type));
}
const at = (ms: number) => {
  clock = ms;
};

/** The one batch sent since the last call. */
function sent() {
  flushVideoMetrics();
  expect(send).toHaveBeenCalledTimes(1);
  const body = send.mock.calls[0]![0] as { platform: string; video: Record<string, unknown> };
  send.mockClear();
  return body;
}

beforeEach(() => {
  resetVideoMetricsForTests();
  send.mockReset();
  send.mockResolvedValue(true);
  clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  video = document.createElement("video");
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView;
});

describe("trackVideoPlayback", () => {
  it("times Play to the first frame, once per source", () => {
    trackVideoPlayback(video);
    at(1000);
    fire("play", 0);
    fire("waiting"); // startup buffering is the startup, not a stall
    at(2500);
    fire("playing", 0);
    // A pause and a resume is not a second start.
    fire("pause");
    fire("play");
    fire("playing");
    expect(sent()).toEqual({ platform: "web", video: { starts: [{ outcome: "started", seconds: 1.5 }] } });
  });

  it("counts a start that errors as failed, and one paused first as abandoned", () => {
    trackVideoPlayback(video);
    fire("play");
    fire("error");
    const other = document.createElement("video");
    trackVideoPlayback(other);
    other.dispatchEvent(new Event("play"));
    other.dispatchEvent(new Event("pause"));
    expect(sent().video).toEqual({ starts: [{ outcome: "failed" }, { outcome: "abandoned" }] });
  });

  it("settles an open start as abandoned when the player unmounts", () => {
    const stop = trackVideoPlayback(video);
    fire("play");
    stop();
    expect(sent().video).toEqual({ starts: [{ outcome: "abandoned" }] });
  });

  it("measures a stall while playing, but not the wait after a seek or on resuming", () => {
    trackVideoPlayback(video);
    fire("play", 0);
    fire("playing", 0);
    sent();

    at(10_000);
    fire("waiting");
    at(12_000);
    fire("playing");

    // A seek: its buffering is not a stall.
    fire("seeking");
    at(20_000);
    fire("waiting");
    at(25_000);
    fire("seeked");
    fire("playing");

    // A pause, then a resume that has to buffer: not a stall either.
    fire("pause");
    fire("play");
    at(30_000);
    fire("waiting");
    at(33_000);
    fire("playing");

    expect(sent().video).toEqual({ stalls: [2] });
  });

  it("adds up seconds actually played, not seeks", () => {
    trackVideoPlayback(video);
    fire("play", 0);
    fire("playing", 0);
    fire("timeupdate", 0.25);
    fire("timeupdate", 1);
    fire("seeking");
    fire("timeupdate", 40); // the jump
    fire("seeked");
    fire("playing", 40);
    fire("timeupdate", 41);
    fire("pause");
    fire("timeupdate", 41.5); // a scrub while paused
    const { video: body } = sent();
    expect(body.playedSeconds).toBe(2);
  });

  it("keeps counting after a seek into buffered data, which fires no `playing`", () => {
    trackVideoPlayback(video);
    fire("play", 0);
    fire("playing", 0);
    fire("timeupdate", 1);
    // Still playing, the target already buffered: seeking → seeked, nothing else.
    Object.defineProperty(video, "paused", { value: false, configurable: true });
    Object.defineProperty(video, "readyState", { value: 4, configurable: true });
    fire("seeking");
    fire("seeked", 30);
    fire("timeupdate", 31);
    at(5000);
    fire("waiting");
    at(6000);
    fire("playing");
    const { video: body } = sent();
    expect(body.playedSeconds).toBe(2);
    expect(body.stalls).toEqual([1]);
  });

  it("does not resume on `seeked` while the seek is still buffering", () => {
    trackVideoPlayback(video);
    fire("play", 0);
    fire("playing", 0);
    sent();
    Object.defineProperty(video, "paused", { value: false, configurable: true });
    Object.defineProperty(video, "readyState", { value: 1, configurable: true });
    fire("seeking");
    fire("seeked", 30);
    at(1000);
    fire("waiting"); // the seek's own buffering
    at(4000);
    fire("playing");
    flushVideoMetrics();
    expect(send).not.toHaveBeenCalled();
  });

  it("counts a stall the member leaves during, as a pause would", () => {
    const stop = trackVideoPlayback(video);
    fire("play", 0);
    fire("playing", 0);
    sent();
    at(1000);
    fire("waiting");
    at(16_000);
    stop();
    expect(sent().video).toEqual({ stalls: [15] });
  });

  it("closes a stall when the clip ends instead of running on to the replay", () => {
    trackVideoPlayback(video);
    fire("play", 0);
    fire("playing", 0);
    sent();
    at(1000);
    fire("waiting");
    at(1200);
    fire("ended");
    at(41_000);
    fire("seeking"); // replay
    expect(sent().video).toEqual({ stalls: [0.2] });
  });

  it("caps a duration at the schema's 3600 s, so one slept laptop cannot sink the batch", () => {
    trackVideoPlayback(video);
    at(0);
    fire("play", 0);
    at(5_000_000);
    fire("playing", 0);
    at(5_001_000);
    fire("waiting");
    at(10_000_000);
    fire("playing");
    expect(sent().video).toEqual({ starts: [{ outcome: "started", seconds: 3600 }], stalls: [3600] });
  });

  it("flushes when the tab is hidden, and swallows a failed send", async () => {
    send.mockRejectedValueOnce(new Error("offline"));
    trackVideoPlayback(video);
    fire("play");
    fire("error");
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(send).toHaveBeenCalledTimes(1);
    await Promise.resolve();
  });

  it("stops sending once the session turns out to be signed out", async () => {
    send.mockResolvedValue(false);
    trackVideoPlayback(video);
    fire("play");
    fire("error");
    flushVideoMetrics();
    await Promise.resolve();
    await Promise.resolve();
    send.mockClear();
    fire("play");
    fire("error");
    flushVideoMetrics();
    expect(send).not.toHaveBeenCalled();
  });

  it("does nothing in the app's WebView", () => {
    (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = { postMessage: vi.fn() };
    trackVideoPlayback(video);
    fire("play");
    fire("error");
    flushVideoMetrics();
    expect(send).not.toHaveBeenCalled();
  });
});
