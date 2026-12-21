import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANONYMOUS, uploadsRepo, withData } from "../src/data/index.ts";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  QUEUES,
  setJobQueue,
  type EnqueueOptions,
  type JobQueue,
  type QueueName,
} from "../src/modules/notifications/queue.ts";
import {
  HANDLERS,
  runRepairUnpublishedJob,
} from "../src/modules/notifications/jobs.ts";
import {
  ffmpegArgs,
  planFor,
  processVideoFile,
  runReapStuckUploadsJob,
  scratchBytes,
  runTranscodeJob,
  TRANSCODE_EXPIRE_SECONDS,
  TranscodeRefused,
  type MediaTools,
  type VideoProbe,
} from "../src/modules/uploads/transcode.ts";
import {
  keyForUrl,
  originalKey,
  posterKey,
  sourceKey,
  stagingKey,
  uploadStore,
  urlForKey,
} from "../src/modules/uploads/store.ts";
import { registry } from "../src/lib/metrics.ts";
import { bufferOf } from "../src/modules/media/serve.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * THE TRANSCODE JOB — media pipeline §3, slice 6
 *
 * NOTHING IN THIS FILE NEEDS FFMPEG, and that is deliberate rather than a
 * limitation of the box it was written on: the job takes its two subprocess
 * calls as a `MediaTools` argument, so the state machine can be driven through
 * every branch — including the ones a real encoder would take minutes to reach
 * — in milliseconds, on any machine, in CI, with no fixture files. Every
 * assertion below is about the part that can actually be wrong in an
 * interesting way:
 *
 *   * the seam (`needsProcessing`) and what `POST /uploads` does differently
 *     because of it: the STAGING key, and the enqueue AFTER the commit;
 *   * the state machine: won / lost / gone, and the fact that a second run of
 *     the same job changes nothing;
 *   * the row rewrite — sha1, url, extension, content type, size, dimensions —
 *     which is what makes the transcoded bytes REPLACE the upload rather than
 *     become a rendition (§3.2);
 *   * the difference between "the file is the problem" (`failed`, no retry)
 *     and "the box is the problem" (throw, stay `processing`, let pg-boss
 *     retry). That distinction is the one the member feels and it needs no
 *     codec to test;
 *   * the scratch directory being per-job and always removed.
 *
 * `planFor` and `ffmpegArgs` are pure and are asserted directly. What a stub
 * cannot answer — that those arguments really produce a playable H.264 file,
 * and that a real `ffprobe` fills `VideoProbe` with the exact strings
 * `planFor` compares against — is `test/transcode-ffmpeg.test.ts`, which runs
 * the binaries and skips loudly where they are absent.
 */

let app: FastifyInstance;
let owner: SeededUser;
let group: SeededGroup;
const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

// the queue

interface Recorded {
  queue: QueueName;
  data: Record<string, unknown>;
  options?: EnqueueOptions | undefined;
  /**
   * Whether the row was committed when the job was enqueued.
   *
   * Read on the ADMIN connection, which is not the connection the request's
   * transaction is running on — so it sees the row only if that transaction
   * has committed. This is the whole of §3.2's third requirement, and the
   * reason it is asserted rather than reviewed: an enqueue moved one line
   * earlier still passes every other test in this file, and fails only in
   * production, silently, as an upload stuck at `processing`.
   */
  rowVisible: boolean | null;
}

class VisibilityQueue implements JobQueue {
  readonly jobs: Recorded[] = [];

  async send(
    queue: QueueName,
    data: Record<string, unknown>,
    options?: EnqueueOptions,
  ): Promise<void> {
    let rowVisible: boolean | null = null;
    const uploadId = data.uploadId;
    if (typeof uploadId === "number") {
      const rows = await admin<{ id: number }[]>`
        SELECT id FROM uploads WHERE id = ${uploadId}`;
      rowVisible = rows.length > 0;
    }
    this.jobs.push({ queue, data, options, rowVisible });
  }

  async sendMany(queue: QueueName, items: Record<string, unknown>[]): Promise<void> {
    for (const data of items) await this.send(queue, data);
  }

  clear(): void {
    this.jobs.length = 0;
  }
}

/** The default this file puts back: drops the work, like an unstarted queue. */
class SilentQueue implements JobQueue {
  async send(): Promise<void> {
    /* drops */
  }

  async sendMany(): Promise<void> {
    /* drops */
  }
}

const queue = new VisibilityQueue();

// the fixtures

/** A probe of the file every Android phone produces: already exactly right. */
const ALREADY_FINE: VideoProbe = {
  container: ["mov", "mp4", "m4a", "3gp", "3g2", "mj2"],
  videoCodec: "h264",
  videoProfile: "High",
  pixelFormat: "yuv420p",
  audioCodec: "aac",
  width: 1280,
  height: 720,
  duration: null,
};

/** OSO-437 itself: HEVC in a MOV, off an iPhone set to "High Efficiency". */
const HEVC_MOV: VideoProbe = {
  ...ALREADY_FINE,
  videoCodec: "hevc",
  videoProfile: "Main 10",
  pixelFormat: "yuv420p10le",
  width: 1920,
  height: 1080,
  duration: null,
};

/** What ffprobe says about the MP4 the job just wrote. */
const PRODUCED: VideoProbe = {
  container: ["mov", "mp4", "m4a"],
  videoCodec: "h264",
  videoProfile: "High",
  pixelFormat: "yuv420p",
  audioCodec: "aac",
  width: 1920,
  height: 1080,
  duration: null,
};

const MP4_BYTES = Buffer.from("the transcoded mp4, as far as this test cares");

const POSTER_BYTES = Buffer.from("jpeg-still", "utf8");

/**
 * A stub of the three subprocess calls.
 *
 * `transcode` and `poster` WRITE their output file, because the job reads both
 * back — a stub that only recorded the call would let a missing `readFile`
 * pass.
 */
function stubTools(input: {
  source: VideoProbe | Error;
  produced?: VideoProbe;
  output?: Buffer;
  transcodeError?: Error;
  posterError?: Error;
  onPlan?: (plan: string) => void;
  onPoster?: (seekSeconds: number) => void;
}): MediaTools {
  return {
    async probe(path) {
      if (path.endsWith("output.mp4")) return input.produced ?? PRODUCED;
      if (input.source instanceof Error) throw input.source;
      return input.source;
    },
    async transcode(_input, output, plan) {
      input.onPlan?.(plan);
      if (input.transcodeError) throw input.transcodeError;
      await writeFile(output, input.output ?? MP4_BYTES);
    },
    async poster(_input, output, seekSeconds) {
      input.onPoster?.(seekSeconds);
      if (input.posterError) throw input.posterError;
      await writeFile(output, POSTER_BYTES);
    },
  };
}

