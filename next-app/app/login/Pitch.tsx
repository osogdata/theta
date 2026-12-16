import type { ReactNode } from "react";
import { FEEDBACK_GLYPH, GROUP_GLYPH } from "@/components/HeaderIcons";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import { ThetaMark } from "@/components/ThetaMark";

/**
 * WHAT THETA IS, BESIDE THE LOGIN (Figma "Theta — Opslagskort", Login,
 * 2026-11-27): the mark and "Theta", the pink headline, then three points with
 * an icon each — who owns it (an outline of Denmark), what you can do (Theta's group icon),
 * and that it is still being built (the feedback bulb, as in the header).
 *
 * Desktop draws it on the grey half, left-aligned with an intro line under
 * the headline; a phone centres the brand and the headline and leaves the
 * intro out (`compact`).
 *
 * Marked `data-backdrop-quiet`, so the flickering field behind it thins to a
 * veil where there is text to read.
 */
export function Pitch({ compact = false }: { compact?: boolean }) {
  const t = useT(m);
  const Headline = compact ? "h1" : "p";
  return (
    // A phone's blocks are its screen's own flex items (`contents`), so the
    // screen spreads them: brand at the top, points in the middle, buttons last.
    <div className={compact ? "contents" : "flex w-full max-w-[460px] flex-col gap-6"}>
      <div data-backdrop-quiet className={compact ? "flex w-full flex-col items-center gap-[clamp(10.5px,calc(10.5px_+_(100svh_-_700px)_*_0.0458),16px)] text-center" : "flex flex-col gap-3"}>
        {/* The wordmark, not the page's h1: that is the form's "Log ind på Theta" (WCAG 1.3.1). */}
        <p className="flex items-center gap-1">
          <ThetaMark width={24} height={24} className={compact ? "size-[clamp(21px,calc(21px_+_(100svh_-_700px)_*_0.025),24px)]" : "size-6"} />
          <span className="font-display text-base leading-[22px] tracking-[-0.02em] text-foreground">
            Theta{/* i18n-ignore: the product name */}
          </span>
        </p>
        {/* A phone's first screen has no form in sight, so its headline is the page's h1
            there; beside the desktop's form, whose "Log ind på Theta" is, it is text. */}
        <Headline className={`font-display text-[32px] text-accent [text-wrap:balance] ${compact ? "leading-[1.18]" : "leading-[1.15]"}`}>
          {t.pitchHeadline(<br aria-hidden />)}
        </Headline>
        {!compact && (
          <p className="font-display text-base leading-[22px] tracking-[-0.02em] text-foreground">{t.pitchIntro}</p>
        )}
      </div>
      <ul data-backdrop-quiet className={compact ? "flex w-full max-w-[444px] flex-col gap-[clamp(19.6px,calc(19.6px_+_(100svh_-_700px)_*_0.1033),32px)]" : "flex flex-col gap-8"}>
        <Point icon={<Glyph>{HANDSHAKE_GLYPH}</Glyph>}>{t.pitchOwned}</Point>
        <Point icon={<Glyph>{GROUP_GLYPH}</Glyph>}>{t.pitchFeatures}</Point>
        <Point icon={<Glyph>{FEEDBACK_GLYPH}</Glyph>}>{t.pitchFeedback}</Point>
      </ul>
    </div>
  );
}

function Point({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="shrink-0 pt-0.5">{icon}</span>
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">{children}</p>
    </li>
  );
}

/** One of Theta's line icons at the pitch's 24px. */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="block text-foreground">
      {children}
    </svg>
  );
}

/**
 * A handshake as a line icon, in the stroke of the pitch's other two: built by
 * a cooperative and owned together. Shared with the app's pitch
 * (mobile/src/auth/PitchSlider.tsx `HANDSHAKE_PATHS`).
 */
const HANDSHAKE_GLYPH = (
  <>
    <path d="M11 17l2 2a1 1 0 1 0 3-3" />
    <path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4" />
    <path d="m21 3 1 11h-2" />
    <path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3" />
    <path d="M3 4h8" />
  </>
);
