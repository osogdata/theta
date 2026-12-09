"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { activateAccount, activationStatus, resendActivation, type ActivationStatus } from "@/lib/api/session";
import { errorText } from "@/lib/errors";
import { meKey, useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { AUTH_HEADING, AUTH_INTRO, AuthCard } from "@/app/login/AuthCard";
import { Button } from "@/components/ui/Button";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { Field } from "@/components/ui/Field";
import { useAdoptAccountLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import { safeRedirect } from "../../redirect";
import { Loader } from "@/components/ui/Loading";

/**
 * THE LAST STEP OF AN OPEN-LINK SIGNUP (OSO-409): choose a password.
 *
 * WHY THE PASSWORD IS HERE AND NOT ON THE FORM THAT STARTED THIS. That form
 * lives at `/invitationer/link/<token>` and is filled in by whoever holds the
 * link — who is not necessarily the person whose address they typed. A
 * password accepted there would be a credential a stranger chose for an
 * account bound to somebody else's address: they wait for you to click the
 * genuine mail Theta sends you, and then they own the account.
 *
 * So the mail is the proof and this page is the credential. Everyone who
 * reaches it has demonstrated the one thing the form could not: they read that
 * inbox.
 *
 * NOT `/u/activate-account/<token>`, which activates on load — an account
 * created without a password would be activated with no way to ever sign in.
 *
 * THE LINK IS ASKED ABOUT FIRST (OSO-1237). An expired one used to show the
 * form anyway and refuse only on submit, telling the person to sign up again
 * through a link they may no longer have, while the account sat inactive —
 * which sign-in refuses and a password reset deliberately ignores. Now it says
 * so on arrival and offers to mail a new link; a used one says "you already
 * have an account". Asking spends nothing, so a mail scanner opening the page
 * cannot burn the link.
 */

export default function FinishSignupPage() {
  const t = useT(m);
  return (
    <Suspense fallback={<AuthCard title={t.choosePassword}><Loader fill={false} /></AuthCard>}>
      <FinishSignupContent />
    </Suspense>
  );
}

type View = "loading" | "form" | "expired" | "sent" | "spent" | "gone";

function FinishSignupContent() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const adopt = useAdoptAccountLocale();
  const params = useParams();
  const token = params.token as string;
  // Where the mail's link said to go after (a Messenger invitation's claim
  // page, OSO-1016) — a same-site path or the feed, as a sign-in's redirect.
  const nextParam = useSearchParams().get("next");
  const next = safeRedirect(nextParam);
  // Signing in instead goes on to the same place, through the sign-in's own guard.
  const loginHref = nextParam ? `/login?redirect=${encodeURIComponent(next)}` : "/login";
  const t = useT(m);
  const signedIn = useMe().data != null;

  const statusKey = ["v1", "activation-status", token];
  const statusQuery = useQuery({
    queryKey: statusKey,
    queryFn: () => activationStatus(token),
    // A `410` is an answer, not a transport failure.
    retry: false,
  });
  const recheck = () => queryClient.invalidateQueries({ queryKey: statusKey });

  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [pending, setPending] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  /**
   * `gone` is a link the server does not know, which reads as the submit's own
   * refusal always did. Any other failure falls back to the form, whose submit
   * still says what is wrong: the check must not be a new way to get stuck.
   * The error comes first because a failed refetch keeps the old data.
   */
  const view: View = resent
    ? "sent"
    : statusQuery.isPending
      ? "loading"
      : isThetaError(statusQuery.error, "gone")
        ? "gone"
        : statusQuery.data === "expired" || statusQuery.data === "spent"
          ? statusQuery.data
          : "form";
  const titles: Record<View, string> = {
    loading: t.choosePassword,
    form: t.choosePassword,
    expired: t.linkExpiredTitle,
    sent: t.checkEmail,
    spent: t.alreadyHaveAccount,
    gone: t.linkGoneTitle,
  };
  useTitle(titles[view]);

  /**
   * A VIEW THAT REPLACES ANOTHER takes focus to its heading, so a screen reader
   * announces it — the form turning into "Linket er udløbet" after a submit,
   * or the button into "Tjek din mail" — instead of focus falling to the body.
   * Not on arrival: the first view is the page, and the page is announced.
   */
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownView = useRef<View>("loading");
  useEffect(() => {
    if (shownView.current !== "loading" && shownView.current !== view) headingRef.current?.focus();
    shownView.current = view;
  }, [view]);

  const heading = (
    <h1 ref={headingRef} tabIndex={-1} className={AUTH_HEADING}>
      {titles[view]}
    </h1>
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setGone(false);
    setPending(true);
    try {
      // It throws on a refusal (OSO-992): a `410` that the raw `http.POST`
      // used to return unread went on to the feed, signed out.
      const me = await activateAccount(token, password, next);
      // The account speaks another language: load the next page anew in it (OSO-1166).
      if (adopt(me.locale)) return window.location.replace(next);
      // Activation signs the account in, so there is no login wall between
      // here and the group they joined. The cached `GET /me` still says
      // signed-out, and the header reads it: refetch before leaving.
      await queryClient.invalidateQueries({ queryKey: meKey });
      router.replace(next);
    } catch (err) {
      /**
       * `410` is the one worth its own sentence: an unknown, spent or expired
       * link — and a spent one is often an account that is already active, so
       * it gets a way to sign in. Everything else is the server's own reason,
       * field messages included (a password the server refuses as too long).
       * The page then asks again which of those it is, and shows that instead.
       */
      if (isThetaError(err, "gone")) {
        // The button stays on "Et øjeblik..." until the answer is in: the
        // refusal is said only if the form is still what the page shows.
        await recheck();
        const after = queryClient.getQueryState<ActivationStatus>(statusKey);
        const stillForm =
          !isThetaError(after?.error, "gone") && after?.data !== "expired" && after?.data !== "spent";
        if (stillForm) {
          setGone(true);
          setError(t.linkGone);
        }
      } else {
        setError(errorText(err, t.somethingWentWrong));
      }
      setPending(false);
    }
  }

  /**
   * "Send et nyt link": mailed to where the old link went — the server takes
   * no address, so there is nothing to type. A `410` here means the link
   * stopped qualifying after the page asked (the account was activated
   * meanwhile), so the page asks again rather than explaining.
   */
  async function resend() {
    setResendError(null);
    setPending(true);
    try {
      await resendActivation(token, nextParam ? next : undefined);
      setResent(true);
    } catch (err) {
      if (isThetaError(err, "gone")) void recheck();
      else setResendError(isThetaError(err, "rateLimited") ? t.rateLimited : errorText(err, t.somethingWentWrong));
    } finally {
      setPending(false);
    }
  }

  // Back on the button a refusal disabled while it waited, not on <body>.
  const resendButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (resendError) resendButtonRef.current?.focus();
  }, [resendError]);

  if (view === "loading") {
    return <AuthCard title={titles.loading}><Loader fill={false} /></AuthCard>;
  }

  if (view === "sent") {
    return (
      <AuthCard>
        {heading}
        <p role="status" className={AUTH_INTRO}>{t.newLinkSent}</p>
      </AuthCard>
    );
  }

  if (view === "expired") {
    return (
      <AuthCard>
        {heading}
        <p className={`${AUTH_INTRO} mb-8`}>{t.linkExpiredIntro}</p>
        {resendError && (
          <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2 mb-4">
            {resendError}
          </p>
        )}
        <Button ref={resendButtonRef} size="lg" fullWidth disabled={pending} onClick={resend}>
          {pending ? t.oneMoment : t.sendNewLink}
        </Button>
      </AuthCard>
    );
  }

  // Already signed in (a used link reopened): nothing to sign in to, so on to where it led.
  if (view === "spent" && signedIn) {
    return (
      <AuthCard>
        {heading}
        <Button asChild size="lg" fullWidth>
          <Link href={next}>{t.continue}</Link>
        </Button>
      </AuthCard>
    );
  }

  if (view === "spent" || view === "gone") {
    return (
      <AuthCard>
        {heading}
        {/* A purged link (30 days on) may still belong to an account never
            activated, which sign-in refuses: so "gone" keeps the way back in. */}
        <p className={`${AUTH_INTRO} mb-8`}>
          {view === "spent" ? t.alreadyHaveAccountIntro : t.createAccountAgain}
        </p>
        <Button asChild size="lg" fullWidth>
          <Link href={loginHref}>{t.signIn}</Link>
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      {heading}
      <p className={`${AUTH_INTRO} mb-8`}>
        {t.choosePasswordIntro}
      </p>

      {error && (
        <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2 mb-4">
          {error}
          {gone && (
            <>
              {" "}
              <Link href={loginHref} className="font-medium underline">
                {t.signIn}
              </Link>
            </>
          )}
        </p>
      )}

      <form className="space-y-4" onSubmit={submit}>
        <Field label={t.newPasswordLabel}>
          {(field) => (
            <PasswordInput
              {...field}
              autoComplete="new-password"
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          )}
        </Field>
        <Button type="submit" size="lg" className="w-full text-sm" disabled={pending}>
          {pending ? t.oneMoment : t.join}
        </Button>
      </form>
    </AuthCard>
  );
}
