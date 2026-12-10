"use client";

import { Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard, buttonClass, errorClass, ghostButtonClass, type AuthBackTarget } from "@/app/login/AuthCard";
import { safeRedirect } from "@/app/login/redirect";
import {
  AppStep,
  CodesStep,
  DoneStep,
  PasskeyStep,
  PROOF_FORM_ID,
  ProofStep,
  SETUP_HEADING_ID,
  type PhoneKind,
  type ProofRefusal,
  type SetupMethod,
} from "@/components/TwoStepSetup";
import { Loader } from "@/components/ui/Loading";
import type { SetupProof } from "@/lib/api/twoStep";
import { deviceOf } from "@/lib/deviceName";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { usePlatformPasskey, useStartTotp, useTwoStep } from "@/lib/hooks/useTwoStep";
import { useTitle } from "@/lib/hooks/useTitle";
import { SETTINGS_PATH } from "@/lib/twoStep";
import { passkeysSupported } from "@/lib/webauthn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStepSettings";
import common from "@/lib/i18n/messages/common";

export default function TwoStepSetupPage() {
  return (
    <Suspense>
      <Wizard />
    </Suspense>
  );
}

type Step = "proof" | "method" | "codes" | "done";

const noSubscription = () => () => {};

/** A phone opens the app with the key; a computer shows the QR code for one. An iPad says "Mac" but has a touch screen. */
function phoneKind(): PhoneKind {
  const { system } = deviceOf(navigator.userAgent);
  if (system === "iPhone" || system === "iPad" || (system === "Mac" && navigator.maxTouchPoints > 1)) return "ios";
  return system === "Android" ? "android" : null;
}

/**
 * `/indstillinger/totrinsbekraeftelse/opsaet` (the setup redo, 2026-12-10,
 * decisions 1-5): turning two-step on, one thing per screen in the sign-in
 * steps' frame, outside the settings frame (`indstillinger/layout.tsx`).
 * "Er det dig?" only for a session older than 15 minutes; Trin 1 suggests a
 * passkey where this device can make one, else the authenticator app; Trin
 * 2 the recovery codes and "Slå totrinsbekræftelse til", which is what turns
 * it on; then Færdig, with a card for one more method. While two-step is on,
 * the same page adds a method: Trin 1 alone, then Færdig.
 *
 * Each step is a history entry, so Back walks them; once on, Back from
 * Færdig leaves rather than showing the codes again. `?redirect=`: where
 * Færdig and the first step's ‹ go (the settings page by default).
 */
