import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { config } from "../../config.ts";
import { attachmentKindFor, contentTypeForExtension } from "../../lib/mime.ts";
import { videoOutcomes, videoReadySeconds } from "../../lib/metrics.ts";
import {
  ANONYMOUS,
  contentRepo,
  dmsRepo,
  uploadsRepo,
  withData,
} from "../../data/index.ts";
import type { ProcessedMedia } from "../../data/uploads.ts";
import { publishPost } from "../content/publish.ts";
import { publishMessage } from "../dms/publish.ts";
import {
  notifyMessageMediaFailed,
  notifyPostMediaFailed,
} from "../notifications/producers.ts";
import { enqueue, QUEUES } from "../notifications/queue.ts";
import {
  keyForUrl,
  originalKey,
  posterKey,
  QUARANTINE_PREFIX,
  sourceKey,
  S3Store,
  uploadStore,
  urlForKey,
} from "./store.ts";

/**
 * THE TRANSCODE JOB — `theta-internal/port/media-pipeline.md` §3, slice 6
 *
 * OSO-437: an iPhone `.mov` plays on the phone and shows a black rectangle on
 * every desktop. The cause is HEVC-in-MOV, and §1.2 established that we cannot
 * even DETECT it in the browser: Chrome demuxes the container, decodes the AAC
 * audio, finds no video decoder and never fires `error`, so `VideoPlayer`'s
 * fallback chip provably cannot catch it. The member gets audio and a black
 * rectangle, which looks like our bug rather than a codec problem.
 *
 * So the fix is on the way in, and it is this file.
 *
 * WHAT IT PRODUCES, AND WHERE IT PUTS IT
 * One output: **H.264 High + AAC in MP4 with `+faststart`**, capped at 1080p
 * (D5). It is the only encoding every browser, every phone and the Expo
 * `<Video>` component decode without a fallback, and one output is the whole
 * of the design's answer to "should we ship a 720p rendition too" (§3.1: that
 * is the media-platform door).
 *
 * THE BYTES REPLACE THE ROW — they do not become a rendition. `sha1`, `url`,
 * `extension`, `content_type`, `filesize`, `width` and `height` all end up
 * describing the MP4, exactly as HEIC→JPEG already does inside the request.
 * That is not a stylistic choice; it is what keeps the signed-URL scheme, the
 * closed variant allowlist (F-6) and the `?ifChanged=` poll marks completely
 * untouched by this slice (§6.1). A rendition would have meant a name whose
 * bytes may or may not exist, a "not ready yet" arm in every consumer, and a
 * serializer whose output depends on job state.
 *
 * It is safe because NOBODY HAS EVER HELD A URL FOR THAT ROW: the composer
 * holds an id and the media URL is minted at serialization time, never stored.
 *
 * THAT ARGUMENT SURVIVED OSO-490 REVERSING D1, and it is worth saying why,
 * because the premise it used to rest on is gone. A post may now be written
 * while the upload is still `processing`, so a `post_attachments` row DOES
 * exist before the rewrite — but it holds the upload's ID, not its URL, and
 * the row is unpublished, so the only viewer who can reach the serializer at
 * all is the author. The rewrite therefore still cannot invalidate an address
 * anybody is holding.
 *
 * TWO KINDS OF FAILURE, AND THEY GET DIFFERENT ANSWERS
 * This is the part §3.5 leaves implicit and the part that decides what a member
 * sees, so it is spelled out here:
 *
 *   THE FILE IS THE PROBLEM  — ffprobe cannot read it, there is no video
 *     stream, ffmpeg exits non-zero, the run times out. Deterministic: the same
 *     file fails the same way in five minutes' time. The row goes to `failed`,
 *     the job returns NORMALLY (so pg-boss does not retry), and the composer
 *     drops the item with *"Videoen kunne ikke behandles og kan ikke
 *     vedhæftes."* — the member still has the file and can do something about
 *     it. This is D3: a failed transcode REFUSES the upload and the original is
 *     never served as a fallback, because serving it is exactly the black
 *     rectangle this slice exists to remove.
 *
 *   THE BOX IS THE PROBLEM   — ffmpeg is not installed, the object store is
 *     unreachable, the database is down. Not a property of the file. The job
 *     THROWS, the row stays `processing`, and pg-boss retries it (`retryLimit:
 *     2`, set at the enqueue). If the retries are exhausted the row is still
 *     `processing`, which is row three of §3.5's table: the composer's poll
 *     gives up after five minutes with the same message, and an operator can
 *     requeue the id once the box is fixed. Marking such a row `failed` would
 *     destroy a perfectly good upload because a deploy was mid-restart.
 *
 * THE ONE ADMITTED IMPRECISION: a non-zero ffmpeg exit caused by a full disk is
 * read as "the file is the problem". Telling the two apart from an exit code
 * is not reliable, and the alternative bias is worse — every genuinely broken
 * file would burn three transcodes and then sit `processing` forever, which is
 * silent, expensive and exactly the failure mode §4.1's preflight exists to
 * make loud.
 *
 * RESOURCE DISCIPLINE (§4.2, revised by OSO-1450)
 *   * `-threads TRANSCODE_THREADS` (6, the worker pod's CPU limit),
 *     `-preset veryfast`, `-crf 23`. Not `slow`: time until sent comes first,
 *     and the width cap and the CRF are what protect sign-language detail;
 *   * the worker declares this queue `batchSize: 1`, so two videos never run
 *     at once, and the one that runs gets every core;
 *   * ffmpeg is re-niced to +10 after spawn, so it yields to anything else on
 *     the box even where the systemd unit's `Nice=` is not in force (a dev run,
 *     a Kubernetes pod);
 *   * FILE TO FILE, never buffer to buffer, and NO VIDEO IS EVER IN MEMORY
 *     (OSO-1450). The staging object is STREAMED to a temp file, ffmpeg reads
 *     it from there, the MP4's sha1 is hashed off the disk and the MP4 is
 *     streamed back with `putStream`. `POST /uploads` streams the upload the
 *     same way. At a 4 GB cap, one buffer anywhere in this path is an OOM.
 *   * the temp directory is `mkdtemp`'d PER JOB and removed in a `finally`.
 *     Slice 5 verified that N workers on this queue are safe (pg-boss fetches
 *     `FOR UPDATE SKIP LOCKED`); a fixed scratch path would have been the one
 *     thing that made them unsafe again, two replicas writing one `output.mp4`.
 */

/* ------------------------------------------------------------------ probing */

