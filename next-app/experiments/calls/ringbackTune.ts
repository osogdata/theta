/**
 * The caller's ringback: Carl Nielsen's "Jens Vejmand" (1907, Strofiske Sange
 * op. 21 no. 3; Nielsen died 1931, so the melody is in the public domain) as a
 * small bossa-nova chiptune. Melody only: no text is used anywhere.
 *
 * The notes are the first verse, upbeat and bars 1-16, from the Carl Nielsen
 * Edition (Det Kgl. Bibliotek), vol. III/4, song no. 22, printed page 68:
 *   https://kb.dk/dcm/assets/cnu/pdf/CNU_III_04_songs_1.pdf
 * cross-checked against the LilyPond score on Danish Wikipedia:
 *   https://da.wikipedia.org/wiki/Jens_Vejmand
 *
 * The melody is notated in D major (two sharps). Its notes, bar 7's G# aside,
 * all belong to B minor, so it is harmonised there: minor-key bossa (m9 chords,
 * m7b5 - 7b9 turnarounds where the melody cadences in bars 3, 11 and 15), with
 * the melody at its written pitch and unchanged.
 *
 * A four-bar intro without the melody plays once: the band comping as in the
 * verse, two bars played twice. Then the verse loops with no gap. Bar 16 ends on a turnaround chord (A9sus4) that the intro ends on too, so
 * the upbeat of the next verse sits on the same chord either way.
 *
 * Two arrangements share the intro, harmony and band: "plain" plays the verse
 * as written; "sax" phrases it lightly the way a saxophonist might (a few
 * anticipations, a late upbeat, laid-back eighths, a grace note, two chromatic
 * approaches, short fills at the phrase ends) on a breathier chip-sax voice. Every written note keeps its place in the order. The app plays "sax".
 *
 * This module is the score, and pure: `ringbackTune()` returns the intro and one
 * loop as lists of events. `next-app/scripts/render-ringback.mjs` renders them to
 * `public/sounds/ringback.flac`, which `tones.ts` plays; nothing in the app
 * imports this module.
 */

export type Voice = "lead" | "sax" | "breath" | "bass" | "chord" | "clave" | "shaker";
export type Arrangement = "plain" | "sax";

/** One sound. `freq` null means noise. The voice's release follows `duration`. */
export interface ToneEvent {
  /** seconds from the start of its part (the intro, or the loop) */
  time: number;
  voice: Voice;
  freq: number | null;
  /** seconds of attack + sustain, before the release */
  duration: number;
  /** peak amplitude, before the output */
  gain: number;
}

export interface VoiceSpec {
  wave: "triangle" | "square" | "noise";
  attack: number;
  release: number;
  filter?: { type: "lowpass" | "highpass" | "bandpass"; frequency: number; Q: number };
  /** The filter opens from `from` Hz to `filter.frequency` over `seconds`. */
  filterOpen?: { from: number; seconds: number };
  /** Each note starts this many cents flat and slides up over `seconds`. */
  scoop?: { cents: number; seconds: number };
  /** Vibrato on notes held past `delay` seconds. */
  vibrato?: { rate: number; cents: number; delay: number };
}

/**
 * How each voice sounds. The lead is a chip square made soft enough to sit
 * inside the chords: low-passed at 1.6 kHz with no resonance peak (Web Audio's
 * lowpass Q is in dB; -3 dB is a flat Butterworth), a slow attack and a long release.
 */
export const VOICES: Record<Voice, VoiceSpec> = {
  lead: { wave: "square", attack: 0.02, release: 0.12, filter: { type: "lowpass", frequency: 1600, Q: -3 } },
  sax: {
    wave: "square",
    attack: 0.03,
    release: 0.12,
    filter: { type: "lowpass", frequency: 1600, Q: -3 },
    filterOpen: { from: 700, seconds: 0.08 },
    scoop: { cents: -20, seconds: 0.05 },
    vibrato: { rate: 5, cents: 7.5, delay: 0.3 },
  },
  /** The sax's breath: quiet band-passed noise along each note. */
  breath: { wave: "noise", attack: 0.02, release: 0.08, filter: { type: "bandpass", frequency: 1800, Q: 0.8 } },
  bass: { wave: "triangle", attack: 0.008, release: 0.03 },
  chord: { wave: "triangle", attack: 0.01, release: 0.08 },
  clave: { wave: "noise", attack: 0.001, release: 0.03, filter: { type: "bandpass", frequency: 2500, Q: 3 } },
  shaker: { wave: "noise", attack: 0.003, release: 0.03, filter: { type: "highpass", frequency: 7000, Q: 0.7 } },
};

