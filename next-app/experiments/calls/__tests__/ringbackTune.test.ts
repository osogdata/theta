import { describe, it, expect } from "vitest";
import {
  BPM,
  GAIN_CEILING,
  INTRO_SECONDS,
  LOOP_SECONDS,
  MELODY,
  PEAK_CEILING,
  SAX_MELODY,
  VERSE_BEATS,
  VOICES,
  hz,
  level,
  midi,
  ringbackTune,
  type ToneEvent,
} from "../ringbackTune";

/**
 * "Jens Vejmand", the first verse (upbeat and bars 1-16), one line per bar, read
 * off the Carl Nielsen Edition (CNU III/4 no. 22, p. 68) and the Danish
 * Wikipedia score.
 */
const SOURCE = [
  "A3",
  "D4 E4 F#4 G4",
  "A4 A4 B4",
  "F#4 F#4 E4 E4",
  "D4 A3",
  "D4 E4 F#4 G4",
  "A4 A4 A4",
  "B4 C#5 A4 G#4",
  "A4 D5",
  "C#5 A4 B4 G4",
  "A4 A4 B4",
  "A4 F#4 G4 E4",
  "F#4 D4",
  "E4 E4 E4 E4",
  "E4 F#4 G4",
  "F#4 F#4 E4 E4",
  "D4",
].flatMap((bar) => bar.split(" "));

const end = (e: ToneEvent) => e.time + e.duration + VOICES[e.voice].release;

