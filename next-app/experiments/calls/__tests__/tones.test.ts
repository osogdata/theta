import { describe, it, expect, vi, afterEach } from "vitest";
import { RINGBACK_LOOP_END, RINGBACK_LOOP_START, RINGBACK_URL } from "../ringbackFile";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const param = () => ({
  value: 0,
  setValueAtTime: vi.fn(),
  linearRampToValueAtTime: vi.fn(),
  cancelScheduledValues: vi.fn(),
});
const node = () => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  onended: null as null | (() => void),
  type: "",
  buffer: null as unknown,
  loop: false,
  loopStart: 0,
  loopEnd: 0,
  frequency: param(),
  gain: param(),
});
type FakeNode = ReturnType<typeof node>;

const BUFFER = { duration: RINGBACK_LOOP_END };

class FakeAudioContext {
  static last: FakeAudioContext;
  static decode: () => Promise<unknown> = async () => BUFFER;
  currentTime = 0;
  state = "running";
  destination = {};
  createOscillator = vi.fn(node);
  createBufferSource = vi.fn(node);
  createGain = vi.fn(node);
  decodeAudioData = vi.fn(() => FakeAudioContext.decode());
  resume = vi.fn(async () => {});
  constructor() {
    FakeAudioContext.last = this;
  }
}

/** A fresh tones module (it keeps one context and one decoded file) with the fakes, and the fetch it calls. */
async function freshTones(fetchResult: () => Promise<unknown> = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })) {
  vi.resetModules();
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const fetch = vi.fn(fetchResult);
  vi.stubGlobal("fetch", fetch);
  const { webTones } = await import("../tones");
  return { tones: webTones(), fetch };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const results = (fn: { mock: { results: { value?: unknown }[] } }) => fn.mock.results.map((r) => r.value as FakeNode);

describe("webTones", () => {
  it("fetches the ringback file as soon as it is created, once", async () => {
    const { tones, fetch } = await freshTones();
    expect(fetch).toHaveBeenCalledWith(RINGBACK_URL);
    tones.ringback()();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("ringback plays the file through one looping buffer source, from the intro, looping the verse", async () => {
    const { tones } = await freshTones();
    tones.ringback();
    await flush();
    const ctx = FakeAudioContext.last;
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator).not.toHaveBeenCalled();
    const [src] = results(ctx.createBufferSource);
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(1);
    expect(src.buffer).toBe(BUFFER);
    expect(src).toMatchObject({ loop: true, loopStart: RINGBACK_LOOP_START, loopEnd: RINGBACK_LOOP_END });
    expect(src.start).toHaveBeenCalledWith(0);
    // Fades in from silence.
    const out = results(ctx.createGain).find((g) => src.connect.mock.calls[0][0] === g)!;
    expect(out.gain.setValueAtTime).toHaveBeenCalledWith(0, 0);
    expect(out.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 0.01);
    expect(out.connect).toHaveBeenCalledWith(ctx.destination);
  });

  it("ringback decodes the file once for every call after", async () => {
    const { tones } = await freshTones();
    const first = tones.ringback();
    await flush();
    first();
    tones.ringback();
    await flush();
    expect(FakeAudioContext.last.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.last.createBufferSource).toHaveBeenCalledTimes(2);
  });

  it("ringback's stop fades out over 20 ms, then stops the source; twice is safe", async () => {
    const { tones } = await freshTones();
    const stop = tones.ringback();
    await flush();
    const ctx = FakeAudioContext.last;
    const [src] = results(ctx.createBufferSource);
    const out = results(ctx.createGain).find((g) => src.connect.mock.calls[0][0] === g)!;
    ctx.currentTime = 5;
    out.gain.value = 1;

    stop();
    expect(out.gain.cancelScheduledValues).toHaveBeenCalledWith(5);
    expect(out.gain.setValueAtTime).toHaveBeenLastCalledWith(1, 5);
    expect(out.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 5.02);
    expect(src.stop).toHaveBeenCalledWith(5.02);
    src.onended!();
    expect(out.disconnect).toHaveBeenCalledTimes(1);

    stop();
    expect(src.stop).toHaveBeenCalledTimes(1);
  });

  it("ringback stopped before the file is decoded never starts it", async () => {
    let decoded!: (b: unknown) => void;
    FakeAudioContext.decode = () => new Promise((r) => (decoded = r));
    try {
      const { tones } = await freshTones();
      const stop = tones.ringback();
      await flush();
      stop();
      decoded(BUFFER);
      await flush();
      expect(FakeAudioContext.last.createBufferSource).not.toHaveBeenCalled();
      expect(FakeAudioContext.last.createOscillator).not.toHaveBeenCalled();
    } finally {
      FakeAudioContext.decode = async () => BUFFER;
    }
  });

  it.each([
    ["the fetch fails", async () => Promise.reject(new TypeError("offline")), async () => BUFFER],
    ["the file is missing", async () => ({ ok: false, status: 404 }), async () => BUFFER],
    ["the file does not decode", async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }), async () => Promise.reject(new Error("bad"))],
  ])("ringback falls back to the 425 Hz beep when %s", async (_, fetchResult, decode) => {
    vi.useFakeTimers();
    FakeAudioContext.decode = decode;
    try {
      const { tones } = await freshTones(fetchResult);
      const stop = tones.ringback();
      await flush();
      const ctx = FakeAudioContext.last;
      expect(ctx.createBufferSource).not.toHaveBeenCalled();
      const [beep] = results(ctx.createOscillator);
      expect(beep.frequency.value).toBe(425);
      expect(beep.stop).toHaveBeenCalledWith(1);
      vi.advanceTimersByTime(5000); // 1 s on, 4 s off, again
      expect(ctx.createOscillator).toHaveBeenCalledTimes(2);
      stop();
      vi.advanceTimersByTime(20_000);
      expect(ctx.createOscillator).toHaveBeenCalledTimes(2);
    } finally {
      FakeAudioContext.decode = async () => BUFFER;
    }
  });

  it("every beep fades in from silence and out to silence before its oscillator stops", async () => {
    vi.useFakeTimers();
    const { tones } = await freshTones();
    const stops = [tones.busy(), tones.incoming()];
    tones.end();
    const ctx = FakeAudioContext.last;
    const oscs = results(ctx.createOscillator);
    expect(oscs).toHaveLength(4); // busy 1, incoming 2, end 1
    for (const osc of oscs) {
      const env = results(ctx.createGain).find((g) => osc.connect.mock.calls[0][0] === g)!;
      const [start] = osc.start.mock.calls[0];
      const [end] = osc.stop.mock.calls[0];
      expect(env.gain.setValueAtTime.mock.calls[0]).toEqual([0, start]);
      expect(env.gain.linearRampToValueAtTime.mock.calls.at(-1)).toEqual([0, end]);
    }
    for (const stop of stops) stop();
  });

  it("stopping a beep fades it out, then disconnects it", async () => {
    vi.useFakeTimers();
    const { tones } = await freshTones();
    const stop = tones.incoming();
    const ctx = FakeAudioContext.last;
    const master = results(ctx.createGain)[0];
    expect(master.connect).toHaveBeenCalledWith(ctx.destination);
    stop();
    expect(master.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 0.02);
    expect(master.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(master.disconnect).toHaveBeenCalledTimes(1);
    expect(() => stop()).not.toThrow();
  });

  it("without Web Audio every tone is a no-op", async () => {
    vi.resetModules();
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("no"))));
    const { webTones } = await import("../tones");
    const tones = webTones();
    expect(() => tones.ringback()()).not.toThrow();
    expect(() => tones.busy()()).not.toThrow();
  });
});
