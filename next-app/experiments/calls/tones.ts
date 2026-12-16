/**
 * Call sounds with Web Audio. The ringback is a recording (`public/sounds/ringback.flac`,
 * rendered from the score in `ringbackTune.ts` by `scripts/render-ringback.mjs`);
 * busy, incoming and end are plain beeps.
 */
import { RINGBACK_LOOP_END, RINGBACK_LOOP_START, RINGBACK_URL } from "./ringbackFile";

export type Stop = () => void;

export interface Tones {
  ringback(): Stop;
  busy(): Stop;
  incoming(): Stop;
  end(): void;
}

/** [frequency in Hz, or null for silence, seconds] */
type Segment = [number | null, number];

/** Every sound fades in and out over these, so none starts or stops with a click. */
const FADE_IN_S = 0.01;
const FADE_OUT_S = 0.02;
const BEEP_LEVEL = 0.15;

const noop: Stop = () => {};
let shared: AudioContext | null = null;

function context(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  shared ??= new AudioContext();
  if (shared.state === "suspended") void shared.resume().catch(() => {});
  return shared;
}

/** Ramps `gain` from where it is now to 0; returns when, on the context clock, it is silent. */
function fadeOut(ctx: AudioContext, gain: GainNode): number {
  const t = ctx.currentTime;
  gain.gain.cancelScheduledValues(t);
  gain.gain.setValueAtTime(gain.gain.value, t);
  gain.gain.linearRampToValueAtTime(0, t + FADE_OUT_S);
  return t + FADE_OUT_S;
}

/** Plays `segments` once, or looped until stopped; `maxMs` stops it on its own. */
function play(segments: Segment[], loop: boolean, maxMs?: number): Stop {
  const ctx = context();
  if (!ctx) return noop;
  const gain = ctx.createGain();
  gain.gain.value = BEEP_LEVEL;
  gain.connect(ctx.destination);
  const cycleMs = segments.reduce((sum, [, s]) => sum + s, 0) * 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cycle = () => {
    let t = ctx.currentTime;
    for (const [freq, seconds] of segments) {
      if (freq !== null) {
        const osc = ctx.createOscillator();
        osc.frequency.value = freq;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(1, t + FADE_IN_S);
        env.gain.setValueAtTime(1, t + seconds - FADE_OUT_S);
        env.gain.linearRampToValueAtTime(0, t + seconds);
        osc.connect(env);
        env.connect(gain);
        osc.start(t);
        osc.stop(t + seconds);
      }
      t += seconds;
    }
    if (loop) timer = setTimeout(cycle, cycleMs);
  };

  let stopped = false;
  const stop: Stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    fadeOut(ctx, gain);
    setTimeout(() => gain.disconnect(), FADE_OUT_S * 1000 + 50); // silences any beep still scheduled
  };
  cycle();
  if (maxMs !== undefined) setTimeout(stop, maxMs);
  return stop;
}

/** The ringback file's bytes, fetched once per page; null until `webTones()` asks for them. */
let ringbackBytes: Promise<ArrayBuffer> | null = null;
/** The decoded ringback, once per page (there is one context). */
let ringbackBuffer: Promise<AudioBuffer> | null = null;

function fetchRingback(): Promise<ArrayBuffer> {
  if (!ringbackBytes) {
    ringbackBytes = Promise.resolve().then(async () => {
      const r = await fetch(RINGBACK_URL);
      if (!r.ok) throw new Error(`ringback: HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    // A failure is handled where the bytes are used; a later call fetches again.
    ringbackBytes.catch(() => (ringbackBytes = null));
  }
  return ringbackBytes;
}

function decodedRingback(ctx: AudioContext): Promise<AudioBuffer> {
  if (!ringbackBuffer) {
    ringbackBuffer = fetchRingback().then((bytes) => ctx.decodeAudioData(bytes));
    // Decoding consumes the bytes: a later call starts over.
    ringbackBuffer.catch(() => (ringbackBuffer = ringbackBytes = null));
  }
  return ringbackBuffer;
}

/**
 * The ringback file: the intro once, then the verse looped sample-exact by one
 * looping buffer source. It starts once the file is decoded; without the file,
 * the Danish ringback beep (425 Hz, 1 s on, 4 s off).
 */
function ringback(): Stop {
  const ctx = context();
  if (!ctx) return noop;
  let stopped = false;
  let playing: { src: AudioBufferSourceNode; out: GainNode } | null = null;
  let fallback: Stop | null = null;

  decodedRingback(ctx).then(
    (buffer) => {
      if (stopped) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopStart = RINGBACK_LOOP_START;
      src.loopEnd = RINGBACK_LOOP_END;
      const out = ctx.createGain();
      const t = ctx.currentTime;
      out.gain.setValueAtTime(0, t);
      out.gain.linearRampToValueAtTime(1, t + FADE_IN_S);
      src.connect(out);
      out.connect(ctx.destination);
      src.start(t);
      playing = { src, out };
    },
    () => {
      if (!stopped) fallback = play([[425, 1], [null, 4]], true);
    },
  );

  return () => {
    if (stopped) return;
    stopped = true;
    fallback?.();
    if (!playing) return;
    const { src, out } = playing;
    src.onended = () => out.disconnect();
    src.stop(fadeOut(ctx, out));
  };
}

/** Ringback the file above; busy 425 Hz 0.5/0.5 for 4 s; incoming 440 + 480 Hz then 2 s; end one 0.3 s beep. */
export function webTones(): Tones {
  // Fetched now, so it is there by the time the call rings.
  fetchRingback().catch(() => {});
  return {
    ringback,
    busy: () => play([[425, 0.5], [null, 0.5]], true, 4000),
    incoming: () => play([[440, 0.4], [480, 0.4], [null, 2]], true),
    end: () => void play([[425, 0.3]], false, 1000),
  };
}
