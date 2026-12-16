/**
 * The call sounds (R11), generated, never copied: 16-bit mono 16 kHz WAVs with
 * the web's values (next-app/experiments/calls/tones.ts), sine at gain 0.15
 * with 5 ms fades. Each file is one cycle; the app loops busy. `ringback.wav`
 * (425 Hz) is only the fallback, as on the web.
 *
 * The ringback is the web's rendered tune (Ruling D): next-app/public/sounds/ringback.flac
 * as ALAC in `ringback.caf` (ffmpeg, lossless, sample-exact), with `ringback.json`
 * beside it: the loop points of next-app/experiments/calls/ringbackFile.ts (the
 * intro once, then the verse looped) and the hashes the check compares, so the
 * check needs no ffmpeg.
 *
 * Android (A23) plays the same tune from `res/raw`: the flac split sample-exactly at
 * RINGBACK_LOOP_START into `ringback_intro.flac` (played once) and `ringback_loop.flac`
 * (looped), with `android/ringback-android.json` recording the loop point and their
 * hashes; busy and end are the same WAVs as iOS. From mobile/:
 *
 *   node scripts/gen-call-tones.cjs           # writes both platforms' files
 *   node scripts/gen-call-tones.cjs --check   # fails when a committed file differs; writes nothing
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const RATE = 16000;
const GAIN = 0.15;
const FADE = 0.005;

/** [frequency in Hz, or null for silence, seconds] */
const TONES = {
  ringback: [[425, 1], [null, 4]],
  busy: [[425, 0.5], [null, 0.5]],
  end: [[425, 0.3]],
  join: [[660, 0.12], [880, 0.12]],
  leave: [[880, 0.12], [660, 0.12]],
};

function wav(segments) {
  const samples = [];
  for (const [freq, seconds] of segments) {
    const n = Math.round(seconds * RATE);
    const fade = Math.round(FADE * RATE);
    for (let i = 0; i < n; i++) {
      if (freq === null) {
        samples.push(0);
        continue;
      }
      const env = Math.min(1, i / fade, (n - 1 - i) / fade);
      samples.push(Math.round(Math.sin((2 * Math.PI * freq * i) / RATE) * GAIN * env * 32767));
    }
  }
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const dir = path.resolve(__dirname, "../modules/theta-calls/ios/Resources/Sounds");
const androidDir = path.resolve(__dirname, "../modules/theta-calls/android");
const raw = path.join(androidDir, "src/main/res/raw");
/** The tones Android plays besides the ringback (no join or leave tones on Android, A19). */
const ANDROID_TONES = ["busy", "end"];
const check = process.argv.includes("--check");
let stale = [];
if (!check) {
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(raw, { recursive: true });
}
for (const [name, segments] of Object.entries(TONES)) {
  const bytes = wav(segments);
  const files = [[path.join(dir, `${name}.wav`), name]];
  if (ANDROID_TONES.includes(name)) files.push([path.join(raw, `${name}.wav`), `android ${name}`]);
  for (const [file, label] of files) {
    if (check) {
      if (!fs.existsSync(file) || !fs.readFileSync(file).equals(bytes)) stale.push(label);
    } else {
      fs.writeFileSync(file, bytes);
    }
  }
}
const repo = path.resolve(__dirname, "../..");
const flac = path.join(repo, "next-app/public/sounds/ringback.flac");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** RINGBACK_LOOP_START and RINGBACK_LOOP_END, in seconds. */
function loopPoints() {
  const src = fs.readFileSync(path.join(repo, "next-app/experiments/calls/ringbackFile.ts"), "utf8");
  const read = (name) => Number(new RegExp(`${name} = ([0-9.]+);`).exec(src)?.[1]);
  return { loopStart: read("RINGBACK_LOOP_START"), loopEnd: read("RINGBACK_LOOP_END") };
}

/**
 * ffmpeg's CAF leaves the last ALAC packet's padding in the packet table (`pakt`):
 * Apple would decode a little silence past the end. Set the valid and remainder frames.
 */
function fixPacketTable(caf, frames) {
  let i = 8;
  let framesPerPacket = 0;
  while (i + 12 <= caf.length) {
    const type = caf.toString("latin1", i, i + 4);
    const size = Number(caf.readBigInt64BE(i + 4));
    // desc: sample rate (8), format id, flags, bytes per packet, then frames per packet.
    if (type === "desc") framesPerPacket = caf.readUInt32BE(i + 12 + 20);
    if (type === "pakt") {
      if (!framesPerPacket) throw new Error("ringback.caf: no frames per packet");
      const packets = Number(caf.readBigInt64BE(i + 12));
      caf.writeBigInt64BE(BigInt(frames), i + 20); // valid frames
      caf.writeInt32BE(0, i + 28); // priming
      caf.writeInt32BE(packets * framesPerPacket - frames, i + 32); // remainder
      return caf;
    }
    if (size < 0) break;
    i += 12 + size;
  }
  throw new Error("ringback.caf: no packet table");
}

function ffmpeg(args, input = flac) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", input, ...args], { maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.error ?? r.stderr}`);
  return r.stdout;
}