/** A `processing` row whose ORIGINAL bytes are at the staging key. */
async function seedStaged(
  input: {
    bytes?: Buffer;
    extension?: string;
    contentType?: string;
    /** Defaults to this file's group. A DM attachment declares its conversation. */
    scope?: { type: string; id: number };
  } = {},
): Promise<{ id: number; sha1: string; key: string; bytes: Buffer }> {
  const extension = input.extension ?? "mov";
  const bytes = input.bytes ?? Buffer.from(`kildefil-${uniq("b")}`, "utf8");
  const sha1 = createHash("sha1").update(bytes).update(uniq("salt")).digest("hex");
  const contentType = input.contentType ?? "video/quicktime";
  const key = stagingKey(sha1, extension);
  await uploadStore().put(key, bytes, contentType);
  const scope = input.scope ?? { type: "group", id: group.id };

  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, scope_type, scope_id, status)
    VALUES (${owner.id}, ${sha1}, ${`klip.${extension}`}, ${urlForKey(key)},
            ${extension}, ${contentType}, ${bytes.byteLength},
            ${scope.type}, ${scope.id}, 'processing')
    RETURNING id`;
  return { id: Number(rows[0]!.id), sha1, key, bytes };
}

interface Row {
  sha1: string;
  url: string;
  extension: string | null;
  content_type: string | null;
  filesize: string | number;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  status: string;
}

async function rowOf(id: number): Promise<Row> {
  const rows = await admin<Row[]>`
    SELECT sha1, url, extension, content_type, filesize, width, height,
           duration_seconds, status
    FROM uploads WHERE id = ${id}`;
  return rows[0]!;
}

/** How many of this job's scratch directories are lying about. */
async function scratchDirs(): Promise<number> {
  const entries = await readdir(tmpdir());
  return entries.filter((n) => n.startsWith("theta-transcode-")).length;
}

/** One sample of this process's registry, or 0 when the series is absent. */
async function sample(name: string, labels: Record<string, string>): Promise<number> {
  for (const line of (await registry.metrics()).split("\n")) {
    if (!line.startsWith(`${name}{`)) continue;
    if (Object.entries(labels).every(([k, v]) => line.includes(`${k}="${v}"`))) {
      return Number(line.slice(line.lastIndexOf(" ") + 1));
    }
  }
  return 0;
}

// the multipart

async function upload(file: { filename: string; bytes: Buffer }) {
  const boundary = "----thetaTranscodeBoundary";
  const parts = [
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${file.filename}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`,
    ),
    file.bytes,
    Buffer.from(
      `\r\n--${boundary}\r\n` +
        `Content-Disposition: form-data; name="scope"\r\n\r\n` +
        `${JSON.stringify({ type: "group", id: group.id })}\r\n` +
        `--${boundary}--\r\n`,
    ),
  ];
  return app.inject({
    method: "POST",
    url: "/api/v1/uploads",
    headers: {
      ...CLIENT,
      cookie: cookies[owner.id]!,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": uniq("key"),
    },
    payload: Buffer.concat(parts),
  });
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  owner = await createUser({ name: "Optager" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("video") });
  await createMembership(owner.id, group.id);
  cookies[owner.id] = await signIn(owner.id);
  setJobQueue(queue);
});

afterAll(async () => {
  setJobQueue(new SilentQueue());
  await app.close();
  await closeFactories();
});

beforeEach(() => queue.clear());

describe("planFor — do not transcode what is already fine (§3.1)", () => {
  it("remuxes the common Android upload: h264/aac, 8-bit, inside 1080p", () => {
    expect(planFor(ALREADY_FINE)).toBe("remux");
  });

  it("remuxes a silent clip — no audio stream is normal, not a fault", () => {
    expect(planFor({ ...ALREADY_FINE, audioCodec: null })).toBe("remux");
  });

  it("re-encodes HEVC, which is the whole of OSO-437", () => {
    expect(planFor(HEVC_MOV)).toBe("encode");
  });

  /**
   * THE EASY ONE TO MISS. The codec string still says `h264`, so a check on
   * codec alone would copy a file Safari plays and nothing else does.
   */
  it("re-encodes 10-bit h264 — the codec name alone does not clear it", () => {
    expect(planFor({ ...ALREADY_FINE, pixelFormat: "yuv420p10le" })).toBe(
      "encode",
    );
  });

  it("re-encodes a High 4:2:2 profile", () => {
    expect(planFor({ ...ALREADY_FINE, videoProfile: "High 4:2:2" })).toBe(
      "encode",
    );
  });

  it("re-encodes anything wider than the D5 cap", () => {
    expect(planFor({ ...ALREADY_FINE, width: 3840, height: 2160 })).toBe(
      "encode",
    );
    // …and leaves a PORTRAIT 1080x1920 alone, because the cap is on the width,
    // which is the dimension `scale='min(1920,iw)'` actually caps.
    expect(planFor({ ...ALREADY_FINE, width: 1080, height: 1920 })).toBe(
      "remux",
    );
  });

  it("re-encodes a webm, whose container an MP4 muxer cannot take", () => {
    expect(
      planFor({ ...ALREADY_FINE, container: ["matroska", "webm"], videoCodec: "vp9" }),
    ).toBe("encode");
  });

  it("re-encodes h264 with mp3 audio", () => {
    expect(planFor({ ...ALREADY_FINE, audioCodec: "mp3" })).toBe("encode");
  });
});

describe("ffmpegArgs — the two commands, §3.1", () => {
  it("copies streams and moves the moov atom for a remux", () => {
    const args = ffmpegArgs("/in.mp4", "/out.mp4", "remux");
    expect(args.join(" ")).toBe(
      "-nostdin -y -i /in.mp4 -map_metadata:g -1 -c copy -movflags +faststart /out.mp4",
    );
  });

  it("caps at 1080p, targets H.264 High + AAC, and stays cheap", () => {
    const args = ffmpegArgs("/in.mov", "/out.mp4", "encode");
    const line = args.join(" ");
    // Both edges even: `-2` alone evens the height and left a 743 px source
    // odd, which libx264 refuses (prod upload 282).
    expect(line).toContain("scale='trunc(min(1920,iw)/2)*2':-2");
    expect(line).toContain("-c:v libx264");
    expect(line).toContain("-profile:v high");
    expect(line).toContain("-preset veryfast");
    expect(line).toContain("-crf 23");
    // Safari plays 10-bit HDR and nothing else does.
    expect(line).toContain("-pix_fmt yuv420p");
    expect(line).toContain("-c:a aac");
    expect(line).toContain("-movflags +faststart");
    // OSO-1450: one video at a time on the worker's whole CPU budget.
    expect(line).toContain("-threads 6");
    expect(line).toContain("-filter_threads 6");
    // The decoder too, before `-i`: a pod sees the node's cores, not its limit.
    expect(line).toContain("-threads 6 -i /in.mov");
    // The `?` is load-bearing: without it a silent clip fails the whole job.
    expect(args).toContain("0:a:0?");
    // A phone's filming location is a file tag, and ffmpeg copies those.
    expect(line).toContain("-map_metadata:g -1");
    // An SDR encode is not tone-mapped: only HDR clips pay for that.
    expect(line).not.toContain("tonemap");
  });

  it("takes its thread count from the caller (TRANSCODE_THREADS by default)", () => {
    const line = ffmpegArgs("/in.mov", "/out.mp4", "encode", 3).join(" ");
    expect(line).toContain("-threads 3");
    expect(line).toContain("-filter_threads 3");
  });

  it("tone-maps HDR to 8-bit BT.709, after the width cap, and tags the result", () => {
    const line = ffmpegArgs("/in.mov", "/out.mp4", "tonemap").join(" ");
    expect(line).toMatch(
      /scale='trunc\(min\(1920,iw\)\/2\)\*2':-2:flags=lanczos,zscale=.*t=linear.*tonemap=tonemap=hable.*format=yuv420p/,
    );
    expect(line).toContain("-color_primaries bt709 -color_trc bt709 -colorspace bt709");
    expect(line).toContain("-c:v libx264");
  });
});

