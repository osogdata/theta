import { describe, expect, it } from "vitest";
import { BARS, wave } from "../src/modules/uploads/audioWave.ts";

/** OSO-1339: a sound clip's own wave, as the players draw it once it plays. */
describe("audio wave", () => {
  const at8k = (seconds: number, level: (t: number) => number) =>
    Int16Array.from({ length: seconds * 8000 }, (_, i) => Math.round(level(i / 8000) * Math.sin(i / 3) * 32767));

  it("draws the loud half tall and the quiet half short, and says how long the clip is", () => {
    const measured = wave(at8k(4, (t) => (t < 2 ? 1 : 0.1)))!;
    expect(measured.waveform).toHaveLength(BARS);
    expect(measured.durationSeconds).toBe(4);
    expect(Math.min(...measured.waveform.slice(0, 25))).toBeGreaterThan(85);
    expect(Math.max(...measured.waveform.slice(35))).toBeLessThan(25);
  });

  it("keeps every bar between 10 and 95, silence at the floor", () => {
    const measured = wave(at8k(2, (t) => (t < 1 ? 0 : 0.5)))!;
    expect(Math.min(...measured.waveform)).toBe(10);
    expect(Math.max(...measured.waveform)).toBe(95);
  });

  it("has nothing to draw for a clip too short to slice", () => {
    expect(wave(new Int16Array(10))).toBeNull();
  });
});
