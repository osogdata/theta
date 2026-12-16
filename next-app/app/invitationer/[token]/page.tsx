"use client";

import { Suspense, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useParams } from "next/navigation";
import { isThetaError, type InviteChainGroup } from "@theta/api-client";
import {
  useAcceptInvite,
  useDeclineInvite,
  usePublicInvite,
} from "@/lib/hooks/useInvites";
import { useMe } from "@/lib/hooks/useConversations";
import { useTitle } from "@/lib/hooks/useTitle";
import {
  ACTION,
  InvitationGuestActions,
  InvitationHero,
  InvitationMessage,
  InvitationMitidAsk,
  InvitationShell,
} from "@/components/InvitationLanding";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import { loginHref } from "@/lib/loginHref";
import m from "@/lib/i18n/messages/invitations";
import auth from "@/lib/i18n/messages/auth";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import { HeldJoinNotice } from "@/components/VerificationSheet";
import { isJoinHeld, useIsJoinKept, useVerificationGate } from "@/lib/hooks/useVerification";

/**
 * `GET /invites/token/{token}` says the group's NAME, SLUG and DESCRIPTION and
 * the address it was sent to — nothing about its privacy or its size. The
 * description is shown under the question, so the invitee can tell what they
 * are saying yes to before they say it (OSO-1233). A SPENT invitation
 * is `410 gone` and an unknown token is `404`, and telling those two apart is
 * deliberate and safe: a spent token buys its holder the sentence "already
 * used" and not one byte about the group. The one exception (OSO-1211): a
 * signed-in active member of the group, following their own used invitation
 * again, gets the group back with `alreadyMember` and is shown the way in.
 *
 * The decline path writes `declined_at` and NEVER `accepted_at` (quirk A3: the
 * plugin called `invite.accept!` on the decline path, so every refusal was
 * recorded as an acceptance).
 *
 * UNDER THE SITE'S TOP BAR (2026-12-02, `InvitationLanding`): the group, who
 * invited you and the group's own words, for everybody. A guest is offered
 * "Log ind på Theta" and, when the invitation names no account yet, "Ny på
 * Theta? Opret konto" — the sign-up with the address filled in, which used to
 * be where they were sent without seeing the invitation. Signed in, the header
 * says as whom, so the page no longer does.
 *
 * SIGNED IN, IT NEVER SENDS THE READER TO /login: the app opens this page in
 * its WebView (OSO-1055), and a WebView on /login is a lost session there —
 * the app logs out. Signed in as somebody other than the invitation's
 * address, the page shows the server's refusal instead.
 */

export default function InvitationPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <InvitationContent />
    </Suspense>
  );
}

function LoadingState() {
  const t = useT(m);
  const a = useT(auth);
  return (
    <InvitationShell title={t.title}>
      <p className="text-sm text-muted-foreground text-center">{a.loading}</p>
    </InvitationShell>
  );
}

