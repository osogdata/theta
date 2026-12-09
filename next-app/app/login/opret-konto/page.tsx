"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useStepBack } from "@/components/BackLink";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { fetchInvite, redeemSignupCode, register, requestSignup } from "@/lib/api/session";
import { meKey } from "@/lib/hooks/useCurrentUser";
import { loginHref } from "@/lib/loginHref";
import { thetaApi, dataOf } from "@/lib/api/theta";
import type { components } from "@theta/api-client";
import { useMe } from "@/lib/hooks/useConversations";
import { useLogout } from "@/lib/hooks/useLogout";
import { Button } from "@/components/ui/Button";
import { useTitle } from "@/lib/hooks/useTitle";
import { SignupPrivacyNote } from "@/components/SignupPrivacyNote";
import { useSignupDraft } from "@/lib/hooks/useSignupDraft";
import { MitidButton } from "@/components/MitidButton";
import { Input } from "@/components/ui/Input";
import { Field } from "@/components/ui/Field";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { useAdoptAccountLocale, useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import { AUTH_HEADING, AUTH_INTRO, AuthCard, buttonClass, errorClass, linkClass } from "@/app/login/AuthCard";
import { CodeBoxes } from "@/app/login/CodeBoxes";
import { Loader } from "@/components/ui/Loading";
import { formatRuleDate } from "@/components/VerificationSheet";
import { usePlatformMeta } from "@/lib/hooks/usePlatformMeta";
import gate from "@/lib/i18n/messages/verificationGate";
import { codeStillGood, loginCodeKey, type SentCode } from "@/lib/codeStillGood";
import { SUPPORT_EMAIL } from "@/lib/support";

export default function SignupPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-background flex items-center justify-center px-4">
          <div className="w-full max-w-sm text-center">
            <Loader fill={false} />
          </div>
        </div>
      }
    >
      <SignupForm />
    </Suspense>
  );
}

/** The fields a refusal can be about, each said under its own field. */
const FIELDS = ["firstName", "lastName", "email", "password"] as const;

/** "Send igen" waits this long after each mail, so a second tap does not send a third. */
const RESEND_COOLDOWN_MS = 60_000;

/**
 * THE CODE STEP SURVIVES A RELOAD (2026-12-08). iPhone Safari throws the tab
 * away while its owner is in the mail app, and the page came back as an empty
 * form: the key the code is spent with lived only in React state. The
 * address, the key and when the code was sent are kept in sessionStorage
 * (this tab only, as `useSignupDraft`); the password never is. Kept an hour at
 * most: the code lives 15 minutes, and "Send igen" after that needs the
 * password anyway.
 */
const PENDING_KEY = "theta:signup-code";
const PENDING_MAX_MS = 60 * 60_000;
type PendingCode = { email: string; requestKey: string; sentAt: number };

function readPending(): PendingCode | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_KEY);
    const p = raw ? (JSON.parse(raw) as Partial<PendingCode>) : null;
    if (
      p &&
      typeof p.email === "string" &&
      typeof p.requestKey === "string" &&
      typeof p.sentAt === "number" &&
      Date.now() - p.sentAt < PENDING_MAX_MS
    ) {
      return { email: p.email, requestKey: p.requestKey, sentAt: p.sentAt };
    }
  } catch {
    // Storage off (private mode) or garbled: no restore.
  }
  return null;
}

function writePending(pending: PendingCode | null) {
  try {
    if (pending) window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage off: the step only lives as long as the page, as before.
  }
}

/** The reasons a refused code can carry (`fields[0].code` of the 401), each with its sentence of the same name. */
const REFUSALS = ["signupCodeWrong", "signupCodeExpired", "signupCodeTooManyTries"] as const;

