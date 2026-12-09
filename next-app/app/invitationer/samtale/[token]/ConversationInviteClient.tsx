"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { isThetaError } from "@theta/api-client";
import { useJoinViaConversationInviteLink, usePublicConversationInviteLink } from "@/lib/hooks/useConversationInvite";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { isJoinHeld, useVerificationGate } from "@/lib/hooks/useVerification";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import {
  ACTION,
  InvitationChatHero,
  InvitationGuestActions,
  InvitationMessage,
  InvitationMitidAsk,
  InvitationShell,
} from "@/components/InvitationLanding";
import { MitidButton } from "@/components/MitidButton";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import { loginHref } from "@/lib/loginHref";
import m from "@/lib/i18n/messages/dmInvite";
import invitations from "@/lib/i18n/messages/invitations";
import auth from "@/lib/i18n/messages/auth";

/**
 * A GROUP CONVERSATION'S INVITATION LINK — OSO-1713. The open group link's
 * page (`../../link/[token]/InviteLinkClient.tsx`) with a chat in the place of
 * the group, under the site's top bar and built of the same parts
 * (`InvitationLanding`):
 *
 *   signed in  -> "Gå med i samtalen", then into the chat. Already in it:
 *                 straight there (D6). Not verified: it says so first, the
 *                 seat is kept, and MitID from here ends in the chat (D7, D18).
 *   a guest    -> "Log ind på Theta" (and come back here), or "Ny på Theta?
 *                 Opret konto": the ordinary open sign-up, which joins the
 *                 chat through this link once the account exists
 *                 (`/login/opret-konto?samtale=…`).
 *
 * WHAT IT SHOWS IS ALL A STRANGER MAY KNOW (D9): the chat's name, who
 * invited, and how many are in it. No message and nobody else's name or face.
 * A dead link is one screen whatever killed it (D16): revoked, its creator
 * gone, the reader removed or blocked.
 */

export default function ConversationInviteClient() {
  const token = useParams().token as string;
  const t = useT(m);
  const ti = useT(invitations);
  const a = useT(auth);
  const router = useRouter();

  const { data: me, isPending: mePending } = useMe();
  const link = usePublicConversationInviteLink(token);
  const join = useJoinViaConversationInviteLink(token);
  // A double click must not join twice.
  const lock = useSubmitLock();
  // OSO-1577: unverified while verification is required: the seat is then kept.
  const { readOnly: mustVerify } = useVerificationGate();

  const [error, setError] = useState<string | null>(null);
  /** Kept by this press. After a reload the button is back, and pressing it answers "kept" again. */
  const [held, setHeld] = useState(false);
  /** What the join found: the link died between the read and the press, or the chat is full. */
  const [refused, setRefused] = useState<"dead" | "full" | null>(null);

  // Already seated (D6): nothing to ask, the link is the way into the chat.
  const seatedIn = me && link.data?.alreadyParticipant ? link.data.conversationId : null;
  useEffect(() => {
    if (seatedIn != null) router.replace(`/beskeder/${seatedIn}`);
  }, [seatedIn, router]);

  if (link.isPending || mePending) {
    return (
      <InvitationShell title={t.pageTitle}>
        <p className="text-sm text-muted-foreground text-center">{a.loading}</p>
      </InvitationShell>
    );
  }

  if (!link.data || refused === "dead") {
    return (
      <InvitationShell>
        <InvitationMessage heading={ti.invalidLinkHeading}>{ti.invalidLink}</InvitationMessage>
      </InvitationShell>
    );
  }

  // The one refusal with a reason: it names nobody.
  if (refused === "full") {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.fullHeading}>{t.fullBody}</InvitationMessage>
      </InvitationShell>
    );
  }

  if (seatedIn != null || join.isSuccess) {
    return (
      <InvitationShell title={t.pageTitle}>
        <p className="text-sm text-muted-foreground text-center">{t.opening}</p>
      </InvitationShell>
    );
  }

  const { inviter, conversationName, participantCount } = link.data;
  const here = `/invitationer/samtale/${token}`;
  return (
    <InvitationShell>
      <InvitationChatHero chatName={conversationName ? t.theGroupChat(conversationName) : t.aGroupChat} inviter={inviter}>
        <p className="text-sm font-normal text-foreground text-center">{t.peopleIn(participantCount)}</p>
      </InvitationChatHero>

      {!me ? (
        <InvitationGuestActions
          signInHref={loginHref(here)}
          signUpHref={`/login/opret-konto?samtale=${encodeURIComponent(token)}`}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {mustVerify && !held && <InvitationMitidAsk title={t.mitidRequiredTitle} />}
          {error && (
            <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2">
              {error}
            </p>
          )}
          {held ? (
            // Kept until verified. MitID from here comes back to the chat itself (`/verificer`).
            <div className="space-y-3">
              <div role="status" className="rounded-lg bg-success-muted px-3 py-2 text-sm text-success-muted-foreground">
                <p className="font-semibold">{t.heldTitle}</p>
                <p>{t.heldBody}</p>
              </div>
              <MitidButton returnTo={here} />
            </div>
          ) : (
            <Button
              type="button"
              size="lg"
              className={ACTION}
              disabled={join.isPending}
              onClick={() => {
                setError(null);
                lock(() =>
                  join.mutateAsync(undefined, {
                    onSuccess: ({ conversationId }) => router.push(`/beskeder/${conversationId}`),
                    onError: (err) => {
                      if (isJoinHeld(err)) setHeld(true);
                      else if (isThetaError(err, "notFound")) setRefused("dead");
                      else if (isThetaError(err, "validationFailed")) setRefused("full");
                      else setError(a.somethingWentWrong);
                    },
                  }),
                );
              }}
            >
              {join.isPending ? a.oneMoment : t.join}
            </Button>
          )}
        </div>
      )}
    </InvitationShell>
  );
}
