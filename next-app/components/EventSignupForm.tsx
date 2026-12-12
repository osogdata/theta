"use client";

import { useState } from "react";
import { isThetaError } from "@theta/api-client";
import { HaveAccount } from "@/components/HaveAccount";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { useEventSignup } from "@/lib/hooks/useEvents";
import { SignupPrivacyNote } from "@/components/SignupPrivacyNote";
import { AdultCheckbox } from "@/components/AdultCheckbox";
import { useSignupDraft } from "@/lib/hooks/useSignupDraft";
import { useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import events from "@/lib/i18n/messages/events";
import m from "@/lib/i18n/messages/eventSignup";
import attendance from "@/lib/i18n/messages/eventAttendance";
import { useMe } from "@/lib/hooks/useCurrentUser";

/**
 * SIGN UP WITHOUT AN ACCOUNT (OSO-785) — on a public event with open sign-up,
 * for a signed-out visitor, in place of "Log ind for at tilmelde dig".
 *
 * NO PASSWORD, and the last screen is "Tjek din mail" whatever the address:
 * the server answers the same empty `202` for a new address and for one that
 * has an account, and mails the difference (`POST /events/{id}/signups`). The
 * sign-up itself happens when the mail's button is pressed.
 *
 * INVITE-ONLY (2026-10-30): the same form, plus a line saying that an address
 * not on the invite list makes a request. Which it is, is decided at the
 * redeem, which proves the address. No note to the organisers here: the
 * sign-up stays as short as on any other event (a signed-in request still
 * takes one, `EventAttendanceRequest`).
 */
export function EventSignupForm({
  eventId,
  signupGroup,
  here = `/begivenheder/${eventId}`,
  wide = false,
  inviteOnly = false,
  account,
  onClosed,
}: {
  /**
   * Signed in but not verified yet (OSO-1577): they sign up as a guest, AS
   * THEMSELVES. The address is the account's and cannot be changed: the mail's
   * link signs its reader in, and one sent to another address would sign this
   * browser into that address's account. Nobody asks whether they have a user.
   */
  account?: { email: string; firstName: string; lastName: string };
  eventId: number;
  /** The group a sign-up may also join; `joinsAsRequest` for one that approves members. */
  signupGroup: { name: string; joinsAsRequest: boolean } | null;
  /** Where "Log ind" comes back to: the event page, or the sign-up page of its own. */
  here?: string;
  /** A big submit, on the sign-up page of its own. */
  wide?: boolean;
  /** `event.inviteOnly`: say that it may become a request. */
  inviteOnly?: boolean;
  /**
   * Sign-up closed while the form was open (a `404`). The page re-reads the
   * event and this form goes with it, so the page has to say why.
   */
  onClosed?: () => void;
}) {
  const t = useT(m);
  const a = useT(auth);
  const te = useT(events);
  const ta = useT(attendance);
  const signup = useEventSignup(eventId);
  // A stranger's are kept while they read the terms or the policy (OSO-1923); an account's are its own.
  const draft = useSignupDraft({ account });
  const { value: firstName, setValue: setFirstName } = draft.firstName;
  const { value: lastName, setValue: setLastName } = draft.lastName;
  const { value: email, setValue: setEmail } = draft.email;
  const [joinGroup, setJoinGroup] = useState(true);
  const [sent, setSent] = useState(false);
  const [resent, setResent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adult, setAdult] = useState(false);

  function send(again: boolean) {
    setError(null);
    setResent(false);
    signup.mutate(
      {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        joinGroup: signupGroup != null && joinGroup,
        ...(adult ? { confirmedAdult: true as const } : {}),
      },
      {
        onSuccess: () => {
          draft.forget();
          setSent(true);
          setResent(again);
        },
        onError: (err) => {
          if (isThetaError(err, "notFound")) onClosed?.();
          setError(
            isThetaError(err, "eventAtCapacity")
              ? t.full
              : isThetaError(err, "notFound")
                ? t.closed
                : isThetaError(err, "validationFailed")
                  ? t.checkFields
                  : isThetaError(err, "rateLimited")
                    ? t.rateLimited
                    : a.somethingWentWrong,
          );
        },
      },
    );
  }

  const errorLine = error && (
    <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2">
      {error}
    </p>
  );

  if (sent) {
    return (
      <section aria-live="polite" className="space-y-3">
        <h2 className="font-semibold text-foreground">{a.checkEmail}</h2>
        <p className="text-sm text-muted-foreground">{t.emailSent(email.trim())}</p>
        {resent && <p className="text-sm text-muted-foreground">{t.resent}</p>}
        {errorLine}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={signup.isPending} onClick={() => send(true)}>
            {signup.isPending ? a.sending : t.resend}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setSent(false);
              setResent(false);
              setError(null);
            }}
          >
            {t.fixAddress}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="event-signup-heading">
      <h2 id="event-signup-heading" className="font-semibold text-foreground mb-1">
        {t.formHeading}
      </h2>
      <p className="text-sm text-muted-foreground mb-3">{t.formIntro}</p>
      {inviteOnly && <p className="text-sm text-muted-foreground mb-3">{ta.signupInviteOnlyIntro}</p>}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(false);
        }}
      >
        <div className="flex gap-3">
          <Input
            type="text"
            aria-label={a.firstNames}
            placeholder={a.firstNames}
            autoComplete="given-name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            required
          />
          <Input
            type="text"
            aria-label={a.lastNames}
            placeholder={a.lastNames}
            autoComplete="family-name"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            required
          />
        </div>
        <Input
          type="email"
          aria-label={a.email}
          placeholder={a.email}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          readOnly={!!account}
          required
        />
        {signupGroup && (
          <Checkbox
            checked={joinGroup}
            onChange={() => setJoinGroup((v) => !v)}
            label={
              signupGroup.joinsAsRequest
                ? te.alsoAskToJoinGroup(signupGroup.name)
                : te.alsoJoinGroup(signupGroup.name)
            }
          />
        )}
        {/* Signed out, the sign-up may make an account. */}
        {!account && <AdultCheckbox checked={adult} onChange={setAdult} />}
        {errorLine}
        <Button type="submit" disabled={signup.isPending} size={wide ? "lg" : "md"}>
          {signup.isPending ? a.sending : t.submit}
        </Button>
        {/* Under the fields, not over them: the form is the way in for most who land here. */}
        {!account && <HaveAccount here={here} label={t.haveThetaUser} className="" />}
        <SignupPrivacyNote />
      </form>
    </section>
  );
}

/**
 * The form for somebody signed in but read-only until verified (OSO-1577): the
 * same sign-up a visitor without an account gets, filled in with their own
 * name and locked to their own address. A component of its own so that only
 * this branch reads `/me`.
 */
export function GuestSignupForm(props: Omit<Parameters<typeof EventSignupForm>[0], "account">) {
  const me = useMe().data;
  if (!me) return null;
  return (
    <EventSignupForm
      {...props}
      account={{ email: me.email, firstName: me.firstName ?? "", lastName: me.lastName ?? "" }}
    />
  );
}
