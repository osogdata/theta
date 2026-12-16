"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError, newIdempotencyKey } from "@theta/api-client";
import { LogoIdent } from "@/components/LogoIdent";
import { SigningUpAs } from "@/components/SigningUpAs";
import { Button } from "@/components/ui/Button";
import { SignupPrivacyNote } from "@/components/SignupPrivacyNote";
import { AdultCheckbox } from "@/components/AdultCheckbox";
import adultMessages from "@/lib/i18n/messages/adultCheckbox";
import { useDraft } from "@/lib/hooks/useDraft";
import { useSignupDraft } from "@/lib/hooks/useSignupDraft";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { Textarea } from "@/components/ui/Textarea";
import { cn } from "@/components/ui/cn";
import { safeRedirect } from "@/app/login/redirect";
import { redeemGroupCreationCode } from "@/lib/api/session";
import { errorText } from "@/lib/errors";
import { useGroupCreationRequest, type GroupCreationBody } from "@/lib/hooks/useGroupCreationRequest";
import { MY_GROUPS_KEY, useMyGroups } from "@/lib/hooks/useMyGroups";
import { meKey, useMe } from "@/lib/hooks/useConversations";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { shareViewPath } from "@/lib/groupSlug";
import { singleEmail } from "@/lib/launchCreate";
import { useAdoptAccountLocale, useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import m from "@/lib/i18n/messages/launchCreate";
import { usePlatformMeta } from "@/lib/hooks/usePlatformMeta";
import { useCompleteHeld, useMyVerification, useVerificationGate } from "@/lib/hooks/useVerification";
import gate from "@/lib/i18n/messages/verificationGate";
import { HeldGroupCreation } from "./HeldGroupCreation";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

type Privacy = "secret_group" | "private_group" | "public_group";
/** The fields that can be wrong, in the order the form shows them: the first one wrong gets the focus. */
const FIELDS = ["firstName", "lastName", "email", "groupName", "adult"] as const;
type Field = (typeof FIELDS)[number];

/**
 * OPRET JERES FÆLLESSKAB (OSO-1500, reworked by OSO-1554), `/opret-faellesskab`:
 * a group in one short form, for the launch event's QR code. Nobody is invited
 * from here: the creator lands on the group's share view with its link.
 *
 * SIGNED OUT, nothing is created on submit: the server mails a 6-digit code
 * and the page asks for it ("Vi har sendt en kode til …"), whatever the
 * address (the answer never says whether it has an account). The code makes
 * the account or signs into the existing one, and creates the group; then a
 * full load onto the share view, as the session is new. The mail's link does
 * the same on another device. SIGNED IN, there is no "Om dig" and no code:
 * the group is made at once.
 */
export function LaunchCreatePage() {
  const t = useT(m);
  const a = useT(auth);
  const ids = useId();
  const id = (field: string) => `${ids}-${field}`;
  const router = useRouter();
  const queryClient = useQueryClient();
  const adopt = useAdoptAccountLocale();
  const signedIn = useSignedIn();
  // While /me is in flight the form shows as signed out (the page's usual
  // visitor, so nothing jumps under their typing) but cannot be sent: a
  // signed-in visitor must not be asked for a code by mistake. A /me that
  // FAILED leaves the signed-out form; the server still sees the cookie.
  const checking = useMe().isPending;
  const request = useGroupCreationRequest();
  // The rule as a signed-out visitor can read it (`GET /meta`); whether THEY are verified, from `/me`.
  const rule = usePlatformMeta().data?.verification;
  const verified = useVerificationGate().verification?.isVerified === true;
  const tg = useT(gate);
  const ta = useT(adultMessages);
  // One key per body, kept until the server says it did not do the work: a
  // press after a lost answer or a gateway 5xx must not make a second group
  // (the server replays it). An edited body gets a new key.
  const idempotency = useRef<{ key: string; body: string } | null>(null);
  // A stable ref, so the heading takes the focus once, not on every render.
  const focusOnArrival = useCallback((el: HTMLElement | null) => el?.focus(), []);

  // Kept while they read the terms or the policy, which open in this tab (OSO-1923).
  const draft = useSignupDraft();
  const { value: firstName, setValue: setFirstName } = draft.firstName;
  const { value: lastName, setValue: setLastName } = draft.lastName;
  const { value: email, setValue: setEmail } = draft.email;
  const groupNameDraft = useDraft("launch:groupName", { session: true });
  const aboutDraft = useDraft("launch:about", { session: true });
  const { value: groupName, setValue: setGroupName } = groupNameDraft;
  const { value: about, setValue: setAbout } = aboutDraft;
  const forgetDraft = () => {
    draft.forget();
    groupNameDraft.forget();
    aboutDraft.forget();
  };
  const [privacy, setPrivacy] = useState<Privacy>("secret_group");
  const [adult, setAdult] = useState(false);
  const levels: { value: Privacy; label: string; help: string }[] = [
    { value: "secret_group", label: t.secret, help: t.secretHelp },
    { value: "private_group", label: t.private, help: t.privateHelp },
    { value: "public_group", label: t.public, help: t.publicHelp },
  ];
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  /** The body the code was mailed for: "Send koden igen" sends it again. */
  const [sent, setSent] = useState<GroupCreationBody | null>(null);
  const [resent, setResent] = useState(false);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  // Created, and on the way to the share view, so the buttons stay off.
  const [leaving, setLeaving] = useState(false);
  /** The community's name, once the server has kept it until its creator is verified (OSO-1577). */
  const [held, setHeld] = useState<string | null>(null);
  /**
   * One kept on an earlier visit: the step again, not a form that would keep a
   * second. Asked for only once verification has a date; with none set this
   * page reads what it always read.
   */
  const keptBefore = useMyVerification(signedIn === true && !!rule?.requiredFrom).data?.heldGroupCreations[0]?.groupName;
  /**
   * THE COMMUNITY THIS VISIT IS ABOUT, ONCE ONE HAS BEEN KEPT, and it stays
   * that for the rest of the visit: the form never comes back for it. A person
   * waiting on the step can become verified somewhere else (Theta grants it,
   * or MitID in another tab); the list of what is kept then empties, and a
   * form filled with the same name would make a second community.
   */
  const [keptName, setKeptName] = useState<string | null>(null);
  const keptNow = held ?? keptBefore ?? null;
  if (keptNow != null && keptNow !== keptName) setKeptName(keptNow);
  /**
   * VERIFIED, WITH ONE KEPT (now, or on arrival: the run that should have
   * created it was interrupted). Whatever is still kept is created now, and
   * they go on to it as creating it would have. If being verified already
   * created it, this answers with nothing; then it is one of their groups, and
   * is found there by its name.
   */
  const { mutate: completeHeld } = useCompleteHeld();
  const finishing = useRef(false);
  const [createdElsewhere, setCreatedElsewhere] = useState(false);
  useEffect(() => {
    if (!verified || keptName == null || finishing.current) return;
    finishing.current = true;
    completeHeld(undefined, {
      onSuccess: (done) => {
        void queryClient.invalidateQueries({ queryKey: MY_GROUPS_KEY });
        const made = done.createdGroups[0];
        if (made) router.push(shareViewPath(made.slug));
        else setCreatedElsewhere(true);
      },
      onError: () => setCreatedElsewhere(true),
    });
  }, [verified, keptName, completeHeld, queryClient, router]);
  const mine = useMyGroups({ enabled: createdElsewhere }).data;
  const found = createdElsewhere ? mine?.findLast((g) => g.name === keptName) : undefined;
  useEffect(() => {
    if (found) router.push(shareViewPath(found.slug));
  }, [found, router]);
  const [redeeming, setRedeeming] = useState(false);
  const redeemingNow = useRef(false);

  const anonymous = signedIn !== true;

  /** A field's change also takes its error away: it is being fixed. */
  const change = (field: Field, set: (v: string) => void) => (v: string) => {
    set(v);
    if (errors[field]) {
      setErrors((current) => {
        const next = { ...current };
        delete next[field];
        return next;
      });
    }
  };

  function validate(): Partial<Record<Field, string>> {
    const found: Partial<Record<Field, string>> = {};
    if (anonymous) {
      if (!firstName.trim()) found.firstName = t.firstNameMissing;
      if (!lastName.trim()) found.lastName = t.lastNameMissing;
      if (!email.trim()) found.email = t.emailMissing;
      else if (!singleEmail(email)) found.email = t.emailInvalid;
      if (!adult) found.adult = ta.missing;
    }
    if (!groupName.trim()) found.groupName = t.groupNameMissing;
    return found;
  }

  function post(body: GroupCreationBody, again: boolean) {
    setFailure(null);
    setResent(false);
    const json = JSON.stringify(body);
    if (idempotency.current?.body !== json) idempotency.current = { key: newIdempotencyKey(), body: json };
    request.mutate(
      { body, idempotencyKey: idempotency.current.key },
      {
        onSuccess: (created) => {
          idempotency.current = null;
          forgetDraft();
          if (created) {
            // Signed in: the group exists, with its link.
            setLeaving(true);
            void queryClient.invalidateQueries({ queryKey: MY_GROUPS_KEY });
            router.push(shareViewPath(created.group.slug));
            return;
          }
          setSent(body);
          setCode("");
          setCodeError(null);
          setResent(again);
        },
        onError: (err) => {
          // A 4xx says nothing was done: the next press is a new submit. A 5xx
          // may come from the gateway after the work committed, so it keeps the key.
          if (isThetaError(err) && err.status < 500) idempotency.current = null;
          // OSO-1577: kept until its creator is verified, which is a step and not a failure.
          if (isThetaError(err, "groupCreationHeld")) {
            // Kept for its creator: made once they are verified, never typed in again.
            forgetDraft();
            return setHeld(body.groupName);
          }
          setFailure(
            isThetaError(err, "rateLimited")
              ? t.rateLimited
              : isThetaError(err, "validationFailed")
                ? errorText(err, a.somethingWentWrong)
                : a.somethingWentWrong,
          );
        },
      },
    );
  }

  function submit() {
    const found = validate();
    setErrors(found);
    const first = FIELDS.find((f) => found[f]);
    if (first) {
      document.getElementById(id(first))?.focus();
      return;
    }
    post(
      {
        ...(anonymous
          ? { firstName: firstName.trim(), lastName: lastName.trim(), email: singleEmail(email)!, confirmedAdult: true as const }
          : {}),
        groupName: groupName.trim(),
        groupDescription: about.trim() || null,
        privacyLevel: privacy,
      },
      false,
    );
  }

  async function redeem(to: string) {
    if (!code.trim()) {
      setCodeError(t.codeMissing);
      document.getElementById(id("code"))?.focus();
      return;
    }
    // A double Enter lands before the disabled button re-renders; the second
    // redeem would lose the row lock and flash "Koden passer ikke".
    if (redeemingNow.current) return;
    redeemingNow.current = true;
    setCodeError(null);
    setFailure(null);
    setRedeeming(true);
    try {
      const { user, redirect } = await redeemGroupCreationCode(to, code);
      setLeaving(true);
      adopt(user.locale);
      // A full load: the session is new.
      window.location.replace(safeRedirect(redirect));
    } catch (err) {
      // OSO-1577: the code was right and they are signed in (the cookie rides on
      // this answer); the community waits for its creator to be verified.
      if (isThetaError(err, "groupCreationHeld")) {
        void queryClient.invalidateQueries({ queryKey: meKey });
        setHeld(sent?.groupName ?? "");
      }
      // One answer for a wrong, spent or expired code and too many tries.
      else if (isThetaError(err, "invalidCredentials")) setCodeError(t.codeInvalid);
      else setFailure(isThetaError(err, "rateLimited") ? a.rateLimited : a.somethingWentWrong);
      redeemingNow.current = false;
      setRedeeming(false);
    }
  }

  const failureLine = failure && (
    <p role="alert" className="rounded-lg bg-destructive-muted px-3 py-2 text-sm text-destructive">
      {failure}
    </p>
  );

  if (keptName != null) {
    return (
      <Page>
        {verified ? (
          // Never the MitID step for somebody verified, and never the form again for this community.
          <section role="status" className="flex flex-col gap-3 rounded-card border border-border bg-surface px-5 py-6">
            <p className="font-semibold text-foreground">
              {createdElsewhere && mine && !found ? tg.launchCreated(keptName) : tg.launchCreating(keptName)}
            </p>
            {createdElsewhere && mine && !found && (
              <Button asChild variant="outline">
                <Link href="/grupper/mine">{tg.launchSeeGroups}</Link>
              </Button>
            )}
          </section>
        ) : (
          <HeldGroupCreation groupName={keptName} />
        )}
      </Page>
    );
  }

  if (sent) {
    const to = sent.email ?? "";
    const busy = redeeming || leaving;
    return (
      <Page>
        <form
          noValidate
          className="flex flex-col gap-3.5 rounded-card border border-border bg-surface px-5 py-6"
          onSubmit={(e) => {
            e.preventDefault();
            void redeem(to);
          }}
        >
          <div className="flex flex-col items-center gap-3 text-center">
            <div aria-hidden className="flex size-14 items-center justify-center rounded-full bg-primary-muted text-primary">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="m3 7 9 6 9-6" />
              </svg>
            </div>
            {/* Focused when it comes, so a screen reader hears that the form is gone. */}
            <h1 ref={focusOnArrival} tabIndex={-1} className={`${PAGE_TITLE} outline-none`}>
              {a.checkEmail}
            </h1>
            <p className="break-words text-foreground">{t.codeSentTo(<strong>{to}</strong>)}</p>
          </div>
          <Field id={id("code")} label={t.code} help={t.codeHelp} error={codeError ?? undefined}>
            {(aria) => (
              <Input
                {...aria}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={32}
                className="h-12 text-center text-xl tracking-[0.3em]"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  if (codeError) setCodeError(null);
                }}
              />
            )}
          </Field>
          {failureLine}
          <Button type="submit" size="lg" disabled={busy} className="min-h-12 text-base font-semibold">
            {busy ? t.submitting : t.codeSubmit}
          </Button>
          <p className="text-center text-sm text-muted-foreground">{t.otherDevice}</p>
        </form>
        <section aria-live="polite" className="flex flex-col gap-3 rounded-card border border-border bg-surface px-5 py-4">
          <p className="font-semibold text-foreground">{t.noMail}</p>
          <p className="text-sm text-foreground">{t.spamHint}</p>
          {resent && <p className="text-sm text-muted-foreground">{t.resent}</p>}
          <Button type="button" variant="outline" size="lg" disabled={request.isPending || busy} onClick={() => post(sent, true)}>
            {request.isPending ? a.sending : t.resend}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setSent(null);
              setResent(false);
              setFailure(null);
            }}
          >
            {t.fixDetails}
          </Button>
        </section>
      </Page>
    );
  }

  return (
    <Page>
      <header className="flex flex-col items-center gap-2 px-1 pb-2 text-center">
        <LogoIdent className="mb-2 h-[103px] w-auto" />
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-tight text-foreground">{t.title}</h1>
        <p className="text-foreground">{t.lead}</p>
      </header>

      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {signedIn === true ? (
          <SigningUpAs label={t.creatingAs} />
        ) : (
          <FormSection id={id("about-you")} title={t.aboutYou}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id={id("firstName")} label={t.firstName} error={errors.firstName}>
                {(aria) => (
                  <Input {...aria} type="text" autoComplete="given-name" maxLength={255} className={FIELD} value={firstName} onChange={(e) => change("firstName", setFirstName)(e.target.value)} />
                )}
              </Field>
              <Field id={id("lastName")} label={t.lastName} error={errors.lastName}>
                {(aria) => (
                  <Input {...aria} type="text" autoComplete="family-name" maxLength={255} className={FIELD} value={lastName} onChange={(e) => change("lastName", setLastName)(e.target.value)} />
                )}
              </Field>
            </div>
            <Field
              id={id("email")}
              label={t.yourEmail}
              help={t.emailHelp}
              error={errors.email}
              after={<p className="text-[0.8125rem] text-muted-foreground">{t.sameEmail}</p>}
            >
              {(aria) => (
                <Input {...aria} type="email" autoComplete="email" inputMode="email" className={FIELD} value={email} onChange={(e) => change("email", setEmail)(e.target.value)} />
              )}
            </Field>
          </FormSection>
        )}

        <FormSection id={id("group")} title={t.groupSection}>
          <Field id={id("groupName")} label={t.groupName} error={errors.groupName}>
            {(aria) => (
              <Input {...aria} type="text" maxLength={255} className={FIELD} value={groupName} onChange={(e) => change("groupName", setGroupName)(e.target.value)} />
            )}
          </Field>
          <Field id={id("about")} label={t.aboutGroup}>
            {(aria) => <Textarea {...aria} rows={3} className={AREA} value={about} onChange={(e) => setAbout(e.target.value)} />}
          </Field>
          {/* A quiet row, not three cards: it is not the form's main choice. */}
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-medium text-foreground">{t.visibility}</p>
            <Segmented
              radio
              wrap
              label={t.visibility}
              className="self-start"
              options={levels.map((level) => ({ ...level, describedBy: id(`${level.value}-help`) }))}
              value={privacy}
              onChange={setPrivacy}
            />
            {/* All three in one cell, two unseen, so the button under does not move with the choice.
                Each is its option's description, so a screen reader says what the level means. */}
            <div className="grid">
              {levels.map((level) => (
                <p
                  key={level.value}
                  id={id(`${level.value}-help`)}
                  className={cn("col-start-1 row-start-1 text-sm text-muted-foreground", privacy !== level.value && "invisible")}
                >
                  {level.help}
                </p>
              ))}
            </div>
          </div>
        </FormSection>

        <div className="flex flex-col gap-2.5 pt-1">
          {/* Signed out the code makes the account: the 18+ box goes with it. */}
          {anonymous && <AdultCheckbox id={id("adult")} checked={adult} onChange={setAdult} error={errors.adult} />}
          {failureLine}
          <Button type="submit" size="lg" disabled={checking || request.isPending || leaving} className="min-h-12 text-base font-semibold">
            {request.isPending || leaving ? t.submitting : t.submit}
          </Button>
          {/* Signed out the code makes the account (OSO-1390); signed in there is none to make. */}
          {/* OSO-1577: said before the form is sent, so the MitID step is no surprise. */}
          {rule?.enforced && !verified && <p className="text-center text-sm text-muted-foreground">{tg.launchHint}</p>}
          {anonymous && <SignupPrivacyNote />}
        </div>
      </form>
    </Page>
  );
}

