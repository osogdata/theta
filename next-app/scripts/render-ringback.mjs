// Renders the calls experiment's ringback (OSO-1656) to `public/sounds/ringback.flac`
// and writes its loop points to `experiments/calls/ringbackFile.ts`. Run after
// changing the score, `experiments/calls/ringbackTune.ts`:
//
//   cd next-app && node scripts/render-ringback.mjs
//
// The browser plays the file with one looping AudioBufferSourceNode (`tones.ts`);
// it no longer synthesises the tune note by note.
//
// The file is the "sax" arrangement: the intro once, then exactly one verse, and
// it ends where the loop ends. The verse's releases that ring past its end are
// wrapped onto its start, so playing from the loop end back to the loop start is
// the same signal as playing on into the next verse. The intro's releases into
// the first verse are left out there: by the score's design (both end on the
// same A9sus4 bar) they are the very same sounds as the wrapped ones, which this
// script checks. Needs ffmpeg. The noise is seeded, so a run is reproducible.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const m = await import("../experiments/calls/ringbackTune.ts");
const ARRANGEMENT = "sax";
const SR = 44100;
const FLAC = "public/sounds/ringback.flac";
const URL_PATH = "/sounds/ringback.flac";
const CONSTANTS = "experiments/calls/ringbackFile.ts";

const { intro, introSeconds, loop, loopSeconds } = m.ringbackTune(ARRANGEMENT);
const introLen = introSeconds * SR;
const loopLen = loopSeconds * SR;
if (!Number.isInteger(introLen) || !Number.isInteger(loopLen)) {
  throw new Error(`the intro (${introSeconds} s) and the loop (${loopSeconds} s) must be whole samples at ${SR} Hz`);
}

let seed = 1;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;

/** One sample of a band-limited wave at phase `ph` (cycles) and frequency `f`. */
function wave(type, ph, f) {
  if (type === "triangle") {
    const x = ph - Math.floor(ph);
    return 4 * Math.abs(x - 0.5) - 1;
  }
  let v = 0;
  for (let n = 1; n < 64 && n * f < SR / 2; n += 2) v += Math.sin(2 * Math.PI * n * ph) / n; // square
  return (4 / Math.PI) * v;
}

/** RBJ biquad; lowpass/highpass flat (Q 0.707), bandpass with the voice's Q. The cutoff may change. */
function biquad(type, Q) {
  let b0, b1, b2, a0, a1, a2;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, last = -1;
  const set = (frequency) => {
    const w = (2 * Math.PI * frequency) / SR;
    const cw = Math.cos(w);
    const a = Math.sin(w) / (2 * (type === "bandpass" ? Q : 0.707));
    if (type === "lowpass") [b0, b1, b2] = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2];
    else if (type === "highpass") [b0, b1, b2] = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2];
    else [b0, b1, b2] = [a, 0, -a];
    [a0, a1, a2] = [1 + a, -2 * cw, 1 - a];
  };
  return (x, frequency) => {
    if (frequency !== last) {
      set(frequency);
      last = frequency;
    }
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  };
}

/** Calls `put(sampleIndex, value)` for every sample of `e`, from `start` (a sample index). */
function render(e, start, put) {
  const spec = m.VOICES[e.voice];
  const filter = spec.filter ? biquad(spec.filter.type, spec.filter.Q) : null;
  const len = Math.ceil((e.duration + spec.release) * SR);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let src;
    if (spec.wave === "noise") src = rand();
    else {
      let cents = 0;
      if (spec.scoop && t < spec.scoop.seconds) cents += spec.scoop.cents * (1 - t / spec.scoop.seconds);
      const v = spec.vibrato;
      if (v && e.duration > v.delay && t > v.delay) {
        cents += v.cents * Math.min(1, (t - v.delay) / 0.15) * Math.sin(2 * Math.PI * v.rate * (t - v.delay));
      }
      const f = e.freq * 2 ** (cents / 1200);
      ph += f / SR;
      src = wave(spec.wave, ph, f);
    }
    let cutoff = spec.filter?.frequency;
    if (spec.filterOpen && t < spec.filterOpen.seconds) {
      // Stepped every 32 samples, like a k-rate parameter.
      const tt = (Math.floor(i / 32) * 32) / SR;
      cutoff = spec.filterOpen.from + (spec.filter.frequency - spec.filterOpen.from) * (tt / spec.filterOpen.seconds);
    }
    const y = filter ? filter(src, cutoff) : src;
    put(start + i, y * m.level(e, e.time + t));
  }
}

const mix = new Float64Array(introLen + loopLen);
const introTail = new Float64Array(loopLen);
const loopTail = new Float64Array(loopLen);
for (const e of intro) {
  render(e, Math.round(e.time * SR), (i, v) => {
    if (i < introLen) mix[i] += v;
    else introTail[i - introLen] += v;
  });
}
for (const e of loop) {
  render(e, Math.round(e.time * SR), (i, v) => {
    if (i < loopLen) mix[introLen + i] += v;
    else loopTail[i - loopLen] += v;
  });
}
let tailDiff = 0;
for (let i = 0; i < loopLen; i++) {
  mix[introLen + i] += loopTail[i];
  tailDiff = Math.max(tailDiff, Math.abs(loopTail[i] - introTail[i]));
}
// The seam into the first verse joins without a jump only if the intro rings out like the verse does.
if (tailDiff > 1e-3) throw new Error(`the intro rings into the verse unlike the verse into itself (max diff ${tailDiff})`);

let peak = 0;
for (const v of mix) peak = Math.max(peak, Math.abs(v));
if (peak >= 1) throw new Error(`clips: peak ${peak}`);
const pcm = Buffer.alloc(mix.length * 2);
mix.forEach((v, i) => pcm.writeInt16LE(Math.round(v * 32767), i * 2));

mkdirSync(join(app, dirname(FLAC)), { recursive: true });
execFileSync(
  "ffmpeg",
  ["-hide_banner", "-loglevel", "error", "-y", "-f", "s16le", "-ar", String(SR), "-ac", "1", "-i", "-",
    "-c:a", "flac", "-compression_level", "12", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", join(app, FLAC)],
  { input: pcm },
);

writeFileSync(
  join(app, CONSTANTS),
  `/** Written by \`next-app/scripts/render-ringback.mjs\` with the file it renders; do not edit. */
export const RINGBACK_URL = "${URL_PATH}";
/** Seconds into the file where the looped verse starts: the intro's length, a whole sample. */
export const RINGBACK_LOOP_START = ${introSeconds};
/** Seconds: the file's length, where the verse ends and loops back to \`RINGBACK_LOOP_START\`. */
export const RINGBACK_LOOP_END = ${introSeconds + loopSeconds};
`,
);
console.log(
  `${FLAC}: ${ARRANGEMENT}, ${mix.length} samples at ${SR} Hz (${(mix.length / SR).toFixed(2)} s), loop ${introSeconds}-${introSeconds + loopSeconds} s, ` +
    `peak ${peak.toFixed(3)} (${(20 * Math.log10(peak)).toFixed(1)} dBFS), seam diff ${tailDiff.toExponential(1)}`,
);