/** What `ffprobe` tells us about a file, reduced to what the plan depends on. */
export interface VideoProbe {
  /** `format_name` split on commas: `["mov", "mp4", "m4a", …]`. */
  container: readonly string[];
  videoCodec: string | null;
  /** x264's `profile`: `High`, `Main`, `Constrained Baseline`, … */
  videoProfile: string | null;
  /** `yuv420p`, `yuv420p10le` (iPhone HDR), `yuvj420p`, … */
  pixelFormat: string | null;
  /** The first audio stream ffmpeg can DECODE; `null` when there is none. */
  audioCodec: string | null;
  /**
   * That stream's index in the file, for `-map 0:<n>`; `null` = no decodable
   * audio. Absent on a hand-made probe: the encode then maps `0:a:0?`.
   */
  audioStream?: number | null;
  /**
   * The file has an audio stream ffmpeg has no decoder for: an iPhone's spatial
   * audio (APAC) beside its stereo AAC track. Mapping it fails the whole job
   * ("Decoder (codec none) not found", 27 videos refused 2026-12-06..13).
   */
  undecodableAudio?: boolean;
  width: number | null;
  height: number | null;
  /** Seconds, off `format.duration`. `null` where ffprobe would not say — it
   *  decides where the poster seeks to and, off the produced file, the row's
   *  `durationSeconds` (OSO-1158); neither needs a guess. */
  duration: number | null;
  /** ffprobe's `color_transfer`: `bt709`, `arib-std-b67` (HLG), `smpte2084` (PQ). */
  colorTransfer?: string | null;
  /** ffprobe's `color_primaries`: `bt709`, `bt2020`. */
  colorPrimaries?: string | null;
  /** ffprobe's `color_space` (the matrix): `bt709`, `bt2020nc`, `unknown`. */
  colorSpace?: string | null;
  /** ffprobe's `color_range`: `tv` (limited) or `pc` (full). */
  colorRange?: string | null;
}

/**
 * Re-wrap the container, re-encode the pixels, or re-encode them AND map an
 * HDR picture to normal colour (OSO-1450 decision 9).
 */
export type TranscodePlan = "remux" | "encode" | "tonemap";

/**
 * What the job decided to do: `TranscodePlan`, plus the case ffmpeg is never
 * asked about at all. See the audio arm in `runTranscodeJob`.
 */
export type JobPlan = TranscodePlan | "passthrough";

/**
 * The 1080p cap (D5), applied to the WIDTH — which is what
 * `scale='trunc(min(1920,iw)/2)*2':-2` actually caps.
 *
 * The design says "long edge" and the filter says `iw`, and the filter is the
 * authority: a portrait 1080x1920 clip is left alone (its width is 1080), and
 * a portrait 2160x3840 is scaled to 1920 wide and 3413 tall. `planFor` uses
 * the same number against the same dimension, so "we would not have scaled it"
 * and "we may remux it" cannot drift apart.
 */
const MAX_WIDTH = 1920;

/** Containers whose bytes an MP4 muxer can take without re-encoding. */
const REMUXABLE_CONTAINERS = new Set(["mp4", "m4v", "isom", "mov"]);

/** H.264 profiles every browser decodes. 4:2:2 and 4:4:4 are not on it. */
const REMUXABLE_PROFILES = new Set([
  "baseline",
  "constrained baseline",
  "main",
  "high",
]);

/**
 * DO NOT TRANSCODE WHAT IS ALREADY FINE — §3.1
 *
 * The common Android upload, and every iPhone not set to "High Efficiency", is
 * ALREADY H.264/AAC in an MP4. Re-encoding it costs minutes of CPU and a
 * generation of quality to produce something indistinguishable from a `-c copy`
 * remux measured in seconds — and the remux still buys the one thing the file
 * is missing, `+faststart` (the `moov` atom moved to the front, without which a
 * browser downloads the whole file before it can start playing).
 *
 * Every condition below is a thing that would make the copy unplayable
 * somewhere, and there is no condition here that is merely tidiness:
 *
 *   container   an MP4 muxer takes h264/aac from an MP4- or MOV-family source.
 *               WebM is on the video allowlist and is never remuxable.
 *   codec       h264 only. HEVC in an MP4 is exactly OSO-437 with a different
 *               extension, and copying it would ship the black rectangle.
 *   profile     4:2:2 and 4:4:4 High profiles decode in ffmpeg and in almost
 *               no browser.
 *   pix_fmt     iPhone HDR is 10-bit 4:2:0 (`yuv420p10le`), which Safari plays
 *               and nothing else does. This one is easy to miss because the
 *               codec string still says `h264`.
 *   audio       aac, or NO audio stream at all. A silent clip is normal.
 *   width       the D5 cap. Over it we have to scale, which means re-encoding.
 */
export function planFor(probe: VideoProbe): TranscodePlan {
  // First, and before any remux: a copy keeps the HDR tags and the HDR
  // picture, which is the HLG-on-8-bit washed-out video Bunny served
  // (OSO-1157). An HDR file is never remuxed, whatever else it looks like.
  if (isHdr(probe)) return "tonemap";
  const inMp4Family = probe.container.some((n) => REMUXABLE_CONTAINERS.has(n));
  const profile = probe.videoProfile?.toLowerCase() ?? null;
  const okProfile = profile == null || REMUXABLE_PROFILES.has(profile);
  // A copy cannot choose tracks safely: ffmpeg's default pick is the audio
  // with the most channels, which is the spatial one nothing plays.
  const okAudio = (probe.audioCodec == null || probe.audioCodec === "aac") && !probe.undecodableAudio;
  const okWidth = probe.width != null && probe.width <= MAX_WIDTH;

  return inMp4Family &&
    probe.videoCodec === "h264" &&
    okProfile &&
    probe.pixelFormat === "yuv420p" &&
    okAudio &&
    okWidth
    ? "remux"
    : "encode";
}

/** Transfer functions that mean an HDR picture: HLG and PQ. */
const HDR_TRANSFERS = new Set(["arib-std-b67", "smpte2084"]);

/**
 * HDR — decision 9. An iPhone shoots HLG in BT.2020 by default, Android HDR is
 * HLG or PQ, and either kind played as-is outside Safari is grey and washed
 * out. THE TRANSFER DECIDES, not the primaries: an SDR clip in BT.2020
 * primaries (transfer bt709 or bt2020-10) is not HDR, and pushing it through
 * the tone-mapper darkens it badly (review of #896: mean luma 125 -> 59). It
 * takes the normal encode path. Only these clips pay for the slower encode.
 */
export function isHdr(probe: VideoProbe): boolean {
  return probe.colorTransfer != null && HDR_TRANSFERS.has(probe.colorTransfer);
}

/** Input values zscale knows by these names; anything else gets the HDR default. */
const ZSCALE_PRIMARIES = new Set(["bt709", "bt2020", "smpte432"]);
// Not `bt2020c`: zimg cannot take constant-luminance input with an HLG or PQ
// transfer (exit 187). Phones do not write it; it falls back to bt2020nc.
const ZSCALE_MATRICES = new Set(["bt709", "bt2020nc"]);

/**
 * The tone-map chain with zscale's INPUT spelled out from the probe, so a clip
 * that tags its transfer but not its primaries or matrix (seen: HLG with
 * `color_space=unknown`) is still converted instead of failing with "no path
 * between colorspaces". A missing primaries or matrix is taken to be BT.2020,
 * which is what every HLG/PQ phone clip is. The first zscale also states its
 * output primaries, and the second its input, because a frame that came in
 * untagged leaves them unknown for the next filter. On a fully tagged clip
 * this is the same picture as zscale reading the frame tags (checked:
 * identical luma). Without a probe the transfer is left to the frame's tag.
 *
 * HDR to 8-bit BT.709 (decision 9), after the width cap so the expensive
 * float stage runs on at most 1920 columns: to linear light (`npl=100`, SDR
 * reference white), to BT.709 primaries in float, `tonemap=hable` with
 * `desat=0` (hable keeps highlights, and desaturating them greys out skin),
 * then back to BT.709 transfer and matrix in TV range. zscale needs libzimg:
 * the Jellyfin FFmpeg package shared by CI and the backend image includes it.
 */