/** 16px text: a phone's browser zooms in on a smaller field when it gets the focus. */
const FIELD = "h-11 text-base";
const AREA = "text-base sm:text-sm";

/**
 * The page on its own ground, one column. No "Log ind" link (Niels): the note
 * under the e-mail says an existing account is found by its address.
 */
function Page({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-dvh bg-ground">
      <div className="mx-auto w-full max-w-lg px-4 pt-14 pb-10">
        <div className="flex flex-col gap-4">{children}</div>
      </div>
    </main>
  );
}

function FormSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3.5 rounded-card border border-border bg-surface p-4">
      <h2 id={id} className="text-[1.0625rem] font-semibold text-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * A label, its control, its help and its error, tied together: the control
 * is described by the help and, after a press that found it wrong, by the
 * error, and says it is invalid. `after`: what follows the help.
 */
function Field({
  id,
  label,
  help,
  error,
  after,
  children,
}: {
  id: string;
  label: ReactNode;
  help?: string;
  error?: string;
  after?: ReactNode;
  children: (aria: { id: string; "aria-invalid"?: true; "aria-describedby"?: string }) => ReactNode;
}) {
  const describedBy = [error && `${id}-error`, help && `${id}-help`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      {children({ id, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy })}
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
      {help && (
        <p id={`${id}-help`} className="text-[0.8125rem] text-muted-foreground">
          {help}
        </p>
      )}
      {after}
    </div>
  );
}