function SignupForm() {
  const t = useT(m);
  const stepBack = useStepBack();
  /** The way back to the login, over every state of the page. */
  useTitle(t.signUpTitle);
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");
  /**
   * AN OPEN INVITATION LINK'S "NY PÅ THETA? OPRET KONTO" (2026-12-02): the
   * ordinary open sign-up, and the group joined through the link the moment
   * the account exists — kept until verified, like any join (OSO-1577).
   */
  const linkToken = inviteToken ? null : searchParams.get("link");
  /** The same from a group conversation's link (OSO-1713): the chat joined once the account exists. */
  const chatToken = inviteToken || linkToken ? null : searchParams.get("samtale");
  /**
   * A FRIEND'S PERSONAL LINK'S "OPRET KONTO" (2026-12-04): the ordinary open
   * sign-up, with the link sent along with the code so that the new account
   * records who invited it, and they are told. Back to the link afterwards,
   * where the groups it recommends are.
   */
  const personalToken = inviteToken || linkToken || chatToken ? null : searchParams.get("personlig");
  const personalPage = personalToken ? `/invitationer/personlig/${encodeURIComponent(personalToken)}` : null;
  // Back to the invitation the sign-up came from, or to the login.
  const back = {
    href: inviteToken
      ? `/invitationer/${encodeURIComponent(inviteToken)}`
      : linkToken
        ? `/invitationer/link/${encodeURIComponent(linkToken)}`
        : chatToken
          ? `/invitationer/samtale/${encodeURIComponent(chatToken)}`
          : (personalPage ?? "/login"),
    onClick: stepBack,
  };
  // OSO-1504: a browser can still be signed in as somebody else (the launch
  // page's confirm signs its creator in, and they open the next mail). Only
  // the invited address may accept, so that session cannot take this
  // invitation: say so, and offer to sign out here.
  const { data: me, isPending: mePending } = useMe();
  // The rule as a signed-out page can read it (`GET /meta`).
  const rule = usePlatformMeta().data?.verification;
  const tg = useT(gate);
  const locale = useLocale();
  const logOut = useLogout(null);

  // Two halves, stored as such (OSO-430) — no client ever splits a name again.
  // Kept while they read the terms or the policy, which open in this tab (OSO-1923).
  const draft = useSignupDraft();
  const { value: firstName, setValue: setFirstName } = draft.firstName;
  const { value: lastName, setValue: setLastName } = draft.lastName;
  const { value: email, setValue: setEmail } = draft.email;
  const [password, setPassword] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  /** The field the server's refusal is about ("email" when the address is taken): the error goes under it. */
  const [errorPath, setErrorPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** "Tjek din mail": the account waits for its activation mail. `signedIn`: a session came with it. */
  const [success, setSuccess] = useState<{ signedIn: boolean } | null>(null);
  /**
   * OPEN SIGN-UP (no invitation, 2026-11-27): the code from the mail, a step
   * of its own after the form. A history entry, as the login's steps are, so
   * Back — the round one or the phone's — returns to the form, filled in.
   */
  const [codeStep, setCodeStep] = useState(false);
  const [code, setCode] = useState("");
  /** The key the form's 202 gave this browser: the code is spent only with it. */
  const [requestKey, setRequestKey] = useState("");
  const [sentAgain, setSentAgain] = useState(false);
  /** The code last mailed, for this very form: Back and "Fortsæt" again show it, not a new one (`codeStillGood`). */
  const lastCode = useRef<SentCode | null>(null);
  /** "Send igen" is running: the code step's "Fortsæt" keeps its word meanwhile. */
  const [resending, setResending] = useState(false);
  /**
   * ONE REQUEST AT A TIME. `loading` disables the buttons only once React has
   * drawn it, and a double tap lands before that: two forms sent, and the
   * page kept the OLDER key while the newer mail's code was typed.
   */
  const inFlight = useRef(false);
  /** When the last code was mailed: "Send igen" waits `RESEND_COOLDOWN_MS` after it. */
  const [sentAt, setSentAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const cooldownLeft = Math.max(0, Math.ceil((sentAt + RESEND_COOLDOWN_MS - now) / 1000));
  useEffect(() => {
    if (!codeStep || cooldownLeft <= 0) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [codeStep, cooldownLeft]);
  /** Back on the form to type the password again: focus goes to it once it is drawn. */
  const focusPassword = useRef(false);
  useEffect(() => {
    if (codeStep || !focusPassword.current) return;
    focusPassword.current = false;
    passwordRef.current?.focus();
  }, [codeStep]);
  const adopt = useAdoptAccountLocale();
  /** The code step's record as it stands, for Forward back to it (the listener below is registered once). */
  const pendingNow = useRef<PendingCode | null>(null);
  useEffect(() => {
    pendingNow.current = requestKey ? { email: email.trim(), requestKey, sentAt } : null;
  }, [email, requestKey, sentAt]);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const toCode = e.state?.signupStep === "code";
      setCodeStep(toCode);
      // Back on the form: a reload there should show the form, not the code step.
      // Forward to the code step: and a reload there, the code step again.
      writePending(toCode ? pendingNow.current : null);
      setError(null);
      setErrorPath(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Invite state
  // The invite is server data, so it's a query rather than four useStates kept
  // in sync by an effect. Everything below is derived — including the email,
  // which under an invite is read-only and therefore never form state at all.
  const inviteQuery = useQuery({
    queryKey: ["v1", "invite", inviteToken],
    queryFn: () => fetchInvite(inviteToken!),
    enabled: !!inviteToken,
    /**
     * A SPENT invitation is `410` and an unknown token `404`, and the screen
     * renders both as "ugyldig eller allerede brugt" — which is all either one
     * is allowed to say, since telling them apart would confirm that a
     * particular token was once real. Neither is a transport failure, so
     * neither is retried.
     */
    retry: false,
  });

  // Until /me has answered too: a signed-in visitor would otherwise start
  // typing into a form that then turns into the "logget ind som" card.
  const inviteLoading = !!inviteToken && (inviteQuery.isPending || mePending);
  const inviteInvalid = inviteQuery.isError;
  const inviteGroupName = inviteQuery.data?.groupName ?? null;
  const inviteAlsoJoins = inviteQuery.data?.alsoJoins ?? [];
  const tt = useT(tree);
  const effectiveEmail = inviteToken ? (inviteQuery.data?.email ?? "") : email;

  // A reload on the code step (see `PENDING_KEY`): back to it, with its key. Once, on load.
  useEffect(() => {
    if (inviteToken) return;
    const pending = readPending();
    if (!pending) return;
    setEmail(pending.email);
    // sessionStorage is only there once mounted (the server drew the form): no non-effect form of this.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRequestKey(pending.requestKey);
    setSentAt(pending.sentAt);
    setNow(Date.now());
    if (window.history.state?.signupStep !== "code") {
      window.history.pushState({ ...window.history.state, signupStep: "code" }, "");
    }
    setCodeStep(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on load only
  }, []);

  /** Run `work` unless a request is already out (`inFlight`). */
  async function once(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await work();
    } finally {
      inFlight.current = false;
    }
  }

  // A refusal about one field stands under it; any other below the form.
  const onAField = (FIELDS as readonly (string | null)[]).includes(errorPath);
  const fieldError = (field: (typeof FIELDS)[number]) => (errorPath === field ? error : null);
  /** Typing in the field a refusal was about takes it away: the value may be right now. */
  const edited = (field: (typeof FIELDS)[number]) => {
    if (errorPath !== field) return;
    setError(null);
    setErrorPath(null);
  };

  /**
   * Open sign-up, step one: the form to the server, which mails a code and
   * answers the same for every address. `again`: "Send igen" from the code step.
   * The key this page already holds goes along, so the codes it was mailed
   * before keep working (backend signup-requests.ts); the server answers the
   * same key then, or a new one if it no longer knows it.
   */
  async function sendSignup(again = false) {
    setError(null);
    setErrorPath(null);
    // After a reload the password is gone (it is never kept): back to the form for it.
    if (again && !password) {
      writePending(null);
      window.history.replaceState({ ...window.history.state, signupStep: undefined }, "");
      setCodeStep(false);
      setSentAgain(false);
      setError(t.signupPasswordAgain);
      setErrorPath("password");
      focusPassword.current = true;
      return;
    }
    // The same form with its code still good: the code step again, no new mail.
    const key = JSON.stringify([loginCodeKey(email), firstName.trim(), lastName.trim(), password]);
    if (!again && codeStillGood(lastCode.current, key)) {
      writePending({ email: email.trim(), requestKey, sentAt: lastCode.current!.at });
      window.history.pushState({ ...window.history.state, signupStep: "code" }, "");
      setCodeStep(true);
      setCode("");
      setSentAgain(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setResending(again);
    try {
      const answered = await requestSignup({
        firstName,
        lastName,
        email,
        password,
        ...(requestKey ? { request: requestKey } : {}),
      });
      // eslint-disable-next-line react-hooks/purity -- runs from a submit or a press, never during render
      const at = Date.now();
      setRequestKey(answered);
      lastCode.current = { key, at };
      setSentAt(at);
      setNow(at);
      writePending({ email: email.trim(), requestKey: answered, sentAt: at });
      setCode("");
      setSentAgain(again);
      if (!again) {
        window.history.pushState({ ...window.history.state, signupStep: "code" }, "");
        setCodeStep(true);
      }
    } catch (err) {
      if (isThetaError(err, "validationFailed")) {
        setError(err.fields[0]?.message ?? t.checkDetails);
        setErrorPath(err.fields[0]?.path ?? null);
      } else if (isThetaError(err, "rateLimited")) {
        setError(t.rateLimited);
      } else {
        setError(t.somethingWentWrong);
      }
    }
    setResending(false);
    setLoading(false);
  }

  /** Open sign-up, step two: the code makes the account (or signs the address's account in). */
  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    await once(() => redeemCode());
  }

  async function redeemCode() {
    setError(null);
    setSentAgain(false);
    setLoading(true);
    try {
      const me = await redeemSignupCode(email, code, requestKey, personalToken ?? undefined);
      // The account is made: what was typed is not kept for the next person in this tab.
      draft.forget();
      writePending(null);
      // To the feed, where a new account's welcome posts stand (`WelcomePosts`),
      // an invitation's groups and all, as the app does — or, from an open
      // link, into its group (or back to the link, which says the join is kept).
      const next = linkToken
        ? await joinThroughLink(linkToken)
        : chatToken
          ? await joinThroughChatLink(chatToken)
          : (personalPage ?? "/feed");
      // The account's language before `GET /me` hears it, as the login does (OSO-1166).
      if (adopt(me.locale)) {
        window.location.replace(next);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: meKey });
      // Everything else was read as nobody (OSO-785).
      void queryClient.resetQueries({ predicate: (q) => q.queryKey[0] !== meKey[0] || q.queryKey[1] !== meKey[1] });
      router.replace(next);
    } catch (err) {
      if (isThetaError(err, "invalidCredentials")) {
        // Why, when the server says (an older one does not): the one sentence otherwise.
        const reason = err.fields.find((f) => f.path === "code")?.code;
        const known = REFUSALS.find((r) => r === reason) ?? null;
        // A typo leaves the code good, so Back and Fortsæt shows it again; any
        // other refusal may mean it is spent, so that mails a new one.
        if (known !== "signupCodeWrong") lastCode.current = null;
        setError(known ? t[known] : t.signupCodeInvalid);
      } else {
        setError(isThetaError(err, "rateLimited") ? t.rateLimited : t.somethingWentWrong);
      }
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await once(() => submitForm());
  }

  async function submitForm() {
    setError(null);
    setErrorPath(null);
    setLoading(true);

    if (password.length < 10) {
      setError(t.passwordTooShort);
      setErrorPath("password");
      setLoading(false);
      return;
    }

    if (!inviteToken) {
      await sendSignup();
      return;
    }

    try {
      /**
       * `POST /registrations` ANSWERS THE ACCOUNT IT MADE — `{user, session,
       * requiresActivation}` — so the redirect no longer needs a second read
       * of `/session/current.json` to find out who was just created. The id is
       * the address (O-21a); there is no handle to resolve.
       *
       * THE INVITE IS APPLIED IN THE SAME TRANSACTION as the account. The
       * plugin wrapped that in a `rescue StandardError` and logged a warning,
       * which produced an account that had accepted an invitation into a group
       * it was not a member of — and told the user everything went fine.
       */
      const registration = await register({
        firstName,
        lastName,
        email: effectiveEmail,
        password,
        ...(inviteToken ? { inviteToken } : {}),
      });

      draft.forget();
      if (registration.requiresActivation) {
        setSuccess({ signedIn: registration.session != null });
        return;
      }

      await queryClient.invalidateQueries({ queryKey: meKey });
      router.push(`/profil/${registration.user.id}?welcome=1`);
    } catch (err) {
      /**
       * EVERY INVITE REFUSAL IS ONE 403 WITH ONE SENTENCE — no token, unknown
       * token, spent token, a token issued to another address — and the
       * password is hashed before any of them is evaluated so they take the
       * same time. Rendering the server's message verbatim is right here
       * precisely because there is only ever one of them.
       */
      if (isThetaError(err, "validationFailed")) {
        setError(err.fields[0]?.message ?? t.checkDetails);
        setErrorPath(err.fields[0]?.path ?? null);
      } else if (isThetaError(err, "conflict")) {
        setError(t.emailTaken);
        setErrorPath("email");
      } else if (isThetaError(err)) {
        setError(err.message || t.couldNotCreate);
      } else {
        setError(t.somethingWentWrong);
      }
      setLoading(false);
    }
  }

  /**
   * EACH STEP ITS OWN `key` (THETA-APP-3J, 2026-12-08). Google Translate takes
   * a page's text nodes out and puts `<font>` in their place; React, changing
   * one step's card into the next, then removed a text node no longer there and
   * the page fell over at "Fortsæt" ("Noget gik galt"). With a key the old card
   * goes as one element and the next is drawn new.
   */
  // Open sign-up's code step: "Tjek din mail", as the login's.
  if (!inviteToken && codeStep) {
    return (
      <AuthCard key="code" back={{ onClick: () => window.history.back() }}>
        <h1 className={AUTH_HEADING}>{t.checkEmail}</h1>
        <p className={AUTH_INTRO}>
          {t.signupCodeSent(<strong className="font-bold [overflow-wrap:anywhere]">{email.trim()}</strong>)}
        </p>
        <form onSubmit={sendCode} className="mt-6 space-y-8">
          <div className="space-y-4">
            <Field label={t.enterCode}>
              {(field) => <CodeBoxes {...field} value={code} onChange={setCode} disabled={loading} autoFocus />}
            </Field>
            {error && (
              <p role="alert" className={errorClass}>
                {error}
              </p>
            )}
          </div>
          <button type="submit" disabled={loading} className={buttonClass}>
            {loading && !resending ? t.creatingAccount : t.continueWithCode}
          </button>
        </form>
        <p className="mt-12 text-center text-sm text-foreground">
          {t.noMail((text) => (
            <button
              type="button"
              onClick={() => void once(() => sendSignup(true))}
              disabled={loading || cooldownLeft > 0}
              className={linkClass}
            >
              {text}
              {/* The seconds left are seen, not read aloud every second: the button says it is dimmed. */}
              {cooldownLeft > 0 && <span aria-hidden="true"> {t.resendIn(cooldownLeft)}</span>}
            </button>
          ))}
        </p>
        <p role="status" className="mt-2 text-center text-sm text-muted-foreground empty:hidden">
          {sentAgain ? t.signupNewCodeSent : ""}
        </p>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {t.signupCodeHelp(
            (text) => (
              <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
                {text}
              </a>
            ),
            SUPPORT_EMAIL,
          )}
        </p>
      </AuthCard>
    );
  }

  if (inviteLoading) {
    return (
      <AuthCard key="loading" back={back} title={t.signUpTitle}>
        <p role="status" className={AUTH_INTRO}>{t.validatingInvite}</p>
      </AuthCard>
    );
  }

  if (inviteInvalid) {
    return (
      <AuthCard key="invalid" back={back}>
            <h1 className={AUTH_HEADING}>
              {t.invalidInviteHeading}
            </h1>
            <p className={AUTH_INTRO}>{t.invalidInvite}</p>
            {/* Open sign-up: the same page without the invitation is the way in. */}
            <Link href="/login/opret-konto" className={`${buttonClass} mt-8`}>
              {t.createAccount}
            </Link>
          </AuthCard>
    );
  }

  const invitedEmail = inviteQuery.data?.email ?? null;
  // Not while submitting: a signup that succeeds signs the new account in, and
  // its address IS the invited one, before the page moves on.
  if (me && invitedEmail && !success && !loading) {
    const own = me.email.trim().toLowerCase() === invitedEmail.trim().toLowerCase();
    return (
      <AuthCard key="signedIn" back={back}>
        <h1 className={AUTH_HEADING}>
          {own ? t.ownInviteHeading : t.signedInAsOtherHeading}
        </h1>
        <p className={`${AUTH_INTRO} mb-6`}>
          {own ? t.ownInvite : t.signedInAsOther(<strong>{invitedEmail}</strong>, <strong>{me.name || me.email}</strong>)}
        </p>
        <div className="flex flex-col gap-2">
          {own ? (
            <Button asChild size="lg" className="w-full">
              <Link href={`/invitationer/${inviteToken}`}>{t.seeInvite}</Link>
            </Button>
          ) : (
            <>
              <Button type="button" size="lg" className="w-full" onClick={() => void logOut()}>
                {t.logOutAndSignUp}
              </Button>
              <Button asChild variant="ghost" className="w-full">
                <Link href="/feed">{t.staySignedIn}</Link>
              </Button>
            </>
          )}
        </div>
      </AuthCard>
    );
  }

  if (success) {
    return (
      <AuthCard key="sent" back={back}>
            <h1 className={AUTH_HEADING}>
              {t.checkEmail}
            </h1>
            <p className={`${AUTH_INTRO} mb-6`}>
              {t.confirmationSent(<strong>{effectiveEmail}</strong>)}
            </p>
            {/* Not signed in until the mail is answered (a copied invitation
                link, OSO-2228): MitID and the feed both need a session, so
                they come after the activation, not here. */}
            {success.signedIn && (
            <div className="border-t border-border pt-4 sm:pt-6 mb-4 sm:mb-6">
              {/* OSO-1577: once verification has a date, this is a step of signing
                  up and says what it is for. Still theirs to skip. */}
              <p className={rule?.requiredFrom ? "text-base font-semibold text-foreground mb-1" : "text-sm font-medium text-foreground mb-1"}>
                {rule?.requiredFrom ? tg.signupTitle : t.verifyIdentity}
              </p>
              <p className={rule?.requiredFrom ? "text-sm text-muted-foreground mb-4" : "text-xs text-muted-foreground mb-4"}>
                {rule?.requiredFrom
                  ? rule.enforced
                    ? tg.enforcedBody
                    : tg.announcedBody(formatRuleDate(rule.requiredFrom, locale))
                  : t.verifyIdentityIntro}
              </p>
              <MitidButton returnTo="/feed" />
              {rule?.requiredFrom && (
                <Button asChild variant="ghost" className="mt-2 w-full">
                  <Link href="/feed">{tg.lookAroundFirst}</Link>
                </Button>
              )}
            </div>
            )}
          </AuthCard>
    );
  }

  return (
    <AuthCard key="form" back={back}>
          <h1 className={AUTH_HEADING}>
            {t.createAccount}
          </h1>
          <p className={`${AUTH_INTRO} mb-6`}>
            {inviteToken ? t.invitedTo(<strong>{inviteGroupName}</strong>) : t.openSignupIntro}
          </p>
          {/* OSO-1495 (D9): the parents this invitation also joins. */}
          {inviteAlsoJoins.length > 0 && (
            <p className={`${AUTH_INTRO} mb-6`}>{tt.alsoJoins(inviteAlsoJoins.map((g) => g.name))}</p>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* One above the other, as the frame draws them. */}
            <div className="space-y-4">
              <Field label={t.firstNames} error={fieldError("firstName")}>
                {(field) => (
                  <Input
                    {...field}
                    type="text"
                    autoComplete="given-name"
                    value={firstName}
                    onChange={(e) => {
                      setFirstName(e.target.value);
                      edited("firstName");
                    }}
                    required
                  />
                )}
              </Field>
              <Field label={t.lastNames} error={fieldError("lastName")}>
                {(field) => (
                  <Input
                    {...field}
                    type="text"
                    autoComplete="family-name"
                    value={lastName}
                    onChange={(e) => {
                      setLastName(e.target.value);
                      edited("lastName");
                    }}
                    required
                  />
                )}
              </Field>
            </div>
            <p className="text-xs font-normal text-foreground">
              {t.realNameHint}
            </p>
            <Field label={t.email} error={fieldError("email")}>
              {(field) => (
                <Input
                  {...field}
                  type="email"
                  autoComplete="email"
                  value={effectiveEmail}
                  onChange={(e) => {
                    if (inviteToken) return;
                    setEmail(e.target.value);
                    edited("email");
                  }}
                  readOnly={!!inviteToken}
                  required
                  className={inviteToken ? "bg-muted text-muted-foreground cursor-not-allowed" : undefined}
                />
              )}
            </Field>
            {/* The rule is in the label, so it is known before the first try (WCAG 3.3.3). */}
            <Field label={t.newPasswordLabel} error={fieldError("password")}>
              {(field) => (
                <PasswordInput
                  {...field}
                  ref={passwordRef}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    edited("password");
                  }}
                  required
                  minLength={10}
                />
              )}
            </Field>

            {error && !onAField && (
              <p role="alert" className={errorClass}>
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className={buttonClass}
            >
              {loading ? t.creatingAccount : inviteToken ? t.createAccount : t.continueWithCode}
            </button>
            <SignupPrivacyNote className="text-center" />
          </form>

          <p className="text-center text-sm text-subtle-foreground mt-4 sm:mt-6">
            {t.haveAccount}{" "}
            <Link
              // From an invitation: its sign-in, and back to it (`loginHref`).
              href={back.href === "/login" ? "/login" : loginHref(back.href)}
              className="text-primary hover:text-primary-hover font-medium transition-colors"
            >
              {t.signIn}
            </Link>
          </p>
        </AuthCard>
  );
}

/**
 * Join the group behind an open link as the account just made, and say where
 * to go: into the group, or back to the link's page, which tells a kept join
 * (OSO-1577) or a dead link apart by itself. Never throws: the account exists
 * either way, and the link's page is the place to try again.
 */
async function joinThroughLink(token: string): Promise<string> {
  const back = `/invitationer/link/${encodeURIComponent(token)}`;
  try {
    const result = dataOf<components["schemas"]["InviteAccepted"]>(
      await thetaApi.http.POST("/invite-links/token/{token}/join", { params: { path: { token } } }),
    );
    return `/grupper/${result.group.slug}`;
  } catch {
    return back;
  }
}

/**
 * The same for a group conversation's link (OSO-1713): into the chat, or back
 * to the link's page, which says a seat is kept until verified, that the chat
 * is full, or that the link is dead. Never throws.
 */
async function joinThroughChatLink(token: string): Promise<string> {
  try {
    const { conversationId } = dataOf<{ conversationId: number }>(
      await thetaApi.http.POST("/conversation-invite-links/token/{token}/join", { params: { path: { token } } }),
    );
    return `/beskeder/${conversationId}`;
  } catch {
    return `/invitationer/samtale/${encodeURIComponent(token)}`;
  }
}
