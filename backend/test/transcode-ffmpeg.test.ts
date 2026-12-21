import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ffmpegArgs,
  ffmpegTools,
  planFor,
} from "../src/modules/uploads/transcode.ts";

/**
 * THE ONLY TESTS THAT NEED THE BINARY — and they say so when they skip
 *
 * Everything about the transcode job that can be tested without ffmpeg is
 * tested without it, in `test/transcode.test.ts`, against a stubbed
 * `MediaTools`. What is left is the half a stub cannot check and a reviewer
 * cannot either:
 *
 *   1. that `ffmpegArgs()` is a command ffmpeg ACCEPTS — a typo in a filter
 *      string is a run-time failure, not a compile-time one;
 *   2. that the file it produces is really H.264/AAC in an MP4, is capped at
 *      1080p, and has `faststart` applied;
 *   3. that `ffmpegTools().probe()` fills `VideoProbe` with the exact strings
 *      `planFor` compares against — `"h264"`, `"yuv420p"`, `"High"`. That
 *      coupling is invisible to types and is the single most likely thing in
 *      this slice to be quietly wrong: every plan would come out `encode`,
 *      nothing would break, and every upload would pay for a full re-encode.
 *   4. that `posterArgs()` really yields a decodable JPEG at the seek it was
 *      given, and that the `duration` the seek decision reads comes back as a
 *      number — a probe that answered `null` for every real file would put
 *      every poster back on the black first frame, silently.
 *
 * CI and the backend image use the same FFmpeg 9.1 build pinned in
 * `scripts/install-ffmpeg.sh`. A development machine without FFmpeg
 * skips this file LOUDLY, with the reason in the suite name and a warning on
 * stderr: a silent skip is indistinguishable from a pass, and this is the part
 * that would otherwise be unproven.
 *
 * These tests make their own fixtures with `-f lavfi`, so the suite carries no
 * binary blobs and nothing has to be checked in.
 */

const run = promisify(execFile);

let available = false;
try {
  await run("ffmpeg", ["-version"]);
  await run("ffprobe", ["-version"]);
  available = true;
} catch {
  // eslint-disable-next-line no-console
  console.warn(
    "[transcode-ffmpeg] SKIPPED: ffmpeg/ffprobe are not on PATH. " +
      "The codec assertions in this file did NOT run.",
  );
}

const suite = available ? describe : describe.skip;

let dir: string;

