import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { RINGBACK_LOOP_END, RINGBACK_LOOP_START, RINGBACK_URL } from "../ringbackFile";
import { INTRO_SECONDS, LOOP_SECONDS } from "../ringbackTune";

/** Sample rate, channels and sample count from a FLAC file's STREAMINFO block. */
function streamInfo(file: Buffer): { rate: number; channels: number; samples: number } {
  expect(file.subarray(0, 4).toString("latin1")).toBe("fLaC");
  const s = file.subarray(8, 8 + 34); // after the magic and the block header
  const rate = (s[10] << 12) | (s[11] << 4) | (s[12] >> 4);
  const channels = ((s[12] >> 1) & 7) + 1;
  const samples = (s[13] & 0x0f) * 2 ** 32 + s.readUInt32BE(14);
  return { rate, channels, samples };
}

describe("the ringback file", () => {
  const file = readFileSync(join(__dirname, "../../../public", RINGBACK_URL));
  const { rate, channels, samples } = streamInfo(file);

  it("is the score's intro and one verse, with its loop points on whole samples", () => {
    expect(RINGBACK_LOOP_START).toBe(INTRO_SECONDS);
    expect(RINGBACK_LOOP_END - RINGBACK_LOOP_START).toBeCloseTo(LOOP_SECONDS, 9);
    expect(RINGBACK_LOOP_END - RINGBACK_LOOP_START).toBeCloseTo(32, 9);
    expect(Number.isInteger(RINGBACK_LOOP_START * rate)).toBe(true);
  });

  it("ends exactly where the loop ends, mono, and stays small", () => {
    expect(channels).toBe(1);
    expect(samples).toBe(RINGBACK_LOOP_END * rate);
    expect(file.length).toBeLessThan(1.5 * 1024 * 1024);
  });
});
