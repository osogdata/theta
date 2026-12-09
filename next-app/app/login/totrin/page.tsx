"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { isThetaError } from "@theta/api-client";
import { useTitle } from "@/lib/hooks/useTitle";
import { useTwoStep } from "@/lib/hooks/useTwoStep";
import { useLogout } from "@/lib/hooks/useLogout";
import { TwoStepChallenge, firstView, type TwoStepView } from "@/components/TwoStepChallenge";
import { Loader } from "@/components/ui/Loading";
import { AUTH_HEADING, AuthCard, errorClass, ghostButtonClass } from "@/app/login/AuthCard";
import { safeRedirect } from "@/app/login/redirect";
import { redeemEventSignup, redeemGroupCreation, redeemGroupCreationCode } from "@/lib/api/session";
import { takeResume } from "@/lib/twoStep";
import { LAUNCH_CREATE_PATH } from "@/lib/standalonePages";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";
import common from "@/lib/i18n/messages/common";

/**
 * A REDEEM THAT ONLY SIGNED IN (`lib/twoStep.ts`, `takeResume`): confirming a
 * community or an event sign-up acts only once two-step is passed, so it is
 * sent again here and its answer says where to go. Held for verification: the
 * launch page, which shows the kept community. Refused: back to the page it
 * was pressed on, which says why when pressed again.
 */
async function resumed(): Promise<string | null> {
  const taken = takeResume();
  if (!taken) return null;
  const { resume, from } = taken;
  try {
    const { redirect } =
      resume.kind === "eventSignup"
        ? await redeemEventSignup(resume.token)
        : resume.kind === "groupCreation"
          ? await redeemGroupCreation(resume.token)
          : await redeemGroupCreationCode(resume.email, resume.code);
    return safeRedirect(redirect);
  } catch (err) {
    return isThetaError(err, "groupCreationHeld") ? LAUNCH_CREATE_PATH : safeRedirect(from);
  }
}

export default function TwoStepPage() {
  return (
    <Suspense>
      <TwoStepScreen />
    </Suspense>
  );
}

/**
 * `/login/totrin` (OSO-2225, spec D4): the second step of signing in to an
 * account with Totrinsbekræftelse. Every sign-in whose answer says
 * `twoStepRequired` comes here (`lib/api/session.ts`), and so does any page
 * whose requests a pending session gets refused (`lib/twoStep.ts`), with
 * `?redirect=` saying where to go after.
 *
 * Passed, it loads that page anew: everything read before was refused.
 * "Log ud" is always here, for somebody who cannot pass it on this device.
 */
function TwoStepScreen() {
  const t = useT(m);
  const tc = useT(common);
  useTitle(t.pageTitle);
  const searchParams = useSearchParams();
  const to = safeRedirect(searchParams.get("redirect"));
  const twoStep = useTwoStep();
  const logout = useLogout("/login");
  const [signingOut, setSigningOut] = useState(false);
  const data = twoStep.data;
  const signedOut = isThetaError(twoStep.error, "unauthenticated");
  const passed = data !== undefined && !data.pending;
  /** Passed here: `onVerified` goes on (and may resume a redeem first), not the effect below. */
  const verified = useRef(false);

  useEffect(() => {
    if (verified.current) return;
    if (signedOut) window.location.replace(`/login?redirect=${encodeURIComponent(to)}`);
    // Not pending (passed in another tab, or two-step was turned off): on.
    else if (passed) window.location.replace(to);
  }, [signedOut, passed, to]);

  // Each view is a history entry on this page, so Back walks them before it leaves.
  const [view, setView] = useState<TwoStepView | null>(null);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => setView((e.state?.twoStepView as TwoStepView | undefined) ?? null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const show = (next: TwoStepView) => {
    window.history.pushState({ ...window.history.state, twoStepView: next }, "");
    setView(next);
  };

  const signOut = (
    <button
      type="button"
      disabled={signingOut}
      onClick={async () => {
        setSigningOut(true);
        await logout();
        setSigningOut(false);
      }}
      className={`${ghostButtonClass} mt-8`}
    >
      {t.signOut}
    </button>
  );

  if (!data || passed || signedOut) {
    return (
      <AuthCard title={t.heading}>
        {twoStep.isError && !signedOut ? (
          <>
            <p role="alert" className={errorClass}>
              {tc.somethingWentWrongTryAgain}
            </p>
            <button type="button" onClick={() => void twoStep.refetch()} className={`${ghostButtonClass} mt-4`}>
              {tc.tryAgain}
            </button>
            {signOut}
          </>
        ) : (
          <Loader fill={false} />
        )}
      </AuthCard>
    );
  }

  const current = view ?? firstView(data.methods);
  return (
    <AuthCard back={view ? { onClick: () => window.history.back() } : undefined}>
      <TwoStepChallenge
        methods={data.methods}
        view={current}
        onView={show}
        codeHeading={t.heading}
        focusOnMount
        heading={(text, id) => (
          <h1 id={id} tabIndex={-1} className={AUTH_HEADING}>
            {text}
          </h1>
        )}
        onVerified={async () => {
          verified.current = true;
          window.location.replace((await resumed()) ?? to);
        }}
      />
      {signOut}
    </AuthCard>
  );
}
