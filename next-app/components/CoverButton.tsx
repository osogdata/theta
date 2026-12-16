import type { ButtonHTMLAttributes } from "react";
import { cn } from "./ui/cn";
import { BUTTON_EDGE } from "./ui/forcedColors";

/**
 * "Skift coverbillede" in a cover's corner — one look on a group, a profile
 * and an event (OSO-1698), as Native's CoverButton (mobile/src/ui/CoverButton.tsx):
 * a camera and the words, white on a dark rounded rectangle (radius 10, never
 * a pill). Høj kontrast makes it solid black with a white edge; Windows high
 * contrast gives it the button's edge on the page's opaque Canvas, so its
 * words never depend on the photo behind it.
 */
const CHIP =
  "absolute bottom-3 right-3 flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-black/60 rounded-[10px] border border-transparent transition-colors high-contrast:bg-black high-contrast:border-white forced-colors:bg-[color:Canvas] " +
  BUTTON_EDGE;

function Camera() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}

/** The chip alone, naming a button around it (a group's whole cover is the button). */
export function CoverChip({ label, className }: { label: string; className?: string }) {
  return (
    <span className={cn(CHIP, className)}>
      <Camera />
      {label}
    </span>
  );
}

/** The chip as the button itself (a profile's cover, an event's). */
export function CoverButton({ label, className, ...props }: { label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        CHIP,
        "hover:bg-black/75 high-contrast:hover:bg-black forced-colors:hover:bg-[color:Canvas] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-70",
        className,
      )}
      {...props}
    >
      <Camera />
      {label}
    </button>
  );
}
