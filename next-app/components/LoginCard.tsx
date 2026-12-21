"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import {
  login as sessionLogin,
  passkeySignInOptions,
  redeemLoginCode,
  requestLoginCode,
  signInWithPasskey,
} from "@/lib/api/session";
import { autofillSupported, getPasskey } from "@/lib/webauthn";
import twoStepMessages from "@/lib/i18n/messages/twoStep";
import { meKey } from "@/lib/hooks/useCurrentUser";
import { PRIVACY_POLICY_PATH } from "@/lib/privacy";
import { Input } from "@/components/ui/Input";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { Field } from "@/components/ui/Field";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import {
  AUTH_HEADING,
  AUTH_INTRO,
  AuthBack,
  buttonClass,
  errorClass,
  linkClass,
  secondaryButtonClass,
} from "@/app/login/AuthCard";
import { CodeBoxes } from "@/app/login/CodeBoxes";
import { useAdoptAccountLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import type { Me } from "@theta/api-client";
import { codeStillGood, loginCodeKey, type SentCode } from "@/lib/codeStillGood";
import { useDraft } from "@/lib/hooks/useDraft";

export type LoginStep = "start" | "askCode" | "sent";

/** How long a saved login's filling may pause between characters before it counts as done (Safari fills a character at a time). */
const SAVED_LOGIN_SETTLE_MS = 150;



/**
 * THE LOGIN FORM (Figma "Theta — Opslagskort", Login, Get one time key and
 * Check email, 2026-11-27; "Login screen tweaks", 2026-12-18). Three steps:
 *
 *   start    the address and the password: "Log ind" signs in with the
 *            password (what Enter does). "Jeg har glemt min adgangskode"
 *            opens a dialog with the two ways in without it: "Nulstil
 *            adgangskode" (its own page) and "Få tilsendt engangskode",
 *            which mails a code to the address instead;
 *   askCode  that choice with no address typed: a step that asks for it alone;
 *   sent     "Tjek din mail": the code in six boxes, "Fortsæt", and "Send igen".
 *
 * Under the start, "Ny på Theta? Opret konto", in the brand's outline.
 *
 * One definition for the login page (`/login`, which draws the frame around
 * it and follows `onStepChange`) and the login modal over a private event a
 * signed-out reader opened from a link (`framed`, with its own card, wordmark
 * and back button), so the two cannot drift. What happens after a login on
 * THIS card is the caller's: the page follows `?redirect=`, the modal stays
 * where it is and lets the page read again.
 */
/** How many times the address field asks for a passkey before it stops (each lasts until one is picked). */
const PASSKEY_ROUNDS = 3;

export function LoginCard({
  heading,
  headingClassName = "text-xl font-semibold text-foreground",
  newHereClassName,
  newHereHref = "/login/opret-konto",
  onSignedIn,
  onStepChange,
  brand,
  framed = false,
  notice,
}: {
  heading: string;
  /** The start's heading: the split page's "Heading/Section" by default. */
  headingClassName?: string;
  /** Extra classes for "Ny på Theta? Opret konto" — /login draws it without its edge on a phone. */
  newHereClassName?: string;
  /** Where "Ny på Theta? Opret konto" goes: an invitation's own sign-up, from `/login/log-ind` on one. */
  newHereHref?: string;
  /**
   * After the session exists and `GET /me` has been told to read again.
   * `fullLoad`: the account speaks another language than this page, and its
   * cookie is written — load the next page anew instead of routing to it.
   */
  onSignedIn: (fullLoad: boolean) => void;
  /** The step shown: the page changes its frame with it (split at the start, one column after). */
  onStepChange?: (step: LoginStep) => void;
  /** Drawn above the heading, inside the card (the modal's wordmark). */
  brand?: ReactNode;
  /** Draw its own card (the modal); the login page draws the frame. */
  framed?: boolean;
  /** Drawn above every step: why the reader is signing in (an app on the way, `/login`). */
  notice?: ReactNode;
}) {
  const t = useT(m);
  const tt = useT(twoStepMessages);
  // The page's h1 on /login (its wordmark is not one); a section's h2 inside the event page (WCAG 1.3.1).
  const Heading = framed ? "h2" : "h1";
  const adopt = useAdoptAccountLocale();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<LoginStep>("start");
  // Kept while they read the privacy policy, which opens in this tab (OSO-1923). Never the password.
  const emailDraft = useDraft("login:email", { session: true });
  const { value: email, setValue: setEmail } = emailDraft;
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sentAgain, setSentAgain] = useState(false);
  /** "Jeg har glemt min adgangskode" pressed: its dialog's two choices. */
  const [forgotOpen, setForgotOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  /** A code is being mailed: "Log ind" and "Fortsæt" keep their words meanwhile (not "Logger ind…"). */
  const [sendingCode, setSendingCode] = useState(false);
  /** The code last mailed, so Back and on shows it again instead of mailing a new one (`codeStillGood`). */
  const lastCode = useRef<SentCode | null>(null);
  /** A step reached from another one: its first field or heading takes the focus (not on arrival, which would pop a phone's keyboard over the page). */
  const [moved, setMoved] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const loginFormRef = useRef<HTMLFormElement>(null);
  /**
   * A SAVED LOGIN SIGNS IN BY ITSELF (the designer, 2026-11-27: the old form
   * did). When the person picks one — iPhone AutoFill, a password manager —
   * both fields fill and nothing is left to do, so the form submits once the
   * filling stops. Only after the person has touched the page: Chrome fills a
   * saved login as the page LOADS, and signing in then would undo a log-out
   * the moment it landed here. Never after the person typed in the password:
   * typing is told from a fill by its KEY PRESSES — iPhone Safari fills a
   * saved password a character at a time, like typing, but presses no keys.
   */
  const touched = useRef(false);
  const typedPassword = useRef(false);
  const autoSubmit = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const mark = () => {
      touched.current = true;
    };
    const events = ["pointerdown", "keydown", "touchstart"] as const;
    for (const ev of events) window.addEventListener(ev, mark, { capture: true, passive: true });
    return () => {
      for (const ev of events) window.removeEventListener(ev, mark, { capture: true });
      clearTimeout(autoSubmit.current);
    };
  }, []);
  const savedLoginFilled = () => {
    if (!touched.current || typedPassword.current) return;
    clearTimeout(autoSubmit.current);
    autoSubmit.current = setTimeout(() => {
      const form = loginFormRef.current;
      if (!form || !emailRef.current?.value || !passwordRef.current?.value) return;
      form.requestSubmit();
    }, SAVED_LOGIN_SETTLE_MS);
  };
  const sentHeading = useRef<HTMLHeadingElement>(null);
  const changed = useRef(onStepChange);
  useEffect(() => {
    changed.current = onStepChange;
  });

  const show = (next: LoginStep) => {
    setStep(next);
    setMoved(true);
    setError(null);
    setSentAgain(false);
    changed.current?.(next);
  };
  // Each step is a history entry (same URL), so Back — the browser's, or the
  // round one over "Tjek din mail" — walks back to the start before it leaves
  // the page, on /login and in the event modal alike.
  const goTo = (next: LoginStep) => {
    if (next !== step) window.history.pushState({ ...window.history.state, loginStep: next }, "");
    show(next);
  };
  // Arriving at "Tjek din mail" moves the focus to what it says (a screen
  // reader would otherwise hear nothing: the button it came from is gone).
  useEffect(() => {
    if (!moved) return;
    if (step === "sent") sentHeading.current?.focus();
    // The start, or `askCode`: the address field (all `askCode` asks for).
    else emailRef.current?.focus();
  }, [moved, step]);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => show((e.state?.loginStep as LoginStep | undefined) ?? "start");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** Mail the code. Always 202: nothing says whether the address has an account. */
  async function sendCode(again = false) {
    // No address typed at the start: the step that asks for it (Figma "Get one time key").
    if (step === "start" && !email.trim()) {
      goTo("askCode");
      return;
    }
    // Not always the form's submit, so the browser may not have checked the
    // address (it is there, and looks like one). From "Tjek din mail", it is gone.
    if (emailRef.current ? !emailRef.current.reportValidity() : !email.trim()) return;
    const key = loginCodeKey(email);
    // The same address with a code still good in its inbox: that step again, no new mail.
    if (!again && codeStillGood(lastCode.current, key)) {
      goTo("sent");
      setCode("");
      return;
    }
    setError(null);
    setLoading(true);
    setSendingCode(true);
    try {
      await requestLoginCode(email.trim());
      lastCode.current = { key, at: Date.now() };
      if (step !== "sent") goTo("sent");
      setCode("");
      setSentAgain(again);
    } catch (err) {
      setError(isThetaError(err, "rateLimited") ? t.rateLimited : t.somethingWentWrong);
    }
    setSendingCode(false);
    setLoading(false);
  }

  /**
   * `POST /sessions` and the code both answer the full `Me` document, but the
   * header and every other consumer read it through one shared `GET /me`
   * query — so the useful thing to do with a login is to let that query re-read
   * rather than to seed it from here and have two sources.
   */
  async function signedIn(me: Me) {
    emailDraft.forget();
    /**
     * THE ACCOUNT'S LANGUAGE, BEFORE `GET /me` HEARS IT. Once the re-read
     * brings it, `LocaleSync` reloads the page it is on — this one — and the
     * navigation away from it is lost: the person stayed on the login page,
     * signed in (OSO-1166). Write the cookie here and let the caller load the
     * next page in that language, once.
     */
    if (adopt(me.locale)) {
      onSignedIn(true);
      return;
    }
    await queryClient.invalidateQueries({ queryKey: meKey });
    /**
     * EVERYTHING ELSE WAS READ AS NOBODY, and the page the login returns to
     * would be drawn from it: an event's sign-up page said "Der er lukket for
     * tilmelding" to the person who had just signed in to sign up, because
     * its cached event still carried the anonymous `can.rsvp: false` (OSO-785).
     * Reset, so each page asks again as the person who is now signed in.
     */
    void queryClient.resetQueries({ predicate: (q) => q.queryKey[0] !== meKey[0] || q.queryKey[1] !== meKey[1] });
    onSignedIn(false);
  }

  // The fields as the page shows them: a browser may fill one without telling React.
  async function submitPassword(address = emailRef.current?.value ?? email, typed = passwordRef.current?.value ?? password) {
    if (address !== email) setEmail(address);
    if (typed !== password) setPassword(typed);
    setError(null);
    setLoading(true);
    try {
      await signedIn(await sessionLogin(address.trim(), typed));
    } catch (err) {
      /**
       * ONE ANSWER FOR A KNOWN AND AN UNKNOWN ACCOUNT, DELIBERATELY.
       *
       * `invalidCredentials` is what a wrong password AND an address that has
       * no account both produce, and the server spends the same time on both
       * (the miss path verifies against a dummy hash). Splitting this message
       * into "no such user" / "wrong password" would hand back the
       * enumeration oracle the contract is built to withhold.
       */
      if (isThetaError(err, "invalidCredentials")) {
        setError(t.invalidCredentials);
      } else {
        setError(isThetaError(err, "rateLimited") ? t.rateLimited : t.somethingWentWrong);
      }
      setLoading(false);
    }
  }

  async function submitCode() {
    setError(null);
    setSentAgain(false);
    setLoading(true);
    try {
      await signedIn(await redeemLoginCode(email.trim(), code));
    } catch (err) {
      // One answer for a wrong, spent or expired code and an unknown address.
      // The code may be spent, so Back and on mails a new one.
      if (isThetaError(err, "invalidCredentials")) lastCode.current = null;
      setError(
        isThetaError(err, "invalidCredentials")
          ? t.codeInvalid
          : isThetaError(err, "rateLimited")
            ? t.rateLimited
            : t.somethingWentWrong,
      );
      setLoading(false);
    }
  }

  /**
   * A PASSKEY IN THE ADDRESS FIELD'S AUTOFILL (OSO-2225 phase B, spec D3):
   * on the first step, where the browser can, a passkey for Theta is offered
   * beside the saved addresses (`autocomplete="username webauthn"`), and
   * picking one signs in, both factors at once. Asked for again after a
   * failure (a challenge lasts five minutes); dropped when the step changes.
   */
  const [passkeyRound, setPasskeyRound] = useState(0);
  useEffect(() => {
    // A few rounds at most: a browser or a server that refuses at once must not be asked in a loop.
    if (step !== "start" || passkeyRound >= PASSKEY_ROUNDS) return;
    const abort = new AbortController();
    const again = () => setPasskeyRound((n) => n + 1);
    void (async () => {
      if (!(await autofillSupported()) || abort.signal.aborted) return;
      let credential;
      try {
        credential = await getPasskey(await passkeySignInOptions(), { conditional: true, signal: abort.signal });
      } catch {
        // Nothing picked (the browser gave up, or the options were refused): nothing to say.
        if (!abort.signal.aborted) again();
        return;
      }
      try {
        setError(null);
        setLoading(true);
        await signedIn(await signInWithPasskey(credential));
      } catch (err) {
        if (abort.signal.aborted) return;
        setLoading(false);
        /**
         * NO SIGNAL API HERE: a 401 is also the answer for a passkey the server
         * knows (a suspended or closed account, a counter that went back, an
         * origin it does not take), and `signalUnknownCredential` would have
         * the passkey manager delete a good one.
         */
        setError(isThetaError(err, "rateLimited") ? t.rateLimited : tt.passkeySignInFailed);
        again();
      }
    })();
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one ask per step and round; `signedIn` reads the latest props
  }, [step, passkeyRound]);

  const errorLine = error && (
    <p role="alert" className={errorClass}>
      {error}
    </p>
  );

  // Each step's form is keyed, so a step never reuses the last one's nodes.
  let body: ReactNode;
  if (step === "askCode") {
    body = (
      <>
        {framed && <AuthBack target={{ onClick: () => window.history.back() }} />}
        <Heading className={AUTH_HEADING}>{t.askCodeHeading}</Heading>
        <p className={AUTH_INTRO}>{t.askCodeIntro}</p>
        <form
          key="askCode"
          data-login-form
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode();
          }}
          className="mt-6 space-y-6"
        >
          <Field label={t.email}>
            {(field) => (
              <Input
                {...field}
                ref={emailRef}
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            )}
          </Field>
          {errorLine}
          <button type="submit" disabled={loading} className={buttonClass}>
            {loading ? t.sending : t.sendCodeButton}
          </button>
        </form>
      </>
    );
  } else if (step === "sent") {
    body = (
      <>
        {/* The page draws its own way back over the step; the modal has no page around it. */}
        {framed && <AuthBack target={{ onClick: () => window.history.back() }} />}
        <Heading ref={sentHeading} tabIndex={-1} className={AUTH_HEADING}>
          {t.checkEmail}
        </Heading>
        <p className={AUTH_INTRO}>
          {t.codeSent(<strong className="font-bold [overflow-wrap:anywhere]">{email.trim()}</strong>)}
        </p>
        <form
          key="sent"
          data-login-form
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode();
          }}
          className="mt-6 space-y-8"
        >
          <div className="space-y-4">
            <Field label={t.enterCode}>
              {(field) => <CodeBoxes {...field} value={code} onChange={setCode} disabled={loading} />}
            </Field>
            {errorLine}
          </div>
          <button type="submit" disabled={loading} className={buttonClass}>
            {loading && !sendingCode ? t.signingIn : t.continueWithCode}
          </button>
        </form>
        <p className="mt-12 text-center text-sm text-foreground">
          {t.noMail((text) => (
            <button type="button" onClick={() => void sendCode(true)} disabled={loading} className={linkClass}>
              {text}
            </button>
          ))}
        </p>
        <p role="status" className="mt-2 text-center text-sm text-muted-foreground empty:hidden">
          {sentAgain ? t.sentAgain : ""}
        </p>
      </>
    );
  } else {
    // Named above each field, not by a placeholder that goes when you type or
    // when the browser fills the field in (WCAG 3.3.2). A saved login fills
    // both fields, and Enter signs in with it.
    body = (
      <>
        <Heading className={`${headingClassName} mb-6`}>{heading}</Heading>
        <form
          key="login"
          ref={loginFormRef}
          data-login-form
          onSubmit={(e) => {
            e.preventDefault();
            clearTimeout(autoSubmit.current);
            if (!loading) void submitPassword();
          }}
          className="space-y-4"
        >
          <Field label={t.email}>
            {(field) => (
              <Input
                {...field}
                ref={emailRef}
                type="email"
                autoComplete="username webauthn"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            )}
          </Field>
          <Field label={t.password}>
            {(field) => (
              <>
                <PasswordInput
                  {...field}
                  ref={passwordRef}
                  autoComplete="current-password"
                  value={password}
                  onKeyDown={() => {
                    typedPassword.current = true;
                  }}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (e.target.value) savedLoginFilled();
                  }}
                  required
                />
                <button
                  type="button"
                  onClick={() => setForgotOpen(true)}
                  className="mt-4 block text-xs font-medium text-primary hover:text-primary-hover transition-colors"
                >
                  {t.forgotPassword}
                </button>
              </>
            )}
          </Field>
          {errorLine}
          <button type="submit" disabled={loading} className={buttonClass}>
            {loading && !sendingCode ? t.signingIn : t.signIn}
          </button>
        </form>
        <ForgotPasswordDialog
          open={forgotOpen}
          onClose={() => setForgotOpen(false)}
          onCode={() => {
            setForgotOpen(false);
            // No password, or none to hand: the code by mail, to the address typed.
            void sendCode();
          }}
        />
      </>
    );
  }

  const content = (
    <>
      {notice}
      {body}
      {step === "start" && (
        <Link href={newHereHref} className={cn(secondaryButtonClass, "mt-4", newHereClassName)}>
          {t.newHere}
        </Link>
      )}
      <p className="mt-6 text-center text-xs text-subtle-foreground">
        <Link href={PRIVACY_POLICY_PATH} className="hover:underline">
          {t.privacyPolicy}
        </Link>
      </p>
    </>
  );
  if (!framed) return content;
  return (
    <div className="bg-surface rounded-2xl border border-border p-[clamp(20px,4dvh,32px)] shadow-xl">
      {brand}
      {content}
    </div>
  );
}

