"use client";

import { useState } from "react";
import { cn } from "./cn";

/** The track of a switch that is on. `SwitchLook` in Inviter en ven draws the same switch inside a menu row. */
export const SWITCH_TRACK_ON = "bg-violet-600";

/**
 * THE APP'S ONE ON/OFF SWITCH. There used to be three designs across twelve
 * hand-built copies; this is the "small knob" one (a 16px knob, 4px from the
 * track's edge), everywhere.
 *
 * HIGH CONTRAST. Windows' forced colours drop background colours, and a
 * switch drawn only with fills vanished — track and knob both. Here it opts
 * out of the forced palette (`forced-color-adjust: none`, inherited by the
 * knob) and paints itself in system colours instead: a `ButtonText` outline
 * round the track, the knob in `ButtonText` when off, and when on a
 * `Highlight` track with a `HighlightText` knob. Disabled is `GrayText`.
 *
 * NOT KNOWN YET (`unknown`, while the setting loads): an empty grey track, no
 * knob — rather than "off", which then flipped to "on" as the setting arrived
 * and read as a flicker. When it is known the knob fades in where it belongs,
 * without sliding there.
 */

export function Switch({
  checked,
  onChange,
  disabled = false,
  muted = false,
  unknown = false,
  id,
  className,
  ...aria
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** Not in effect (e.g. push is on but this device cannot receive it):
   *  grey instead of violet, so "on" is never mistaken for working. On is a
   *  grey track with the white knob right; off a grey ring with a grey knob
   *  left, all in `--control-muted` (gray-500: 3.7:1 or more on the page,
   *  the white knob 4.8:1 on it), so it is dimmed without going faint. Høj
   *  kontrast's grey takes the tick past 7:1 (in dark on a black knob). */
  muted?: boolean;
  /** The setting has not loaded yet: no knob, and not pressable. */
  unknown?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  title?: string;
}) {
  // Once unknown, the knob arrives by fading in, in place.
  const [wasUnknown, setWasUnknown] = useState(unknown);
  if (unknown && !wasUnknown) setWasUnknown(true);
  const on = checked && !unknown;
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={on}
      // Not pressable while unknown, but not drawn dimmed either: the empty
      // track is the whole message, and nothing should brighten on arrival.
      aria-busy={unknown || undefined}
      aria-disabled={unknown || undefined}
      disabled={disabled}
      onClick={() => {
        if (!unknown) onChange(!checked);
      }}
      {...aria}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
        "disabled:opacity-50 disabled:cursor-not-allowed",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500",
        // Off (and not known yet): gray-300 in light mode — the page's gray-100
        // all but hid the track, leaving a white knob on its own.
        on
          ? muted ? "bg-control-muted" : SWITCH_TRACK_ON
          : muted && !unknown ? "bg-transparent shadow-[inset_0_0_0_2px_var(--control-muted)]" : "bg-[#858d9a] dark:bg-[#6b7280]",
        // High contrast: its own system colours, never invisible.
        "forced-colors:forced-color-adjust-none forced-colors:outline forced-colors:outline-[color:ButtonText]",
        on ? "forced-colors:bg-[color:Highlight]" : "forced-colors:bg-[color:Canvas]",
        "forced-colors:disabled:outline-[color:GrayText] forced-colors:disabled:opacity-100",
        className,
      )}
    >
      {!unknown && (
        <span
          aria-hidden
          className={cn(
            "inline-block h-4 w-4 rounded-full transition-transform",
            muted ? (on ? "bg-control-muted-knob" : "bg-control-muted") : "bg-white",
            wasUnknown && "animate-fade-in",
            on ? "translate-x-6" : "translate-x-1",
            on ? "forced-colors:bg-[color:HighlightText]" : "forced-colors:bg-[color:ButtonText]",
            disabled && "forced-colors:bg-[color:GrayText]",
            muted && on && "flex items-center justify-center text-control-muted forced-colors:text-[color:Highlight]",
          )}
        >
          {/* Muted on is a grey track, as a dark-mode off one is: the tick
              says on without the knob's side alone. */}
          {muted && on && (
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          )}
        </span>
      )}
    </button>
  );
}