beforeAll(async () => {
  if (!available) return;
  dir = await mkdtemp(join(tmpdir(), "theta-transcode-real-"));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/**
 * A synthetic source clip, made by ffmpeg itself so the suite carries no
 * binary fixture. One second by default, which keeps every run in this file
 * under a second — `seconds` is for the poster test, whose whole subject is a
 * seek to 1 s and which therefore needs a frame to still be there at 1 s.
 */
async function makeSource(
  name: string,
  args: readonly string[],
  seconds = 1,
): Promise<string> {
  const path = join(dir, name);
  await run("ffmpeg", [
    "-nostdin",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=640x360:rate=15",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-t",
    String(seconds),
    ...args,
    path,
  ]);
  return path;
}

suite("ffmpeg, for real (skipped when the binary is absent)", () => {
  it("probes an H.264/AAC MP4 into exactly the strings planFor compares", async () => {
    const source = await makeSource("fine.mp4", [
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
    ]);

    const probe = await ffmpegTools().probe(source);

    expect(probe.videoCodec).toBe("h264");
    expect(probe.pixelFormat).toBe("yuv420p");
    expect(probe.audioCodec).toBe("aac");
    expect(probe.width).toBe(640);
    expect(probe.height).toBe(360);
    expect(probe.container).toContain("mp4");
    // The assertion that ties the two halves together: a real probe of a file
    // that needs nothing must take the cheap branch.
    expect(planFor(probe)).toBe("remux");
  });

  it("remuxes without re-encoding, and the output is still H.264", async () => {
    const source = await makeSource("remux-me.mp4", [
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
    ]);
    const out = join(dir, "remuxed.mp4");

    await ffmpegTools().transcode(source, out, "remux");

    const probe = await ffmpegTools().probe(out);
    expect(probe.videoCodec).toBe("h264");
    expect(probe.width).toBe(640);
    expect((await stat(out)).size).toBeGreaterThan(0);
  });

  /**
   * A phone writes where a clip was filmed into the file's own tags (iPhone:
   * the ISO6709 key; Android: ©xyz, read as `location`), and ffmpeg copies
   * file tags by default. Neither command may carry them into what we serve.
   */
  it("drops the filming location on both commands", async () => {
    const source = await makeSource("located.mov", [
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
      "-metadata", "location=+55.6761+012.5683/",
      "-metadata", "com.apple.quicktime.location.ISO6709=+55.6761+012.5683+010.000/",
      "-movflags", "use_metadata_tags",
    ]);
    const tags = async (path: string) => {
      const { stdout } = await run("ffprobe", [
        "-v", "error", "-show_entries", "format_tags", "-of", "json", path,
      ]);
      return Object.keys(JSON.parse(stdout).format?.tags ?? {});
    };
    expect((await tags(source)).some((k) => k.includes("location"))).toBe(true);

    for (const plan of ["remux", "encode"] as const) {
      const out = join(dir, `located-${plan}.mp4`);
      await ffmpegTools().transcode(source, out, plan);
      expect((await tags(out)).filter((k) => k.includes("location"))).toEqual([]);
    }
  });

  /**
   * Why the flag says `:g`: a portrait phone clip is stored landscape with a
   * rotation beside it, and a remux copies the stream as is. Dropping more
   * than the file's tags must not turn it on its side.
   */
  it("keeps a portrait clip's rotation through the remux", async () => {
    const plain = await makeSource("upright.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
    const source = join(dir, "portrait.mp4");
    // Older local builds (5.1) only support the metadata tag.
    await run("ffmpeg", ["-nostdin", "-y", "-display_rotation", "90", "-i", plain, "-c", "copy", source]).catch(
      () => run("ffmpeg", ["-nostdin", "-y", "-i", plain, "-c", "copy", "-metadata:s:v", "rotate=90", source]),
    );
    const rotation = async (path: string) => {
      const { stdout } = await run("ffprobe", [
        "-v", "error", "-select_streams", "v:0", "-show_entries", "stream_side_data=rotation", "-of", "csv=p=0", path,
      ]);
      return Math.abs(Number(stdout.trim().split("\n")[0]));
    };
    expect(await rotation(source)).toBe(90);

    const out = join(dir, "portrait-remux.mp4");
    await ffmpegTools().transcode(source, out, "remux");
    expect(await rotation(out)).toBe(90);
  });

  /**
   * The command from §3.1, run. A source that is deliberately WRONG in three
   * ways at once — MPEG-4 Part 2 video, MP3 audio, and 2560 px wide, over the
   * D5 cap — has to come back H.264/AAC at 1920.
   */
  it("encodes an odd-width source — x264 refuses 743 wide, and 743 is what a cropped screen recording is", async () => {
    // Production refused upload 282: a 743x104 VP8 webm. `scale=…:-2` keeps
    // the HEIGHT even; when the source is already narrower than the cap the
    // width passed through untouched, odd, and libx264 exited 1 with
    // "width not divisible by 2".
    const path = join(dir, "odd.webm");
    await run("ffmpeg", [
      "-nostdin", "-y",
      "-f", "lavfi", "-i", "testsrc=size=743x104:rate=15",
      "-t", "1",
      "-c:v", "libvpx",
      path,
    ]);
    const source = await ffmpegTools().probe(path);
    expect(source.width).toBe(743);
    expect(planFor(source)).toBe("encode");

    const out = join(dir, "odd.mp4");
    await ffmpegTools().transcode(path, out, "encode");

    const probe = await ffmpegTools().probe(out);
    expect(probe.videoCodec).toBe("h264");
    expect(probe.width).toBe(742);
    expect(probe.height).toBe(104);
  });

  it("encodes a file no browser could play into one every browser can", async () => {
    const path = join(dir, "wrong.avi");
    await run("ffmpeg", [
      "-nostdin",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=2560x1440:rate=15",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440",
      "-t",
      "1",
      "-c:v",
      "mpeg4",
      "-c:a",
      "mp3",
      path,
    ]);

    const source = await ffmpegTools().probe(path);
    expect(planFor(source)).toBe("encode");

    const out = join(dir, "encoded.mp4");
    await ffmpegTools().transcode(path, out, "encode");

    const probe = await ffmpegTools().probe(out);
    expect(probe.videoCodec).toBe("h264");
    expect(probe.audioCodec).toBe("aac");
    expect(probe.pixelFormat).toBe("yuv420p");
    // D5: capped at 1080p-class, aspect kept, height even (x264 requires it).
    expect(probe.width).toBe(1920);
    expect(probe.height).toBe(1080);
    expect(probe.height! % 2).toBe(0);
    // And the result is itself remuxable, which is the invariant that stops a
    // re-run of the pipeline re-encoding what it just produced.
    expect(planFor(probe)).toBe("remux");
  });

  it("keeps a silent clip, which is what the `?` in -map 0:a:0? buys", async () => {
    const path = join(dir, "silent.mp4");
    await run("ffmpeg", [
      "-nostdin",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=15",
      "-t",
      "1",
      "-c:v",
      "mpeg4",
      path,
    ]);

    const out = join(dir, "silent-out.mp4");
    await ffmpegTools().transcode(path, out, "encode");

    const probe = await ffmpegTools().probe(out);
    expect(probe.videoCodec).toBe("h264");
    expect(probe.audioCodec).toBeNull();
  });

  it("puts the moov atom at the front — the whole point of +faststart", async () => {
    const source = await makeSource("faststart.mp4", [
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
    ]);
    const out = join(dir, "faststarted.mp4");
    await ffmpegTools().transcode(source, out, "remux");

    // `-v trace` prints the atom order; `moov` before `mdat` is what lets a
    // browser start playing before the download finishes.
    const { stderr } = await run("ffprobe", ["-v", "trace", out], {
      maxBuffer: 8 * 1024 * 1024,
    });
    const moov = stderr.indexOf("type:'moov'");
    const mdat = stderr.indexOf("type:'mdat'");
    expect(moov).toBeGreaterThanOrEqual(0);
    expect(mdat).toBeGreaterThanOrEqual(0);
    expect(moov).toBeLessThan(mdat);
  });

  it("reports a refusal, not a crash, for bytes that are not a video", async () => {
    const path = join(dir, "rubbish.mp4");
    await writeFile(path, "ikke en video");

    await expect(ffmpegTools().probe(path)).rejects.toThrow(/ffprobe exited/);
  });

  /**
   * §3.6. A stub can prove the job stores whatever `poster()` writes; only the
   * binary can prove that what it writes is a JPEG a browser will paint —
   * `sharp` decoding it stands in for that, and for the seek landing on a real
   * frame rather than past the end of the clip.
   */
  it("extracts a JPEG still sharp can decode, at the clip's dimensions", async () => {
    const src = await makeSource(
      "poster-src.mp4",
      ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"],
      2,
    );
    const out = join(dir, "poster.jpg");

    await ffmpegTools().poster(src, out, 1);

    const meta = await sharp(await readFile(out)).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(360);
  });

  /**
   * THE CAP, WHICH ONLY A REAL RUN CAN SHOW BITING. `<video poster>` is
   * fetched eagerly for every clip on the page, so a still at the video's own
   * 1920 is bytes paid before anybody presses play — and, on the public tier,
   * cached `immutable` for a year.
   */
  it("caps a wide clip's still at 1280 without upscaling a narrow one", async () => {
    const wide = join(dir, "wide.mp4");
    await run("ffmpeg", [
      "-nostdin", "-y",
      "-f", "lavfi", "-i", "testsrc=size=2560x1440:rate=15",
      "-t", "2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      wide,
    ]);
    const out = join(dir, "wide-poster.jpg");

    await ffmpegTools().poster(wide, out, 1);

    const meta = await sharp(await readFile(out)).metadata();
    expect(meta.width).toBe(1280);
    // Aspect kept, and the height is even — x264's rule, and `-2`'s job.
    expect(meta.height).toBe(720);
    // The 640 px source above is left alone: `min` never enlarges.
  });

  /**
   * The number the seek decision reads. `planFor` never looks at it, so a
   * probe that silently answered `null` for every real file would move every
   * poster to `-ss 0` — the black first frame this is meant to skip — and
   * nothing else would go wrong.
   */
  it("reads the source duration off the format block, as a number", async () => {
    const src = await makeSource(
      "duration.mp4",
      ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"],
      2,
    );

    const probe = await ffmpegTools().probe(src);

    expect(probe.duration).toBeGreaterThan(1.5);
    expect(probe.duration).toBeLessThan(2.5);
  });

  it("builds a command ffmpeg accepts, which is the point of asserting flags", () => {
    // Guards against the flags test in transcode.test.ts drifting into
    // asserting a string ffmpeg would reject: this file proves the same
    // builder's output actually runs, above.
    expect(ffmpegArgs("a.mov", "b.mp4", "encode").at(-1)).toBe("b.mp4");
  });
});

/**
 * HDR, FOR REAL (OSO-1450, decision 9). Separate from the suite above because
 * it needs two more things than ffmpeg itself: the `zscale` filter (libzimg)
 * the tone-map recipe uses, and an HEVC encoder to make a 10-bit HLG source.
 * The shared CI and runtime build must have both. Local builds without
 * them skip this suite with a warning.
 */
let hdrReady = false;
if (available) {
  try {
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-filters"]);
    const { stdout: encoders } = await run("ffmpeg", ["-hide_banner", "-encoders"]);
    hdrReady = / zscale /.test(stdout) && / tonemap /.test(stdout) && / libx265 /.test(encoders);
  } catch {
    hdrReady = false;
  }
  if (!hdrReady) {
    // eslint-disable-next-line no-console
    console.warn(
      "[transcode-ffmpeg] HDR SKIPPED: this ffmpeg lacks zscale, tonemap or libx265. " +
        "The tone-map assertions did NOT run.",
    );
  }
}

(hdrReady ? describe : describe.skip)("HDR tone-mapping, for real (skipped without zscale)", () => {
  /** A one-second 10-bit HEVC clip with the given colour tags (none left out = untagged). */
  async function taggedSource(
    name: string,
    tags: { trc: string; primaries?: string; matrix?: string },
  ): Promise<string> {
    const path = join(dir, name);
    // Tag frames after format conversion. FFmpeg 9 treats output color flags
    // as conversion requests, which cannot synthesize e.g. bt2020c here.
    const params = [`color_trc=${tags.trc}`];
    if (tags.primaries) params.push(`color_primaries=${tags.primaries}`);
    if (tags.matrix) params.push(`colorspace=${tags.matrix}`);
    await run("ffmpeg", [
      "-nostdin",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=10",
      "-t",
      "1",
      "-vf",
      `format=yuv420p10le,setparams=${params.join(":")}`,
      "-c:v",
      "libx265",
      "-x265-params",
      "log-level=error",
      path,
    ]);
    return path;
  }

  /** Tagged like an iPhone's HLG (or an Android PQ) clip. */
  const hdrSource = (name: string, transfer: "arib-std-b67" | "smpte2084") =>
    taggedSource(name, { trc: transfer, primaries: "bt2020", matrix: "bt2020nc" });

  it("tone-maps an HLG clip that tags only its transfer, instead of refusing it (review B3)", async () => {
    // zscale relying on frame tags failed this with "no path between
    // colorspaces", which made it a refused video.
    const source = await taggedSource("partial-hlg.mp4", { trc: "arib-std-b67" });
    const tools = ffmpegTools();
    const probe = await tools.probe(source);
    expect(probe.colorSpace).not.toBe("bt2020nc");
    expect(planFor(probe)).toBe("tonemap");

    const output = join(dir, "partial-hlg-out.mp4");
    await tools.transcode(source, output, "tonemap", probe);
    const produced = await tools.probe(output);
    expect(produced.pixelFormat).toBe("yuv420p");
    expect(produced.colorTransfer).toBe("bt709");
  });

  it("tone-maps HLG tagged with the constant-luminance bt2020c matrix (review round 2)", async () => {
    // zimg has no path from bt2020c with an HLG transfer; naming it as the
    // input failed with exit 187, which refused the video.
    const source = await taggedSource("hlg-2020c.mp4", {
      trc: "arib-std-b67",
      primaries: "bt2020",
      matrix: "bt2020c",
    });
    const tools = ffmpegTools();
    const probe = await tools.probe(source);
    expect(probe.colorSpace).toBe("bt2020c");

    const output = join(dir, "hlg-2020c-out.mp4");
    await tools.transcode(source, output, "tonemap", probe);
    const produced = await tools.probe(output);
    expect(produced.pixelFormat).toBe("yuv420p");
    expect(produced.colorTransfer).toBe("bt709");
  });

  it("sends SDR in BT.2020 primaries down the normal encode, unchanged in brightness", async () => {
    const source = await taggedSource("sdr-2020.mp4", {
      trc: "bt2020-10",
      primaries: "bt2020",
      matrix: "bt2020nc",
    });
    const tools = ffmpegTools();
    const probe = await tools.probe(source);
    expect(planFor(probe)).toBe("encode");

    const output = join(dir, "sdr-2020-out.mp4");
    await tools.transcode(source, output, "encode", probe);
    const luma = async (file: string) => {
      const { stderr } = await run("ffmpeg", [
        "-hide_banner",
        "-i",
        file,
        "-vf",
        "signalstats,metadata=print:key=lavfi.signalstats.YAVG",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ]);
      return Number(/YAVG=([\d.]+)/.exec(stderr)![1]);
    };
    // 10-bit source luma is on a 0-1023 scale; the 8-bit output's on 0-255.
    expect(Math.abs((await luma(output)) - (await luma(source)) / 4)).toBeLessThan(5);
  });

  for (const [name, transfer] of [
    ["HLG", "arib-std-b67"],
    ["PQ", "smpte2084"],
  ] as const) {
    it(`detects ${name} and makes 8-bit BT.709 out of it`, async () => {
      const source = await hdrSource(`${name}.mp4`, transfer);
      const tools = ffmpegTools();

      const probe = await tools.probe(source);
      // The strings `isHdr` compares against, as the real ffprobe spells them.
      expect(probe.colorTransfer).toBe(transfer);
      expect(probe.colorPrimaries).toBe("bt2020");
      expect(planFor(probe)).toBe("tonemap");

      const output = join(dir, `${name}-out.mp4`);
      await tools.transcode(source, output, "tonemap", probe);

      const produced = await tools.probe(output);
      expect(produced.videoCodec).toBe("h264");
      expect(produced.pixelFormat).toBe("yuv420p");
      expect(produced.colorTransfer).toBe("bt709");
      expect(produced.colorPrimaries).toBe("bt709");
      // And the result is SDR to the planner too: nothing would tone-map it twice.
      expect(planFor(produced)).toBe("remux");
    });
  }
});
