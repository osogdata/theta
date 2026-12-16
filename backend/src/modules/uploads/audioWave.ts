import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { ANONYMOUS, uploadsRepo, withData } from "../../data/index.ts";
import { uploadKey, uploadStore } from "./store.ts";

/**
 * A SOUND CLIP'S OWN WAVE, measured once on the server (OSO-1339, Thea
 * 2026-11-30): the web and the app draw a made-up wave until a clip plays,
 * then the clip's own shape — which neither can measure without downloading
 * the whole clip, so it is measured here, once, and stored with the upload
 * (`uploads.waveform`, with its length in `duration_seconds`, which a sound
 * clip had never had: the players showed 0:00 until they had loaded it).
 *
 * ffmpeg decodes the clip to 8 kHz mono, and its loudness (RMS) in `BARS`
 * even slices becomes 10–95, a bar's height in percent: the loudest slice is
 * 95, silence 10, so a quiet clip still has a visible wave.
 *
 * FROM A FILE, not a pipe: an .m4a off a phone keeps its index at the END, and
 * ffmpeg cannot read that from a stream it cannot seek in.
 */
export const BARS = 60;

/** Clips a run: newest first, so a clip just posted never waits behind the old ones. */
const BATCH = 8;

/** A clip ffmpeg has not finished in this long is left as unreadable: hours of sound decode in seconds. */
const TIMEOUT_MS = 60_000;

const SAMPLE_RATE = 8000;

/** The loudness is kept per 10 ms as the sound streams in, never the sound itself: an hour is 360,000 numbers, not 57 MB. */
const FRAME = SAMPLE_RATE / 100;

/**
 * A clip that cannot be measured because of the box, not the file (no
 * ffmpeg, the store down, the worker killed): the clip stays pending and the
 * next run tries again, so a good clip is never marked as broken.
 */
class BoxTrouble extends Error {}

export async function runAudioWaveJob(): Promise<{ measured: number; unreadable: number; deferred: number }> {
  const rows = await withData(ANONYMOUS, (ctx) => uploadsRepo.audioWavePending(ctx, BATCH));
  let measured = 0;
  let unreadable = 0;
  let deferred = 0;
  for (const row of rows) {
    let wave: Measured | null;
    try {
      wave = await measure(uploadKey(row));
    } catch {
      deferred += 1;
      continue;
    }
    await withData(ANONYMOUS, (ctx) => uploadsRepo.setAudioWave(ctx, row.id, wave));
    if (wave) measured += 1;
    else unreadable += 1;
  }
  return { measured, unreadable, deferred };
}

type Measured = { waveform: number[]; durationSeconds: number };

/** The clip's wave, `null` when the file itself cannot be read; throws when the box is the trouble. */
async function measure(key: string): Promise<Measured | null> {
  const stored = await uploadStore().get(key);
  if (!stored) return null;
  const dir = await mkdtemp(join(tmpdir(), "theta-wave-"));
  try {
    const input = join(dir, "clip");
    await pipeline(stored.body, createWriteStream(input));
    const frames = await decode(input);
    return frames && fromFrames(frames);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Loudness per `FRAME` samples, as squared sums and their sample counts. */
type Frames = { sums: number[]; counts: number[]; samples: number };

function folder() {
  const frames: Frames = { sums: [], counts: [], samples: 0 };
  let sum = 0;
  let count = 0;
  const add = (v: number) => {
    sum += v * v;
    count += 1;
    frames.samples += 1;
    if (count === FRAME) {
      frames.sums.push(sum);
      frames.counts.push(count);
      sum = 0;
      count = 0;
    }
  };
  const done = () => {
    if (count > 0) {
      frames.sums.push(sum);
      frames.counts.push(count);
    }
    return frames;
  };
  return { add, done };
}

/** The clip folded into frames, or `null` when ffmpeg cannot read the file; rejects when ffmpeg cannot run or is killed by someone else. */
function decode(input: string): Promise<Frames | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      ["-v", "error", "-nostdin", "-i", input, "-vn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const fold = folder();
    let odd: number | null = null;
    child.stdout.on("data", (c: Buffer) => {
      let i = 0;
      if (odd !== null && c.length > 0) {
        fold.add(Buffer.from([odd, c[0]!]).readInt16LE(0));
        odd = null;
        i = 1;
      }
      for (; i + 1 < c.length; i += 2) fold.add(c.readInt16LE(i));
      if (i < c.length) odd = c[i]!;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, TIMEOUT_MS);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new BoxTrouble(`ffmpeg could not run: ${err.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return resolve(null);
      if (signal) return reject(new BoxTrouble(`ffmpeg was killed (${signal})`));
      if (code !== 0) return resolve(null);
      resolve(fold.done());
    });
  });
}

/** `BARS` slices' loudness as 10–95, and the length in whole seconds; `null` for a clip with no sound in it. */
export function wave(pcm: Int16Array): Measured | null {
  const fold = folder();
  for (const v of pcm) fold.add(v);
  return fromFrames(fold.done());
}

function fromFrames({ sums, counts, samples }: Frames): Measured | null {
  if (samples < BARS) return null;
  const per = sums.length / BARS;
  const rms = Array.from({ length: BARS }, (_, i) => {
    const from = Math.min(sums.length - 1, Math.floor(i * per));
    const to = Math.max(from + 1, Math.floor((i + 1) * per));
    let sum = 0;
    let count = 0;
    for (let j = from; j < to; j++) {
      sum += sums[j]!;
      count += counts[j]!;
    }
    return Math.sqrt(sum / count);
  });
  const peak = Math.max(...rms);
  const waveform = rms.map((v) => (peak > 0 ? Math.round(10 + (v / peak) * 85) : 10));
  return { waveform, durationSeconds: Math.max(1, Math.round(samples / SAMPLE_RATE)) };
}
