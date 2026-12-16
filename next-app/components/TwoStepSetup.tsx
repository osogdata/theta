"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { CodeBoxes } from "@/app/login/CodeBoxes";
import { AUTH_HEADING, AUTH_INTRO, buttonClass, ghostButtonClass, secondaryButtonClass } from "@/app/login/AuthCard";
import { useConfirmTotp, useOneAtATime, usePasskeyOptions, useStorePasskey, useActivateTwoStep } from "@/lib/hooks/useTwoStep";
import type { SetupProof, TotpEnrolment, TwoStep } from "@/lib/api/twoStep";
import { requestAccountCode } from "@/lib/api/session";
import { deviceOf } from "@/lib/deviceName";
import { createPasskey, passkeyCancelled, passkeyExists } from "@/lib/webauthn";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { QR_INK } from "@/lib/qr/draw";
import { qrFor } from "@/lib/qr/encode";
import { saveBlob } from "@/lib/saveBlob";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStepSettings";
import common from "@/lib/i18n/messages/common";

/**
 * THE SETUP'S STEPS (the setup redo, 2026-12-10), drawn in the sign-in
 * steps' frame by `/indstillinger/totrinsbekraeftelse/opsaet`, which keeps
 * what passes between them: "Er det dig?" (`ProofStep`), Trin 1 (a passkey,
 * `PasskeyStep`, or an authenticator app, `AppStep`), Trin 2 (the recovery
 * codes and "Slå totrinsbekræftelse til", `CodesStep`), then `DoneStep`.
 * Adding a method while two-step is on is Trin 1 alone, then `DoneStep`.
 */

export type SetupMethod = "passkey" | "app";
/** A step's own heading: the page focuses it as the step changes. */
export const SETUP_HEADING_ID = "two-step-setup-heading";
/**
 * A proof the server refused: which field, and its sentence. `message` is
 * empty when no proof was sent (the session turned 15 minutes old): there
 * is nothing wrong to say about a field the reader has not filled in.
 */
export type ProofRefusal = { field: "currentPassword" | "emailCode"; message: string };

const linkButton = `${ghostButtonClass} h-auto min-h-11 text-primary`;

/** The secret in groups of four, as authenticator apps print it: easier to type. */
const grouped = (secret: string) => secret.replace(/(.{4})(?=.)/g, "$1 ");

/** The field a refusal names, when it is the account's proof; its sentence only when one was `sent`. */
function refusedProof(error: unknown, sent: SetupProof = {}): ProofRefusal | null {
  if (!isThetaError(error)) return null;
  const field = error.fields[0]?.path;
  if (field !== "currentPassword" && field !== "emailCode") return null;
  return { field, message: hasProof(sent) ? error.message : "" };
}

const hasProof = (proof: SetupProof) => Object.keys(proof).length > 0;

function Heading({ children }: { children: ReactNode }) {
  return (
    <h1 id={SETUP_HEADING_ID} tabIndex={-1} className={AUTH_HEADING}>
      {children}
    </h1>
  );
}

/** "Trin 1 af 2" and its thin bar, over the steps of turning two-step on. */
export function StepCount({ n, of }: { n: number; of: number }) {
  const t = useT(m);
  return (
    <div className="mb-4">
      <p className="text-sm font-medium text-muted-foreground">{t.stepOf(n, of)}</p>
      <div aria-hidden="true" className="mt-2 h-1 w-full overflow-hidden rounded-full bg-muted forced-colors:border forced-colors:border-[color:CanvasText]">
        <div className="h-full rounded-full bg-primary-solid forced-colors:bg-[color:CanvasText]" style={{ width: `${(n / of) * 100}%` }} />
      </div>
    </div>
  );
}

/** An error the server or the browser gave, said as an alert. */
function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

/**
 * "ER DET DIG?" (decision 2): only when this session signed in more than 15
 * minutes ago, and not again for 15 minutes after a proof was accepted. The
 * password for an account that has one; a code to the account's mail for
 * one without (the server mails no code to an account with a password),
 * sent as the step opens (once: `mailed`). Nothing is checked here: the
 * proof goes with the first method, and a refusal brings the reader back
 * here (`refusal`, with the server's sentence when a proof was sent).
 */