function ringbackCaf() {
  const frames = ffmpeg(["-f", "s16le", "-"]).length / 2;
  // CAF's packet table needs a seekable output.
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "ringback-"));
  try {
    const out = path.join(tmp, "ringback.caf");
    ffmpeg(["-y", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", "-c:a", "alac", out]);
    return fixPacketTable(fs.readFileSync(out), frames);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const cafFile = path.join(dir, "ringback.caf");
const jsonFile = path.join(dir, "ringback.json");
const describe = (caf) =>
  `${JSON.stringify({ ...loopPoints(), source: sha(fs.readFileSync(flac)), caf: sha(caf) }, null, 2)}\n`;
if (check) {
  const caf = fs.existsSync(cafFile) ? fs.readFileSync(cafFile) : null;
  if (!caf || !fs.existsSync(jsonFile) || fs.readFileSync(jsonFile, "utf8") !== describe(caf)) stale.push("ringback");
} else {
  const caf = ringbackCaf();
  fs.writeFileSync(cafFile, caf);
  fs.writeFileSync(jsonFile, describe(caf));
}

/**
 * A23: the intro (up to RINGBACK_LOOP_START) and the verse (from there to RINGBACK_LOOP_END), split at a
 * whole sample and proven sample-exact: the two decoded back to back are the source, decoded.
 */
function ringbackSplit() {
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", flac], { encoding: "utf8" });
  if (probe.status !== 0) throw new Error(`ffprobe failed: ${probe.error ?? probe.stderr}`);
  const rate = Number(probe.stdout.trim());
  const { loopStart, loopEnd } = loopPoints();
  const at = Math.round(loopStart * rate);
  const end = Math.round(loopEnd * rate);
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "ringback-"));
  try {
    const part = (name, trim) => {
      const out = path.join(tmp, name);
      ffmpeg(["-y", "-af", `atrim=${trim},asetpts=N/SR/TB`, "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", "-c:a", "flac", out]);
      return fs.readFileSync(out);
    };
    const intro = part("intro.flac", `end_sample=${at}`);
    const loop = part("loop.flac", `start_sample=${at}:end_sample=${end}`);
    const pcm = (f) => ffmpeg(["-f", "s16le", "-"], path.join(tmp, f));
    const whole = ffmpeg(["-f", "s16le", "-"]).subarray(0, end * 2);
    if (!Buffer.concat([pcm("intro.flac"), pcm("loop.flac")]).equals(whole)) throw new Error("ringback split is not sample-exact");
    return { intro, loop };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const introFile = path.join(raw, "ringback_intro.flac");
const loopFile = path.join(raw, "ringback_loop.flac");
// Outside res/: a resource name may not have a hyphen, and the app needs no copy.
const androidJson = path.join(androidDir, "ringback-android.json");
const describeAndroid = (intro, loop) =>
  `${JSON.stringify({ loopStart: loopPoints().loopStart, source: sha(fs.readFileSync(flac)), intro: sha(intro), loop: sha(loop) }, null, 2)}\n`;
if (check) {
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f) : null);
  const [intro, loop] = [read(introFile), read(loopFile)];
  if (!intro || !loop || !fs.existsSync(androidJson) || fs.readFileSync(androidJson, "utf8") !== describeAndroid(intro, loop)) {
    stale.push("android ringback");
  }
} else {
  const { intro, loop } = ringbackSplit();
  fs.writeFileSync(introFile, intro);
  fs.writeFileSync(loopFile, loop);
  fs.writeFileSync(androidJson, describeAndroid(intro, loop));
}

if (stale.length > 0) {
  console.error(`stale call tones: ${stale.join(", ")}; run node scripts/gen-call-tones.cjs`);
  process.exit(1);
}