function tonemapFilter(probe: VideoProbe | undefined): string {
  const tin = probe && isHdr(probe) ? `tin=${probe.colorTransfer}:` : "";
  const pin = ZSCALE_PRIMARIES.has(probe?.colorPrimaries ?? "") ? probe!.colorPrimaries! : "bt2020";
  const min = ZSCALE_MATRICES.has(probe?.colorSpace ?? "") ? probe!.colorSpace! : "bt2020nc";
  const rin = probe?.colorRange === "pc" ? "pc" : "tv";
  return (
    `zscale=${tin}pin=${pin}:min=${min}:rin=${rin}:t=linear:p=${pin}:npl=100,` +
    `format=gbrpf32le,zscale=tin=linear:pin=${pin}:p=bt709,` +
    "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
  );
}

/* ------------------------------------------------------------- the commands */

/** `ffprobe`, JSON, streams and format. Reads nothing but the headers. */
export function ffprobeArgs(input: string): string[] {
  return [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    "-show_format",
    input,
  ];
}

/**
 * The one command, §3.1 — or the cheap one when the source is already right.
 *
 * Notes on the flags that are not obvious, because a reviewer should not have
 * to look them up:
 *
 *   -nostdin                 ffmpeg reads stdin by default and a background
 *                            process has none; without this it can block.
 *   -map 0:v:0 -map 0:<n>    first video, and the first audio stream ffmpeg
 *                            can decode (`audioMap`), or none: a silent clip,
 *                            or one whose only audio is a codec ffmpeg lacks,
 *                            keeps its picture. A probe without `audioStream`
 *                            maps `0:a:0?`; the `?` lets a silent clip through.
 *   scale=trunc(…/2)*2:-2   BOTH edges even, which x264 requires with yuv420p.
 *                            `-2` only evens the HEIGHT; a source already
 *                            narrower than the cap kept its own width, and a
 *                            743 px screen recording was refused in production
 *                            with "width not divisible by 2" (upload 282).
 *                            and `min(1920,iw)` never upscales. Frame rate is
 *                            untouched: re-timing 60 fps footage is a visible
 *                            change for bandwidth we do not need.
 *   -pix_fmt yuv420p         forces 10-bit HDR down to what browsers decode.
 *   -movflags +faststart     the whole point of the remux branch, and free
 *                            here.
 *   -map_metadata:g -1       drops the source's file-level tags, where a phone
 *                            writes where the clip was filmed (iPhone's
 *                            ISO6709 key, Android's ©xyz). ffmpeg copies them by
 *                            default, on both branches. Only the global ones:
 *                            the stream tags and the rotation stay.
 *   -max_muxing_queue_size   raised because a stream with an unusual
 *                            audio/video interleave otherwise dies at the mux.
 */
export function ffmpegArgs(
  input: string,
  output: string,
  plan: TranscodePlan,
  threads: number = config().TRANSCODE_THREADS,
  /** The source's probe: the tone-map chain names its input from it. */
  probe?: VideoProbe,
): string[] {
  const common = ["-nostdin", "-y", "-i", input];
  const noLocation = ["-map_metadata:g", "-1"];
  if (plan === "remux") {
    return [...common, ...noLocation, "-c", "copy", "-movflags", "+faststart", output];
  }
  // FFmpeg 8.1 rejects bt2020c at scale, before zscale can apply our
  // existing bt2020nc fallback. Set the same matrix before resizing.
  const matrix = plan === "tonemap" && probe?.colorSpace === "bt2020c"
    ? "setparams=colorspace=bt2020nc,"
    : "";
  const scale = `${matrix}scale='trunc(min(${MAX_WIDTH},iw)/2)*2':-2:flags=lanczos`;
  return [
    // The same core budget for every stage, not just the encoder. Left alone,
    // the DECODER sizes its threads by the cores it can see, and in a pod that
    // is the node's (dozens), not the CPU limit: frame threads of 4K HEVC that
    // cost memory and only buy CFS throttling. `-filter_threads` is global;
    // the first `-threads` is an input option, the decoder's.
    "-filter_threads",
    String(threads),
    "-nostdin",
    "-y",
    "-threads",
    String(threads),
    "-i",
    input,
    "-map",
    "0:v:0",
    ...audioMap(probe),
    ...noLocation,
    "-vf",
    plan === "tonemap"
      ? `${scale},${tonemapFilter(probe)}`
      : scale,
    // Said out loud on the tone-mapped file, so no player has to guess what
    // the pixels mean. An SDR encode keeps whatever its source said.
    ...(plan === "tonemap"
      ? [
          "-color_primaries",
          "bt709",
          "-color_trc",
          "bt709",
          "-colorspace",
          "bt709",
          "-color_range",
          "tv",
        ]
      : []),
    "-c:v",
    "libx264",
    "-profile:v",
    "high",
    "-level",
    "4.1",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    "-threads",
    String(threads),
    "-max_muxing_queue_size",
    "1024",
    output,
  ];
}

/** `-map` for the audio: the decodable stream the probe found, none, or `0:a:0?`. */
function audioMap(probe: VideoProbe | undefined): string[] {
  if (probe?.audioStream === undefined) return ["-map", "0:a:0?"];
  if (probe.audioStream === null) return [];
  return ["-map", `0:${probe.audioStream}`];
}

/** The poster's own ceiling — see `posterArgs`. Far below the video's `MAX_WIDTH`. */
const MAX_POSTER_WIDTH = 1280;

/**
 * §3.6: `-ss` BEFORE `-i` seeks cheaply and skips the fade-in/black first
 * frame most phone clips start with. `-frames:v 1 -q:v 3` is one JPEG at
 * "good" quality. The caller picks the seek: 1 s, or 0 for a clip shorter.
 *
 * AND IT IS CAPPED WELL BELOW THE VIDEO'S OWN WIDTH, unlike every other
 * output here. A poster is not fetched when someone presses play — the browser
 * fetches it for EVERY `<video>` on the page immediately, so a feed of five
 * clips pays for five stills before anybody watches anything, and a public one
 * is then cached `immutable` for a year (`IMMUTABLE_PUBLIC`). At the D5 cap of
 * 1920 that is several hundred KB apiece for an image nobody has looked at
 * yet.
 *
 * 1280 rather than something smaller because the poster is what the reader
 * judges the video by while deciding whether to press play, and rather than
 * something larger because it is DISCARDED the moment they do — the player is
 * bounded at `max-h-[480px]` (`VideoPlayer.tsx`), so this is comfortably sharp
 * at 1x and a little soft on a wide 2x display, which is the right way round
 * for a placeholder. `-2` keeps the height even, as the encode branch's
 * `min(1920,iw)` does, and `min` never upscales a clip already below it.
 */
