"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { isThetaError } from "@theta/api-client";
import {
  usePublicPersonalInviteLink,
  useRegisterViaPersonalInviteLink,
} from "@/lib/hooks/useInvites";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { CenteredCard } from "@/components/CenteredCard";
import { RecommendedGroups } from "@/components/RecommendedGroups";
import { GetTheApp } from "@/components/GetTheApp";
import { HaveAccount } from "@/components/HaveAccount";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { SignupPrivacyNote } from "@/components/SignupPrivacyNote";
import { AdultCheckbox } from "@/components/AdultCheckbox";
import { useSignupDraft } from "@/lib/hooks/useSignupDraft";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/invitations";
import auth from "@/lib/i18n/messages/auth";

/**
 * A MEMBER'S PERSONAL INVITATION LINK — OSO-454, spec 2026-10-09 §3.4.
 *
 * The open group link's page (`../link/[token]/InviteLinkClient.tsx`) with the
 * inviter in the group's place, and the same three readers:
 *
 *   signed in        -> "Mette anbefaler disse grupper", Bliv medlem / Ansøg
 *                       per group. Nothing is recorded as an invitation: the
 *                       link only ever records the ACCOUNT it creates.
 *   has an account   -> log in, and come back here (above the form, OSO-1055)
 *   has no account   -> who invited you, what they recommend, the signup form
 *                       inline, and "Hent appen" at the end
 *
 * The signup is that page's, for that page's reasons: no password here (the
 * mail is the proof of the address and the place the password is chosen), and
 * the same "check your inbox" whether or not the address had an account. Open
 * signup — no approval, no MitID (§3.4).
 *
 * The app opens `/invitationer/*` in a WebView, so this page serves app users
 * too; they are always signed in, so they only ever see the first branch.
 */
export default function PersonalInviteClient() {
  const t = useT(m);
  const a = useT(auth);
  return (
    <Suspense fallback={<CenteredCard title={t.title}>{a.loading}</CenteredCard>}>
      <PersonalInviteContent />
    </Suspense>
  );
}

function PersonalInviteContent() {
  const token = useParams().token as string;
  const t = useT(m);
  const a = useT(auth);

  const { data: me, isPending: mePending } = useMe();
  const link = usePublicPersonalInviteLink(token);
  const register = useRegisterViaPersonalInviteLink(token);

  // Kept while they read the terms or the policy (OSO-1923).
  const draft = useSignupDraft();
  const { value: firstName, setValue: setFirstName } = draft.firstName;
  const { value: lastName, setValue: setLastName } = draft.lastName;
  const { value: email, setValue: setEmail } = draft.email;
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [adult, setAdult] = useState(false);

  if (link.isPending || mePending) return <CenteredCard title={t.title}>{a.loading}</CenteredCard>;

  // A deactivated link and one that never existed are the same 404.
  if (!link.data) {
    return (
      <CenteredCard>
        <h1 className="text-xl font-semibold text-foreground mb-3">{t.invalidLinkHeading}</h1>
        <p className="text-sm text-muted-foreground">{t.invalidLink}</p>
      </CenteredCard>
    );
  }

  const { inviter, groups } = link.data;
  const who = (
    <div className="flex items-center gap-3 mb-4">
      <Avatar url={inviter.avatar.medium} name={inviter.name} alt="" size="lg" />
      <h1 className="text-xl font-semibold text-foreground">
        {me && groups.length > 0 ? t.recommends(inviter.name) : t.invitedToTheta(inviter.name)}
      </h1>
    </div>
  );

  if (me) {
    return (
      <CenteredCard>
        {who}
        {groups.length > 0 ? (
          <RecommendedGroups groups={groups} signedIn />
        ) : (
          <p className="text-sm text-muted-foreground">{t.alreadyOnTheta}</p>
        )}
        <Button asChild variant="outline" className="w-full mt-6">
          <Link href="/feed">{t.goToFeed}</Link>
        </Button>
      </CenteredCard>
    );
  }

  if (sent) {
    return (
      <CenteredCard>
        <h1 className="text-xl font-semibold text-foreground mb-3">{a.checkEmail}</h1>
        <p className="text-sm text-muted-foreground">
          {t.emailSentTheta(<strong className="text-foreground">{email}</strong>)}
        </p>
        <p className="text-xs text-subtle-foreground mt-4">{t.hadAccountTheta}</p>
        <GetTheApp />
      </CenteredCard>
    );
  }

  return (
    <CenteredCard>
      {who}
      <HaveAccount here={`/invitationer/personlig/${token}`} />
      <p className="text-sm text-muted-foreground mb-4">{t.createAccountForTheta}</p>

      {groups.length > 0 && (
        <section aria-label={t.recommends(inviter.name)} className="mb-6">
          <h2 className="text-sm font-medium text-foreground">{t.recommends(inviter.name)}</h2>
          <RecommendedGroups groups={groups} signedIn={false} />
        </section>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2 mb-4">
          {error}
        </p>
      )}

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          register.mutate(
            { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), confirmedAdult: true },
            {
              onSuccess: () => {
                draft.forget();
                setSent(true);
              },
              onError: (err) =>
                setError(
                  isThetaError(err, "notFound")
                    ? t.linkGone
                    : isThetaError(err, "validationFailed")
                      ? t.checkFields
                      : a.somethingWentWrong,
                ),
            },
          );
        }}
      >
        <div className="flex gap-3">
          <Input
            type="text"
            placeholder={a.firstNames}
            aria-label={a.firstNames}
            autoComplete="given-name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            required
          />
          <Input
            type="text"
            placeholder={a.lastNames}
            aria-label={a.lastNames}
            autoComplete="family-name"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            required
          />
        </div>
        <p className="text-xs text-subtle-foreground">{a.realNameHint}</p>
        <Input
          type="email"
          placeholder={a.email}
          aria-label={a.email}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <AdultCheckbox checked={adult} onChange={setAdult} />
        <Button type="submit" className="w-full" disabled={register.isPending}>
          {register.isPending ? a.sending : a.continue}
        </Button>
        <p className="text-xs text-subtle-foreground">{t.passwordByEmail}</p>
        <SignupPrivacyNote />
      </form>

      <GetTheApp />
    </CenteredCard>
  );
}
