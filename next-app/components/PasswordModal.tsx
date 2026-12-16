"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { changePassword as changePasswordRequest } from "@/lib/api/session";
import { meKey } from "@/lib/hooks/useCurrentUser";
import { Dialog, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "./ui/Dialog";
import { AccountCodeField } from "./AccountCodeField";
import { Field } from "./ui/Field";
import { PasswordInput } from "./ui/PasswordInput";
import { Button } from "./ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPassword";
import auth from "@/lib/i18n/messages/auth";

interface PasswordModalProps {
  /**
   * IGNORED, AND ACCEPTED ONLY SO UNMIGRATED CALLERS COMPILE.
   *
   * `POST /me/password` changes the CALLER's password — there is no handle in
   * the path and there must not be one: the route the legacy version used
   * (`PUT /u/{username}.json`) would happily have been pointed at somebody
   * else. `username` is also gone from the wire entirely (O-21/O-22).
   * `handoffs` names the caller that still passes it.
   */
  username?: string | null;
  /**
   * `Me.hasPassword` (OSO-1081). An event sign-up's account has none: then
   * the form CHOOSES one, with a code mailed to `email` in place of the
   * current password: the session alone must not be able to (OSO-1081).
   */
  hasPassword: boolean;
  /** The account's address, where that code goes. */
  email: string;
  onClose: () => void;
}

export function PasswordModal({ hasPassword: hadPassword, email, onClose }: PasswordModalProps) {
  // Fixed while open: choosing a password flips `Me.hasPassword`, and the form
  // must not turn into "Skift adgangskode" under its own success message.
  const [hasPassword] = useState(hadPassword);
  const t = useT(m);
  const ta = useT(auth);
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const changePassword = useMutation({
    /**
     * The confirmation field never leaves the browser. It is a typo guard, and
     * the contract has no field for it — the legacy route took
     * `password_confirmation` and re-checked on the server what the form had
     * already checked.
     *
     * EVERY OTHER SESSION IS REVOKED and this one survives, so the tab that
     * just changed the password stays signed in.
     */
    mutationFn: () =>
      changePasswordRequest(
        hasPassword ? { currentPassword } : { emailCode: code.trim() },
        newPassword,
      ),
    onSuccess: () => {
      setFeedback({
        type: "success",
        message: hasPassword ? t.changed : t.chosen,
      });
      // `Me.hasPassword` is now true, so the next change asks for this one.
      if (!hasPassword) void queryClient.invalidateQueries({ queryKey: meKey });
      setCurrentPassword("");
      setCode("");
      setNewPassword("");
      setConfirmPassword("");
    },
    onError: (error) => {
      /**
       * A WRONG CURRENT PASSWORD IS A FIELD-LEVEL 422, NOT A 401 — a 401 here
       * would read as "your session died" and sign somebody out for a typo.
       */
      setFeedback({
        type: "error",
        message: isThetaError(error, "validationFailed")
          ? (error.fields.find((f) => f.path.includes(hasPassword ? "currentPassword" : "emailCode"))
              ?.message ?? (hasPassword ? t.checkCurrent : t.checkCode))
          : t.changeFailed,
      });
    },
  });

  const passwordsMatch = newPassword === confirmPassword;
  // Ten, not eight: `PasswordResetRedeemBodyInput` and `ChangePasswordBodyInput`
  // both floor at 10 on the wire, so an eight-character password was a form
  // that submitted and a 422 that came back.
  const canSubmit =
    (hasPassword ? currentPassword : code.trim()).length > 0 &&
    newPassword.length >= 10 &&
    passwordsMatch &&
    !changePassword.isPending;

  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{hasPassword ? t.title : t.chooseTitle}</DialogTitle>
      </DialogHeader>

      <DialogBody className="space-y-4">
        {feedback && (
          <div
            className={
              feedback.type === "success"
                ? "px-4 py-3 rounded-control text-sm font-medium bg-success-muted border border-success-border/30 text-success-muted-foreground"
                : "px-4 py-3 rounded-control text-sm font-medium bg-destructive-muted border border-destructive/30 text-destructive-muted-foreground"
            }
          >
            {feedback.message}
          </div>
        )}

        {hasPassword ? (
          <Field label={t.current}>
            {(input) => (
              <PasswordInput
                {...input}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={t.currentPlaceholder}
                revealLabel={ta.showCurrentPassword}
              />
            )}
          </Field>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{t.chooseIntro}</p>
            <AccountCodeField
              id="choose-password-code"
              email={email}
              intro={t.codeIntro(email)}
              value={code}
              onChange={setCode}
              // A new code: the old one's "wrong" is old news.
              onSent={() => setFeedback(null)}
            />
          </>
        )}

        <Field label={t.new}>
          {(input) => (
            <PasswordInput
              {...input}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t.newPlaceholder}
              revealLabel={ta.showNewPassword}
            />
          )}
        </Field>

        <Field label={t.confirm} error={confirmPassword && !passwordsMatch ? t.mismatch : undefined}>
          {(input) => (
            <PasswordInput
              {...input}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t.confirmPlaceholder}
              revealLabel={ta.showRepeatedPassword}
            />
          )}
        </Field>
      </DialogBody>

      {/* Closing is the ✕ in the header, as in every dialog with a title. */}
      <DialogFooter>
        <Button onClick={() => changePassword.mutate()} disabled={!canSubmit}>
          {changePassword.isPending ? t.changing : hasPassword ? t.title : t.chooseTitle}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