export function posterArgs(
  input: string,
  output: string,
  seekSeconds: number,
): string[] {
  return [
    "-nostdin",
    "-y",
    "-ss",
    String(seekSeconds),
    "-i",
    input,
    "-vf",
    `scale='min(${MAX_POSTER_WIDTH},iw)':-2`,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    output,
  ];
}

/* --------------------------------------------------------------- the runner */

/**
 * The file cannot be made playable. `status = 'failed'`, and DO NOT RETRY.
 *
 * Anything else thrown out of this module is the box's problem and reaches
 * pg-boss, which retries. See the header.
 */
export class TranscodeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscodeRefused";
  }
}

/**
 * A run that hit `RUN_TIMEOUT_MS`. Still a refusal for a member's upload, but
 * the Bunny migration must not read it as "this file cannot be made playable":
 * it runs ffmpeg on two threads, so a long clip can time out there that would
 * not on six, and falling back to an MP4 rung would delete a good original on
 * Bunny (OSO-1450 stage 4, review of #897, S3).
 */
export class TranscodeTimedOut extends TranscodeRefused {
  constructor(message: string) {
    super(message);
    this.name = "TranscodeTimedOut";
  }
}

/**
 * ffmpeg or ffprobe killed by a signal (the cgroup OOM killer), or out of
 * disk (ENOSPC). Like `TranscodeTimedOut`: a refusal for a member's upload, as
 * before, but to the Bunny migration it says the BOX gave out, not the file,
 * so it must not fall back to an MP4 rung and delete a good original (review
 * of #897, round 2, L1).
 */
export class TranscodeKilled extends TranscodeRefused {
  constructor(message: string) {
    super(message);
    this.name = "TranscodeKilled";
  }
}

/**
 * A run that exceeds this is treated as a file we cannot process.
 *
 * FORTY-FIVE MINUTES, SIZED FOR THE 4 GB CAP (OSO-1450). The worst file under
 * it that has to be ENCODED rather than remuxed is about twenty minutes of 4K
 * HEVC from an iPhone (~25 Mbit/s), HDR, so it takes the tone-map path; on six
 * cores that is roughly realtime, call it 20-25 minutes. Forty-five is that
 * with room, and still a bound on a file that would otherwise hold the queue
 * for ever. It cost something to raise: a pathological file now blocks the
 * one-at-a-time queue for up to this long, which the "slow processing" alert
 * is there to see.
 *
 * IT HAS TO STAY UNDER THE JOB'S EXPIRY. An `active` pg-boss job past its
 * `expireInSeconds` is handed to a worker again — so a run allowed past it
 * would be retried WHILE ITS FIRST ffmpeg IS STILL ALIVE, two encodes on one
 * worker's cores. `enqueueTranscode` sets that expiry to an hour (pg-boss's
 * default is fifteen minutes), which leaves this run plus the transfers of a
 * 4 GB source and its MP4 inside it.
 */
const RUN_TIMEOUT_MS = 45 * 60 * 1000;

/** pg-boss's `expireInSeconds` for a transcode job. See `RUN_TIMEOUT_MS`. */
export const TRANSCODE_EXPIRE_SECONDS = 60 * 60;

/**
 * THE ONE WAY A TRANSCODE IS ENQUEUED, so every caller (multipart
 * `POST /uploads`, and the TUS completion of stage 2) gets the same expiry and
 * retry policy. `retryLimit: 2` rather than the default 3 (§3.3): every retry
 * is minutes of CPU.
 */
export async function enqueueTranscode(uploadId: number): Promise<void> {
  await enqueue(
    QUEUES.transcode,
    { uploadId },
    { retryLimit: 2, expireInSeconds: TRANSCODE_EXPIRE_SECONDS },
  );
}

/** How far ffmpeg is re-niced below everything else on the box. */
const NICENESS = 10;

/** Keep the tail of stderr for the log line; ffmpeg is chatty and useless. */
function tail(text: string, lines = 6): string {
  return text.trim().split("\n").slice(-lines).join(" | ").slice(0, 1000);
}

async function run(
  bin: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...args], { stdio: ["ignore", "pipe", "pipe"] });

    /**
     * `nice` as a SYSCALL rather than as a command. Wrapping the spawn in
     * `nice -n 10 ffmpeg …` would put a second binary on the required-tooling
     * list and hide ffmpeg's own ENOENT behind it — the failure this whole
     * module has to report accurately. Lowering one's own priority needs no
     * privilege; where the platform refuses (not Linux, or a locked-down
     * container), the run simply proceeds unniced.
     */
    if (child.pid != null) {
      try {
        setPriority(child.pid, NICENESS);
      } catch {
        /* best effort — see above */
      }
    }

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      // Bounded: a two-hour encode's progress output is megabytes we never read.
      if (stderr.length < 64 * 1024) stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new TranscodeTimedOut(
          `${bin} did not finish within ${RUN_TIMEOUT_MS / 1000}s`,
        ),
      );
    }, RUN_TIMEOUT_MS);
    timer.unref?.();

    child.on("error", (err) => {
      clearTimeout(timer);
      // ENOENT here means ffmpeg is not installed. That is the BOX's problem,
      // not the file's, so it must NOT become `status = 'failed'` — see the
      // header, and see redeploy-stage.sh's preflight, which exists to stop
      // this reaching production in the first place.
      reject(err);
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ stdout, stderr });
      const message = `${bin} exited ${code ?? signal}: ${tail(stderr)}`;
      reject(
        signal != null || stderr.includes("No space left on device")
          ? new TranscodeKilled(message)
          : new TranscodeRefused(message),
      );
    });
  });
}

/**
 * The three subprocess calls, behind an interface, so that every test that is
 * ABOUT the state machine can run on a box with no ffmpeg — which is every
 * developer box in this project today, and this one.
 *
 * The tests that exercise the real binaries take `ffmpegTools()` and skip, with
 * a reason, when `ffmpeg` is not on PATH. See test/transcode-ffmpeg.test.ts.
 */
export interface MediaTools {
  probe(input: string): Promise<VideoProbe>;
  transcode(
    input: string,
    output: string,
    plan: TranscodePlan,
    /** The source's probe; the tone-map plan reads its colour tags. */
    probe?: VideoProbe,
  ): Promise<void>;
  poster(input: string, output: string, seekSeconds: number): Promise<void>;
}

interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  color_transfer?: string;
  color_primaries?: string;
  color_space?: string;
  color_range?: string;
}

/** ffprobe names no codec for a stream it has no decoder for (Apple's APAC). */
function decodable(s: ProbeStream): boolean {
  return !!s.codec_name && s.codec_name !== "none";
}

/**
 * The real thing: `ffprobe` and `ffmpeg` off `PATH`. `threads` is the encode's
 * core budget; the Bunny migration passes its own two (OSO-1450 stage 4).
 */