export const BPM = 120;
const SPB = 60 / BPM;
/** The intro's four bars end on the verse's upbeat, which belongs to the loop. */
const INTRO_FROM = -16;
const LOOP_FROM = -1;
/** Pickup + 15 bars + 3 beats: the next verse's upbeat is the 16th bar's last beat. */
export const VERSE_BEATS = 64;
const LOOP_TO = LOOP_FROM + VERSE_BEATS;
export const INTRO_SECONDS = (LOOP_FROM - INTRO_FROM) * SPB;
export const LOOP_SECONDS = VERSE_BEATS * SPB;
/** Off-beat eighths land this many beats late: a slight swing. */
const SWING_BEATS = 0.03;

/** No single event is louder than this, and all of them together stay under `PEAK_CEILING`. */
export const GAIN_CEILING = 0.03;
export const PEAK_CEILING = 0.1;
/** The lead sits under the bass and under a chord's four notes together. */
const GAIN: Record<Voice, number> = {
  lead: 0.012,
  sax: 0.012,
  breath: 0.001,
  bass: 0.022,
  chord: 0.0075,
  clave: 0.011,
  shaker: 0.0055,
};
/** The sax lays its off-beat eighths back further than the band. */
const SAX_SWING_BEATS = 0.04;

/**
 * The first verse's melody as written in the sources: [pitch, beats, mark?],
 * one line per bar (the upbeat first; the rest closes bar 16).
 */
export const MELODY: readonly (readonly [string | null, number, ("staccato" | "tenuto")?])[] = [
  ["A3", 1],
  ["D4", 1.5], ["E4", 0.5], ["F#4", 1], ["G4", 1],
  ["A4", 2], ["A4", 1], ["B4", 1, "staccato"],
  ["F#4", 1], ["F#4", 1], ["E4", 1], ["E4", 1],
  ["D4", 3], ["A3", 1],
  ["D4", 1.5], ["E4", 0.5], ["F#4", 1], ["G4", 1],
  ["A4", 2], ["A4", 1], ["A4", 1],
  ["B4", 1.5], ["C#5", 0.5], ["A4", 1], ["G#4", 1],
  ["A4", 3], ["D5", 1],
  ["C#5", 1], ["A4", 1], ["B4", 1], ["G4", 1],
  ["A4", 2], ["A4", 1], ["B4", 1, "tenuto"],
  ["A4", 1], ["F#4", 1], ["G4", 1], ["E4", 1],
  ["F#4", 3], ["D4", 1],
  ["E4", 1], ["E4", 1], ["E4", 1], ["E4", 1],
  ["E4", 2], ["F#4", 1], ["G4", 1],
  ["F#4", 1], ["F#4", 1], ["E4", 1], ["E4", 1],
  ["D4", 2.5], [null, 0.5],
];

/**
 * The "sax" phrasing of the same verse: [pitch or rest, beats, written?].
 * `true` marks the source's notes, which come in the same order as `MELODY`;
 * the rest are ornaments. A few notes start before (or, the upbeat, after)
 * their written place; the line comments name the written bars.
 */