describe("audio ffmpeg cannot decode (iPhone spatial audio)", () => {
  // 27 videos refused 2026-12-06..13: "Decoder (codec none) not found for
  // input stream #0:1", an APAC track beside the picture.
  it("maps the decodable audio stream by its index", () => {
    const args = ffmpegArgs("/in.mov", "/out.mp4", "encode", 6, {
      ...HEVC_MOV,
      audioCodec: "aac",
      audioStream: 2,
      undecodableAudio: true,
    });
    const line = args.join(" ");
    expect(line).toContain("-map 0:v:0 -map 0:2 ");
    expect(args).not.toContain("0:a:0?");
  });

  it("keeps the picture without sound when no audio stream decodes", () => {
    const args = ffmpegArgs("/in.mov", "/out.mp4", "encode", 6, {
      ...HEVC_MOV,
      audioCodec: null,
      audioStream: null,
      undecodableAudio: true,
    });
    expect(args.filter((a) => a === "-map")).toHaveLength(1);
    expect(args).not.toContain("0:a:0?");
  });

  it("maps 0:a:0? for a probe that names no stream", () => {
    expect(ffmpegArgs("/in.mov", "/out.mp4", "encode", 6, HEVC_MOV)).toContain("0:a:0?");
  });

  it("never remuxes a file with such a stream: a copy would keep the track nothing plays", () => {
    expect(planFor({ ...ALREADY_FINE, undecodableAudio: true })).toBe("encode");
    expect(planFor({ ...ALREADY_FINE, undecodableAudio: false })).toBe("remux");
  });
});

describe("planFor — HDR is never remuxed (OSO-1450, decision 9)", () => {
  it("tone-maps HLG, even in an otherwise remuxable 8-bit H.264 MP4", () => {
    // The HLG-on-8-bit file Bunny served washed out (OSO-1157): a remux would
    // have copied the tags and the picture.
    expect(planFor({ ...ALREADY_FINE, colorTransfer: "arib-std-b67" })).toBe("tonemap");
  });

  it("tone-maps PQ", () => {
    expect(planFor({ ...HEVC_MOV, colorTransfer: "smpte2084" })).toBe("tonemap");
  });

  it("does not tone-map SDR in BT.2020 primaries: the transfer decides (review B3)", () => {
    // Through hable it came out far darker (mean luma 125 -> 59).
    expect(planFor({ ...HEVC_MOV, colorPrimaries: "bt2020", colorTransfer: "bt2020-10" })).toBe(
      "encode",
    );
    expect(planFor({ ...ALREADY_FINE, colorPrimaries: "bt2020" })).toBe("remux");
  });

  it("names zscale's input from the probe, defaulting what a clip leaves untagged", () => {
    const line = ffmpegArgs("/in.mov", "/out.mp4", "tonemap", 6, {
      ...HEVC_MOV,
      colorTransfer: "arib-std-b67",
      colorPrimaries: "unknown",
      colorSpace: "unknown",
    }).join(" ");
    expect(line).toContain("zscale=tin=arib-std-b67:pin=bt2020:min=bt2020nc:rin=tv:t=linear:p=bt2020");
    expect(line).toContain("zscale=tin=linear:pin=bt2020:p=bt709");
  });

  it("falls back to bt2020nc for a constant-luminance matrix, which zimg cannot read with HLG/PQ", () => {
    const line = ffmpegArgs("/in.mov", "/out.mp4", "tonemap", 6, {
      ...HEVC_MOV,
      colorTransfer: "smpte2084",
      colorPrimaries: "bt2020",
      colorSpace: "bt2020c",
    }).join(" ");
    expect(line).toContain("zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:");
  });

  it("leaves SDR on the fast paths", () => {
    expect(planFor({ ...ALREADY_FINE, colorTransfer: "bt709", colorPrimaries: "bt709" })).toBe("remux");
    expect(planFor({ ...HEVC_MOV, colorTransfer: "bt709" })).toBe("encode");
  });
});

