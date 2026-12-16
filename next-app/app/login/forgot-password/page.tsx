"use client";

import { useState } from "react";
import { useStepBack } from "@/components/BackLink";
import { isThetaError } from "@theta/api-client";
import { requestPasswordReset } from "@/lib/api/session";
import { useTitle } from "@/lib/hooks/useTitle";
import { Input } from "@/components/ui/Input";
import { Field } from "@/components/ui/Field";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import { AUTH_HEADING, AUTH_INTRO, AuthCard, buttonClass, errorClass } from "@/app/login/AuthCard";

export default function ForgotPasswordPage() {
  const t = useT(m);
  // Back to the sign-in it came from: `/login` or `/login/log-ind` (2026-12-02).
  const stepBack = useStepBack(undefined, (before) => before === "/login" || before === "/login/log-ind");
  useTitle(t.forgotPasswordTitle);
  const [login, setLogin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      /**
       * ALWAYS 202, WHATEVER HAPPENED. `POST /password-resets` does not say
       * whether the address named an account, and it must not: this route
       * needs no authentication at all, so a response that differed would be
       * an account-enumeration oracle anyone could walk.
       *
       * The success screen below therefore says "hvis der findes en konto…",
       * which is the literal truth. The old `errors` array it used to print
       * could only ever have been a leak.
       */
      await requestPasswordReset(login.trim());
      setSuccess(true);
    } catch (err) {
      // Rate limiting is the one refusal worth naming — it is about the
      // caller, not about whether the account exists (D19).
      setError(
        isThetaError(err, "rateLimited")
          ? t.rateLimited
          : t.somethingWentWrong,
      );
      setLoading(false);
    }
  }

  // The way back to the login, over every state of the page.
  const back = { href: "/login", onClick: stepBack };

  if (success) {
    return (
      <AuthCard back={back}>
        <h1 className={AUTH_HEADING}>{t.checkEmail}</h1>
        <p className={AUTH_INTRO}>{t.resetSent}</p>
      </AuthCard>
    );
  }

  return (
    <AuthCard back={back}>
      <h1 className={AUTH_HEADING}>{t.resetPasswordHeading}</h1>
      <p className={AUTH_INTRO}>{t.resetIntro}</p>
      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <Field label={t.email}>
          {(field) => (
            <Input
              {...field}
              type="email"
              autoComplete="email"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              required
            />
          )}
        </Field>
        {error && (
          <p role="alert" className={errorClass}>
            {error}
          </p>
        )}
        <button type="submit" disabled={loading} className={buttonClass}>
          {loading ? t.sending : t.sendResetLink}
        </button>
      </form>
    </AuthCard>
  );
}