/**
 * "JEG HAR GLEMT MIN ADGANGSKODE" (Figma "Reset code modal", 2026-12-18): the
 * two ways in without the password, each a violet card with a ›. The one-time
 * code lived on the login itself before, as a button of its own beside "Log
 * ind", and members did not know what it was for. Inside the event page's
 * login dialog it is that dialog's next step (ui/Dialog).
 */
function ForgotPasswordDialog({ open, onClose, onCode }: { open: boolean; onClose: () => void; onCode: () => void }) {
  const t = useT(m);
  return (
    // One size up from a dialog's default (max-w-md): the frame is 500 wide, and the cards' words need the room.
    <Dialog open={open} onClose={onClose} className="max-w-lg">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.forgotPassword}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <ul className="space-y-2">
          <li>
            <Link href="/login/forgot-password" className={FORGOT_CHOICE}>
              <ForgotChoiceWords title={t.resetPasswordHeading} text={t.resetIntro} />
            </Link>
          </li>
          <li>
            <button type="button" onClick={onCode} className={FORGOT_CHOICE}>
              <ForgotChoiceWords title={t.sendCode} text={t.codeChoiceIntro} />
            </button>
          </li>
        </ul>
      </DialogBody>
    </Dialog>
  );
}

/** A choice of the dialog: the pale violet card, its words and a ›. Edged in both high-contrast looks, where the fill goes or fades. */
const FORGOT_CHOICE =
  "group flex w-full items-center gap-4 rounded-xl border border-transparent bg-primary-muted py-5 pl-5 pr-2 text-left transition-colors hover:bg-primary-solid/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring hc-edge forced-colors:border-[color:ButtonText]";

function ForgotChoiceWords({ title, text }: { title: string; text: string }) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold leading-6 text-foreground">{title}</span>
        <span className="block text-sm leading-5 text-subtle-foreground">{text}</span>
      </span>
      <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center text-foreground">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </span>
    </>
  );
}
