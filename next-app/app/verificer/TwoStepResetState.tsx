"use client";

import { useEffect, useRef } from "react";
import { AUTH_INTRO, buttonClass, ghostButtonClass, secondaryButtonClass } from "@/app/login/AuthCard";
import { SUPPORT_EMAIL } from "@/lib/support";
import { startMitidReset, twoStepPath } from "@/lib/twoStep";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";
import common from "@/lib/i18n/messages/common";

/**
 * WHAT A MITID RESET OF TWO-STEP CAME TO (OSO-2225, spec D7.2), on
 * `/verificer` where MitID returns. Reset: the session is a full one now, so
 * on to setting it up again, or later to where the reader was going. Not
 * reset: why, and back to the two-step screen (or "Kontakt os" when MitID
 * cannot do it for this account). Every move is a full load: the session
 * changed under the page.
 */
export function TwoStepResetState({
  outcome,
  returnTo,
}: {
  outcome: "reset" | "mismatch" | "notPossible" | "failed";
  returnTo: string;
}) {
  const t = useT(m);
  const tc = useT(common);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  if (outcome === "reset") {
    return (
      <div className="space-y-6 text-left">
        <div className="space-y-2">
          <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-foreground outline-none">
            {t.resetDoneHeading}
          </h1>
          <p role="status" className={AUTH_INTRO}>
            {t.resetDoneBody}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <a href="/indstillinger/konto/totrinsbekraeftelse" className={buttonClass}>
            {t.resetSetUp}
          </a>
          <a href={returnTo} className={ghostButtonClass}>
            {t.resetLater}
          </a>
        </div>
      </div>
    );
  }

  const message =
    outcome === "mismatch" ? t.resetMismatch : outcome === "notPossible" ? t.resetNotPossible : tc.somethingWentWrongTryAgain;
  return (
    <div className="space-y-6 text-left">
      <div className="space-y-2">
        <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-foreground outline-none">
          {t.resetFailedHeading}
        </h1>
        <p role="alert" className="text-sm text-foreground">
          {message}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        {outcome === "notPossible" ? (
          <a href={`mailto:${SUPPORT_EMAIL}`} className={buttonClass}>
            {t.contactUs}
          </a>
        ) : (
          <button type="button" onClick={() => startMitidReset(returnTo)} className={buttonClass}>
            {tc.tryAgain}
          </button>
        )}
        <a href={twoStepPath(returnTo)} className={secondaryButtonClass}>
          {t.resetBack}
        </a>
      </div>
    </div>
  );
}