export const PROOF_FORM_ID = "two-step-proof";
export function ProofStep({
  hasPassword,
  email,
  refusal,
  mailed,
  onMailed,
  onProof,
}: {
  hasPassword: boolean;
  email: string;
  refusal: ProofRefusal | null;
  mailed: boolean;
  onMailed: () => void;
  onProof: (proof: { currentPassword: string } | { emailCode: string }) => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const send = useMutation({ mutationFn: requestAccountCode, onSuccess: onMailed });
  const { mutate: mail } = send;
  // Once per opening, also where React runs an effect twice.
  const asked = useRef(false);
  useEffect(() => {
    if (hasPassword || mailed || asked.current) return;
    asked.current = true;
    mail();
  }, [hasPassword, mailed, mail]);
  const error = refusal?.message || undefined;

  return (
    <>
      <Heading>{t.proofHeading}</Heading>
      <p className={AUTH_INTRO}>
        {hasPassword
          ? t.proofPassword
          : mailed || send.isSuccess
            ? t.proofMailIntro(email)
            : send.isError
              ? t.proofMailNeeded
              : t.proofSending}
      </p>
      <form
        id={PROOF_FORM_ID}
        className="mt-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          onProof(hasPassword ? { currentPassword: password } : { emailCode: code });
        }}
      >
        {hasPassword ? (
          <Field label={t.passwordLabel} error={error}>
            {(f) => <PasswordInput {...f} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </Field>
        ) : (
          <>
            <Field label={t.proofMailLabel} error={error}>
              {(f) => <CodeBoxes {...f} value={code} onChange={setCode} />}
            </Field>
            {send.isError && <Alert>{t.proofSendFailed}</Alert>}
            <button type="button" onClick={() => mail()} disabled={send.isPending} className={linkButton}>
              {t.proofSendAgain}
            </button>
          </>
        )}
        <button type="submit" className={buttonClass}>
          {tc.continue}
        </button>
      </form>
    </>
  );
}

/** A passkey's first name: the kind of device it was made on, renamed at will in the settings. */
function deviceLabel(fallback: string): string {
  return deviceOf(navigator.userAgent).system ?? fallback;
}

/** Creation options are good for five minutes; older than this, they are asked for again. */
const OPTIONS_FRESH_MS = 4.5 * 60_000;

type StepProps = {
  /** Trin 1 of 2 while turning it on; nothing while adding to it. */
  counted: boolean;
  proof: SetupProof;
  /** Stored: the recovery codes when this was the first method, else null. */
  onAdded: (recoveryCodes: string[] | null) => void;
  onProofRefused: (refusal: ProofRefusal) => void;
  /** A proof went and was accepted: the server counts this session as proven for 15 minutes, so `{}` from now on. */
  onProofAccepted: () => void;
  /** The link to the other method, where there is one. */
  other?: { label: string; onClick: () => void };
};

/**
 * TRIN 1 WITH A PASSKEY (decision 3): the options are asked for as the step
 * opens (with the proof, checked before the device makes anything), so the
 * press starts the browser's prompt itself, before any await: Safari makes a
 * passkey only in a user's gesture.
 */
export function PasskeyStep({ counted, proof, onAdded, onProofRefused, onProofAccepted, other }: StepProps) {
  const t = useT(m);
  const tc = useT(common);
  const prepare = usePasskeyOptions();
  const store = useStorePasskey();
  const preparedAt = useRef(0);
  const [expired, setExpired] = useState(false);
  const once = useOneAtATime();
  const hintId = useId();

  const { mutate: ask, reset: dropOptions } = prepare;
  const fetchOptions = () => {
    dropOptions();
    const sent = proof;
    ask(sent, {
      onSuccess: () => {
        preparedAt.current = Date.now();
        if (hasProof(sent)) onProofAccepted();
      },
      onError: (err) => {
        const refused = refusedProof(err, sent);
        if (refused) onProofRefused(refused);
      },
    });
  };
  // As the step opens, once (also where React runs an effect twice): later asks are the press's.
  const opened = useRef(fetchOptions);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    opened.current();
  }, []);

  const busy = prepare.isPending || store.isPending;
  const press = () => {
    if (busy) return;
    setExpired(false);
    const options = prepare.data;
    if (!options) return fetchOptions();
    if (Date.now() - preparedAt.current > OPTIONS_FRESH_MS) {
      store.reset();
      setExpired(true);
      return fetchOptions();
    }
    // In the press itself, before any await.
    once((done) =>
      store.mutate(
        { made: createPasskey(options), name: deviceLabel(t.kindPasskey) },
        {
          onSuccess: ({ recoveryCodes }) => onAdded(recoveryCodes),
          // The server saw these options' challenge: the next press needs new ones.
          onError: (err) => {
            if (isThetaError(err)) fetchOptions();
          },
          onSettled: done,
        },
      ),
    );
  };

  const failure = store.error ?? (refusedProof(prepare.error) ? null : prepare.error);
  const message = failure
    ? passkeyCancelled(failure)
      ? t.passkeyCancelled
      : passkeyExists(failure)
        ? t.passkeyExists
        : isThetaError(failure)
          ? failure.message
          : tc.somethingWentWrongTryAgain
    : null;

  return (
    <>
      {counted && <StepCount n={1} of={2} />}
      <Heading>{t.passkeyHeading}</Heading>
      <p className={AUTH_INTRO}>{t.passkeyStepIntro}</p>
      <details className="mt-4 text-sm text-foreground">
        <summary className="cursor-pointer rounded-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {t.passkeyWhat}
        </summary>
        <p className="mt-2">{t.passkeyWhatBody}</p>
      </details>
      <div className="mt-6 space-y-3">
        {expired && (
          <p role="status" className="text-sm text-foreground">
            {t.passkeyExpired}
          </p>
        )}
        {message && <Alert>{message}</Alert>}
        <button type="button" disabled={busy} onClick={press} aria-describedby={hintId} className={buttonClass}>
          {store.isPending ? t.saving : prepare.isError && !prepare.data ? tc.tryAgain : t.passkeyUse}
        </button>
        <p id={hintId} className="text-center text-sm text-muted-foreground">
          {t.passkeyUseHint}
        </p>
      </div>
      {other && (
        <button type="button" onClick={other.onClick} className={`${linkButton} mt-2 w-full`}>
          {other.label}
        </button>
      )}
    </>
  );
}