describe("POST /uploads — the two things the seam flip drags with it (§3.2)", () => {
  it("stages a video, answers processing, and enqueues after the COMMIT", async () => {
    const res = await upload({
      filename: "ferie.mov",
      bytes: Buffer.from("not a real quicktime file, and nothing reads it here"),
    });

    expect(res.statusCode).toBe(201);
    const body = res.json().data;
    expect(body.status).toBe("processing");

    const row = await rowOf(body.id);
    // The member's original is NOT at the canonical address of the bytes we
    // serve, because the job is about to put a different file there.
    expect(row.url).toMatch(/^\/uploads\/default\/staging\/1X\//);
    // Per upload since OSO-1450: the sha1 plus the quarantine token.
    expect(await uploadStore().exists(keyForUrl(row.url)!)).toBe(true);
    expect(await uploadStore().exists(originalKey(row.sha1, "mov"))).toBe(false);

    expect(queue.jobs).toHaveLength(1);
    const job = queue.jobs[0]!;
    expect(job.queue).toBe(QUEUES.transcode);
    expect(job.data).toEqual({ uploadId: body.id });
    // §3.3: not the default 3. Every retry is minutes of CPU.
    expect(job.options?.retryLimit).toBe(2);
    // OSO-1450: past pg-boss's 15-minute default, or a 4 GB encode is
    // handed out a second time while the first is still running.
    expect(job.options?.expireInSeconds).toBe(TRANSCODE_EXPIRE_SECONDS);
    // The assertion this whole class exists for.
    expect(job.rowVisible).toBe(true);
  });

  it("leaves an image alone: original key, ready, nothing enqueued", async () => {
    const png = await sharp({
      create: {
        width: 8,
        height: 8,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png()
      .toBuffer();

    const res = await upload({ filename: "billede.png", bytes: png });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.status).toBe("ready");

    const row = await rowOf(res.json().data.id);
    expect(row.url).toMatch(/^\/uploads\/default\/original\/1X\//);
    expect(queue.jobs).toHaveLength(0);
  });
});

describe("runTranscodeJob — the happy paths", () => {
  it("rewrites the row to describe the MP4, and drops the staging object", async () => {
    const staged = await seedStaged();
    const before = await scratchDirs();

    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV }),
    );

    expect(result).toEqual({ outcome: "ready", plan: "encode" });

    const row = await rowOf(staged.id);
    const sha1 = createHash("sha1").update(MP4_BYTES).digest("hex");
    expect(row.status).toBe("ready");
    expect(row.sha1).toBe(sha1);
    expect(row.url).toBe(urlForKey(originalKey(sha1, "mp4")));
    expect(row.extension).toBe("mp4");
    expect(row.content_type).toBe("video/mp4");
    expect(Number(row.filesize)).toBe(MP4_BYTES.byteLength);
    // Read off the OUTPUT, not inferred from the source.
    expect(row.width).toBe(PRODUCED.width);
    expect(row.height).toBe(PRODUCED.height);
    // ffprobe would not say (`PRODUCED.duration` is null), so neither do we.
    expect(row.duration_seconds).toBeNull();

    expect(await uploadStore().exists(originalKey(sha1, "mp4"))).toBe(true);
    // The still, beside the MP4 and keyed on the SAME sha1, so it moves with
    // the row. (Its `image/jpeg` is asserted where it is observable — the
    // directory driver these tests run on discards content types on `put`
    // (`store.ts:277`), and the route hard-codes the poster's anyway:
    // test/media.test.ts "serves the job-written still as image/jpeg".)
    const poster = await uploadStore().get(posterKey(sha1));
    expect((await bufferOf(poster!.body)).equals(POSTER_BYTES)).toBe(true);
    // OSO-1450 decision 5: the member's original is KEPT, moved out of
    // staging to the row's private source key, byte for byte.
    expect(await uploadStore().exists(staged.key)).toBe(false);
    const kept = await uploadStore().get(sourceKey(staged.id));
    expect((await bufferOf(kept!.body)).equals(staged.bytes)).toBe(true);
    // Per-job scratch, removed in a `finally`. Two replicas is a supported
    // configuration and a fixed path is what would unsupport it.
    expect(await scratchDirs()).toBe(before);
  });

  it("stores the produced file's length in whole seconds (OSO-1158)", async () => {
    const staged = await seedStaged();
    await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV, produced: { ...PRODUCED, duration: 82.6 } }),
    );
    expect((await rowOf(staged.id)).duration_seconds).toBe(83);
  });

  it("takes the cheap branch when the source is already H.264", async () => {
    const staged = await seedStaged({ extension: "mp4", contentType: "video/mp4" });
    const plans: string[] = [];

    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: ALREADY_FINE, onPlan: (p) => plans.push(p) }),
    );

    expect(result.plan).toBe("remux");
    expect(plans).toEqual(["remux"]);
    expect((await rowOf(staged.id)).status).toBe("ready");
  });

  /**
   * The correction to §3 this slice had to make. `webm` is on
   * `VIDEO_EXTENSIONS` and is also what `MediaRecorder` produces for the voice
   * memo in `FeedbackButton.tsx`; refusing it — which is what the design as
   * written does — deletes a working feature's bytes. The probe decides.
   */
  // …and files it as the sound it is (Thea, 2026-12-01: a browser recording
  // showed as a black video): `.weba`, `audio/webm`, what `attachmentKindFor` calls audio.
  it("promotes an audio-only webm unchanged instead of refusing it, as a .weba sound", async () => {
    const bytes = Buffer.from("en stemmebesked, ingen billeder");
    const staged = await seedStaged({
      bytes,
      extension: "webm",
      contentType: "audio/webm",
    });

    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({
        source: {
          container: ["matroska", "webm"],
          videoCodec: null,
          videoProfile: null,
          pixelFormat: null,
          audioCodec: "opus",
          width: null,
          height: null,
          duration: 4.2,
        },
      }),
    );

    expect(result).toEqual({ outcome: "ready", plan: "passthrough" });

    const row = await rowOf(staged.id);
    expect(row.status).toBe("ready");
    expect(row.sha1).toBe(staged.sha1);
    expect(row.extension).toBe("weba");
    expect(row.content_type).toBe("audio/webm");
    // Moved onto the canonical address, and out of a prefix that means
    // "a job is about to replace this".
    expect(row.url).toBe(urlForKey(originalKey(staged.sha1, "weba")));
    expect(await uploadStore().exists(originalKey(staged.sha1, "weba"))).toBe(true);
    expect(await uploadStore().exists(staged.key)).toBe(false);
  });

  it("serves a promoted memo with the immutable caching of any original (review N7)", async () => {
    const staged = await seedStaged({ extension: "webm", contentType: "audio/webm" });
    const store = uploadStore();
    const original = store.putStream.bind(store);
    const calls: { key: string; immutable: boolean }[] = [];
    store.putStream = (key, body, contentType, options) => {
      calls.push({ key, immutable: options?.immutable === true });
      return original(key, body, contentType, options);
    };
    try {
      await runTranscodeJob(
        { uploadId: staged.id },
        stubTools({
          source: { ...ALREADY_FINE, container: ["matroska", "webm"], videoCodec: null, audioCodec: "opus" },
        }),
      );
    } finally {
      store.putStream = original;
    }
    // Not a store-side move, which would keep the quarantine's `no-store`.
    expect(calls).toEqual([{ key: originalKey(staged.sha1, "weba"), immutable: true }]);
  });

  it("seeks 1 s for the poster, and 0 s for a clip shorter than that", async () => {
    const seeks: number[] = [];
    const a = await seedStaged();
    await runTranscodeJob(
      { uploadId: a.id },
      stubTools({ source: { ...HEVC_MOV, duration: 12.4 }, onPoster: (s) => seeks.push(s) }),
    );
    const b = await seedStaged();
    await runTranscodeJob(
      { uploadId: b.id },
      stubTools({ source: { ...HEVC_MOV, duration: 0.6 }, onPoster: (s) => seeks.push(s) }),
    );
    expect(seeks).toEqual([1, 0]);
  });

  it("a poster that fails does not fail the video — the still is optional", async () => {
    const staged = await seedStaged();
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({
        source: HEVC_MOV,
        // Its OWN output bytes, so the poster key below is this test's alone:
        // the key is the sha1 of the MP4, and every other test in this file
        // that stores one produces the identical `MP4_BYTES`.
        output: Buffer.from(`ingen plakat til denne ${uniq("mp4")}`),
        posterError: new Error("ffmpeg: no frame"),
      }),
    );
    expect(result).toEqual({ outcome: "ready", plan: "encode" });
    const row = await rowOf(staged.id);
    expect(row.status).toBe("ready");
    expect(await uploadStore().exists(posterKey(row.sha1))).toBe(false);
  });

  it("writes no poster for an audio-only passthrough", async () => {
    const staged = await seedStaged({
      bytes: Buffer.from("en stemmebesked, ingen billeder"),
      extension: "webm",
      contentType: "audio/webm",
    });
    let posterCalls = 0;
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({
        source: {
          container: ["matroska", "webm"],
          videoCodec: null, videoProfile: null, pixelFormat: null,
          audioCodec: "opus", width: null, height: null, duration: 4.2,
        },
        onPoster: () => { posterCalls += 1; },
      }),
    );
    expect(result).toEqual({ outcome: "ready", plan: "passthrough" });
    expect(posterCalls).toBe(0);
    expect(await uploadStore().exists(posterKey(staged.sha1))).toBe(false);
  });
});

