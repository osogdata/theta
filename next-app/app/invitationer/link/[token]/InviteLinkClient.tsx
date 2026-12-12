"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { isThetaError } from "@theta/api-client";
import { useJoinViaInviteLink, usePublicInviteLink } from "@/lib/hooks/useInvites";
import { useMe } from "@/lib/hooks/useConversations";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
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
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import type { InviteChainGroup } from "@theta/api-client";
import { HeldJoinNotice } from "@/components/VerificationSheet";
import { isJoinHeld, useIsJoinKept, useVerificationGate } from "@/lib/hooks/useVerification";

/**
 * THE OPEN INVITATION LINK — one page, two readers (OSO-409, 2026-12-02).
 *
 *   signed in  -> "Bliv medlem", one button
 *   a guest    -> "Log ind på Theta" (and come back here, OSO-1055), or "Ny på
 *                 Theta? Opret konto": the ordinary open sign-up, which joins
 *                 the group through this link once the account exists
 *                 (`/login/opret-konto?link=…`).
 *
 * UNDER THE SITE'S TOP BAR (`InvitationLanding`): the header says who you are
 * signed in as, or offers "Opret konto" and "Log ind", so the page does
 * neither. The inline sign-up form this page had (name and address, then a
 * mail) is gone with open sign-up: the ordinary one makes the account with a
 * code and signs it in, so there is one way to make an account, not two.
 */

export default function InviteLinkClient() {
  const t = useT(m);
  const a = useT(auth);
  return (
    <Suspense fallback={<InvitationShell title={t.title}><p className="text-sm text-muted-foreground text-center">{a.loading}</p></InvitationShell>}>
      <InviteLinkContent />
    </Suspense>
  );
}

function InviteLinkContent() {
  const params = useParams();
  const token = params.token as string;
  const t = useT(m);
  const a = useT(auth);

  // NO `useTitle` HERE. The route has `generateMetadata` now, which renders
  // "Du er inviteret til {gruppe}" as the real <title>; `useTitle` writes
  // `document.title` from an effect on mount and would overwrite that generic
  // again the moment the page hydrated.

  const { data: me, isPending: mePending } = useMe();
  const linkQuery = usePublicInviteLink(token);
  const join = useJoinViaInviteLink(token);
  // A double click on "Bliv medlem" joined twice; the second answered 500.
  const lock = useSubmitLock();
  // OSO-1577: unverified while verification is required — the join is then kept.
  const { readOnly: mustVerify } = useVerificationGate();

  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  /** What the join answered: the parents it also joined (OSO-1495), or `null` before. */
  const [joined, setJoined] = useState<{ alsoJoined: InviteChainGroup[] } | null>(null);

  const link = linkQuery.data;
  const groupName = link?.groupName ?? "";
  const groupSlug = link?.groupSlug ?? "";
  // OSO-1577: kept on an earlier visit, or by the sign-up this link started.
  const kept = useIsJoinKept(groupSlug || null);
  const tt = useT(tree);
  /** OSO-1495 (D9): the parents joining through the link also joins, root first. */
  const alsoJoins = link?.alsoJoins ?? [];

  /**
   * IS THE READER ALREADY IN? (OSO-580) Only asked of somebody signed in;
   * `useMyGroups` walks every page, so a `slug` miss is an answer.
   */
  const { data: myGroups, isPending: groupsPending } = useMyGroups({ enabled: !!me });
  const alreadyMember = !!me && (myGroups ?? []).some((g) => g.slug === groupSlug);

  if (linkQuery.isPending || mePending || (!!me && groupsPending)) {
    return (
      <InvitationShell title={t.title}>
        <p className="text-sm text-muted-foreground text-center">{a.loading}</p>
      </InvitationShell>
    );
  }

  /**
   * A REVOKED LINK AND A LINK THAT NEVER EXISTED ARE THE SAME SCREEN, because
   * they are the same `404` — see the route. Naming the group here would hand
   * a stranger the fact that revoking was meant to take away.
   */
  if (linkQuery.isError || !link) {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.invalidLinkHeading}>{t.invalidLink}</InvitationMessage>
      </InvitationShell>
    );
  }

  if (joined) {
    // OSO-1495: parents joined too are named. The page stays put either way (WCAG 2.2.1).
    const parents = [...joined.alsoJoined].reverse().map((g) => g.name);
    return (
      <InvitationShell>
        <InvitationMessage heading={t.welcome}>
          {parents.length > 0
            ? tt.nowMemberOfAll([groupName, ...parents])
            : t.nowMember(<strong className="text-foreground">{groupName}</strong>)}
        </InvitationMessage>
        <Button asChild size="lg" className={ACTION}>
          <Link href={`/grupper/${groupSlug}`}>{tt.goTo(groupName)}</Link>
        </Button>
      </InvitationShell>
    );
  }

  /**
   * A LINK RE-FOLLOWED IS NOT A REQUEST TO JOIN (OSO-580): it is what members
   * bookmark and click again. Said, not silently redirected.
   */
  if (alreadyMember) {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.alreadyMember(groupName)}>{t.nothingMore}</InvitationMessage>
        <Button asChild size="lg" className={ACTION}>
          <Link href={`/grupper/${groupSlug}`}>{t.goToGroup}</Link>
        </Button>
      </InvitationShell>
    );
  }

  const here = `/invitationer/link/${token}`;
  return (
    <InvitationShell>
      <InvitationHero
        groupId={link.groupId}
        groupName={groupName}
        coverUrl={link.groupCoverImageUrl}
        inviter={link.inviter}
        descriptionHtml={link.groupDescriptionHtml}
      >
        {alsoJoins.length > 0 && (
          <p className="text-sm text-foreground">{tt.alsoJoins(alsoJoins.map((g) => g.name))}</p>
        )}
      </InvitationHero>

      {!me ? (
        <InvitationGuestActions
          signInHref={loginHref(here)}
          signUpHref={`/login/opret-konto?link=${encodeURIComponent(token)}`}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {mustVerify && !held && !kept && <InvitationMitidAsk />}
          {error && (
            <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2">
              {error}
            </p>
          )}
          {held || kept ? <HeldJoinNotice fresh={held} /> : (
            <Button
              type="button"
              size="lg"
              className={ACTION}
              disabled={join.isPending}
              onClick={() => {
                setError(null);
                lock(() =>
                  join.mutateAsync(undefined, {
                    // The page waits for the click (WCAG 2.2.1).
                    onSuccess: (result) => setJoined({ alsoJoined: result.alsoJoined ?? [] }),
                    onError: (err) =>
                      // OSO-1577: kept until verified, which is not a refusal.
                      isJoinHeld(err)
                        ? setHeld(true)
                        : setError(isThetaError(err, "forbidden") ? t.noAccess : a.somethingWentWrong),
                  }),
                );
              }}
            >
              {join.isPending ? a.oneMoment : a.join}
            </Button>
          )}
        </div>
      )}

      {/* A public group can be read before joining (2026-12-12). The group page
          carries the token, so its way in leads back here (GroupHeader). Not
          when joining also joins a parent (`alsoJoins`): a members-only
          sub-group's page is refused to anyone outside its parent. */}
      {link.groupPrivacyLevel === "public_group" && alsoJoins.length === 0 && (
        <Link
          href={`/grupper/${groupSlug}?invitation=${encodeURIComponent(token)}`}
          className="self-center text-sm font-medium text-primary hover:underline"
        >
          {t.visitGroupFirst}
        </Link>
      )}
    </InvitationShell>
  );
}