/** A phone opens `otpauth://` in its own app: Adgangskoder on iOS, the chosen app on Android. */
export type PhoneKind = "ios" | "android" | null;

/**
 * TRIN 1 WITH AN AUTHENTICATOR APP (decision 3). On a phone: a button that
 * opens the app with the key ("Bruger du en anden app? Vis nøglen" for one
 * that does not take the link), then the code. On a computer: the QR code
 * for the phone, the key folded under "Kan du ikke scanne?", then the code.
 * Six digits are sent at once. The secret (`start`) is the page's, so a
 * refused proof and back again does not make the reader scan anew.
 */
export function AppStep({
  start,
  phone,
  counted,
  proof,
  onAdded,
  onProofRefused,
  onProofAccepted,
  other,
}: StepProps & { start: UseMutationResult<TotpEnrolment, Error, void>; phone: PhoneKind }) {
  const t = useT(m);
  const tc = useT(common);
  const confirm = useConfirmTotp();
  const once = useOneAtATime();
  const { status, copy } = useCopyToClipboard();
  const [code, setCode] = useState("");
  const [showKey, setShowKey] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const { mutate: begin, isIdle } = start;
  useEffect(() => {
    if (isIdle) begin();
  }, [isIdle, begin]);
  const enrolment = start.data;
  const qr = useMemo(() => (enrolment && !phone ? qrFor(enrolment.otpauthUri) : null), [enrolment, phone]);
  useEffect(() => {
    if (confirm.isError) inputRef.current?.focus();
  }, [confirm.isError]);

  const submit = (typed: string) => {
    if (!enrolment || confirm.isPending) return;
    once((done) =>
      confirm.mutate(
        { enrolment: enrolment.enrolment, code: typed, ...proof },
        {
          onSuccess: ({ recoveryCodes }) => {
            if (hasProof(proof)) onProofAccepted();
            onAdded(recoveryCodes);
          },
          onError: (err) => {
            setCode("");
            const refused = refusedProof(err, proof);
            if (refused) onProofRefused(refused);
            // An expired setup: a fresh secret, added again.
            else if (isThetaError(err) && err.fields[0]?.path === "enrolment") begin();
          },
          onSettled: done,
        },
      ),
    );
  };

  const codeError = isThetaError(confirm.error) && confirm.error.fields[0]?.path === "code" ? confirm.error.message : undefined;
  // A wrong code is said once, under the boxes; the alert above Fortsæt is for everything else.
  const failure = confirm.error && !codeError && !refusedProof(confirm.error) ? confirm.error : start.error;
  const message = failure ? (isThetaError(failure) ? failure.message : tc.somethingWentWrongTryAgain) : null;

  const key = enrolment && (
    <div className="space-y-2">
      <p className="text-sm text-foreground">{t.typeKey}</p>
      <p className="rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm text-foreground [overflow-wrap:anywhere]">{grouped(enrolment.secret)}</p>
      <Button type="button" variant="secondary" size="sm" onClick={() => void copy(enrolment.secret)}>
        {status === "copied" ? t.copied : t.copyKey}
      </Button>
      <span role="status" className="sr-only">
        {status === "copied" ? t.copied : ""}
      </span>
    </div>
  );

  const codeField = (
    <Field label={t.codeLabel} error={codeError}>
      {(f) => (
        <CodeBoxes
          {...f}
          ref={inputRef}
          value={code}
          disabled={confirm.isPending || !enrolment}
          onChange={(typed) => {
            setCode(typed);
            if (typed.length === 6) submit(typed);
          }}
        />
      )}
    </Field>
  );

  const NUMBER = "flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-muted text-sm font-semibold text-primary";

  return (
    <>
      {counted && <StepCount n={1} of={2} />}
      <Heading>{phone ? t.appHeadingPhone : t.appHeadingComputer}</Heading>
      <p className={AUTH_INTRO}>{phone ? t.appIntroPhone : t.appIntroComputer}</p>
      {!enrolment ? (
        start.isError ? (
          <div className="mt-6 space-y-3">
            {message && <Alert>{message}</Alert>}
            <button type="button" onClick={() => begin()} className={secondaryButtonClass}>
              {tc.tryAgain}
            </button>
          </div>
        ) : (
          <p role="status" className="mt-6 text-sm text-muted-foreground">
            {tc.loading}
          </p>
        )
      ) : (
        <form
          className="mt-6"
          onSubmit={(e) => {
            e.preventDefault();
            submit(code);
          }}
        >
          <ol className="space-y-6">
            <li className="flex gap-3">
              <span aria-hidden="true" className={NUMBER}>
                1
              </span>
              <div className="min-w-0 flex-1 space-y-3">
                {phone ? (
                  <>
                    <p className="text-sm text-foreground">{phone === "ios" ? t.appPhoneStep1Ios : t.appPhoneStep1}</p>
                    <a href={enrolment.otpauthUri} className={secondaryButtonClass}>
                      {phone === "ios" ? t.openInPasswords : t.openInApp}
                    </a>
                    <button type="button" aria-expanded={showKey} onClick={() => setShowKey(!showKey)} className={`${linkButton} w-full`}>
                      {t.showKey}
                    </button>
                    {showKey && key}
                  </>
                ) : (
                  <>
                    <p className="text-sm text-foreground">{t.appComputerStep1}</p>
                    {qr && (
                      // Dark on white in either theme: a scanner wants the contrast.
                      <svg
                        role="img"
                        aria-label={t.qrAlt}
                        viewBox={`${qr.x} ${qr.y} ${qr.width} ${qr.height}`}
                        className="block w-44 h-auto rounded-lg border border-border bg-white"
                        fill={QR_INK}
                      >
                        <path shapeRendering="crispEdges" d={qr.modules} />
                      </svg>
                    )}
                    <details className="text-sm text-foreground">
                      <summary className="cursor-pointer rounded-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {t.cantScan}
                      </summary>
                      <div className="mt-2">{key}</div>
                    </details>
                  </>
                )}
              </div>
            </li>
            <li className="flex gap-3">
              <span aria-hidden="true" className={NUMBER}>
                2
              </span>
              <div className="min-w-0 flex-1 space-y-3">
                <p className="text-sm text-foreground">{phone ? t.appPhoneStep2 : t.appComputerStep2}</p>
                {codeField}
              </div>
            </li>
          </ol>
          <div className="mt-6 space-y-3">
            {message && <Alert>{message}</Alert>}
            <button type="submit" disabled={confirm.isPending} className={buttonClass}>
              {confirm.isPending ? t.saving : tc.continue}
            </button>
          </div>
        </form>
      )}
      {other && (
        <button type="button" onClick={other.onClick} className={`${linkButton} mt-2 w-full`}>
          {other.label}
        </button>
      )}
    </>
  );
}