export function ffmpegTools(threads: number = config().TRANSCODE_THREADS): MediaTools {
  return {
    async probe(input) {
      const { stdout } = await run("ffprobe", ffprobeArgs(input));
      let parsed: {
        streams?: ProbeStream[];
        format?: { format_name?: string; duration?: string };
      };
      try {
        parsed = JSON.parse(stdout);
      } catch {
        throw new TranscodeRefused("ffprobe produced no readable JSON");
      }
      const streams = parsed.streams ?? [];
      const video = streams.find((s) => s.codec_type === "video");
      const audios = streams.filter((s) => s.codec_type === "audio");
      const audio = audios.find(decodable);
      return {
        container: (parsed.format?.format_name ?? "").split(",").filter(Boolean),
        videoCodec: video?.codec_name ?? null,
        videoProfile: video?.profile ?? null,
        pixelFormat: video?.pix_fmt ?? null,
        audioCodec: audio?.codec_name ?? null,
        // No index from ffprobe (never seen): left out, so `0:a:0?` as before.
        ...(audio?.index !== undefined || !audio ? { audioStream: audio?.index ?? null } : {}),
        undecodableAudio: audios.some((a) => !decodable(a)),
        width: video?.width ?? null,
        height: video?.height ?? null,
        colorTransfer: video?.color_transfer ?? null,
        colorPrimaries: video?.color_primaries ?? null,
        colorSpace: video?.color_space ?? null,
        colorRange: video?.color_range ?? null,
        // ffprobe reports it as a STRING, and omits it for a stream it cannot
        // measure — a `-f lavfi` source, a truncated file.
        duration: Number.isFinite(Number(parsed.format?.duration))
          ? Number(parsed.format!.duration)
          : null,
      };
    },
    async transcode(input, output, plan, probe) {
      await run("ffmpeg", ffmpegArgs(input, output, plan, threads, probe));
    },
    async poster(input, output, seekSeconds) {
      await run("ffmpeg", posterArgs(input, output, seekSeconds));
    },
  };
}

/** Where every job's scratch directory is made; see `runTranscodeJob`. */
const SCRATCH_PREFIX = "theta-transcode-";

/**
 * What the jobs have on disk right now, for `theta_transcode_scratch_bytes`
 * (OSO-1450): the files in every `theta-transcode-*` directory under TMPDIR.
 * A handful of files, so a scrape-time walk is cheap.
 */
export async function scratchBytes(root: string = tmpdir()): Promise<number> {
  let total = 0;
  for (const dir of await readdir(root)) {
    if (!dir.startsWith(SCRATCH_PREFIX)) continue;
    let names: string[];
    try {
      names = await readdir(join(root, dir));
    } catch {
      continue; // removed since the listing, or not a directory
    }
    for (const name of names) {
      try {
        total += (await stat(join(root, dir, name))).size;
      } catch {
        /* removed since the listing */
      }
    }
  }
  return total;
}

/* ------------------------------------------------------------------ the job */

const jobData = z.object({ uploadId: z.number().int().positive() });

export interface TranscodeJobResult {
  /**
   * Nothing to do: no such row, or it is not `processing` any more because a
   * retry, a second worker or the reaper got there first. `finishProcessing`'s
   * `WHERE status = 'processing'` is what makes that a fact rather than a
   * guess, and it is why a double-scheduled job is harmless.
   */
  skipped?: "gone";
  outcome?: "ready" | "failed";
  /** Which branch ran. Useful in a log line, and asserted in tests. */
  plan?: JobPlan;
  /** Why it was refused, for the log. The member never sees this string. */
  reason?: string;
}

/**
 * Turn one uploaded video into the MP4 we serve, or refuse it.
 *
 * A plain exported async function taking its input and its tools, following
 * `modules/notifications/jobs.ts`: every test drives it directly, with no queue
 * running — and, because the two subprocess calls arrive as an argument,
 * without ffmpeg either.
 */
