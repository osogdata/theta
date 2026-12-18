"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THE SIGN-IN STEPS' FRAME (Figma "Theta — Opslagskort", "Check email",
 * 2026-11-27): one centred column on the page's own white — a round back
 * button, the small "Theta" in the brand violet, then the step's own
 * heading, text and form. Every sign-in screen after the first uses it: the
 * code from the mail, the mail link's page, a forgotten or new password, a new
 * account. The first screen, `/login`, is the split one (`AuthSplit`).
 *
 * The column is the frame's 402px less its 32px sides, and it scrolls with the
 * page when a step is taller than the screen.
 */
export function AuthCard({
  children,
  cardClassName,
  back,
  title,
}: {
  children: ReactNode;
  cardClassName?: string;
  /** A hidden h1 for a state that draws no heading of its own — as `CenteredCard`'s `title` (WCAG 1.3.1). */
  title?: string;
  /** The round "‹" above the step: where it goes, or what it does. None on a page reached from nowhere. */
  back?: AuthBackTarget;
}) {
  // Read once, as the step mounts: set by the link that led here (`slideIntoNextStep`).
  const [slideIn] = useState(() => {
    try {
      return typeof window !== "undefined" && window.sessionStorage.getItem(SLIDE_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.removeItem(SLIDE_KEY);
    } catch {
      // Private mode: there was nothing to read either.
    }
  }, []);
  const [leaving, setLeaving] = useState(false);
  /**
   * Back to the login, ONCE (the slide's end and the give-up timer may both
   * ask), and only where there is a page to go back to: a step opened in a
   * new tab has none, and goes to its link instead.
   */
  const wentBack = useRef(false);
  const leave = () => {
    if (wentBack.current) return;
    wentBack.current = true;
    if (window.history.length > 1) window.history.back();
    else window.location.assign(back && "href" in back ? back.href : "/login");
  };
  // As /login's: should the slide's end never come, go back anyway.
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(leave, SLIDE_GIVE_UP_MS);
    return () => clearTimeout(t);
    // `leave` reads refs and props that do not change while it waits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);
  // Came in sliding from the login: Back slides it out again, then steps back
  // to the login (which is the page before it). Anything else goes back as before.
  const slidBack: AuthBackTarget | undefined =
    back && slideIn
      ? {
          onClick: () => {
            if (stepSlides()) setLeaving(true);
            else leave();
          },
        }
      : back;
  return (
    <div
      onAnimationEnd={(e) => {
        if (leaving && e.target === e.currentTarget) leave();
      }}
      className={`min-h-dvh bg-background${leaving ? " animate-auth-step-out" : slideIn ? " animate-auth-step-in" : ""}`}
    >
      {/* A div: the root layout's <main id="indhold"> is already around it. */}
      <div className="mx-auto w-full max-w-[402px] px-8 py-6 lg:py-16">
        <AuthStepHead back={slidBack} />
        <div className={cardClassName}>
          {title && <h1 className="sr-only">{title}</h1>}
          {children}
        </div>
      </div>
    </div>
  );
}

const SLIDE_KEY = "theta-auth-slide";

/**
 * THE NEXT SIGN-IN PAGE SLIDES IN (a phone only, `.animate-auth-step-in`):
 * call it from the link that opens it. Only a link pressed on this page does
 * it, never a page opened from a mail or typed in — and a full load never
 * reads the mark (it is gone by then), so the server's page and the first
 * client render agree.
 */
export function slideIntoNextStep(e: MouseEvent) {
  // A plain click only: one that opens a new tab leaves this page where it is.
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  try {
    window.sessionStorage.setItem(SLIDE_KEY, "1");
  } catch {
    // Private mode: the page simply appears.
  }
}

/** How long a slide may take before the step moves on without its end (the slides are 0.25–0.3s). */
export const SLIDE_GIVE_UP_MS = 450;

/** Whether a sign-in step slides here: a phone's width, and motion not reduced (as `.animate-auth-step-*`). */
export function stepSlides(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 63.99rem) and (prefers-reduced-motion: no-preference)").matches;
}

export type AuthBackTarget = { href: string; onClick?: (e: MouseEvent<HTMLAnchorElement>) => void } | { onClick: () => void };

/** The back button and the small "Theta" over a step's heading: `AuthCard`'s, and `/login`'s own once it leaves the split. */
export function AuthStepHead({ back, className }: { back?: AuthBackTarget; className?: string }) {
  return (
    <div className={className}>
      {back && <AuthBack target={back} />}
      {/* The wordmark, not the page's h1: that is the step's own heading, which says what the page is for (WCAG 1.3.1). */}
      <p className={`${AUTH_SMALL_WORDMARK} mb-2`} style={{ fontFamily: "Neureal, var(--font-inter), sans-serif" }}>
        Theta{/* i18n-ignore: the product name */}
      </p>
    </div>
  );
}

/**
 * THE STEP'S WAY BACK: a 44px round button (Lucide's chevron-left on the
 * muted fill), 48px above the brand. A link where it leads somewhere, a button
 * where it steps back through the page's own history.
 */
export function AuthBack({ target, label }: { target: AuthBackTarget; label?: string }) {
  const t = useT(m);
  label ??= t.back;
  const glyph = (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
  if ("href" in target) {
    return (
      <Link href={target.href} onClick={target.onClick} aria-label={label} className={AUTH_BACK}>
        {glyph}
      </Link>
    );
  }
  return (
    <button type="button" onClick={target.onClick} aria-label={label} className={AUTH_BACK}>
      {glyph}
    </button>
  );
}

const AUTH_BACK =
  "mb-12 flex size-11 items-center justify-center rounded-full border-2 border-background bg-muted text-foreground hover:bg-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:border-[color:ButtonText]";

/** "Theta" small, in the brand violet — the brand over a step (Neureal 16/22, as the frame). */
export const AUTH_SMALL_WORDMARK =
  "w-fit text-base leading-[22px] tracking-[-0.02em] text-primary forced-colors:text-[color:CanvasText]";

/** A step's heading — the page's h1 (`PAGE_TITLE`, the frame's Heading/Page). */
export const AUTH_HEADING = `${PAGE_TITLE} outline-none`;
/** The line under it (Body/Small: Inter Regular 14/20). */
export const AUTH_INTRO = "mt-2 text-sm font-normal text-foreground";

/** A space between 40px and 12px, the first thing to give (`CenteredCard`). */
export const ROOM = "shrink-[4] basis-10 min-h-3 max-h-10 w-full";

/* THE SIGN-IN PAGES' CONTROLS — Theta's `Button` and `Input` (components/ui),
   at the 44px height the frames draw. Class strings, for the forms that build
   their own buttons (a link styled as one, a submit with a spinner). */
const CONTROL =
  "w-full h-11 px-4 inline-flex items-center justify-center gap-2 rounded-control text-sm font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
/** The main action: primary, "Log ind". */
export const buttonClass = `${CONTROL} bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover ${BUTTON_EDGE}`;
/** A choice beside it: outline, "Ny på Theta? Opret konto" (violet edge and words, as `Button`'s outline). */
export const secondaryButtonClass = `${CONTROL} border border-primary text-primary hover:bg-primary-muted`;
/** The quietest: ghost, "Spring over". */
export const ghostButtonClass = `${CONTROL} text-foreground hover:bg-muted`;
export const linkClass =
  "text-sm text-primary hover:text-primary-hover transition-colors";
export const errorClass = "text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2";
