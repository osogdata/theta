"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import { LoginCard, type LoginStep } from "@/components/LoginCard";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import connect from "@/lib/i18n/messages/connect";
import { AUTH_HEADING, AuthStepHead, SLIDE_GIVE_UP_MS, buttonClass, secondaryButtonClass, slideIntoNextStep, stepSlides } from "./AuthCard";
import { ConnectingAppNotice, useConnectingApp } from "./ConnectingApp";
import { GroupNamesBackdrop } from "./GroupNamesBackdrop";
import { Pitch } from "./Pitch";
import { safeRedirect } from "./redirect";
import { afterSignIn } from "@/lib/twoStep";
import { signUpHref } from "@/lib/loginHref";

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

/**
 * `/login` (Figma "Theta — Opslagskort", Login desktop and mobile, 2026-11-27).
 *
 * DESKTOP (lg and up) IS SPLIT: the pitch on the grey half, over the
 * flickering group names that the pointer reveals, and the form on the white
 * half. Once a code is on its way ("Tjek din mail") the grey half goes and the
 * step stands alone in one column, as every later sign-in step does.
 *
 * A PHONE SHOWS THE PITCH FIRST, with "Log ind" and "Ny på Theta? Opret konto"
 * under it; "Log ind" opens the form as a step of its own (one column, a way
 * back). That is a history entry, so the phone's own Back returns to the
 * pitch. The form is one and the same element throughout — only what is drawn
 * around it changes — so what was typed survives a resize.
 */