export async function runTranscodeJob(
  data: Record<string, unknown>,
  tools: MediaTools = ffmpegTools(),
): Promise<TranscodeJobResult> {
  const { uploadId } = jobData.parse(data);
  const store = uploadStore();

  /**
   * ON THE UNPRIVILEGED CONNECTION, WITH NO VIEWER — not `withSystemData()`.
   *
   * Every other background job in this service runs on the owner connection
   * (BYPASSRLS) because the rows it touches are behind an RLS policy that a
   * null viewer would silently reduce to "public groups only". `uploads` is
   * different and deliberately so: it carries NO policy of its own, because an
   * upload has no visibility of its own — it inherits whatever references it,
   * and `src/data/media.ts` evaluates that per request (see the header of
   * `src/data/uploads.ts`, and the note in drizzle/0025).
   *
   * So this job needs no privilege, and taking none is the point:
   * `test/chokepoint.test.ts` fences the BYPASSRLS context to `src/data`,
   * `src/db` and the notification jobs, and the right answer to "my job is not
   * a notification" is to need less, not to widen the fence.
   *
   * If `uploads` ever does get a policy, these three statements stop finding
   * rows and this file's tests go red — which is the loud version of that
   * change, and the moment to add a `ForJob` read rather than a bypass.
   */
  const row = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.findById(ctx, uploadId),
  );
  /**
   * The row is re-read rather than trusted from the job payload, and a row
   * that is not `processing` STOPS the job. The request that enqueued this was
   * still inside its transaction when it did so (§3.2's third requirement is
   * that it is not) — so "no row" means the insert rolled back, and "not
   * processing" means somebody else finished it.
   */
  if (!row || row.status !== "processing") return { skipped: "gone" };

  const staging = keyForUrl(row.url);
  if (!staging) {
    return refuse(uploadId, null, `unstoreable url: ${row.url}`, "failed");
  }

  /**
   * PER JOB, and removed in the `finally`. Two replicas on one queue is a
   * supported configuration (§4.3); one scratch path would have unsupported it.
   *
   * A SIGKILL skips the `finally` and leaves one directory behind — a graceful
   * stop does not, because pg-boss lets the job in flight finish. Both stage
   * (systemd-tmpfiles) and production (the pod's `emptyDir`, requirement 6)
   * clean `TMPDIR` on their own, so this is a leak with an owner rather than
   * one to solve here.
   */
  const scratch = await mkdtemp(join(tmpdir(), SCRATCH_PREFIX));
  try {
    /**
     * A RETRY MAY FIND THE ORIGINAL ALREADY KEPT (review of #896). The move to
     * `sourceKey` happens before the row commits, so a job that died or lost
     * its database between the two finds no staging object the second time;
     * the bytes are at the kept key and the run starts from there.
     */
    let sourceAt = staging;
    // Recovery may move or delete this source. Never recover a stale fallback.
    const readSource = (key: string) => store instanceof S3Store ? store.getDirect(key) : store.get(key);
    let source = await readSource(staging);
    if (!source) {
      sourceAt = sourceKey(uploadId);
      source = await readSource(sourceAt);
    }
    if (!source) {
      return refuse(uploadId, staging, "the staging object is gone", "failed");
    }

    const input = join(scratch, `input.${row.extension ?? "bin"}`);
    await pipeline(source.body, createWriteStream(input));

    const probe = await tools.probe(input);

    /**
     * A FILE WITH NO VIDEO STREAM IS NOT A BROKEN VIDEO — §3 GOT THIS WRONG
     * `VIDEO_EXTENSIONS` contains `webm`, and `webm` is ALSO what
     * `MediaRecorder` produces for a voice memo — `FeedbackButton.tsx` sent
     * its memo as `feedback.webm` through this very route until OSO-851
     * renamed it `.weba`, and any audio-only `.webm` still lands here. §3 assumed the
     * extension implied a video and never mentions it, so the design as
     * written refuses every voice memo the moment this slice ships: the row
     * goes to `failed` AND the job deletes the bytes, which is a working
     * feature destroyed on the way past.
     *
     * The rule that is actually true: THE PROBE DECIDES, NOT THE EXTENSION.
     * A file with no video stream cannot show a black rectangle, so there is
     * nothing here for OSO-437 to fix and nothing to re-encode — the bytes are
     * promoted unchanged. Only a file with no decodable stream AT ALL is
     * refused.
     *
     * Its one cost is a ~2 s window (one pg-boss poll) in which a voice memo
     * is `processing`. `POST /feedback` does not require `ready` — it checks
     * ownership and scope — so the submit that follows the upload still works,
     * and the row it references becomes `ready` a moment later.
     */
    if (!probe.videoCodec) {
      if (!probe.audioCodec) {
        return refuse(uploadId, staging, "no video and no audio stream");
      }
      return passthrough(row, staging, input);
    }

    const { plan, media } = await processVideoFile({
      uploadId,
      sourcePath: input,
      scratch,
      storedSourceKey: sourceAt,
      probe,
      tools,
    });

    const won = await withData(ANONYMOUS, (ctx) =>
      uploadsRepo.finishProcessing(ctx, uploadId, "ready", media),
    );
    if (!won) {
      // Somebody else finished this row while we were encoding. The MP4 we just
      // stored is orphaned at a content-addressed key; it is NOT deleted,
      // because the winner may have stored the identical key from the identical
      // source and a delete here would take their bytes with it.
      return { skipped: "gone", plan };
    }

    observeVideoSettled("local", "ready", row.createdAt);
    await settleReferrers(uploadId);
    return { outcome: "ready", plan };
  } catch (err) {
    if (err instanceof TranscodeRefused) {
      return refuse(uploadId, staging, err.message);
    }
    // The box's problem. Leave the row `processing` and let pg-boss retry.
    throw err;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** What `processVideoFile` made: the branch it took, and the row's new description. */
export interface ProcessedVideo {
  plan: TranscodePlan;
  /** Exactly what `uploadsRepo.finishProcessing(…, "ready", media)` writes. */
  media: ProcessedMedia & { durationSeconds: number | null };
}

/**
 * THE PIPELINE WITHOUT THE QUEUE: a source file on disk in; the MP4, its
 * poster and the kept original in the store; the row's new description out
 * (OSO-1450). `runTranscodeJob` is this plus the row's state machine, and the
 * stage 4 Bunny migration calls it directly, with a file it downloaded.
 *
 * It touches NO ROW. Deciding what the row becomes, and settling whatever was
 * waiting on it, is the caller's: the job publishes, the migration must not.
 *
 * The kept original goes to `sourceKey(uploadId)`: MOVED there, store-side,
 * when the caller names where the source already sits (`storedSourceKey`, the
 * job's staging object), otherwise streamed there from `sourcePath`. It is
 * the last step, after the MP4 is stored, and it is not optional (decision 5):
 * a store that refuses it throws, which the job treats as the box's problem
 * and pg-boss retries, with the staging object still where it was.
 *
 * Throws `TranscodeRefused` when the FILE is the problem (no video stream,
 * ffmpeg refused it, an empty output); anything else is the box's.
 */
export async function processVideoFile(input: {
  uploadId: number;
  /** The member's video, on local disk. */
  sourcePath: string;
  /** A directory this may write `output.mp4` and `poster.jpg` into. The caller removes it. */
  scratch: string;
  /** Where the same bytes already sit in the store, to be moved rather than re-sent. */
  storedSourceKey?: string | null;
  /** The source's probe, when the caller already ran it. */
  probe?: VideoProbe;
  tools?: MediaTools;
}): Promise<ProcessedVideo> {
  const tools = input.tools ?? ffmpegTools();
  const store = uploadStore();
  const probe = input.probe ?? (await tools.probe(input.sourcePath));
  if (!probe.videoCodec) throw new TranscodeRefused("no video stream");

  const plan = planFor(probe);
  const output = join(input.scratch, "output.mp4");
  await tools.transcode(input.sourcePath, output, plan, probe);

  // Probed rather than inferred: for `remux` the dimensions are the source's
  // and for `encode` they are whatever the scale filter produced, and reading
  // them off the file we are about to store is the only version of that which
  // cannot be wrong. It also proves the output is a file ffprobe can open.
  const produced = await tools.probe(output);
  const filesize = (await stat(output)).size;
  if (filesize === 0) throw new TranscodeRefused("ffmpeg produced an empty file");

  // Off the disk, in chunks: a 4 GB MP4 read into a Buffer is the OOM this
  // whole issue exists to remove.
  const sha1 = await sha1OfFile(output);
  const key = originalKey(sha1, "mp4");
  /**
   * STORE FIRST, THEN THE ROW — the same order `POST /uploads` argues for.
   * The other way round can leave a `ready` row whose bytes are not there,
   * which is a video that 404s forever; this way round can leave bytes with
   * no row, which is a content-addressed object nobody addresses.
   */
  await store.putStream(key, createReadStream(output), "video/mp4", { immutable: true });

  /**
   * THE STILL, AND WHY NEITHER ITS EXTRACTION NOR ITS STORAGE IS THE
   * VIDEO'S PROBLEM. Everything in here is swallowed: ffmpeg finding no
   * frame to take, and the `put` of the still failing too. A video whose
   * thumbnail is missing still plays; refusing it would turn "no thumbnail"
   * into "no video" — the wrong half of OSO-437 to lose.
   *
   * Throwing would be worse than useless rather than merely strict: the MP4
   * is already stored but the row is not `ready` yet, so the throw reaches
   * pg-boss, which re-runs the WHOLE JOB — a second full re-encode of the
   * video to retry a thumbnail. So this logs and moves on; a missing poster
   * 404s and the player shows what it showed before slice 7 (media-pipeline
   * §3.6). Taken off the OUTPUT, so an HDR clip's still is tone-mapped too.
   */
  const still = join(input.scratch, "poster.jpg");
  try {
    // The SOURCE probe's duration: every plan keeps it, and it is the one
    // measurement taken before ffmpeg was asked for anything.
    const seek = probe.duration != null && probe.duration < 1 ? 0 : 1;
    await tools.poster(output, still, seek);
    const stillBytes = await readFile(still);
    if (stillBytes.byteLength > 0) {
      await store.put(posterKey(sha1), stillBytes, "image/jpeg");
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[theta-transcode] upload ${input.uploadId}: no poster —`, err);
  }

  const kept = sourceKey(input.uploadId);
  if (input.storedSourceKey === kept) {
    // Already there: a retry that started from the kept original.
  } else if (input.storedSourceKey) {
    await store.move(input.storedSourceKey, kept);
  } else {
    await store.putStream(kept, createReadStream(input.sourcePath), null);
  }

  return {
    plan,
    media: {
      sha1,
      url: urlForKey(key),
      extension: "mp4",
      contentType: "video/mp4",
      filesize,
      width: produced.width,
      height: produced.height,
      // OSO-1158: off the probe that already ran on the file we serve.
      durationSeconds:
        produced.duration != null ? Math.round(produced.duration) : null,
    },
  };
}

async function sha1OfFile(path: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * The transcode's last word, for Prometheus (OSO-1450): one count per video
 * per outcome, and, for `ready`, the time from the upload being stored (the
 * row is created once the last byte is in) to the video being playable.
 * Called by whoever WON the transition, so each video is counted once.
 *
 *   ready    playable
 *   refused  the file is the problem (`refuse`), the member was told
 *   failed   lost: the stuck sweep gave up on it, or Bunny said so
 */
export function observeVideoSettled(
  host: "local" | "bunny",
  outcome: "ready" | "refused" | "failed",
  /** When the row was created; only `ready` is timed. */
  createdAt?: Date,
): void {
  videoOutcomes.inc({ host, outcome });
  if (outcome === "ready" && createdAt) {
    videoReadySeconds.observe({ host }, Math.max(0, Date.now() - createdAt.getTime()) / 1000);
  }
}

/**
 * PROMOTE THE FILE WE WERE GIVEN, UNCHANGED — the audio arm above.
 *
 * Everything about the row except `url` is already correct: same bytes, same
 * sha1, same extension, same size. So the only work is moving the object out of
 * `staging/` onto the canonical `original/` address, because a row that
 * outlives its job must not keep pointing into a prefix whose whole documented
 * meaning is "a job is about to replace this".
 *
 * The bytes are streamed back from the temp file the job already has, with
 * the immutable caching every served original gets, and the staging object is
 * deleted. Not a store-side move: that would carry the quarantine upload's
 * `private, no-store` onto the served key (review of #896). The served file
 * IS the original here, so there is no separate original to keep.
 */
/** A video container's name for the same file with sound only: what `attachmentKindFor` files as audio. */
const AUDIO_TWIN: Record<string, string> = { webm: "weba", mp4: "m4a", m4v: "m4a" };

async function passthrough(
  row: {
    id: number;
    sha1: string;
    extension: string | null;
    contentType: string | null;
    filesize: number;
    width: number | null;
    height: number | null;
  },
  staging: string,
  localPath: string,
): Promise<TranscodeJobResult> {
  const store = uploadStore();
  // A SOUND, NOT A VIDEO (Thea, 2026-12-01: a browser's voice recording sent as
  // `.webm` showed as a black video). The file has no picture, so it is filed
  // as the sound it is — `.weba`, `audio/webm` — and drawn as a sound clip, with
  // its wave measured like any other (`audioWave.ts`).
  const extension = (row.extension && AUDIO_TWIN[row.extension]) ?? row.extension;
  const contentType = extension !== row.extension ? (contentTypeForExtension(extension) ?? row.contentType) : row.contentType;
  const key = originalKey(row.sha1, extension);
  await store.putStream(key, createReadStream(localPath), contentType, { immutable: true });

  const won = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.finishProcessing(ctx, row.id, "ready", {
      sha1: row.sha1,
      url: urlForKey(key),
      extension,
      contentType,
      filesize: row.filesize,
      width: row.width,
      height: row.height,
    }),
  );
  if (!won) return { skipped: "gone", plan: "passthrough" };

  await store.delete(staging);
  await settleReferrers(row.id);
  return { outcome: "ready", plan: "passthrough" };
}

/**
 * §3.5, D3: the upload is refused, in the composer, with the member's file
 * still on their device.
 *
 * The staging object is deleted here too — belt and braces. The reaper's
 * contract collects the ROW; something has to delete the bytes, and the job
 * that knows they are worthless is the cheapest place to do it.
 */
async function refuse(
  uploadId: number,
  stagingKeyToDrop: string | null,
  reason: string,
  /**
   * For the metric only: `refused` is the file's fault, `failed` ours (a row
   * we cannot address, a staging object we lost). The member hears the same.
   */
  outcome: "refused" | "failed" = "refused",
): Promise<TranscodeJobResult> {
  const won = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.finishProcessing(ctx, uploadId, "failed"),
  );
  if (stagingKeyToDrop) await uploadStore().delete(stagingKeyToDrop);
  if (won) {
    observeVideoSettled("local", outcome);
    await settleReferrers(uploadId);
  }
  // eslint-disable-next-line no-console
  console.warn(`[theta-transcode] upload ${uploadId} refused: ${reason}`);
  return won ? { outcome: "failed", reason } : { skipped: "gone", reason };
}

/* ---------------------------------------------------- settling the referrers */

export interface SettleResult {
  /** Rows this call made visible. */
  published: number;
  /** Authors told their video could not be processed. */
  notified: number;
}

/**
 * WHAT WAS WAITING ON THIS UPLOAD — OSO-490 §3
 *
 * The member pressed Slå op while the video was still encoding, so the row
 * they wrote is sitting there with `published_at IS NULL`: they can see it,
 * muted, and nobody else can see it at all. This is the other end of that.
 *
 *   READY  → every referrer with nothing else pending is published, through
 *            `publishPost` / `publishMessage`. That is where the notifications,
 *            the reply counters and the bump live — the route runs the same
 *            two functions when nothing was pending, so a post that waited for
 *            a transcode and a post that did not are published by identical
 *            code.
 *   FAILED → the referrers stay author-only and the author is told, because
 *            the window they wrote it in may have been closed for half an hour.
 *            Nothing is deleted: the recovery is the author removing the
 *            attachment, which republishes the post through the edit path.
 *
 * Called by the winner of the transition, and only by the winner:
 * `finishProcessing`'s `WHERE status = 'processing'` makes "who moved this row
 * to a terminal status" a single, decided fact, and every call site here is
 * guarded on it. That is what makes the failure notification exactly-once
 * without a claim of its own: a second worker, a pg-boss redelivery and the
 * sweep all lose that predicate and never reach this function.
 *
 * The publish half needs no such argument — `publishPost` claims the row with
 * `WHERE published_at IS NULL` — which is exactly why a post carrying TWO
 * videos is safe: the first upload to finish finds `stillPending` true and
 * leaves the row alone, the second publishes it, and if they finish in the
 * same instant the claim decides between them.
 *
 * On the uploader's own viewer, not on a privileged one.
 * `runTranscodeJob`'s header explains why the job holds no BYPASSRLS context
 * and why `test/chokepoint.test.ts` must not be widened to give it one. The
 * rows this function touches are NOT like `uploads`, though: `posts` and
 * `messages` both carry policies, and a null viewer would reduce them to
 * "public groups only" — silently, which is the failure mode that fence
 * exists to prevent.
 *
 * So it runs as the UPLOADER. Both write paths require `uploads.user_id =
 * viewer` before a file may be attached at all (`contentRepo.findUploads`,
 * `dmsRepo.findAttachableUploads`), so the person who uploaded the video is
 * the person who wrote the post — this is the viewer the route itself had, and
 * the fan-out therefore sees exactly what it saw when it ran inline. An upload
 * whose owner has since been deleted has no such viewer and is left alone; its
 * post's `author_id` was nulled by the same delete and there is nobody left to
 * notify.
 *
 * `isStaff: false` IS HARD-CODED, and it has a consequence worth stating: an
 * uploader who has left — or been removed from — the group while the video
 * encoded no longer passes the group's RLS, so this finds no referrer and
 * settles nothing. On `ready` the post stays unpublished (and they can no
 * longer see it either); on `failed` no `media_failed` goes out. Accepted:
 * the post was theirs in a group they are no longer in, and publishing it on
 * their behalf would be wrong in the other direction.
 *
 * IT CAN ALSO SIMPLY NOT HAPPEN. `finishProcessing` has committed by the time
 * this runs, so a throw in here leaves the upload `ready` and the post
 * unpublished with nothing pending — and the redelivery stops at
 * `skipped: "gone"` above. That is not this function's problem to solve:
 * `runRepairUnpublishedJob` (notifications/jobs.ts) publishes exactly those
 * rows on the sweep's schedule.
 */
export async function settleReferrers(uploadId: number): Promise<SettleResult> {
  const upload = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.findById(ctx, uploadId),
  );
  // Still `processing` means nothing has been decided yet, so there is nothing
  // to settle. Re-read rather than passed in: `refuse` knows only the id.
  if (!upload || upload.status === "processing" || upload.userId == null) {
    return { published: 0, notified: 0 };
  }
  const ready = upload.status === "ready";

  return withData({ id: upload.userId, isStaff: false }, async (ctx) => {
    let published = 0;
    let notified = 0;

    // The post or message was written while the file was still `processing`,
    // filed by its extension; a `.webm` that turned out to be sound only is a
    // sound clip on it now (`passthrough`).
    if (ready) await uploadsRepo.refileAttachments(ctx, uploadId, attachmentKindFor(upload));

    for (const post of await contentRepo.postsReferencingUpload(ctx, uploadId)) {
      if (ready) {
        if (post.published || post.stillPending || post.authorId == null) continue;
        const won = await publishPost(ctx, {
          postId: post.id,
          actorId: post.authorId,
          // The moderation hold, read back off `hidden_at`. A held post is
          // published and hidden: its counters move, its notifications do not
          // (quirk NP5). See `publishPost`.
          held: post.hidden,
        });
        if (won) published += 1;
      } else {
        await notifyPostMediaFailed(ctx, { postId: post.id });
        notified += 1;
      }
    }

    for (const message of await dmsRepo.messagesReferencingUpload(ctx, uploadId)) {
      if (ready) {
        if (message.published || message.stillPending) continue;
        const won = await publishMessage(ctx, {
          messageId: message.id,
          conversationId: message.conversationId,
          authorId: message.authorId,
        });
        if (won) published += 1;
      } else {
        await notifyMessageMediaFailed(ctx, {
          messageId: message.id,
          conversationId: message.conversationId,
          authorId: message.authorId,
        });
        notified += 1;
      }
    }

    return { published, notified };
  });
}

/* ------------------------------------------------------------- the sweep */

/**
 * How long an upload may sit at `processing` before it is declared lost.
 *
 * TWO HOURS SINCE OSO-1450 (thirty minutes before). It is measured from the
 * row's creation, so it has to cover the queue wait as well as the run: a
 * 4 GB clip queued behind another one (`batchSize: 1`) waits up to one job's
 * expiry (`TRANSCODE_EXPIRE_SECONDS`, an hour) and then runs for up to
 * another. Anything older is a worker that died, a queue nobody drains or a
 * job never enqueued. The member is not left wondering meanwhile: the "slow
 * processing" alert fires at ten minutes, long before this.
 */
const STUCK_AFTER_MINUTES = 120;

/**
 * THE STUCK-UPLOAD SWEEP — `theta.reap-stuck-uploads`, OSO-490 §3
 *
 * A worker killed mid-encode, a queue nobody drained, a row whose job was
 * never enqueued: all three leave an upload at `processing` forever, and with
 * it a post only its author can see. The composer used to notice — it waited
 * for the upload and gave up after five minutes — and OSO-490 takes that
 * waiting away, so the noticing has to move to the server. This is it.
 *
 * IT DECIDES NOTHING OF ITS OWN. A swept upload goes through
 * `finishProcessing(id, 'failed')` and then `settleReferrers`, which is the
 * same pair `refuse` runs: one failure path, one notification, whether the
 * file was refused in ten seconds or abandoned for two hours.
 *
 * The staging bytes are LEFT WHERE THEY ARE, unlike `refuse`, and deliberately
 * so: this function does not know that the worker holding them is dead, only
 * that it has been quiet for two hours, and deleting the input of an
 * encode that is somehow still running would turn a stuck job into a corrupt
 * one. They are unreferenced objects under `staging/`, which is the reaper's
 * problem and not this one's.
 */
export async function runReapStuckUploadsJob(): Promise<{
  failed: number;
  published: number;
  notified: number;
}> {
  const ids = await withData(ANONYMOUS, (ctx) =>
    uploadsRepo.stuckProcessingIds(ctx, STUCK_AFTER_MINUTES),
  );

  let failed = 0;
  let published = 0;
  let notified = 0;
  for (const id of ids) {
    // The predicate again: a row a worker finished between the read above and
    // this write is left exactly as that worker left it, and settling it is
    // that worker's business rather than ours.
    const won = await withData(ANONYMOUS, (ctx) =>
      uploadsRepo.finishProcessing(ctx, id, "failed"),
    );
    if (!won) continue;
    failed += 1;
    observeVideoSettled("local", "failed");
    const settled = await settleReferrers(id);
    published += settled.published;
    notified += settled.notified;
    // eslint-disable-next-line no-console
    console.warn(
      `[theta-transcode] upload ${id} was processing for more than ` +
        `${STUCK_AFTER_MINUTES} minutes; marked failed`,
    );
  }

  return { failed, published, notified };
}

/**
 * How old a quarantined upload must be before the sweep deletes it. An upload
 * in flight is never listed (S3 shows an object only once its multipart upload
 * completes; the directory driver writes to a `.tmp` it touches with every
 * chunk) and is moved out of quarantine within a second or two of its last
 * byte, so an hour is only ever a leftover: a pod killed mid-request, a
 * refusal whose delete failed.
 *
 * The one known overlap: S3 may date a multipart object from when the upload
 * STARTED, so an upload that took over an hour is listable as "old" for the
 * second between its last byte and the move. A sweep landing in that second
 * deletes it, the move fails, that request answers 500 and the member's retry
 * works. Accepted rather than tracked.
 */
const QUARANTINE_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * THE QUARANTINE SWEEP (OSO-1450). `POST /uploads` deletes its quarantine
 * object on every way out of the request; this deletes the ones a crash left.
 * Run from the stuck-upload sweep's handler, every five minutes.
 */
export async function runSweepQuarantineJob(now = new Date()): Promise<{ deleted: number }> {
  const store = uploadStore();
  let deleted = 0;
  for (const object of await store.list(QUARANTINE_PREFIX)) {
    if (now.getTime() - object.modifiedAt.getTime() < QUARANTINE_MAX_AGE_MS) continue;
    await store.delete(object.key);
    deleted += 1;
  }
  return { deleted };
}