export const SAX_MELODY: readonly (readonly [string | null, number, boolean?])[] = [
  [null, 0.5], ["A3", 0.5, true], // upbeat, entering late
  ["D4", 1.5, true], ["E4", 0.5, true], ["F#4", 1, true], ["G4", 1, true], // bar 1
  ["A4", 2, true], ["A4", 0.75, true], ["A#4", 0.25], ["B4", 1, true], // bar 2, a chromatic approach
  ["F#4", 1, true], ["F#4", 1, true], ["E4", 1, true], ["E4", 1, true], // bar 3
  ["D4", 2, true], ["E4", 0.5], ["C#4", 0.5], ["A3", 1, true], // bar 4 and its fill
  ["D4", 1.5, true], ["E4", 0.5, true], ["F#4", 1, true], ["G4", 0.5, true], // bar 5
  ["A4", 2.5, true], ["A4", 1, true], ["A4", 1, true], // bar 6, an eighth early
  ["B4", 1.5, true], ["C#5", 0.5, true], ["A4", 1, true], ["G#4", 1, true], // bar 7
  ["A4", 2, true], ["B4", 0.5], ["C#5", 0.5], ["D5", 1, true], // bar 8 and its run up
  ["C#5", 1, true], ["A4", 1, true], ["B4", 1, true], ["G4", 0.5, true], ["G#4", 0.5], // bar 9, a chromatic approach
  ["A4", 2, true], ["A4", 1, true], ["B4", 1, true], // bar 10
  ["A4", 1, true], ["F#4", 1, true], ["G4", 1, true], ["E4", 1, true], // bar 11
  ["F#4", 2, true], ["A4", 0.5], ["E4", 0.5], ["D4", 1, true], // bar 12 and its fill
  ["D#4", 0.125], ["E4", 0.875, true], ["E4", 1, true], ["E4", 1, true], ["E4", 0.5, true], // bar 13, a grace note
  ["E4", 2.5, true], ["F#4", 1, true], ["G4", 1, true], // bar 14, an eighth early
  ["F#4", 1, true], ["F#4", 1, true], ["E4", 1, true], ["E4", 1, true], // bar 15
  ["D4", 2.5, true], [null, 0.5], // bar 16
];

type Chord = readonly [root: string, fifth: string, voicing: readonly string[]];
const Bm9: Chord = ["B2", "F#3", ["F#3", "A3", "C#4", "D4"]];
const Bm7: Chord = ["B2", "F#3", ["F#3", "A3", "B3", "D4"]];
const Em9: Chord = ["E2", "B2", ["G3", "B3", "D4", "F#4"]];
const Gmaj9: Chord = ["G2", "D3", ["F#3", "A3", "B3", "D4"]];
const A13: Chord = ["A2", "E3", ["G3", "B3", "C#4", "F#4"]];
const A9sus4: Chord = ["A2", "E3", ["G3", "B3", "D4", "E4"]];
const Amaj9: Chord = ["A2", "E3", ["G#3", "B3", "C#4", "E4"]];
const Dmaj9: Chord = ["D3", "A2", ["F#3", "A3", "C#4", "E4"]];
const E9: Chord = ["E2", "B2", ["G#3", "B3", "D4", "F#4"]];
const Fsm7: Chord = ["F#2", "C#3", ["F#3", "A3", "C#4", "E4"]];
const Csm7b5: Chord = ["C#3", "G3", ["G3", "B3", "C#4", "E4"]]; // its fifth is flat
const Fs7b9: Chord = ["F#2", "C#3", ["A#3", "C#4", "E4", "G4"]];

/** Two chords a bar, from the intro's first bar to bar 16 (whose turnaround is the intro's last chord). */
const CHANGES: readonly (readonly [Chord, Chord])[] = [
  [Bm9, Em9], [Gmaj9, A9sus4], [Bm9, Em9], [Gmaj9, A9sus4], // intro: two bars, twice
  [Bm9, Em9], [Gmaj9, A13], [Csm7b5, Fs7b9], [Bm9, Em9], // bars 1-4
  [Bm9, Em9], [Gmaj9, Fsm7], [Bm7, E9], [Amaj9, A9sus4], // bars 5-8, the half close on A
  [Dmaj9, Gmaj9], [Em9, A13], [Em9, Fs7b9], [Bm9, Bm9], // bars 9-12
  [Em9, A13], [Dmaj9, Gmaj9], [Csm7b5, Fs7b9], [Bm9, A9sus4], // bars 13-16
];

/** Chord stabs in a two-bar bossa comping pattern, as eighths of each bar. */
const COMP: readonly (readonly number[])[] = [
  [0, 2, 5, 7],
  [1, 4, 6],
];
/** Bossa clave over two bars, in eighths. */
const CLAVE = [0, 3, 6, 10, 13];

const SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "F#4" -> MIDI note number. */
export function midi(name: string): number {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  const accidental = m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0;
  return 12 * (Number(m[3]) + 1) + SEMITONE[m[1]] + accidental;
}

export function hz(note: number): number {
  return 440 * 2 ** ((note - 69) / 12);
}

