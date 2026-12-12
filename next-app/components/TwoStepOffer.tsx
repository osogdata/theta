"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { AUTH_HEADING, AUTH_INTRO, buttonClass, ghostButtonClass } from "@/app/login/AuthCard";
import { useDismissTwoStepOffer, useOneAtATime } from "@/lib/hooks/useTwoStep";
import { setupPath } from "@/lib/twoStep";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";

/**
 * "BESKYT DIN KONTO" (decisions 6 and 7): right after a sign-in
 * (`/login/beskyt-din-konto`) and as the welcome's last step, for an account
 * `Me.twoStepOffer` names. "Slå totrinsbekræftelse til" opens the setup,
 * which comes back to `next`; "Ikke nu" (the welcome's "Spring over") tells
 * the server, which asks again in 30 days, once, and then goes on.
 */
export function TwoStepOffer({ welcome = false, next, onSkipped }: { welcome?: boolean; next: string; onSkipped: () => void }) {
  const t = useT(m);
  const dismiss = useDismissTwoStepOffer();
  const once = useOneAtATime();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1} className={AUTH_HEADING}>
        {t.offerHeading}
      </h1>
      <p className={AUTH_INTRO}>{welcome ? t.offerWelcomeIntro : t.offerIntro}</p>
      <ul className="mt-6 space-y-3">
        {[t.offerMinute, t.offerHow, t.offerLost].map((line) => (
          <li key={line} className="flex gap-3 text-sm text-foreground">
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="mt-px shrink-0 text-primary"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span>{line}</span>
          </li>
        ))}
      </ul>
      <div className="mt-8 flex flex-col gap-2">
        <Link href={setupPath(next)} className={buttonClass}>
          {t.offerTurnOn}
        </Link>
        <button
          type="button"
          disabled={dismiss.isPending}
          // Put off even when the server did not hear it: the reader said no for now.
          onClick={() => once((done) => dismiss.mutate(undefined, { onSettled: () => (done(), onSkipped()) }))}
          className={ghostButtonClass}
        >
          {welcome ? t.offerSkip : t.offerNotNow}
        </button>
      </div>
    </>
  );
}
