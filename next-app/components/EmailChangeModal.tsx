"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { confirmEmailChange, requestEmailChange } from "@/lib/api/session";
import { meKey } from "@/lib/hooks/useCurrentUser";
import { Dialog, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "./ui/Dialog";
import { AccountCodeField } from "./AccountCodeField";
import { Input } from "./ui/Input";
import { PasswordInput } from "./ui/PasswordInput";
import { Button } from "./ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cEmailChange";
import common from "@/lib/i18n/messages/common";

/**
 * Skift e-mailadresse (OSO-902): the new address, then the code mailed to it.
 * Nothing changes until the code is back; the server's sentence is shown for
 * a wrong code (422) and a taken address (409), which only the confirm says.
 *
 * THE CURRENT OWNER PROVES IT FIRST (OSO-1081): the code to the new address
 * proves only that address, so the ask carries the password, or for an
 * account with none a code mailed to the CURRENT address.
 */
export function EmailChangeModal({
  hasPassword,
  email: currentEmail,
  onClose,
}: {
  hasPassword: boolean;
  /** The address the account has now, where the proof code goes. */
  email: string;
  onClose: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [proofCode, setProofCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [done, setDone] = useState(false);

  const ask = useMutation({
    mutationFn: () =>
      requestEmailChange(
        email.trim(),
        hasPassword ? { currentPassword: password } : { emailCode: proofCode.trim() },
      ),
    onSuccess: () => setSentTo(email.trim()),
  });
  const confirm = useMutation({
    mutationFn: () => confirmEmailChange(code),
    onSuccess: (me) => {
      queryClient.setQueryData(meKey, me);
      setDone(true);
    },
  });

  const pending = ask.isPending || confirm.isPending;
  const proved = (hasPassword ? password : proofCode.trim()).length > 0;
  const error = (sentTo ? confirm : ask).error;
  const errorText = error ? (isThetaError(error) ? error.message : t.failed) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (sentTo) confirm.mutate();
    else ask.mutate();
  };

  return (
    <Dialog open onClose={onClose}>
      <form onSubmit={submit} className="flex min-h-0 flex-col">
        <DialogHeader onClose={onClose}>
          <DialogTitle>{t.title}</DialogTitle>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {done ? (
            <p role="status" className="px-4 py-3 rounded-control text-sm font-medium bg-success-muted border border-success-border/30 text-success-muted-foreground">
              {t.changed}
            </p>
          ) : sentTo ? (
            <>
              <p className="text-sm text-muted-foreground">{t.codeSent(sentTo)}</p>
              <Input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                aria-label={t.code}
                placeholder={t.code}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={32}
                required
                className="tracking-[0.3em] text-center"
              />
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{t.intro}</p>
              <Input
                type="email"
                autoComplete="email"
                autoFocus
                aria-label={t.newEmail}
                placeholder={t.newEmail}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={320}
                required
              />
              {hasPassword ? (
                <div>
                  <label htmlFor="email-change-password" className="block text-sm font-medium text-foreground mb-1">
                    {t.password}
                  </label>
                  <PasswordInput
                    id="email-change-password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              ) : (
                <AccountCodeField
                  id="email-change-proof"
                  email={currentEmail}
                  intro={t.proofIntro(currentEmail)}
                  sendLabel={t.sendProofCode}
                  value={proofCode}
                  onChange={setProofCode}
                  onSent={() => ask.reset()}
                />
              )}
            </>
          )}
          {errorText && !done && (
            <p role="alert" className="text-sm text-destructive">{errorText}</p>
          )}
        </DialogBody>

        {/* Once the address is changed the ✕ is the way out: a "Luk" button
            would only do what it does. */}
        {!done && (
          <DialogFooter>
            {/* "Annullér" is the ✕; "Tilbage" goes back a step, so it stays. */}
            {sentTo && (
              // Back to step one with the proof code spent: ask for a new one.
              <Button variant="secondary" onClick={() => { setSentTo(null); setProofCode(""); }}>
                {tc.back}
              </Button>
            )}
            <Button type="submit" disabled={pending || (!sentTo && !proved)}>
              {sentTo ? (confirm.isPending ? t.confirming : t.confirm) : ask.isPending ? t.sending : t.sendCode}
            </Button>
          </DialogFooter>
        )}
      </form>
    </Dialog>
  );
}