describe("runTranscodeJob — the file is the problem (§3.5, D3)", () => {
  it("refuses a file ffprobe cannot read, and does not retry", async () => {
    const staged = await seedStaged();
    const before = await scratchDirs();

    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: new TranscodeRefused("ffprobe exited 1") }),
    );

    expect(result.outcome).toBe("failed");
    expect((await rowOf(staged.id)).status).toBe("failed");
    // The bytes go too — the reaper collects rows, something has to collect
    // bytes, and the job that knows they are worthless is the cheapest place.
    expect(await uploadStore().exists(staged.key)).toBe(false);
    expect(await scratchDirs()).toBe(before);
  });

  it("refuses a file with neither a video nor an audio stream", async () => {
    const staged = await seedStaged();
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({
        source: {
          container: ["mov"],
          videoCodec: null,
          videoProfile: null,
          pixelFormat: null,
          audioCodec: null,
          width: null,
          height: null,
          duration: null,
        },
      }),
    );
    expect(result.outcome).toBe("failed");
    expect((await rowOf(staged.id)).status).toBe("failed");
  });

  it("refuses when ffmpeg itself exits non-zero", async () => {
    const staged = await seedStaged();
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({
        source: HEVC_MOV,
        transcodeError: new TranscodeRefused("ffmpeg exited 1: Invalid data"),
      }),
    );
    expect(result.outcome).toBe("failed");
    expect((await rowOf(staged.id)).status).toBe("failed");
  });

  it("refuses when the staging object is gone", async () => {
    const staged = await seedStaged();
    await uploadStore().delete(staged.key);
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: ALREADY_FINE }),
    );
    expect(result.outcome).toBe("failed");
    expect((await rowOf(staged.id)).status).toBe("failed");
  });

  it("refuses an empty output rather than storing a zero-byte video", async () => {
    const staged = await seedStaged();
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV, output: Buffer.alloc(0) }),
    );
    expect(result.outcome).toBe("failed");
    expect((await rowOf(staged.id)).status).toBe("failed");
  });

  it("keeps no original of a refused file, and counts it as refused", async () => {
    const before = await sample("theta_video_outcomes_total", { host: "local", outcome: "refused" });
    const staged = await seedStaged();
    await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV, transcodeError: new TranscodeRefused("nope") }),
    );
    expect(await uploadStore().exists(sourceKey(staged.id))).toBe(false);
    expect(await uploadStore().exists(staged.key)).toBe(false);
    expect(await sample("theta_video_outcomes_total", { host: "local", outcome: "refused" })).toBe(
      before + 1,
    );
  });
});

describe("the kept original and the metrics (OSO-1450)", () => {
  it("counts a ready video once and times it from the upload being stored", async () => {
    const ready = { host: "local", outcome: "ready" };
    const before = await sample("theta_video_outcomes_total", ready);
    const timed = await sample("theta_video_ready_seconds_count", { host: "local" });
    const slow = await sample("theta_video_ready_seconds_bucket", { host: "local", le: "60" });
    const staged = await seedStaged();
    await admin`UPDATE uploads SET created_at = now() - interval '2 minutes' WHERE id = ${staged.id}`;

    await runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV }));
    // A redelivery is `skipped: "gone"` and must not count again.
    await runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV }));

    expect(await sample("theta_video_outcomes_total", ready)).toBe(before + 1);
    expect(await sample("theta_video_ready_seconds_count", { host: "local" })).toBe(timed + 1);
    // Two minutes old: past the 60 s bucket.
    expect(await sample("theta_video_ready_seconds_bucket", { host: "local", le: "60" })).toBe(slow);
  });

  it("throws, leaving the row and its staging object, when the original cannot be kept", async () => {
    const staged = await seedStaged();
    const store = uploadStore();
    const original = store.move.bind(store);
    store.move = async () => {
      throw new Error("store down");
    };
    try {
      await expect(
        runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV })),
      ).rejects.toThrow("store down");
    } finally {
      store.move = original;
    }
    // The box's problem: pg-boss retries with everything still in place.
    expect((await rowOf(staged.id)).status).toBe("processing");
    expect(await store.exists(staged.key)).toBe(true);
  });

  it("runs without the queue or a row change, from a file on disk (the stage 4 shape)", async () => {
    const staged = await seedStaged();
    const dir = await mkdtemp(join(tmpdir(), "theta-process-"));
    try {
      const source = join(dir, "bunny-original.mov");
      const bytes = Buffer.from("a Bunny original, downloaded");
      await writeFile(source, bytes);

      const done = await processVideoFile({
        uploadId: staged.id,
        sourcePath: source,
        scratch: dir,
        tools: stubTools({ source: HEVC_MOV, produced: { ...PRODUCED, duration: 12.4 } }),
      });

      const sha1 = createHash("sha1").update(MP4_BYTES).digest("hex");
      expect(done.plan).toBe("encode");
      expect(done.media).toMatchObject({
        sha1,
        url: urlForKey(originalKey(sha1, "mp4")),
        extension: "mp4",
        filesize: MP4_BYTES.byteLength,
        durationSeconds: 12,
      });
      expect(await uploadStore().exists(originalKey(sha1, "mp4"))).toBe(true);
      // Uploaded from the disk, since nothing in the store held it.
      const kept = await uploadStore().get(sourceKey(staged.id));
      expect((await bufferOf(kept!.body)).equals(bytes)).toBe(true);
      // It decides nothing about the row.
      expect((await rowOf(staged.id)).status).toBe("processing");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("measures what the jobs have on disk, for the /tmp alert", async () => {
    // A private TMPDIR: other files' jobs come and go in the real one.
    const root = await mkdtemp(join(tmpdir(), "theta-scratch-root-"));
    try {
      const job = join(root, "theta-transcode-abc");
      await mkdir(job);
      await writeFile(join(job, "input.mov"), Buffer.alloc(4096));
      await writeFile(join(job, "output.mp4"), Buffer.alloc(1000));
      await writeFile(join(root, "something-else"), Buffer.alloc(99));
      expect(await scratchBytes(root)).toBe(5096);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports how long the oldest video has waited on OUR processing, for the alerts", async () => {
    const staged = await seedStaged();
    await admin`UPDATE uploads SET created_at = now() - interval '3 hours' WHERE id = ${staged.id}`;
    // Older, and not ours to wait on (review B5): a Bunny row (an abandoned
    // one sits at processing for a day) and a TUS row still receiving bytes.
    const bunny = await seedStaged();
    const tus = await seedStaged();
    await admin`UPDATE uploads SET host = 'bunny', external_id = 'guid-x',
                       created_at = now() - interval '5 hours' WHERE id = ${bunny.id}`;
    await admin`UPDATE uploads SET external_id = 'tus:abc',
                       created_at = now() - interval '5 hours' WHERE id = ${tus.id}`;
    const age = await withData(ANONYMOUS, (ctx) => uploadsRepo.oldestProcessingAge(ctx));
    expect(age).toBeGreaterThanOrEqual(3 * 3600);
    expect(age).toBeLessThan(4 * 3600);
    await admin`UPDATE uploads SET status = 'failed' WHERE id IN (${staged.id}, ${bunny.id}, ${tus.id})`;
  });

  it("has every outcome series from the start, so the first failure is an increase (review B4)", async () => {
    // Nothing in this file settles a Bunny row as refused; the series is
    // still there, at 0, for increase() to measure from.
    const text = await registry.metrics();
    expect(text).toMatch(/^theta_video_outcomes_total\{[^}]*host="bunny"[^}]*outcome="refused"[^}]*\} 0$/m);
  });

  it("finishes a retry whose original was already kept, instead of failing a good video (review B2)", async () => {
    const staged = await seedStaged();
    const dir = await mkdtemp(join(tmpdir(), "theta-retry-"));
    try {
      // The first run got as far as keeping the original, then lost its
      // database before the row was written.
      const source = join(dir, "input.mov");
      await writeFile(source, staged.bytes);
      await processVideoFile({
        uploadId: staged.id,
        sourcePath: source,
        scratch: dir,
        storedSourceKey: staged.key,
        tools: stubTools({ source: HEVC_MOV }),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    expect(await uploadStore().exists(staged.key)).toBe(false);

    const retry = await runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV }));
    expect(retry.outcome).toBe("ready");
    expect((await rowOf(staged.id)).status).toBe("ready");
    const kept = await uploadStore().get(sourceKey(staged.id));
    expect((await bufferOf(kept!.body)).equals(staged.bytes)).toBe(true);
  });

  it("counts a lost staging object as our failure, not the file's (review N4)", async () => {
    const failed = { host: "local", outcome: "failed" };
    const before = await sample("theta_video_outcomes_total", failed);
    const staged = await seedStaged();
    await uploadStore().delete(staged.key);
    const result = await runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV }));
    expect(result.outcome).toBe("failed");
    expect(await sample("theta_video_outcomes_total", failed)).toBe(before + 1);
  });
});