/**
 * THE TEN RECOVERY CODES, AND WAYS TO KEEP THEM: copy, a text file, print.
 * They are stored hashed, so this is the only time they are seen.
 */
export function RecoveryCodeList({ codes, email }: { codes: string[]; email: string }) {
  const t = useT(m);
  const { status, copy } = useCopyToClipboard();
  const text = `${t.codesFile(email)}\n${codes.join("\n")}\n`;
  return (
    <>
      <ul
        aria-label={t.codesListLabel}
        className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-surface-2 px-4 py-3 font-mono text-sm text-foreground"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button type="button" variant="secondary" size="sm" onClick={() => void copy(codes.join("\n"))}>
          {status === "copied" ? t.copied : t.copyCodes}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }), "theta-reservekoder.txt")}
        >
          {t.saveFile}
        </Button>
        <Button type="button" variant="secondary" size="sm" onClick={() => window.print()}>
          {t.print}
        </Button>
        <span role="status" className="sr-only">
          {status === "copied" ? t.copied : ""}
        </span>
      </div>
    </>
  );
}

/**
 * TRIN 2 (decision 4): the recovery codes, "Jeg har gemt koderne et sikkert
 * sted", and "Slå totrinsbekræftelse til", which is what turns it on.
 * Leaving before that press leaves two-step off.
 */
