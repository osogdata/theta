"use client";

import { useRef, useState, useEffect } from "react";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cAudio";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { fitWave, waveBars } from "@/lib/audioWave";

const SPEEDS = [1, 1.5, 2, 0.5] as const;
// 44 bars with 2px gaps fit the wave's least width (12rem, less on a very narrow screen) at 2–3px each.
const BAR_COUNT = 44;

/**
 * THE SAME BARS FOR EVERY CLIP, before, while and after it plays, as the app
 * draws them (`lib/audioWave.ts`, Thea 2026-11-30). The clip's own shape,
 * decoded on the first play, changed the look once heard and cost a second
 * download of the whole file to measure.
 */
const BARS = waveBars(BAR_COUNT);

function formatTime(secs: number): string {
  if (!isFinite(secs)) return "0:00";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * `waveform`: the clip's own wave, measured by the server (`uploads.waveform`):
 * drawn once the clip has started playing. Until then the made-up wave, and
 * between the press and the first sound a wave running through the bars (A in
 * Thea's mockup "Lydbølge der indlæses", 2026-11-30). `durationSeconds`: its
 * length before the browser has loaded it. `onBubble`: drawn straight on a
 * chat bubble, without a box of its own (Thea, 2026-12-01: the other side's
 * clip was a purple box inside the grey bubble), as the app's `bare`.
 */
export function AudioPlayer({
  src,
  filename,
  waveform,
  durationSeconds,
  onBubble,
  unplayable = false,
}: {
  src: string;
  filename: string;
  waveform?: readonly number[] | null;
  durationSeconds?: number | null;
  onBubble?: "mine" | "theirs";
  /** The server could not read it (`Attachment.unplayable`): drawn broken from the start. */
  unplayable?: boolean;
}) {
  const t = useT(m);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  // The browser's length once it has loaded the clip; the server's until then,
  // which can arrive after the player is drawn (a clip just sent).
  const [loadedDuration, setDuration] = useState(0);
  const duration = loadedDuration || durationSeconds || 0;
  // Pressed, and no sound yet: the running wave.
  const [loading, setLoading] = useState(false);
  // Has played: the clip's own wave from now on.
  const [heard, setHeard] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const audio = new Audio(src);
    audioRef.current = audio;

    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onDurationChange = () => {
      if (isFinite(audio.duration)) setDuration(audio.duration);
    };
    const onEnded = () => setIsPlaying(false);
    const onPlaying = () => {
      setLoading(false);
      setHeard(true);
    };
    const onError = () => setFailed(true);

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("durationchange", onDurationChange);
    audio.addEventListener("loadedmetadata", onDurationChange);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("playing", onPlaying);

    return () => {
      audio.removeEventListener("playing", onPlaying);
      audio.pause();
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("durationchange", onDurationChange);
      audio.removeEventListener("loadedmetadata", onDurationChange);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [src]);

  // While it plays, the fill follows the sound every frame, not at `timeupdate`'s
  // four steps a second, so it moves smoothly (as Messenger's, Thea 2026-11-30).
  useEffect(() => {
    const audio = audioRef.current;
    if (!isPlaying || !audio) return;
    let frame = requestAnimationFrame(function follow() {
      setCurrentTime(audio.currentTime);
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPlaying]);

  const look = onBubble === "theirs" ? THEIRS : ON_PURPLE;

  /**
   * A CLIP THAT CANNOT BE PLAYED (A of "Ødelagt lydklip", Thea 2026-12-01): the
   * same layout as one that can, so it reads as a sound clip, with the wave a
   * flat line saying so, the buttons off and its length 0:00. Known before
   * anybody presses play when the server could not read it, else when the
   * browser cannot (it was the browser's own player).
   */
  if (unplayable || failed) {
    return (
      <div className={`${onBubble ? "" : "bg-primary-strong rounded-xl p-3"} w-full select-none`}>
        <p className={`${look.text} text-xs font-medium truncate mb-2`}>{filename}</p>
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled
            className={`shrink-0 w-9 h-9 rounded-full flex items-center justify-center opacity-40 cursor-not-allowed ${look.button} ${BUTTON_EDGE}`}
            aria-label={t.play}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="ml-0.5">
              <path d="M5 3.868v16.264c0 .92 1.033 1.457 1.8.938l12.298-8.132a1.1 1.1 0 0 0 0-1.876L6.8 2.93C6.033 2.41 5 2.947 5 3.868z" />
            </svg>
          </button>
          <div className="relative flex-1 min-w-[min(12rem,50vw)] h-8 flex items-center justify-center">
            <div aria-hidden="true" className={`absolute inset-x-0 top-1/2 -mt-px h-0.5 rounded-full opacity-55 ${look.bar} forced-colors:bg-[GrayText]`} />
            <span className={`relative px-2 text-xs font-medium ${look.text} ${look.ground}`}>{t.unplayable}</span>
          </div>
        </div>
        <div className="flex items-center justify-between mt-2">
          <span className={`${look.text} text-xs tabular-nums`}>0:00</span>
          <button type="button" disabled aria-label={t.speed("1×")} className={`text-xs font-medium rounded px-1.5 py-0.5 opacity-40 cursor-not-allowed ${look.chip} ${BUTTON_EDGE}`}>
            1×
          </button>
          <span className={`${look.text} text-xs tabular-nums`}>0:00</span>
        </div>
      </div>
    );
  }

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      setLoading(false);
    } else {
      if (!heard) setLoading(true);
      audio.play().catch((err: unknown) => {
        // Only a file the browser cannot play is broken; a pause before the
        // sound came (AbortError) or a refused start is not.
        if (err instanceof DOMException && err.name === "NotSupportedError") return setFailed(true);
        if (err instanceof DOMException && err.name === "AbortError") return;
        setIsPlaying(false);
        setLoading(false);
      });
      setIsPlaying(true);
    }
  };

  const cycleSpeed = () => {
    const audio = audioRef.current;
    const next = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(next);
    if (audio) audio.playbackRate = SPEEDS[next];
  };

  const seekTo = (secs: number) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const at = Math.max(0, Math.min(duration, secs));
    audio.currentTime = at;
    setCurrentTime(at);
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!waveformRef.current) return;
    const rect = waveformRef.current.getBoundingClientRect();
    seekTo(((e.clientX - rect.left) / rect.width) * duration);
  };

  // The waveform is a slider: the arrow keys skip 5 seconds, Home and End go
  // to either end (WCAG 2.1.1).
  const seekByKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const to = {
      ArrowRight: currentTime + 5,
      ArrowUp: currentTime + 5,
      ArrowLeft: currentTime - 5,
      ArrowDown: currentTime - 5,
      Home: 0,
      End: duration,
    }[e.key];
    // Alt/Ctrl/Cmd+arrow is the browser's, not the slider's.
    // Before the length is known there is nowhere to go: the key stays the page's.
    if (to === undefined || !duration || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    seekTo(to);
  };

  const progress = duration > 0 ? currentTime / duration : 0;
  const bars = heard && waveform?.length ? fitWave(waveform, BAR_COUNT) : BARS;

  return (
    <div className={`${onBubble ? "" : "bg-primary-strong rounded-xl p-3"} w-full select-none`}>
      <p className={`${look.text} text-xs font-medium truncate mb-2`}>{filename}</p>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          className={`shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-colors ${look.button} ${BUTTON_EDGE}`}
          aria-label={isPlaying ? t.pause : t.play}
        >
          {isPlaying ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <rect x="5" y="4" width="4" height="16" rx="1" />
              <rect x="15" y="4" width="4" height="16" rx="1" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="ml-0.5">
              <path d="M5 3.868v16.264c0 .92 1.033 1.457 1.8.938l12.298-8.132a1.1 1.1 0 0 0 0-1.876L6.8 2.93C6.033 2.41 5 2.947 5 3.868z" />
            </svg>
          )}
        </button>

        <div
          ref={waveformRef}
          onClick={seek}
          onKeyDown={seekByKey}
          role="slider"
          tabIndex={0}
          aria-label={t.position}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={t.positionOf(formatTime(currentTime), formatTime(duration))}
          className={`flex-1 min-w-[min(12rem,50vw)] flex items-center justify-between h-8 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 ${look.outline}`}
        >
          {/* Two copies of the bars: dim underneath, bright over them cut off where the
              sound has got to, so a bar can be half played and the fill glides.
              High contrast drops fills and the faded/solid difference: there the
              played bars are in the text colour, the rest in the greyed-out colour,
              with a line in the selection colour where it is. */}
          <div className="relative h-full flex-1">
            <Bars heights={bars} running={loading} colour={look.bar} forced="forced-colors:bg-[GrayText]" className="opacity-35 forced-colors:!opacity-100" />
            <Bars heights={bars} running={loading} colour={look.lit} forced="forced-colors:bg-[CanvasText]" className="absolute inset-0 opacity-95 forced-colors:!opacity-100" style={{ clipPath: `inset(0 ${100 - progress * 100}% 0 0)` }} />
            {!loading && duration > 0 && (
              <span
                aria-hidden="true"
                className="hidden forced-colors:block forced-colors:forced-color-adjust-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[Highlight]"
                // Kept inside the slider at both ends: the line is 2px wide and centred.
                style={{ left: `clamp(1px, ${Math.min(1, progress) * 100}%, calc(100% - 1px))` }}
              />
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between mt-2">
        <span className={`${look.text} text-xs tabular-nums`}>{formatTime(currentTime)}</span>
        <button
          type="button"
          onClick={cycleSpeed}
          aria-label={t.speed(`${SPEEDS[speedIdx]}×`)}
          className={`text-xs font-medium transition-colors rounded px-1.5 py-0.5 ${look.chip} ${BUTTON_EDGE}`}
        >
          {SPEEDS[speedIdx]}×
        </button>
        <span className={`${look.text} text-xs tabular-nums`}>{formatTime(duration)}</span>
      </div>
    </div>
  );
}

/** On the purple box, or on "mine"'s purple bubble (both --primary-strong). `bar`: the wave not yet heard, dimmed; `lit`: heard. */
const ON_PURPLE = {
  text: "text-primary-strong-foreground",
  button: "bg-primary-strong-foreground text-primary-strong enabled:hover:bg-violet-50",
  outline: "focus-visible:outline-white",
  bar: "bg-primary-strong-foreground",
  lit: "bg-primary-strong-foreground",
  chip: "text-primary-strong bg-primary-strong-foreground enabled:hover:bg-violet-50",
  // What the words on a broken clip's line stand on: the box's or the bubble's own colour.
  ground: "bg-primary-strong",
};

/**
 * On the other side's grey bubble, B of "Indgående lydbeskeder på web" (Thea,
 * 2026-12-01): the page's text colour, with the primary colour for the play
 * button and the part already heard.
 */
const THEIRS = {
  text: "text-foreground",
  button: "bg-primary text-background enabled:hover:opacity-85",
  outline: "focus-visible:outline-foreground",
  bar: "bg-foreground",
  lit: "bg-primary",
  chip: "text-foreground bg-primary/15 enabled:hover:bg-primary/25",
  ground: "bg-muted",
};

/**
 * One row of the wave's bars, filling its box. ALWAYS A GAP BETWEEN THEM
 * (Thea, 2026-12-01): every clip has the same number of bars, so a long one
 * has fewer seconds to a bar, never more bars; in a narrow box the bars grow
 * thinner and the 2px gap stays, where 3px bars used to run together. `running`: a wave runs through
 * them, bar after bar, while the clip loads; still for someone who asked for
 * less motion. A change of `heights` (the clip's own wave arriving) glides.
 */
function Bars({ heights, running, colour, forced, className, style }: { heights: readonly number[]; running: boolean; colour: string; forced: string; className: string; style?: React.CSSProperties }) {
  return (
    <div aria-hidden="true" className={`flex h-full items-center justify-between gap-[2px] ${className}`} style={style}>
      {heights.map((h, i) => (
        <div
          key={i}
          className={`flex-1 min-w-0 max-w-[3px] rounded-full ${colour} forced-colors:forced-color-adjust-none ${forced} transition-[height] duration-500 ease-out motion-reduce:transition-none motion-reduce:!animate-none`}
          style={{ height: `${h}%`, animation: running ? `audioRun 0.7s ease-in-out ${(i * 0.035).toFixed(3)}s infinite alternate` : undefined }}
        />
      ))}
    </div>
  );
}