describe("runTranscodeJob — the box is the problem, so pg-boss retries", () => {
  /**
   * THE ONE THAT DECIDES WHETHER A DEPLOY DESTROYS UPLOADS. ffmpeg missing,
   * the store unreachable, the database restarting: none of that is a property
   * of the file, so the row must be left exactly as it is and the job must
   * THROW. Marking it `failed` here would refuse a perfectly good video
   * because a unit was mid-restart, and the member would be told their file is
   * broken.
   */
  it("throws and leaves the row processing when ffmpeg is not installed", async () => {
    const staged = await seedStaged();
    const before = await scratchDirs();
    const enoent = Object.assign(new Error("spawn ffmpeg ENOENT"), {
      code: "ENOENT",
    });

    await expect(
      runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV, transcodeError: enoent })),
    ).rejects.toThrow(/ENOENT/);

    expect((await rowOf(staged.id)).status).toBe("processing");
    // The bytes are still there, so the retry has something to work with.
    expect(await uploadStore().exists(staged.key)).toBe(true);
    // …and the scratch directory is gone anyway, because it is a `finally`.
    expect(await scratchDirs()).toBe(before);
  });
});

describe("runTranscodeJob — idempotent by a database predicate (§3.3)", () => {
  it("does nothing for a row that no longer exists", async () => {
    expect(
      await runTranscodeJob({ uploadId: 987_654_321 }, stubTools({ source: HEVC_MOV })),
    ).toEqual({ skipped: "gone" });
  });

  it("does nothing for a row that is already ready, and never spawns", async () => {
    const staged = await seedStaged();
    await admin`UPDATE uploads SET status = 'ready' WHERE id = ${staged.id}`;

    let spawned = false;
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      {
        async probe() {
          spawned = true;
          return ALREADY_FINE;
        },
        async transcode() {
          spawned = true;
        },
        async poster() {
          spawned = true;
        },
      },
    );

    expect(result).toEqual({ skipped: "gone" });
    expect(spawned).toBe(false);
  });

  it("is harmless the second time — the retry changes nothing", async () => {
    const staged = await seedStaged();
    const first = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV }),
    );
    const after = await rowOf(staged.id);

    const second = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV }),
    );

    expect(first.outcome).toBe("ready");
    expect(second).toEqual({ skipped: "gone" });
    expect(await rowOf(staged.id)).toEqual(after);
  });

  it("refuses a payload that is not an upload id", async () => {
    await expect(runTranscodeJob({}, stubTools({ source: HEVC_MOV }))).rejects.toThrow();
  });
});

describe("end to end, with the codec stubbed out", () => {
  /**
   * What the composer sees, in order: upload → `processing` → the job runs →
   * `ready`, with a url that now names an MP4. The polling itself is
   * `useAttachments` — and OSO-490 reverses D1, so the composer no longer
   * waits for this to finish before the member may press Slå op. The state
   * machine it walks is unchanged; what happens to the POST while it walks is
   * the block below.
   */
  it("carries one upload from processing to a playable ready row", async () => {
    const res = await upload({
      filename: "fest.mov",
      bytes: Buffer.from("iphone bytes, high efficiency, unplayable on desktop"),
    });
    const id = res.json().data.id as number;
    expect(res.json().data.status).toBe("processing");

    const read = () =>
      app.inject({
        method: "GET",
        url: `/api/v1/uploads/${id}`,
        headers: { ...CLIENT, cookie: cookies[owner.id]! },
      });

    expect((await read()).json().data.status).toBe("processing");

    const job = queue.jobs.find((j) => j.queue === QUEUES.transcode)!;
    await runTranscodeJob(job.data, stubTools({ source: HEVC_MOV }));

    expect((await read()).json().data.status).toBe("ready");
    expect((await rowOf(id)).extension).toBe("mp4");
  });
});