describe("ringbackTune", () => {
  it("is the same every time", () => {
    expect(ringbackTune()).toEqual(ringbackTune());
  });

  it("plays the whole first verse in order, at its written pitch", () => {
    const lead = ringbackTune().loop.filter((e) => e.voice === "lead");
    expect(lead.map((e) => e.freq)).toEqual(SOURCE.map((n) => hz(midi(n))));
    const times = lead.map((e) => e.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // Between D4 and B5, give or take the upbeat's A3.
    for (const e of lead) expect(e.freq!).toBeGreaterThanOrEqual(hz(midi("A3")));
    for (const e of lead) expect(e.freq!).toBeLessThanOrEqual(hz(midi("B5")));
  });

  it("has an intro of bass, chords, clave and shaker, without the melody", () => {
    const { intro, introSeconds } = ringbackTune();
    expect(introSeconds).toBe(INTRO_SECONDS);
    expect(new Set(intro.map((e) => e.voice))).toEqual(new Set(["bass", "chord", "clave", "shaker"]));
    // Four bars, less the verse's upbeat that the loop starts with.
    expect(introSeconds).toBeCloseTo((15 * 60) / BPM);
  });

  it.each(["plain", "sax"] as const)("%s: plays the intro's two bars twice, the same each time", (a) => {
    const { intro, introSeconds, loop } = ringbackTune(a);
    const twoBars = (8 * 60) / BPM;
    const key = (events: ToneEvent[], by: number) =>
      events.map((e) => `${(e.time - by).toFixed(6)} ${e.voice} ${e.freq} ${e.duration} ${e.gain}`);
    const first = intro.filter((e) => e.time < twoBars);
    const second = intro.filter((e) => e.time >= twoBars);
    // The second half's last beat is the loop's upbeat, so it lives in the loop.
    const firstUpToUpbeat = first.filter((e) => e.time < introSeconds - twoBars);
    expect(key(second, twoBars)).toEqual(key(firstUpToUpbeat, 0));
    const lastBeat = first.filter((e) => e.time >= introSeconds - twoBars);
    const upbeat = loop.filter((e) => e.time < 60 / BPM && !["lead", "sax", "breath"].includes(e.voice));
    expect(key(upbeat, 0)).toEqual(key(lastBeat, introSeconds - twoBars));
  });

  it("ends the intro on the verse's turnaround chord, A9sus4", () => {
    const { intro } = ringbackTune();
    const chord = intro.filter((e) => e.voice === "chord");
    const last = chord.filter((e) => e.time === chord[chord.length - 1].time);
    expect(last.map((e) => e.freq).sort((a, b) => a! - b!)).toEqual(["G3", "B3", "D4", "E4"].map((n) => hz(midi(n))));
  });

  it("loops the whole verse with no rest", () => {
    const { loop, loopSeconds } = ringbackTune();
    expect(loopSeconds).toBe(LOOP_SECONDS);
    expect(loopSeconds).toBeCloseTo((VERSE_BEATS * 60) / BPM);
    // The upbeat opens the loop, and the groove keeps going up to its end.
    expect(loop[0].time).toBe(0);
    expect(loop.find((e) => e.voice === "lead")!.time).toBe(0);
    const lastBeat = loopSeconds - 60 / BPM;
    expect(loop.some((e) => e.voice === "bass" && e.time >= lastBeat)).toBe(true);
  });

  it.each(["plain", "sax"] as const)("%s: starts every event inside its part, and rings on at most a beat past it", (a) => {
    const { intro, introSeconds, loop, loopSeconds } = ringbackTune(a);
    for (const [events, length] of [[intro, introSeconds], [loop, loopSeconds]] as const) {
      for (const e of events) {
        expect(e.time).toBeGreaterThanOrEqual(0);
        expect(e.time).toBeLessThan(length);
        expect(e.duration).toBeGreaterThanOrEqual(VOICES[e.voice].attack);
        expect(end(e)).toBeLessThanOrEqual(length + 60 / BPM);
      }
    }
  });

  it.each(["plain", "sax"] as const)("%s: stays quiet through the intro, the loop and the seam between two loops", (a) => {
    const { intro, introSeconds, loop, loopSeconds } = ringbackTune(a);
    const shift = (events: ToneEvent[], by: number) => events.map((e) => ({ ...e, time: e.time + by }));
    const play = [...intro, ...shift(loop, introSeconds), ...shift(loop, introSeconds + loopSeconds)];
    for (const e of play) {
      expect(e.gain).toBeGreaterThan(0);
      expect(e.gain).toBeLessThanOrEqual(GAIN_CEILING);
    }
    // The envelopes are piecewise linear, so their sum peaks where one of them bends.
    let loudest = 0;
    for (const e of play) {
      for (const t of [e.time + VOICES[e.voice].attack, e.time + e.duration]) {
        loudest = Math.max(loudest, play.reduce((s, x) => s + level(x, t), 0));
      }
    }
    expect(loudest).toBeLessThanOrEqual(PEAK_CEILING);
  });

  it("keeps the lead under the bass and under a chord, so it blends in", () => {
    const { loop } = ringbackTune();
    const gain = (v: string) => Math.max(...loop.filter((e) => e.voice === v).map((e) => e.gain));
    expect(gain("lead")).toBeLessThan(gain("bass"));
    // A stab is four notes at once.
    expect(gain("lead")).toBeLessThan(4 * gain("chord"));
    expect(VOICES.lead.filter?.frequency).toBeLessThanOrEqual(1800);
  });
});

describe("ringbackTune('sax')", () => {
  const sax = ringbackTune("sax");
  const plain = ringbackTune("plain");

  it("is the default's alternative: plain is what you get without asking", () => {
    expect(ringbackTune()).toEqual(plain);
    expect(plain.loop.some((e) => e.voice === "sax" || e.voice === "breath")).toBe(false);
  });

  it("marks exactly the source's notes as written, in order", () => {
    const written = SAX_MELODY.filter((n) => n[2]).map((n) => n[0]);
    expect(written).toEqual(SOURCE);
    expect(written).toEqual(MELODY.filter((n) => n[0]).map((n) => n[0]));
  });

  it("plays every written note in order among its ornaments", () => {
    const heard = sax.loop.filter((e) => e.voice === "sax").map((e) => e.freq);
    let i = 0;
    for (const f of heard) if (i < SOURCE.length && f === hz(midi(SOURCE[i]))) i++;
    expect(i).toBe(SOURCE.length);
    expect(heard.length).toBeGreaterThan(SOURCE.length);
  });

  it("fills the verse exactly, so the loop stays seamless", () => {
    expect(SAX_MELODY.reduce((sum, [, beats]) => sum + beats, 0)).toBe(VERSE_BEATS);
    expect(sax.loopSeconds).toBe(plain.loopSeconds);
  });

  it("keeps the same intro and band, with a breath under each sax note", () => {
    expect(sax.intro).toEqual(plain.intro);
    const band = (events: ToneEvent[]) => events.filter((e) => !["lead", "sax", "breath"].includes(e.voice));
    expect(band(sax.loop)).toEqual(band(plain.loop));
    const notes = sax.loop.filter((e) => e.voice === "sax");
    expect(sax.loop.filter((e) => e.voice === "breath").map((e) => e.time)).toEqual(notes.map((e) => e.time));
    expect(Math.max(...notes.map((e) => e.gain))).toBe(Math.max(...plain.loop.filter((e) => e.voice === "lead").map((e) => e.gain)));
  });

  it("scoops, opens its filter and adds a delayed vibrato", () => {
    expect(VOICES.sax.scoop!.cents).toBeLessThan(0);
    expect(VOICES.sax.filterOpen!.from).toBeLessThan(VOICES.sax.filter!.frequency);
    expect(VOICES.sax.vibrato).toMatchObject({ rate: 5, delay: 0.3 });
  });

  it("ornaments sparingly: under ten notes beyond the written ones", () => {
    expect(SAX_MELODY.filter(([name, , written]) => name && !written).length).toBeLessThan(10);
  });
});

describe("midi", () => {
  it("names notes", () => {
    expect(midi("A4")).toBe(69);
    expect(midi("F#4")).toBe(66);
    expect(midi("Bb3")).toBe(58);
    expect(() => midi("H2")).toThrow();
  });
});