/** An event's envelope at `t` seconds into its part: linear attack, sustain, linear release. */
export function level(e: ToneEvent, t: number): number {
  const { attack, release } = VOICES[e.voice];
  const dt = t - e.time;
  if (dt < 0 || dt > e.duration + release) return 0;
  if (dt < attack) return (e.gain * dt) / attack;
  if (dt <= e.duration) return e.gain;
  return e.gain * (1 - (dt - e.duration) / release);
}

interface Note {
  /** beats from bar 1's downbeat */
  beat: number;
  voice: Voice;
  freq: number | null;
  beats: number;
  gain?: number;
  swing?: number;
}

function chordAt(beat: number): Chord {
  const half = Math.floor((beat - INTRO_FROM) / 2);
  return CHANGES[Math.floor(half / 2)][half % 2];
}

/** Every note from the intro's downbeat to the end of bar 16, in beats. */
function notes(arrangement: Arrangement): Note[] {
  const out: Note[] = [];

  let beat = LOOP_FROM;
  if (arrangement === "plain") {
    for (const [name, beats, mark] of MELODY) {
      if (name) {
        const length = mark === "staccato" ? 0.5 : mark === "tenuto" ? 0.95 : beats * (beats >= 2 ? 0.9 : 0.85);
        out.push({ beat, voice: "lead", freq: hz(midi(name)), beats: length });
      }
      beat += beats;
    }
  } else {
    for (const [name, beats] of SAX_MELODY) {
      if (name) {
        // Legato: each note runs almost into the next.
        const length = beats * 0.92;
        out.push({ beat, voice: "sax", freq: hz(midi(name)), beats: length, swing: SAX_SWING_BEATS });
        out.push({ beat, voice: "breath", freq: null, beats: length, swing: SAX_SWING_BEATS });
      }
      beat += beats;
    }
  }

  for (let b = INTRO_FROM; b < LOOP_TO; b += 2) {
    // Bossa bass: the root on the beat, the fifth on the "and" before the next one.
    const [root, fifth] = chordAt(b);
    out.push({ beat: b, voice: "bass", freq: hz(midi(root)), beats: 1.35 });
    out.push({ beat: b + 1.5, voice: "bass", freq: hz(midi(fifth)), beats: 0.45 });
  }

  for (let bar = 0; bar < CHANGES.length; bar++) {
    const downbeat = INTRO_FROM + 4 * bar;
    for (const eighth of COMP[bar % 2]) {
      const b = downbeat + eighth / 2;
      for (const n of chordAt(b)[2]) out.push({ beat: b, voice: "chord", freq: hz(midi(n)), beats: 0.35 });
    }
    if (bar % 2 === 0) {
      for (const eighth of CLAVE) out.push({ beat: downbeat + eighth / 2, voice: "clave", freq: null, beats: 0.03 });
    }
    for (let e = 0; e < 8; e++) {
      const gain = e % 2 ? GAIN.shaker : GAIN.shaker * 0.6;
      out.push({ beat: downbeat + e / 2, voice: "shaker", freq: null, beats: 0.04, gain });
    }
  }
  return out;
}

/** Beats from `from` -> seconds, with off-beat eighths swung. */
function seconds(beat: number, from: number, swing = SWING_BEATS): number {
  const frac = ((beat % 1) + 1) % 1;
  return (beat - from + (Math.abs(frac - 0.5) < 1e-9 ? swing : 0)) * SPB;
}

function part(all: Note[], from: number, to: number): ToneEvent[] {
  return all
    .filter((n) => n.beat >= from && n.beat < to)
    .map((n) => ({
      time: seconds(n.beat, from, n.swing),
      voice: n.voice,
      freq: n.freq,
      duration: n.beats * SPB,
      gain: n.gain ?? GAIN[n.voice],
    }))
    .sort((a, b) => a.time - b.time);
}

/**
 * The intro (played once) and the loop (the whole verse, repeated with no gap).
 * Each event belongs to the part its onset is in; a release may ring on into
 * the next part.
 */
export function ringbackTune(arrangement: Arrangement = "plain"): {
  intro: ToneEvent[];
  introSeconds: number;
  loop: ToneEvent[];
  loopSeconds: number;
} {
  const all = notes(arrangement);
  return {
    intro: part(all, INTRO_FROM, LOOP_FROM),
    introSeconds: INTRO_SECONDS,
    loop: part(all, LOOP_FROM, LOOP_TO),
    loopSeconds: LOOP_SECONDS,
  };
}