function Wizard() {
  const t = useT(m);
  const tc = useT(common);
  useTitle(t.setupTitle);
  const router = useRouter();
  const searchParams = useSearchParams();
  const asked = searchParams.get("redirect");
  const to = asked ? safeRedirect(asked) : SETTINGS_PATH;
  const { data: me } = useMe();
  const twoStep = useTwoStep();
  const data = twoStep.data;
  const platform = usePlatformPasskey();
  const canPasskey = useSyncExternalStore(noSubscription, passkeysSupported, () => false);
  const phone = useSyncExternalStore(noSubscription, phoneKind, () => null);
  const start = useStartTotp();

  const [step, setStep] = useState<Step | null>(null);
  const [method, setMethod] = useState<SetupMethod | null>(null);
  const [proof, setProof] = useState<SetupProof>({});
  const [refusal, setRefusal] = useState<ProofRefusal | null>(null);
  const [mailed, setMailed] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [turnedOn, setTurnedOn] = useState(false);
  const on = useRef(false);

  const heldCodes = useRef(false);
  /** "Er det dig?" pushed the method step: Back from a refusal returns to it rather than stacking another. */
  const fromProof = useRef(false);
  const { reset: dropSecret } = start;

  useEffect(() => {
    // This visit starts at its first step: a reload keeps the entry's state from before.
    const kept = { ...window.history.state };
    delete kept.twoStepSetup;
    window.history.replaceState(kept, "");
  }, []);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const next = (e.state?.twoStepSetup as Step | undefined) ?? null;
      // Turned on: the steps before Færdig are done with.
      if (on.current && next !== "done" && next !== "method") return router.replace(to);
      fromProof.current = false;
      // Back from Trin 2 starts Trin 1 over: the server drops the waiting method with a new secret or new options.
      if (heldCodes.current && next !== "codes") {
        heldCodes.current = false;
        setCodes(null);
        dropSecret();
      }
      setStep(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [router, to, dropSecret]);
  const go = useCallback((next: Step) => {
    window.history.pushState({ ...window.history.state, twoStepSetup: next }, "");
    setStep(next);
  }, []);

  /**
   * The proof went with the first method and was refused, or none went and
   * the session has turned 15 minutes old meanwhile: "Er det dig?", back
   * one step where it was the step before, else as a new one.
   */
  const proofRefused = useCallback(
    (refused: ProofRefusal) => {
      setRefusal(refused);
      // A mailed code is spent or wrong: a new one goes.
      setMailed(false);
      if (fromProof.current) window.history.back();
      else go("proof");
      fromProof.current = false;
    },
    [go],
  );
  // Accepted once, the session is proven for 15 minutes: no proof is sent again (nor a mailed code spent twice).
  const proofAccepted = useCallback(() => setProof({}), []);
  const added = useCallback(
    (recoveryCodes: string[] | null) => {
      setCodes(recoveryCodes);
      heldCodes.current = !!recoveryCodes;
      go(recoveryCodes ? "codes" : "done");
    },
    [go],
  );

  const ready = data && me && platform !== undefined;
  const first = !data?.enabled;
  const needsProof = first && !!data?.setupProofRequired;
  const current: Step = step ?? (needsProof ? "proof" : "method");
  const hasApp = data?.factors.some((f) => f.kind === "totp") ?? false;
  const suggested: SetupMethod | null = platform && canPasskey ? "passkey" : !hasApp ? "app" : canPasskey ? "passkey" : null;
  const chosen = method === "app" ? (hasApp ? suggested : "app") : method === "passkey" ? (canPasskey ? "passkey" : suggested) : suggested;

  // A new step, or the other method: its heading takes the focus, as a sign-in step's does;
  // "Er det dig?" its field, so a phone opens its keyboard.
  const view = ready ? `${current}:${chosen}` : null;
  useEffect(() => {
    if (!view) return;
    requestAnimationFrame(() =>
      (view.startsWith("proof:")
        ? document.querySelector<HTMLElement>(`#${PROOF_FORM_ID} input:not([disabled])`)
        : document.getElementById(SETUP_HEADING_ID)
      )?.focus(),
    );
  }, [view]);

  const leave = { href: to };
  if (!ready) {
    return (
      <AuthCard back={leave} title={t.heading}>
        {twoStep.isError ? (
          <>
            <p role="alert" className={errorClass}>
              {tc.somethingWentWrongTryAgain}
            </p>
            <button type="button" onClick={() => void twoStep.refetch()} className={`${ghostButtonClass} mt-4`}>
              {tc.tryAgain}
            </button>
          </>
        ) : (
          <Loader fill={false} />
        )}
      </AuthCard>
    );
  }

  const initial = step === null;
  // "Er det dig?" leaves: the step before it would only ask for it again.
  const back: AuthBackTarget | undefined =
    current === "done" ? undefined : initial || current === "proof" ? leave : { onClick: () => window.history.back() };

  if (first && !data.mayEnrol) {
    return (
      <AuthCard back={leave} title={t.heading}>
        <p className="text-sm text-foreground">{t.notOpen}</p>
      </AuthCard>
    );
  }

  const stepProps = { counted: first, proof, onAdded: added, onProofRefused: proofRefused, onProofAccepted: proofAccepted };
  return (
    <AuthCard back={back}>
      {current === "proof" ? (
        <ProofStep
          hasPassword={me.hasPassword !== false}
          email={me.email}
          refusal={refusal}
          mailed={mailed}
          onMailed={() => setMailed(true)}
          onProof={(given) => {
            setProof(given);
            setRefusal(null);
            go("method");
            fromProof.current = true;
          }}
        />
      ) : current === "codes" && codes ? (
        <CodesStep
          codes={codes}
          email={me.email}
          onActivated={() => {
            on.current = true;
            setTurnedOn(true);
            go("done");
          }}
          // Trin 2's entry was pushed by Trin 1: Back there starts it over (see the popstate handler).
          onStartOver={() => window.history.back()}
        />
      ) : current === "done" ? (
        <DoneStep
          twoStep={data}
          turnedOn={turnedOn}
          onAddMore={
            !hasApp || canPasskey
              ? () => {
                  setMethod(hasApp ? "passkey" : "app");
                  go("method");
                }
              : undefined
          }
          onDone={() => router.replace(to)}
        />
      ) : chosen === "passkey" ? (
        <PasskeyStep
          {...stepProps}
          other={!hasApp ? { label: t.useAppInstead, onClick: () => setMethod("app") } : undefined}
        />
      ) : chosen === "app" ? (
        <AppStep
          {...stepProps}
          start={start}
          phone={phone}
          other={
            canPasskey
              ? { label: platform && !phone ? t.usePasskeyHere : t.usePasskeyInstead, onClick: () => setMethod("passkey") }
              : undefined
          }
        />
      ) : (
        <>
          <p className="text-sm text-foreground">{t.nothingToAdd}</p>
          <button type="button" onClick={() => router.replace(to)} className={`${buttonClass} mt-6`}>
            {t.done}
          </button>
        </>
      )}
    </AuthCard>
  );
}