/**
 * `settleReferrers` — the post catches up with its video (OSO-490 §3)
 *
 * The member pressed Slå op while the encode was still running, so there is a
 * row nobody but them can see. Every assertion here is about the moment that
 * stops being true — or about the moment it must NOT stop being true, which is
 * the half that would be invisible in production: a post published while its
 * second video is still encoding shows a player pointing at bytes that are
 * about to be replaced.
 */

/** A post by `owner`, carrying these uploads. Returns its id. */
async function postWith(uploadIds: number[]): Promise<number> {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/groups/${group.slug}/posts`,
    headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": uniq("key") },
    payload: {
      bodyMarkdown: "se lige her",
      attachments: uploadIds.map((uploadId) => ({ uploadId })),
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

async function publishedAtOf(postId: number): Promise<Date | null> {
  const rows = await admin<{ published_at: Date | null }[]>`
    SELECT published_at FROM posts WHERE id = ${postId}`;
  return rows[0]?.published_at ?? null;
}

/** How many `media_failed` (1021) notifications this user has. */
async function mediaFailedCount(userId: number): Promise<number> {
  const rows = await admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM notifications
     WHERE user_id = ${userId} AND notification_type = 1021`;
  return rows[0]!.n;
}

describe("settleReferrers — ready", () => {
  it("publishes the post that was waiting, and dates it from now", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    expect(await publishedAtOf(postId)).toBeNull();

    // The post was written before the encode finished; back-date it so the
    // rewrite is measurable rather than a same-millisecond no-op.
    await admin`UPDATE posts SET created_at = now() - interval '1 hour'
                 WHERE id = ${postId}`;

    await runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV }));

    const publishedAt = await publishedAtOf(postId);
    expect(publishedAt).not.toBeNull();
    // A post that waited an hour for its video is a post from the moment it
    // appeared — otherwise it lands in the feed already stale. See publishPost.
    const rows = await admin<{ created_at: Date; bumped_at: Date }[]>`
      SELECT created_at, bumped_at FROM posts WHERE id = ${postId}`;
    expect(rows[0]!.created_at.getTime()).toBe(publishedAt!.getTime());
    expect(rows[0]!.bumped_at.getTime()).toBe(publishedAt!.getTime());
  });

  it("waits for the SECOND video before publishing a post with two", async () => {
    const first = await seedStaged();
    const second = await seedStaged();
    const postId = await postWith([first.id, second.id]);

    await runTranscodeJob({ uploadId: first.id }, stubTools({ source: HEVC_MOV }));
    // Still one to go. Publishing here would put a player in the feed pointing
    // at bytes the second job is about to replace.
    expect(await publishedAtOf(postId)).toBeNull();

    await runTranscodeJob({ uploadId: second.id }, stubTools({ source: HEVC_MOV }));
    expect(await publishedAtOf(postId)).not.toBeNull();
  });

  it("does nothing for a post the author deleted while it encoded", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${postId}`;

    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV }),
    );
    expect(result.outcome).toBe("ready");
    // §2's last bullet: nothing special happens, because the job finds no
    // unpublished referrer. Publishing it would resurrect a deleted post.
    expect(await publishedAtOf(postId)).toBeNull();
  });

  it("publishes once, however many times the job is delivered", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);

    await runTranscodeJob({ uploadId: staged.id }, stubTools({ source: HEVC_MOV }));
    const first = await publishedAtOf(postId);
    expect(first).not.toBeNull();

    // pg-boss is at-least-once. A redelivery finds the row no longer
    // `processing` and stops; even if it did not, `publishPost` claims on
    // `published_at IS NULL` and the second caller loses. NOTE the flip side:
    // that same early stop means a redelivery never re-settles anything, so a
    // settlement that threw after `finishProcessing` committed is NOT
    // recovered here — that is the repair arm's job, tested below.
    const again = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: HEVC_MOV }),
    );
    expect(again.skipped).toBe("gone");
    expect((await publishedAtOf(postId))!.getTime()).toBe(first!.getTime());
  });

  it("publishes the DM that was waiting on its attachment", async () => {
    const { uploadId, messageId } = await dmWithStaged();
    expect(await messagePublishedAtOf(messageId)).toBeNull();

    await runTranscodeJob({ uploadId }, stubTools({ source: HEVC_MOV }));
    expect(await messagePublishedAtOf(messageId)).not.toBeNull();
  });

  // Thea, 2026-12-01: a browser's voice recording, sent as `.webm`, showed as
  // a black video in the chat. Filed as a video when sent; a sound once probed.
  it("files a message's audio-only webm as a sound clip, and publishes it", async () => {
    const { uploadId, messageId } = await dmWithStaged({ extension: "webm", contentType: "video/webm" });
    await runTranscodeJob(
      { uploadId },
      stubTools({ source: { ...ALREADY_FINE, container: ["matroska", "webm"], videoCodec: null, audioCodec: "opus" } }),
    );
    const rows = await admin<{ kind: string }[]>`
      SELECT kind FROM message_attachments WHERE message_id = ${messageId}`;
    expect(rows.map((r) => r.kind)).toEqual(["audio"]);
    expect(await messagePublishedAtOf(messageId)).not.toBeNull();
  });
});

/**
 * A fresh conversation from `owner` to a new peer, with one staged video on
 * the first message the owner sends into it. The message is unpublished until
 * that upload is settled.
 */
async function dmWithStaged(file: { extension?: string; contentType?: string } = {}): Promise<{ uploadId: number; messageId: number }> {
  const peer = await createUser({ name: "Modtager" });
  await createMembership(peer.id, group.id);

  const created = await app.inject({
    method: "POST",
    url: "/api/v1/conversations",
    headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": uniq("key") },
    payload: { recipientUserIds: [peer.id], bodyMarkdown: "hej" },
  });
  expect(created.statusCode).toBe(201);
  const conversationId = created.json().data.id as number;

  const staged = await seedStaged({
    ...file,
    scope: { type: "conversation", id: conversationId },
  });
  const sent = await app.inject({
    method: "POST",
    url: `/api/v1/conversations/${conversationId}/messages`,
    headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": uniq("key") },
    payload: { bodyMarkdown: "her er klippet", attachments: [{ uploadId: staged.id }] },
  });
  expect(sent.statusCode).toBe(201);
  return { uploadId: staged.id, messageId: sent.json().data.id as number };
}

async function messagePublishedAtOf(messageId: number): Promise<Date | null> {
  const rows = await admin<{ published_at: Date | null }[]>`
    SELECT published_at FROM messages WHERE id = ${messageId}`;
  return rows[0]?.published_at ?? null;
}

describe("settleReferrers — failed", () => {
  it("keeps the post author-only and tells the author once", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    const before = await mediaFailedCount(owner.id);

    // A file the encoder cannot open: `failed`, no retry (§3.5, D3).
    const result = await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: new TranscodeRefused("ffprobe produced no readable JSON") }),
    );
    expect(result.outcome).toBe("failed");

    // Nothing is published and nothing is deleted: the author's words are
    // still theirs, and removing the attachment is what publishes the post.
    expect(await publishedAtOf(postId)).toBeNull();
    expect(await mediaFailedCount(owner.id)).toBe(before + 1);
  });

  it("links the notification at the post it is about", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    await runTranscodeJob(
      { uploadId: staged.id },
      stubTools({ source: new TranscodeRefused("no video and no audio stream") }),
    );

    const rows = await admin<{ post_id: number; actor_id: number | null }[]>`
      SELECT post_id, actor_id FROM notifications
       WHERE user_id = ${owner.id} AND notification_type = 1021
       ORDER BY created_at DESC, id DESC LIMIT 1`;
    expect(Number(rows[0]!.post_id)).toBe(postId);
    // Nobody did this, so nobody is named — and a null actor is also what
    // stops `notify()` dropping a notification whose recipient is its subject.
    expect(rows[0]!.actor_id).toBeNull();
  });

  it("keeps a DM author-only and tells its sender, the same way", async () => {
    const { uploadId, messageId } = await dmWithStaged();
    const before = await mediaFailedCount(owner.id);

    const result = await runTranscodeJob(
      { uploadId },
      stubTools({ source: new TranscodeRefused("no video and no audio stream") }),
    );
    expect(result.outcome).toBe("failed");

    expect(await messagePublishedAtOf(messageId)).toBeNull();
    expect(await mediaFailedCount(owner.id)).toBe(before + 1);
  });
});

describe("the stuck-upload sweep", () => {
  it("fails an upload that has been processing for over two hours, and says so", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    await admin`UPDATE uploads SET created_at = now() - interval '150 minutes'
                 WHERE id = ${staged.id}`;
    const before = await mediaFailedCount(owner.id);

    const result = await runReapStuckUploadsJob();
    expect(result.failed).toBeGreaterThanOrEqual(1);

    expect((await rowOf(staged.id)).status).toBe("failed");
    expect(await publishedAtOf(postId)).toBeNull();
    // The composer's five-minute timeout is gone; this is what replaced it,
    // and the author hears about it exactly as they would from a refusal.
    expect(await mediaFailedCount(owner.id)).toBe(before + 1);
  });

  it("leaves an upload that is merely slow alone", async () => {
    const staged = await seedStaged();
    // OSO-1450: ninety minutes is a 4 GB clip that queued behind another and
    // is still encoding (an hour's expiry each); it must not be declared lost
    // under its own feet. Thirty minutes used to be the line.
    await admin`UPDATE uploads SET created_at = now() - interval '90 minutes'
                 WHERE id = ${staged.id}`;

    await runReapStuckUploadsJob();
    expect((await rowOf(staged.id)).status).toBe("processing");
  });

  it("is idempotent: a second sweep finds nothing left to do", async () => {
    const staged = await seedStaged();
    await postWith([staged.id]);
    await admin`UPDATE uploads SET created_at = now() - interval '150 minutes'
                 WHERE id = ${staged.id}`;

    await runReapStuckUploadsJob();
    const after = await mediaFailedCount(owner.id);
    // `finishProcessing`'s `WHERE status = 'processing'` is what makes this a
    // fact rather than a hope — the second sweep does not see the row at all.
    const second = await runReapStuckUploadsJob();
    expect(second.failed).toBe(0);
    expect(await mediaFailedCount(owner.id)).toBe(after);
  });
});

/**
 * `finishProcessing` commits in its own transaction and `settleReferrers` runs
 * in another, so a settlement that throws — a DB hiccup, a push enqueue that
 * fails — leaves the upload `ready` and the post unpublished with nothing
 * pending. A pg-boss redelivery then stops at `skipped: "gone"` and never
 * looks at the post again. The route can produce the same orphan without any
 * error at all: it reads "still pending", the worker settles in the gap, the
 * route commits a post the worker never saw.
 *
 * The repair arm is one predicate — `published_at IS NULL` with nothing
 * pending — run on the same schedule as the sweep, and it is the invariant
 * in `publish-invariant.test.ts` restated as a job: a row in that state is
 * always a row that should have been published.
 */
describe("the repair arm — an orphaned row is published on the next sweep", () => {
  /** A post whose upload is `ready` but whose settlement never happened. */
  async function orphanPost(): Promise<number> {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    await admin`UPDATE uploads SET status = 'ready' WHERE id = ${staged.id}`;
    expect(await publishedAtOf(postId)).toBeNull();
    return postId;
  }

  it("publishes a post whose transcode finished but whose settlement was lost", async () => {
    const postId = await orphanPost();
    const result = await runRepairUnpublishedJob();
    expect(result.published).toBeGreaterThanOrEqual(1);
    expect(await publishedAtOf(postId)).not.toBeNull();
  });

  it("runs from the sweep's handler, after the sweep", async () => {
    const postId = await orphanPost();
    await HANDLERS[QUEUES.reapStuckUploads]({});
    expect(await publishedAtOf(postId)).not.toBeNull();
  });

  it("leaves a post that is genuinely still waiting alone", async () => {
    const staged = await seedStaged();
    const postId = await postWith([staged.id]);
    await runRepairUnpublishedJob();
    expect(await publishedAtOf(postId)).toBeNull();
    expect((await rowOf(staged.id)).status).toBe("processing");
  });

  it("keeps the moderation hold and notifies nobody about a held post", async () => {
    const postId = await orphanPost();
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${postId}`;

    await runRepairUnpublishedJob();
    expect(await publishedAtOf(postId)).not.toBeNull();
    const rows = await admin<{ hidden_at: Date | null; n: number }[]>`
      SELECT p.hidden_at,
             (SELECT count(*)::int FROM notifications n WHERE n.post_id = p.id) AS n
        FROM posts p WHERE p.id = ${postId}`;
    expect(rows[0]!.hidden_at).not.toBeNull();
    expect(rows[0]!.n).toBe(0);
  });

  it("repairs a DM the same way", async () => {
    const { uploadId, messageId } = await dmWithStaged();
    await admin`UPDATE uploads SET status = 'ready' WHERE id = ${uploadId}`;
    expect(await messagePublishedAtOf(messageId)).toBeNull();

    await runRepairUnpublishedJob();
    expect(await messagePublishedAtOf(messageId)).not.toBeNull();
  });

  it("is idempotent: the next run publishes nothing again", async () => {
    const postId = await orphanPost();
    await runRepairUnpublishedJob();
    const stamped = await publishedAtOf(postId);
    const again = await runRepairUnpublishedJob();
    expect(again.published).toBe(0);
    expect((await publishedAtOf(postId))!.getTime()).toBe(stamped!.getTime());
  });
});
