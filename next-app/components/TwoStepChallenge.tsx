"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isThetaError } from "@theta/api-client";
import type { TwoStep } from "@/lib/api/twoStep";
import { useVerifyTwoStep } from "@/lib/hooks/useTwoStep";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { CodeBoxes } from "@/app/login/CodeBoxes";
import { AUTH_INTRO, buttonClass, ghostButtonClass, secondaryButtonClass } from "@/app/login/AuthCard";
import { SUPPORT_EMAIL } from "@/lib/support";
import { passkeyCancelled, passkeysSupported } from "@/lib/webauthn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";
import common from "@/lib/i18n/messages/common";

/** `code`: the authenticator app. `help`: "Kan du ikke bruge …?" and what is left. */
export type TwoStepView = "passkey" | "code" | "recovery" | "help";

/** A passkey, where this browser can use one. */
const canUsePasskey = (methods: TwoStep["methods"]) => methods.passkey && passkeysSupported();

/**
 * Where a challenge starts: a passkey if there is one this browser can use,
 * else the app's code, else a recovery code, else the help.
 */
export function firstView(methods: TwoStep["methods"]): TwoStepView {
  return canUsePasskey(methods) ? "passkey" : methods.totp ? "code" : methods.recoveryCode ? "recovery" : "help";
}

/**
 * THE SECOND FACTOR, ASKED FOR (OSO-2225, spec D4/D6/D7). One form for the
 * two-step screen after signing in (`/login/totrin`) and the step-up sheet
 * (`TwoStepStepUpHost`), so the two cannot drift.
 *
 * Its views are the caller's to keep (`view`, `onView`): the page makes each
 * one a history entry, so the browser's Back walks them; the sheet steps back
 * with its ‹. A new view takes the focus to its heading, as a sign-in step
 * does; `heading` draws it (an h1 on the page, the dialog's title in the sheet).
 *
 * A passkey is one press: the challenge, the browser's prompt and the
 * verify (`useVerifyTwoStep`). The MitID reset (`onMitid`) is the two-step
 * screen's only: a step-up that removed every factor would be no check.
 */
export function TwoStepChallenge({
  methods,
  view,
  onView,
  codeHeading,
  codeIntro,
  heading,
  onVerified,
  onMitid,
  focusOnMount = false,
}: {
  methods: TwoStep["methods"];
  view: TwoStepView;
  onView: (view: TwoStepView) => void;
  /** The code view's heading: "Bekræft, at det er dig" after signing in, "Bekræft igen" for a step-up. */
  codeHeading: string;
  codeIntro?: string;
  heading: (text: string, id: string) => ReactNode;
  onVerified: (twoStep: TwoStep) => void;
  /** "Nulstil med MitID" in the help, for an account verified with MitID (`methods.mitid`). */
  onMitid?: () => void;
  /** Take the focus to the heading when first drawn, not only on a change of view. */
  focusOnMount?: boolean;
}) {
  const t = useT(m);
  const tc = useT(common);
  const headingId = useId();
  const [code, setCode] = useState("");
  const verify = useVerifyTwoStep();
  const inputRef = useRef<HTMLInputElement>(null);

  const shown = useRef(focusOnMount ? null : view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    requestAnimationFrame(() => document.getElementById(headingId)?.focus());
  }, [view, headingId]);

  const go = (next: TwoStepView) => {
    setCode("");
    verify.reset();
    onView(next);
  };

  const submit = (method: "totp" | "recoveryCode") => {
    if (verify.isPending) return;
    verify.mutate(
      { method, code: code.trim() },
      {
        onSuccess: onVerified,
        onError: () => {
          setCode("");
          inputRef.current?.focus();
        },
      },
    );
  };

  // The server's sentence for a wrong code or too many (a field-level 422); a closed passkey prompt is ours.
  const error = verify.error
    ? passkeyCancelled(verify.error)
      ? t.passkeyCancelled
      : isThetaError(verify.error) && verify.error.status === 422
        ? verify.error.message
        : tc.somethingWentWrongTryAgain
    : undefined;

  const linkButton = `${ghostButtonClass} h-auto min-h-11 text-primary`;

  if (view === "help") {
    return (
      <>
        {heading(t.helpHeading, headingId)}
        <div className="mt-6 space-y-6">
          {methods.recoveryCode && (
            <section className="space-y-3">
              <p className={AUTH_INTRO}>{t.helpIntro}</p>
              <button type="button" onClick={() => go("recovery")} className={secondaryButtonClass}>
                {t.useRecoveryCode}
              </button>
            </section>
          )}
          {onMitid && methods.mitid && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-foreground">{t.mitidHeading}</h2>
              <p className="text-sm text-foreground">{t.mitidBody}</p>
              <button type="button" onClick={onMitid} className={secondaryButtonClass}>
                {t.mitidButton}
              </button>
            </section>
          )}
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-foreground">{t.contactHeading}</h2>
            <p className="text-sm text-foreground">{t.contactBody}</p>
            <a href={`mailto:${SUPPORT_EMAIL}`} className={secondaryButtonClass}>
              {t.contactUs}
            </a>
          </section>
        </div>
      </>
    );
  }

  const others = (
    <div className="mt-4 flex flex-col gap-1">
      {view !== "passkey" && canUsePasskey(methods) && (
        <button type="button" onClick={() => go("passkey")} className={linkButton}>
          {t.usePasskey}
        </button>
      )}
      {view !== "code" && methods.totp && (
        <button type="button" onClick={() => go("code")} className={linkButton}>
          {t.useApp}
        </button>
      )}
      {view !== "recovery" && methods.recoveryCode && (
        <button type="button" onClick={() => go("recovery")} className={linkButton}>
          {t.useRecoveryCode}
        </button>
      )}
      <button type="button" onClick={() => go("help")} className={linkButton}>
        {t.cantUse}
      </button>
    </div>
  );

  if (view === "passkey") {
    return (
      <>
        {heading(codeHeading, headingId)}
        <p className={AUTH_INTRO}>{t.passkeyIntro}</p>
        <div className="mt-6 space-y-3">
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <button
            type="button"
            disabled={verify.isPending}
            onClick={() => {
              if (!verify.isPending) verify.mutate({ method: "passkey" }, { onSuccess: onVerified });
            }}
            className={buttonClass}
          >
            {verify.isPending ? t.checking : t.passkeyButton}
          </button>
        </div>
        {others}
      </>
    );
  }

  const recovery = view === "recovery";
  return (
    <>
      {heading(recovery ? t.recoveryHeading : codeHeading, headingId)}
      <p className={AUTH_INTRO}>{recovery ? t.recoveryIntro : (codeIntro ?? t.codeIntro)}</p>
      <form
        key={view}
        onSubmit={(e) => {
          e.preventDefault();
          submit(recovery ? "recoveryCode" : "totp");
        }}
        className="mt-6 space-y-6"
      >
        <Field label={recovery ? t.recoveryLabel : t.codeLabel} error={error}>
          {(field) =>
            recovery ? (
              <Input
                {...field}
                ref={inputRef}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={32}
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={verify.isPending}
              />
            ) : (
              <CodeBoxes {...field} ref={inputRef} value={code} onChange={setCode} disabled={verify.isPending} />
            )
          }
        </Field>
        <button type="submit" disabled={verify.isPending} className={buttonClass}>
          {verify.isPending ? t.checking : tc.continue}
        </button>
      </form>
      {others}
    </>
  );
}