export function CodesStep({
  codes,
  email,
  onActivated,
  onStartOver,
}: {
  codes: string[];
  email: string;
  onActivated: () => void;
  /** The waiting method ran out (`409`): Trin 1 again, with a new secret or new options. */
  onStartOver: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const [saved, setSaved] = useState(false);
  const activate = useActivateTwoStep();
  const once = useOneAtATime();
  const ranOut = isThetaError(activate.error) && activate.error.status === 409;
  return (
    <>
      <div className="print:hidden">
        <StepCount n={2} of={2} />
      </div>
      <Heading>{t.codesTitle}</Heading>
      <p className={AUTH_INTRO}>{t.codesStepIntro}</p>
      <div className="mt-6 space-y-4">
        <RecoveryCodeList codes={codes} email={email} />
        <div className="print:hidden space-y-4">
          {!ranOut && <Checkbox label={t.codesSaved} checked={saved} onChange={(e) => setSaved(e.target.checked)} />}
          {activate.isError && (
            <Alert>{isThetaError(activate.error) ? activate.error.message : tc.somethingWentWrongTryAgain}</Alert>
          )}
          {ranOut ? (
            <button type="button" onClick={onStartOver} className={buttonClass}>
              {t.startOver}
            </button>
          ) : (
            <button
              type="button"
              disabled={!saved || activate.isPending}
              onClick={() => once((done) => activate.mutate(undefined, { onSuccess: onActivated, onSettled: done }))}
              className={buttonClass}
            >
              {activate.isPending ? t.activating : t.activate}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * DONE (decision 5): what the account now signs in with, a card for one
 * more method where this device can add one, and "Færdig".
 */
export function DoneStep({
  twoStep,
  turnedOn,
  onAddMore,
  onDone,
}: {
  twoStep: TwoStep;
  /** Turned on just now, rather than a method added to it. */
  turnedOn: boolean;
  onAddMore?: () => void;
  onDone: () => void;
}) {
  const t = useT(m);
  const left = twoStep.recoveryCodesLeft ?? 0;
  return (
    <>
      <Heading>{turnedOn ? t.doneHeading : t.addedHeading}</Heading>
      <p className={AUTH_INTRO}>{t.doneIntro}</p>
      <ul className="mt-4 space-y-1 text-sm text-foreground">
        {twoStep.factors.map((f) => {
          const kind = f.kind === "totp" ? t.kindTotp : t.kindPasskey;
          return <li key={f.id}>{f.name === kind ? kind : `${kind}: ${f.name}`}</li>;
        })}
        {left > 0 && <li>{t.recoveryLeftShort(left)}</li>}
      </ul>
      {onAddMore && (
        <section aria-labelledby="two-step-add-more" className="mt-6 space-y-2 rounded-card border border-border bg-surface p-4">
          <h2 id="two-step-add-more" className="text-base font-semibold text-foreground">
            {t.addMoreHeading}
          </h2>
          <p className="text-sm text-foreground">{t.addMoreBody}</p>
          <button type="button" onClick={onAddMore} className={secondaryButtonClass}>
            {t.addMethod}
          </button>
        </section>
      )}
      <button type="button" onClick={onDone} className={`${buttonClass} mt-6`}>
        {t.done}
      </button>
    </>
  );
}

/**
 * NEW RECOVERY CODES FROM THE SETTINGS PAGE, ONCE: "Lav nye reservekoder"
 * (two-step is on, so nothing more to press than "Jeg har gemt dem").
 */
export function RecoveryCodesDialog({ codes, email, onClose }: { codes: string[]; email: string; onClose: () => void }) {
  const t = useT(m);
  return (
    <Dialog open onClose={onClose} className="max-w-md">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.codesTitle}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <p className="text-sm text-foreground">{t.codesIntro}</p>
        <RecoveryCodeList codes={codes} email={email} />
      </DialogBody>
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          {t.codesDone}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
