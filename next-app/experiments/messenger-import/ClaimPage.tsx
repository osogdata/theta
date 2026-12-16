"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { CenteredCard } from "@/components/CenteredCard";
import { GetTheApp } from "@/components/GetTheApp";
import { HaveAccount } from "@/components/HaveAccount";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { loginHref } from "@/lib/loginHref";
import { SignupPrivacyNote } from "@/components/SignupPrivacyNote";
import { useSignupDraft } from "@/lib/hooks/useSignupDraft";
import { useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import invitations from "@/lib/i18n/messages/invitations";
import { claim, registerThroughClaim, useClaimInfo } from "./api";
import m from "./messages";

/**
 * `/invitationer/messenger/{token}` — one Messenger name's invitation (OSO-1021).
 * Signed in, one button: join the group and take over the name's messages.
 *
 * Signed out, it is a group invitation like `/invitationer/link/[token]`: the
 * signup form inline (the name guessed from the Messenger name), no password
 * here, and "check your inbox" whatever the address — the activation mail's
 * link comes back to this page, signed in, for the button. Or log in, and back.
 */
export default function ClaimPage({ token }: { token: string }) {
  const t = useT(m);
  const ti = useT(invitations);
  const router = useRouter();
  const queryClient = useQueryClient();
  const info = useClaimInfo(token);
  const { data: user, isPending: userPending } = useCurrentUser();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = `/invitationer/messenger/${token}`;

  if (info.isPending || userPending) return <CenteredCard title={ti.title}>{null}</CenteredCard>;
  if (!info.data) return <ClaimGone signedIn={user != null} />;

  return (
    <CenteredCard>
      <div className="space-y-4">
        <h1 className="text-lg font-semibold text-foreground">{t.claimTitle(info.data.groupName)}</h1>
        <p className="text-sm text-muted-foreground">{t.claimBody(info.data.authorName, info.data.messageCount)}</p>
        {user ? (
          <Button
            fullWidth
            disabled={pending}
            onClick={() => {
              setPending(true);
              setError(null);
              void claim(token)
                .then(async (done) => {
                  // A new member: the side menu's groups, the inbox and /me
                  // were all read before it. Everything, not a list of keys.
                  await queryClient.invalidateQueries();
                  router.push(done.conversationId ? `/beskeder/${done.conversationId}` : `/grupper/${done.groupId}`);
                })
                .catch((err: unknown) => {
                  setError(err instanceof Error && err.message ? err.message : t.claimGone);
                  setPending(false);
                });
            }}
          >
            {t.claimButton}
          </Button>
        ) : (
          <SignupForm token={token} authorName={info.data.authorName} groupName={info.data.groupName} here={here} />
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </CenteredCard>
  );
}

/**
 * A used, re-issued or undone link — the server says only "not found", so the
 * page offers where each of those leaves you: your messages (you claimed it,
 * and the group's chat is there), or the way in when signed out.
 */
function ClaimGone({ signedIn }: { signedIn: boolean }) {
  const t = useT(m);
  const a = useT(auth);
  return (
    <CenteredCard>
      <div className="space-y-4">
        <h1 role="alert" className="text-lg font-semibold text-foreground">
          {t.claimGone}
        </h1>
        <p className="text-sm text-muted-foreground">{t.claimGoneHint}</p>
        <div className="flex flex-wrap gap-2">
          {signedIn ? (
            <>
              <Button asChild>
                <Link href="/beskeder">{t.goToMessages}</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/feed">{t.goToFeed}</Link>
              </Button>
            </>
          ) : (
            <Button asChild>
              <Link href={loginHref("/beskeder")}>{a.signIn}</Link>
            </Button>
          )}
        </div>
      </div>
    </CenteredCard>
  );
}

/** The name guessed from the Messenger one: everything but its last word, then that. */
function splitName(name: string): [string, string] {
  const words = name.trim().split(/\s+/);
  return words.length > 1 ? [words.slice(0, -1).join(" "), words[words.length - 1]!] : [words[0] ?? "", ""];
}

function SignupForm({
  token,
  authorName,
  groupName,
  here,
}: {
  token: string;
  authorName: string;
  groupName: string;
  here: string;
}) {
  const t = useT(invitations);
  const a = useT(auth);
  const [guessFirst, guessLast] = splitName(authorName);
  // Kept while they read the terms or the policy, which open in this tab (OSO-1923).
  const draft = useSignupDraft({ guess: { firstName: guessFirst, lastName: guessLast } });
  const { value: firstName, setValue: setFirstName } = draft.firstName;
  const { value: lastName, setValue: setLastName } = draft.lastName;
  const { value: email, setValue: setEmail } = draft.email;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <div>
        <h2 className="text-base font-semibold text-foreground mb-2">{a.checkEmail}</h2>
        <p className="text-sm text-muted-foreground">
          {t.emailSent(<strong className="text-foreground">{email}</strong>, groupName)}
        </p>
        <p className="text-xs text-subtle-foreground mt-4">{t.hadAccount}</p>
        <GetTheApp />
      </div>
    );
  }

  return (
    <div>
      <HaveAccount here={here} />
      <p className="text-sm text-foreground mb-3">{t.createAccountToJoin}</p>
      {error && (
        <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2 mb-3">
          {error}
        </p>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          setPending(true);
          void registerThroughClaim(token, {
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            email: email.trim(),
          })
            .then(() => {
              draft.forget();
              setSent(true);
            })
            .catch((err: unknown) =>
              setError(
                isThetaError(err, "notFound")
                  ? t.linkGone
                  : isThetaError(err, "validationFailed")
                    ? t.checkFields
                    : a.somethingWentWrong,
              ),
            )
            .finally(() => setPending(false));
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
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? a.sending : a.continue}
        </Button>
        <p className="text-xs text-subtle-foreground">{t.passwordByEmail}</p>
        <SignupPrivacyNote />
      </form>
    </div>
  );
}
