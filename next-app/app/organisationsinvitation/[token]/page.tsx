"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { InvitationMessage, InvitationShell } from "@/components/InvitationLanding";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { SignupPrivacyNote } from "@/components/SignupPrivacyNote";
import { acceptVouch, fetchPublicVouch, publicVouchKey, registerWithVouch, type PublicVouch } from "@/lib/api/organisationVouches";
import { meKey, useMe } from "@/lib/hooks/useConversations";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import m from "@/lib/i18n/messages/organisationVouches";
import { loginHref } from "@/lib/loginHref";

const reasonOf = (err: unknown, fallback: string) => (isThetaError(err) && err.message ? err.message : fallback);

/**
 * AN ORGANISATION'S INVITATION (backend drizzle/0217, OSO-2344), from its
 * mail. It names the organisation, who sent it and the groups, and says what
 * the confirmation covers. A new address signs up here (the mail proved it, so
 * the account is active at once); an existing one logs in and accepts. Signed
 * in as another address, it says so rather than sending them to /login.
 */
export default function OrganisationInvitationPage() {
  const { token } = useParams<{ token: string }>();
  const t = useT(m);
  const a = useT(auth);
  const invitation = useQuery({ queryKey: publicVouchKey(token), queryFn: () => fetchPublicVouch(token), retry: false });
  const { data: me, isPending: mePending } = useMe();
  useTitle(invitation.data ? t.landingTitle(invitation.data.organisation.name) : t.sectionTitle);

  if (invitation.isPending || mePending) {
    return (
      <InvitationShell>
        <p className="text-sm text-muted-foreground text-center">{a.loading}</p>
      </InvitationShell>
    );
  }
  if (!invitation.data) {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.sectionTitle}>{t.landingGone}</InvitationMessage>
      </InvitationShell>
    );
  }
  const vouch = invitation.data;
  const mine = me && me.email?.trim().toLowerCase() === vouch.email.trim().toLowerCase();

  return (
    <InvitationShell>
      <About vouch={vouch} />
      {me ? (
        mine ? (
          <Accept token={token} />
        ) : (
          <Notice tone="warning">{t.landingOtherAccount(vouch.email)}</Notice>
        )
      ) : vouch.isExistingUser ? (
        <Button asChild className="w-full">
          <Link href={loginHref(`/organisationsinvitation/${token}`)}>{t.landingSignIn}</Link>
        </Button>
      ) : (
        <SignUp token={token} vouch={vouch} />
      )}
    </InvitationShell>
  );
}

function About({ vouch }: { vouch: PublicVouch }) {
  const t = useT(m);
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-semibold text-foreground text-center">{t.landingTitle(vouch.organisation.name)}</h1>
      {vouch.invitedBy && <p className="text-sm text-muted-foreground text-center">{t.landingBy(vouch.invitedBy.name)}</p>}
      {vouch.groups.length > 0 && (
        <div>
          <h2 className="text-sm font-medium text-foreground">{t.landingGroups}</h2>
          <ul className="list-disc pl-5 text-sm text-foreground">
            {vouch.groups.map((g) => (
              <li key={g.id}>{g.name}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-sm text-muted-foreground">{t.landingScope}</p>
    </div>
  );
}

/** Where the accepted invitation goes on to: its first group, or the feed. */
const firstGroupHref = (groups: readonly { slug: string }[]) => (groups[0] ? `/grupper/${groups[0].slug}` : "/feed");

function Accept({ token }: { token: string }) {
  const t = useT(m);
  const router = useRouter();
  const queryClient = useQueryClient();
  const accept = useMutation({
    mutationFn: () => acceptVouch(token),
    onSuccess: async (done) => {
      await queryClient.invalidateQueries({ queryKey: meKey });
      router.push(firstGroupHref(done.groups));
    },
  });
  return (
    <div className="space-y-3">
      {accept.isError && <Notice tone="destructive" role="alert">{reasonOf(accept.error, t.failed)}</Notice>}
      <Button className="w-full" disabled={accept.isPending || accept.isSuccess} onClick={() => accept.mutate()}>
        {t.landingAccept}
      </Button>
    </div>
  );
}

function SignUp({ token, vouch }: { token: string; vouch: PublicVouch }) {
  const t = useT(m);
  const router = useRouter();
  const queryClient = useQueryClient();
  // The organisation's spelling as a start: the person may write their own.
  const [first, ...rest] = vouch.name.trim().split(/\s+/);
  const [firstName, setFirstName] = useState(first ?? "");
  const [lastName, setLastName] = useState(rest.join(" "));
  const [password, setPassword] = useState("");
  const register = useMutation({
    mutationFn: () => registerWithVouch(token, { firstName: firstName.trim(), lastName: lastName.trim(), password }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKey });
      router.push(firstGroupHref(vouch.groups));
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!register.isPending) register.mutate();
  };
  return (
    <form className="space-y-3" onSubmit={submit}>
      <h2 className="text-base font-semibold text-foreground">{t.landingSignUpTitle}</h2>
      <p className="text-sm text-muted-foreground">{vouch.email}</p>
      <Field label={t.firstNameLabel}>
        {(input) => (
          <Input {...input} autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} required maxLength={255} />
        )}
      </Field>
      <Field label={t.lastNameLabel}>
        {(input) => (
          <Input {...input} autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} required maxLength={255} />
        )}
      </Field>
      <Field label={t.passwordLabel}>
        {(input) => (
          <PasswordInput {...input} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} />
        )}
      </Field>
      {register.isError && <Notice tone="destructive" role="alert">{reasonOf(register.error, t.failed)}</Notice>}
      <Button type="submit" className="w-full" disabled={register.isPending || register.isSuccess}>
        {register.isPending ? t.signingUp : t.signUpSubmit}
      </Button>
      {/* What every other sign-up says: Privatlivspolitik and Vilkår for brug. */}
      <SignupPrivacyNote className="text-center" />
    </form>
  );
}
