"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isThetaError } from "@theta/api-client";
import type { TwoStep } from "@/lib/api/twoStep";
import { useOneAtATime, usePasskeyChallenge, useVerifyTwoStep } from "@/lib/hooks/useTwoStep";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { CodeBoxes } from "@/app/login/CodeBoxes";
import { AUTH_INTRO, buttonClass, ghostButtonClass, secondaryButtonClass } from "@/app/login/AuthCard";
import { SUPPORT_EMAIL } from "@/lib/support";
import { keepCodesLeft, readTwoStepCode } from "@/lib/twoStep";
import { getPasskey, passkeyCancelled, passkeysSupported } from "@/lib/webauthn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";
import common from "@/lib/i18n/messages/common";

/**
 * `code`: the app's six digits, in boxes. `recovery`: a recovery code, in a
 * field of its own (boxes would read as the app's code, one field as a
 * password). `help`: "Kan du ikke bruge …?" and what is left.
 */
export type TwoStepView = "passkey" | "code" | "recovery" | "help";

/** A challenge is good for five minutes; older than this, a new one is fetched. */
const CHALLENGE_FRESH_MS = 4.5 * 60_000;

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
 * A passkey is one press: the challenge is fetched as its view opens (again
 * once older than 4.5 minutes, or after the server refused it), and the
 * press starts the browser's prompt itself, before any await, since Safari
 * asks only in a user's gesture; then the verify (`useVerifyTwoStep`). The MitID reset (`onMitid`) is the two-step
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
  const hintId = useId();
  const [code, setCode] = useState("");
  // Every way to a view starts it empty, Back and the sheet's ‹ too (not only `go`):
  // a recovery code typed in its field is never drawn in the app's six boxes.
  const [codeFor, setCodeFor] = useState(view);
  if (codeFor !== view) {
    setCodeFor(view);
    setCode("");
  }
  const verify = useVerifyTwoStep();
  const once = useOneAtATime();
  const inputRef = useRef<HTMLInputElement>(null);
  // A refused code: back to the field (it was disabled while sent, which drops the focus).
  useEffect(() => {
    if (verify.isError) inputRef.current?.focus();
  }, [verify.isError]);

  const challenge = usePasskeyChallenge();
  const challengedAt = useRef(0);
  const [expired, setExpired] = useState(false);
  const { mutate: askChallenge, reset: dropChallenge } = challenge;
  const { reset: dropVerdict } = verify;
  const fetchChallenge = useCallback(() => {
    dropChallenge();
    askChallenge(undefined, { onSuccess: () => (challengedAt.current = Date.now()) });
  }, [askChallenge, dropChallenge]);
  useEffect(() => {
    if (view === "passkey") fetchChallenge();
  }, [view, fetchChallenge]);

  const passWithPasskey = () => {
    if (verify.isPending || challenge.isPending) return;
    setExpired(false);
    const options = challenge.data;
    if (!options) return fetchChallenge();
    if (Date.now() - challengedAt.current > CHALLENGE_FRESH_MS) {
      verify.reset();
      setExpired(true);
      return fetchChallenge();
    }
    // In the press itself: `get()` is called before getPasskey first awaits.
    once((done) =>
      verify.mutate(
        { method: "passkey", assertion: getPasskey(options) },
        {
          onSuccess: onVerified,
          // The server saw this challenge: the next press needs a new one.
          onError: (err) => {
            if (isThetaError(err)) fetchChallenge();
          },
          onSettled: done,
        },
      ),
    );
  };

  const shown = useRef(focusOnMount ? null : view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    // The last view's "Koden passer ikke" is not this one's.
    dropVerdict();
    requestAnimationFrame(() => document.getElementById(headingId)?.focus());
  }, [view, headingId, dropVerdict]);

  const go = (next: TwoStepView) => {
    setCode("");
    verify.reset();
    onView(next);
  };

  /**
   * The app's six digits go as the sixth is typed; a recovery code goes with
   * the button. What was typed is read as it is sent (`readTwoStepCode`).
   */
  const submit = (typed: string) => {
    const read = readTwoStepCode(typed);
    if (verify.isPending || !read) return;
    const { method } = read;
    once((done) =>
      verify.mutate(
        { method, code: read.code },
        {
          onSuccess: (passed) => {
            if (method === "recoveryCode" && passed.recoveryCodesLeft !== null) keepCodesLeft(passed.recoveryCodesLeft);
            onVerified(passed);
          },
          onError: () => setCode(""),
          onSettled: done,
        },
      ),
    );
  };

  // The server's sentence for a wrong code or too many (a field-level 422); a closed passkey prompt is ours.
  const failure = verify.error ?? (view === "passkey" ? challenge.error : null);
  const error = failure
    ? passkeyCancelled(failure)
      ? t.passkeyCancelled
      : isThetaError(failure) && failure.status === 422
        ? failure.message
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
            <h2 className="text-base font-semibold text-foreground">
              {/* "Har du ingen af delene?" only when both ways are above it, as in the app. */}
              {methods.recoveryCode
                ? onMitid && methods.mitid
                  ? t.contactHeading
                  : t.contactHeadingNoCodes
                : onMitid && methods.mitid
                  ? t.contactHeadingNoMitid
                  : t.cantGetIn}
            </h2>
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
        {/* Named for the account's own methods. */}
        {methods.passkey && methods.totp
          ? t.cantUse
          : methods.passkey
            ? t.cantUsePasskey
            : methods.totp
              ? t.cantUseApp
              : t.cantGetIn}
      </button>
    </div>
  );

  if (view === "passkey") {
    return (
      <>
        {heading(codeHeading, headingId)}
        <p className={AUTH_INTRO}>{t.passkeyIntro}</p>
        <div className="mt-6 space-y-3">
          {expired && (
            <p role="status" className="text-sm text-foreground">
              {t.passkeyExpired}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <button
            type="button"
            disabled={verify.isPending || challenge.isPending}
            onClick={passWithPasskey}
            className={buttonClass}
          >
            {verify.isPending ? t.checking : challenge.isError ? tc.tryAgain : t.passkeyButton}
          </button>
        </div>
        {others}
      </>
    );
  }

  const app = view === "code";
  const intro = app ? (codeIntro ?? t.codeIntro) : t.recoveryIntro;
  return (
    <>
      {heading(codeHeading, headingId)}
      <p className={AUTH_INTRO}>{intro}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(code);
        }}
        className="mt-6 space-y-6"
      >
        {app ? (
          <Field label={t.appCodeLabel} error={error}>
            {(field) => (
              <CodeBoxes
                {...field}
                ref={inputRef}
                value={code}
                disabled={verify.isPending}
                onChange={(typed) => {
                  setCode(typed);
                  if (typed.length === 6) submit(typed);
                }}
              />
            )}
          </Field>
        ) : (
          <Field label={t.recoveryLabel} error={error}>
            {(field) => (
              <>
                <Input
                  {...field}
                  aria-describedby={[field["aria-describedby"], hintId].filter(Boolean).join(" ")}
                  ref={inputRef}
                  type="text"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={32}
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={verify.isPending}
                  className="tracking-[0.15em]"
                />
                <p id={hintId} className="mt-1 text-xs text-muted-foreground">
                  {t.recoveryHint}
                </p>
              </>
            )}
          </Field>
        )}
        <button type="submit" disabled={verify.isPending} className={buttonClass}>
          {verify.isPending ? t.checking : tc.continue}
        </button>
      </form>
      {others}
    </>
  );
}