function LoginForm() {
  const t = useT(m);
  const c = useT(connect);
  useTitle(t.signInTitle);
  const router = useRouter();
  const searchParams = useSearchParams();
  // Sent here by an app signing the reader in with Theta: say so, or it looks like any login.
  const redirect = searchParams.get("redirect");
  const app = useConnectingApp(redirect);
  // "Opret konto" goes back to where the sign-in would (R4): `?redirect=` along, same-site only.
  const signUp = signUpHref(redirect ? safeRedirect(redirect) : "");
  const [step, setStep] = useState<LoginStep>("start");
  /** A phone's "Log ind" pressed: the form instead of the pitch. */
  const [formOpen, setFormOpen] = useState(false);

  useEffect(() => {
    const sync = () => setFormOpen(window.history.state?.loginForm === true);
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  /**
   * THE FORM SLIDES OVER THE PITCH ON A PHONE, in and out (the designer,
   * 2026-11-27). While it moves, the pitch stays drawn under it and the form
   * lies over it (`sliding`); when the slide ends the pitch goes (in) or Back
   * is taken (out). Only where the slide plays: elsewhere no animation ends,
   * so nothing may wait for one.
   */
  const [sliding, setSliding] = useState<"in" | "out" | null>(null);
  /** The slide-out's step back, once: the slide's end and the give-up timer may both ask. */
  const wentBack = useRef(false);
  const stepBackOnce = () => {
    if (wentBack.current) return;
    wentBack.current = true;
    window.history.back();
  };
  useEffect(() => {
    const done = () => {
      wentBack.current = false;
      setSliding(null);
    };
    window.addEventListener("popstate", done);
    return () => window.removeEventListener("popstate", done);
  }, []);
  // The slide's end is what moves on; should it never come (the animation did
  // not run), a moment later moves on anyway, so Back never sticks.
  useEffect(() => {
    if (!sliding) return;
    const t = setTimeout(() => {
      if (sliding === "out") stepBackOnce();
      else setSliding(null);
    }, SLIDE_GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [sliding]);
  const openForm = () => {
    window.history.pushState({ ...window.history.state, loginForm: true }, "");
    setFormOpen(true);
    if (stepSlides()) setSliding("in");
  };

  const split = step === "start";
  /** A phone, before "Log ind": the pitch and its two buttons, no form. */
  const welcome = split && !formOpen;
  const back = {
    onClick: () => {
      // The form's own Back on a phone slides it away first. (The phone's
      // Back gesture has a slide of its own and is not doubled.)
      if (split && formOpen && stepSlides()) setSliding("out");
      else window.history.back();
    },
  };

  return (
    <div className="min-h-dvh bg-background lg:flex">
      <section
        className={cn(
          "relative isolate flex-col overflow-hidden",
          split ? (formOpen && !sliding ? "hidden lg:flex" : "flex") : "hidden",
          // A phone: the whole screen, grey strongest a fifth of the way down
          // (behind the headline), fading to white at the bottom and the top
          // (the designer's pick, 2026-11-27): no hard edge under Safari's
          // address bar, whose area below the page is white.
          "min-h-dvh items-center justify-center bg-gradient-to-b from-background from-0% via-muted via-20% to-background to-100% px-8 py-[clamp(28px,calc(28px_+_(100svh_-_700px)_*_0.1667),48px)]",
          // Desktop: the left half, grey all over, the pitch in its middle.
          "lg:flex-1 lg:justify-center lg:bg-none lg:bg-muted lg:p-12",
        )}
      >
        {/* On a phone the field shows where the grey does, and fades with it. */}
        <GroupNamesBackdrop className="[mask-image:linear-gradient(to_bottom,transparent_0%,black_20%,transparent_100%)] lg:[mask-image:none]" />
        {/* A phone's blocks spread over the screen's height, but no further than
            800px: on a tall screen they stay together, centred (the designer,
            2026-11-27). Desktop has no such box (`lg:contents`). */}
        {/* On a short phone the spacing and the mark shrink so the welcome
            fits the screen without scrolling: Figma's sizes from 820px of
            height up, tightening evenly to the smallest at 700px (also in
            Pitch). The TEXT keeps its size, so zooming still enlarges it fully
            (WCAG 1.4.4); `svh`, not `dvh`, keeps the sizes still while the
            browser's bars slide. */}
        <div className="flex max-h-[800px] w-full flex-1 flex-col items-center justify-between gap-[clamp(17.5px,calc(17.5px_+_(100svh_-_700px)_*_0.1875),40px)] lg:contents">
          <div className="contents lg:hidden">
            <Pitch compact />
          </div>
          <div className="hidden w-full justify-center lg:flex">
            <Pitch />
          </div>
          <div className={cn("flex w-full max-w-[322px] flex-col gap-[clamp(10.5px,calc(10.5px_+_(100svh_-_700px)_*_0.0458),16px)] lg:hidden", !welcome && "hidden")}>
            <button type="button" onClick={openForm} className={cn(buttonClass, "h-[clamp(44px,calc(44px_+_(100svh_-_700px)_*_0.0333),48px)] text-base")}>
              {t.signIn}
            </button>
            <Link href={signUp} onClick={slideIntoNextStep} className={cn(secondaryButtonClass, "h-[clamp(44px,calc(44px_+_(100svh_-_700px)_*_0.0333),48px)] bg-background text-base")}>
              {t.newHere}
            </Link>
          </div>
        </div>
      </section>
      <section
        onAnimationEnd={(e) => {
          if (e.target !== e.currentTarget) return;
          if (sliding === "out") stepBackOnce();
          else if (sliding === "in") setSliding(null);
        }}
        className={cn(
          // On a phone it slides in as "Log ind" shows it, and out on its Back (globals.css).
          // Only while it moves: a reload with the form open must not replay it.
          sliding === "out" ? "animate-auth-step-out" : sliding === "in" && "animate-auth-step-in",
          "flex-col items-center",
          welcome ? "hidden lg:flex" : "flex",
          split ? "lg:flex-1 lg:justify-center lg:py-12" : "w-full",
          // Over the pitch while it moves.
          sliding && "fixed inset-0 z-20 overflow-y-auto bg-background",
        )}
      >
        <div className={cn("w-full max-w-[402px] px-8 py-6 lg:py-16", split && "lg:max-w-[384px] lg:p-8")}>
          {/* The step's head: a way back and the small "Theta" — not beside the pitch, which has its own. */}
          <AuthStepHead back={back} className={split ? "lg:hidden" : undefined} />
          <LoginCard
            heading={app ? c.signInHeading : t.signInHeading}
            headingClassName={cn(AUTH_HEADING, "lg:text-xl lg:font-semibold")}
            // A phone's form (Figma "Login screen tweaks", "Login -mobile") has "Opret konto" lower down, without the edge.
            newHereClassName="mt-12 border-transparent lg:mt-4 lg:border-primary"
            newHereHref={signUp}
            notice={app && <ConnectingAppNotice app={app} />}
            onStepChange={setStep}
            onSignedIn={(fullLoad) => {
              const to = afterSignIn(safeRedirect(redirect));
              // Replace either way: Back must not return to the form, signed in.
              if (fullLoad) window.location.replace(to);
              else router.replace(to);
            }}
          />
        </div>
      </section>
    </div>
  );
}