function InvitationContent() {
  const router = useRouter();
  const params = useParams();
  const token = params.token as string;
  const t = useT(m);
  const a = useT(auth);
  useTitle(t.title);

  const [outcome, setOutcome] = useState<"accepted" | "declined" | null>(null);
  /** OSO-1495: the parents the accept also joined, root first. */
  const [alsoJoined, setAlsoJoined] = useState<InviteChainGroup[]>([]);
  /** The group the accept joined, from its answer: the card's way on. */
  const [joinedSlug, setJoinedSlug] = useState<string | null>(null);
  const tt = useT(tree);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);

  const inviteQuery = usePublicInvite(token);
  const { data: me, isPending: mePending } = useMe();
  const accept = useAcceptInvite(token);
  const decline = useDeclineInvite(token);
  // OSO-1577: unverified while verification is required — the join is then kept.
  const { readOnly: mustVerify } = useVerificationGate();
  const invite = inviteQuery.data;
  const groupName = invite?.groupName ?? "";
  /**
   * OSO-1577: kept on an earlier visit, as the open link already asks
   * (`InviteLinkClient`). Without it a reload, or coming back from the mail,
   * offered "Accepter invitation" again over a join that was already kept.
   */
  const kept = useIsJoinKept(invite?.groupSlug ?? null);
  const acting = accept.isPending || decline.isPending;
  /**
   * ONE ANSWER PER INVITATION. A quick double click lands its second click
   * before `disabled={acting}` has rendered; the second POST found the
   * invitation spent, and since `mutate` keeps only the latest call's
   * callbacks, its error replaced the outcome with "Noget gik galt" over
   * buttons that still worked. Cleared on an error, so the reader can retry.
   */
  const answering = useRef(false);

  /** Signed in as somebody else — the one place a 403 is right on a token path. */
  function handleError(err: unknown) {
    // OSO-1577: kept until verified, which is not a refusal.
    if (isJoinHeld(err)) {
      setHeld(true);
      return;
    }
    // The server says which: another address's invitation, or a group that will not have you.
    if (me && isThetaError(err, "forbidden")) {
      setError(err.message);
      return;
    }
    if (isThetaError(err, "forbidden") || isThetaError(err, "unauthenticated")) {
      router.push(loginHref(`/invitationer/${token}`));
      return;
    }
    setError(a.somethingWentWrong);
  }

  function handleAccept() {
    if (answering.current) return;
    answering.current = true;
    setError(null);
    accept.mutate(undefined, {
      onSuccess: (result) => {
        const parents = result.alsoJoined ?? [];
        setAlsoJoined(parents);
        setJoinedSlug(result.group.slug);
        // The card waits for the click, never moves on by itself: a reader,
        // and a screen reader, gets to finish it (WCAG 2.2.1).
        setOutcome("accepted");
      },
      onError: (err) => {
        answering.current = false;
        handleError(err);
      },
    });
  }

  function handleDecline() {
    if (answering.current) return;
    answering.current = true;
    setError(null);
    decline.mutate(undefined, {
      onSuccess: () => {
        setOutcome("declined");
      },
      onError: (err) => {
        answering.current = false;
        handleError(err);
      },
    });
  }

  /** `InvitationShell` in every branch, so the column stays put as the page loads. */
  if (inviteQuery.isPending || mePending) {
    return (
      <InvitationShell title={t.title}>
        <p className="text-sm text-muted-foreground text-center">{a.loading}</p>
      </InvitationShell>
    );
  }

  if (inviteQuery.isError) {
    // `410 gone` is "already used"; anything else is "not a valid link". The
    // two are told apart WITHOUT disclosing anything about the group.
    const spent = isThetaError(inviteQuery.error, "gone");
    return (
      <InvitationShell>
        <InvitationMessage heading={spent ? t.inviteUsedHeading : t.invalidInviteHeading}>
          {spent ? t.inviteUsed : t.inviteInvalid}
        </InvitationMessage>
      </InvitationShell>
    );
  }

  /**
   * YOUR OWN USED INVITATION, FOLLOWED AGAIN (OSO-1211). Said with a button,
   * not silently redirected, exactly as the open-link page does for a member
   * (OSO-580, `link/[token]/InviteLinkClient.tsx`).
   */
  if (invite?.alreadyMember) {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.alreadyMember(groupName)}>{t.nothingMore}</InvitationMessage>
        <Button asChild size="lg" className={ACTION}>
          <Link href={`/grupper/${invite.groupSlug}`}>{t.goToGroup}</Link>
        </Button>
      </InvitationShell>
    );
  }

  if (outcome === "accepted") {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.welcome}>
          {alsoJoined.length > 0
            ? tt.nowMemberOfAll([groupName, ...[...alsoJoined].reverse().map((g) => g.name)])
            : t.nowMember(<strong className="text-foreground">{groupName}</strong>)}
        </InvitationMessage>
        <Button asChild size="lg" className={ACTION}>
          <Link href={`/grupper/${joinedSlug ?? invite?.groupSlug ?? ""}`}>{tt.goTo(groupName)}</Link>
        </Button>
      </InvitationShell>
    );
  }

  if (outcome === "declined") {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.declinedHeading}>{t.declined(groupName)}</InvitationMessage>
        <Button asChild size="lg" className={ACTION}>
          <Link href="/feed">{t.goToFeed}</Link>
        </Button>
      </InvitationShell>
    );
  }

  const here = `/invitationer/${token}`;
  return (
    <InvitationShell>
      <InvitationHero
        groupId={Number(invite?.groupSlug)}
        groupName={groupName}
        coverUrl={invite?.groupCoverImageUrl}
        inviter={invite?.inviter}
        descriptionHtml={invite?.groupDescriptionHtml}
      >
        {/* OSO-1495 (D9): the parents accepting also joins, said before. */}
        {(invite?.alsoJoins?.length ?? 0) > 0 && (
          <p className="text-sm text-foreground">{tt.alsoJoins(invite!.alsoJoins.map((g) => g.name))}</p>
        )}
      </InvitationHero>

      {!me ? (
        // An invitation that names an account is that account's: signing in is the way.
        invite?.isExistingUser ? (
          <Button asChild size="lg" className={ACTION}>
            <Link href={loginHref(here)}>{t.signInToTheta}</Link>
          </Button>
        ) : (
          <InvitationGuestActions
            signInHref={loginHref(here)}
            signUpHref={`/login/opret-konto?invite=${encodeURIComponent(token)}`}
          />
        )
      ) : (
        <div className="flex flex-col gap-4">
          {mustVerify && !held && !kept && <InvitationMitidAsk />}
          {error && (
            <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2">
              {error}
            </p>
          )}
          {held || kept ? <HeldJoinNotice fresh={held} /> : (
            <>
              <Button size="lg" className={ACTION} onClick={handleAccept} disabled={acting}>
                {accept.isPending ? a.oneMoment : t.acceptInvitation}
              </Button>
              <button
                type="button"
                onClick={handleDecline}
                disabled={acting}
                className="min-h-10 rounded-lg px-4 text-sm font-medium text-primary hover:bg-primary-muted disabled:opacity-50"
              >
                {t.noThanks}
              </button>
            </>
          )}
        </div>
      )}
    </InvitationShell>
  );
}
