"use client";

import { useEffect, useMemo, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { AccountCodeField } from "@/components/AccountCodeField";
import { CodeBoxes } from "@/app/login/CodeBoxes";
import { useConfirmTotp, useStartTotp } from "@/lib/hooks/useTwoStep";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { QR_INK } from "@/lib/qr/draw";
import { qrFor } from "@/lib/qr/encode";
import { saveBlob } from "@/lib/saveBlob";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStepSettings";
import common from "@/lib/i18n/messages/common";

/** The secret in groups of four, as authenticator apps print it: easier to type. */
const grouped = (secret: string) => secret.replace(/(.{4})(?=.)/g, "$1 ");

/**
 * ADD AN AUTHENTICATOR APP (OSO-2225, spec D2/D6): the QR code and the key to
 * type instead, then the app's first code. The FIRST factor turns two-step on
 * and proves the account first (`first`): the password, or a code mailed to
 * the account when it has none. Adding one while it is on needs a step-up,
 * which the transport asks for. Nothing is stored until the code is right.
 */
export function TotpSetupDialog({
  first,
  hasPassword,
  email,
  onClose,
  onEnabled,
}: {
  first: boolean;
  hasPassword: boolean;
  email: string;
  onClose: () => void;
  /** Two-step was turned on: the ten recovery codes, shown once. */
  onEnabled: (codes: string[]) => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const start = useStartTotp();
  const confirm = useConfirmTotp();
  const { status, copy } = useCopyToClipboard();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [proofCode, setProofCode] = useState("");

  const { mutate: begin } = start;
  useEffect(() => begin(), [begin]);
  const enrolment = start.data;
  const qr = useMemo(() => (enrolment ? qrFor(enrolment.otpauthUri) : null), [enrolment]);

  const failure = confirm.error ?? start.error;
  const field = isThetaError(failure) ? failure.fields[0]?.path : undefined;
  const message = failure ? (isThetaError(failure) ? failure.message : tc.somethingWentWrongTryAgain) : null;
  const proofError = field === "currentPassword" || field === "emailCode" ? message : undefined;
  const codeError = field === "code" ? message : undefined;
  const otherError = message && !proofError && !codeError ? message : null;

  const submit = () => {
    if (!enrolment || confirm.isPending) return;
    confirm.mutate(
      {
        enrolment: enrolment.enrolment,
        code,
        ...(first ? (hasPassword ? { currentPassword: password } : { emailCode: proofCode.trim() }) : {}),
      },
      {
        onSuccess: ({ recoveryCodes }) => {
          if (recoveryCodes) onEnabled(recoveryCodes);
          else onClose();
        },
        onError: (err) => {
          setCode("");
          // An expired setup: a fresh secret, scanned again.
          if (isThetaError(err) && err.fields[0]?.path === "enrolment") begin();
        },
      },
    );
  };

  return (
    <Dialog open onClose={confirm.isPending ? undefined : onClose} className="max-w-md">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <DialogHeader onClose={onClose} closeDisabled={confirm.isPending}>
          <DialogTitle>{t.setupTitle}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {enrolment && qr ? (
            <>
              <p className="text-sm text-foreground">{t.setupScan}</p>
              {/* Dark on white in either theme: a scanner wants the contrast. */}
              <svg
                role="img"
                aria-label={t.qrAlt}
                viewBox={`${qr.x} ${qr.y} ${qr.width} ${qr.height}`}
                className="mx-auto block w-48 h-auto rounded-lg border border-border bg-white"
                fill={QR_INK}
              >
                <path shapeRendering="crispEdges" d={qr.modules} />
              </svg>
              <div className="space-y-2">
                <p className="text-sm text-foreground">{t.setupKey}</p>
                <p className="rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm text-foreground [overflow-wrap:anywhere]">
                  {grouped(enrolment.secret)}
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={() => void copy(enrolment.secret)}>
                  {status === "copied" ? t.copied : t.copyKey}
                </Button>
                <span role="status" className="sr-only">
                  {status === "copied" ? t.copied : ""}
                </span>
              </div>
              {first &&
                (hasPassword ? (
                  <Field label={t.passwordLabel} error={proofError}>
                    {(f) => (
                      <>
                        <p className="mb-2 text-sm text-muted-foreground">{t.proofPassword}</p>
                        <PasswordInput
                          {...f}
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          required
                        />
                      </>
                    )}
                  </Field>
                ) : (
                  <div>
                    <AccountCodeField
                      id="two-step-proof"
                      email={email}
                      intro={t.proofCode}
                      value={proofCode}
                      onChange={setProofCode}
                      onSent={() => confirm.reset()}
                    />
                    {proofError && (
                      <p role="alert" className="mt-1 text-xs text-destructive">
                        {proofError}
                      </p>
                    )}
                  </div>
                ))}
              <Field label={t.codeLabel} error={codeError}>
                {(f) => (
                  <>
                    <p className="mb-2 text-sm text-muted-foreground">{t.setupCode}</p>
                    <CodeBoxes {...f} value={code} onChange={setCode} disabled={confirm.isPending} />
                  </>
                )}
              </Field>
            </>
          ) : start.isError ? null : (
            <p role="status" className="text-sm text-muted-foreground">
              {tc.loading}
            </p>
          )}
          {otherError && (
            <p role="alert" className="text-sm text-destructive">
              {otherError}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {start.isError ? (
            <Button type="button" onClick={() => begin()}>
              {tc.tryAgain}
            </Button>
          ) : (
            <Button type="submit" disabled={!enrolment || confirm.isPending}>
              {confirm.isPending ? t.saving : first ? t.enable : t.add}
            </Button>
          )}
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/**
 * THE TEN RECOVERY CODES, ONCE (D2): after two-step was turned on, or new
 * ones were made. They are stored hashed, so this is the only time they are
 * seen: copy them, or save them as a text file.
 */
export function RecoveryCodesDialog({ codes, email, onClose }: { codes: string[]; email: string; onClose: () => void }) {
  const t = useT(m);
  const { status, copy } = useCopyToClipboard();
  const text = `${t.codesFile(email)}\n${codes.join("\n")}\n`;
  return (
    <Dialog open onClose={onClose} className="max-w-md">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.codesTitle}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <p className="text-sm text-foreground">{t.codesIntro}</p>
        <ul
          aria-label={t.codesListLabel}
          className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-surface-2 px-4 py-3 font-mono text-sm text-foreground"
        >
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => void copy(codes.join("\n"))}>
            {status === "copied" ? t.copied : t.copyCodes}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }), "theta-reservekoder.txt")}
          >
            {t.downloadCodes}
          </Button>
          <span role="status" className="sr-only">
            {status === "copied" ? t.copied : ""}
          </span>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          {t.codesDone}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
