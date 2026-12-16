// SHARED WITH THE NATIVE APP (mobile/ imports this file as it is): no React,
// no Next, nothing from node_modules, no "@/" imports.

/**
 * THE SOUND WAVE EVERY CLIP IS DRAWN WITH, on the web and in the app alike,
 * before, while and after it plays (Thea, 2026-11-30: "more like Facebook
 * Messenger"). Not the clip's own shape, which would take downloading the
 * whole file to measure: a made-up one that reads as speech, bursts of words
 * rising and falling with short low gaps between them. Heights in percent of
 * the wave's height; read round from the start as far as a player has bars.
 */
const SPEECH = [
  18, 32, 55, 40, 72, 58, 30, 14,
  12, 26, 48, 82, 95, 70, 52, 34, 20,
  10, 14,
  28, 46, 64, 50, 36, 60, 88, 74, 42, 24,
  12, 10,
  22, 40, 66, 92, 78, 56, 38, 54, 30, 16,
  10, 18,
  34, 58, 44, 70, 50, 26,
];

/** `count` bars of the wave, from its start. */
export function waveBars(count: number): number[] {
  return Array.from({ length: count }, (_, i) => SPEECH[i % SPEECH.length]!);
}

/**
 * A clip's MEASURED wave (the server's 60 bars, `uploads.waveform`) as `count`
 * bars, each the loudest of the measured bars it covers, so a short loud word
 * is not averaged away.
 */
export function fitWave(measured: readonly number[], count: number): number[] {
  if (measured.length === 0) return waveBars(count);
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * measured.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * measured.length) / count));
    let top = 0;
    for (let j = from; j < to; j++) top = Math.max(top, measured[j]!);
    return top;
  });
}
