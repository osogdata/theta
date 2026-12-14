"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { usePublicPersonalInviteLink } from "@/lib/hooks/useInvites";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { ACTION, InvitationMessage, InvitationShell } from "@/components/InvitationLanding";
import { loginHref, signUpHref } from "@/lib/loginHref";
import { RecommendedGroups } from "@/components/RecommendedGroups";
import { GetTheApp } from "@/components/GetTheApp";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/invitations";
import auth from "@/lib/i18n/messages/auth";
import contacts from "@/lib/i18n/messages/contacts";
import { useAcceptLinkContact } from "@/lib/hooks/useContacts";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { isThetaError } from "@theta/api-client";
import { errorText } from "@/lib/errors";

/**
 * A MEMBER'S PERSONAL INVITATION LINK — OSO-454, spec 2026-10-09 §3.4.
 *
 * UNDER THE SITE'S TOP BAR, in the group invitations' column
 * (`InvitationLanding`, "Inviter en ven" 2026-12-04, Figma 495:17987): who
 * invited you, what they wrote to you, the groups they recommend as tiles,
 * and for each reader one thing to do:
 *
 *   signed in        -> "Mette anbefaler disse grupper", Bliv medlem / Ansøg
 *                       per group. Nothing is recorded as an invitation: the
 *                       link only ever records the ACCOUNT it creates.
 *   has an account   -> "Har du allerede en konto? Log ind", and back here
 *   has no account   -> "Opret konto", and "Hent appen" at the end
 *
 * "Opret konto" here and in the top bar is the open sign-up's own page, as
 * from a group's link (`signUpHref`, 2026-12-04): `?personlig=` sends the link
 * along with the code, so the new account records who invited it and they
 * are told. Open signup — no approval, no MitID (§3.4).
 *
 * The app opens `/invitationer/*` in a WebView, so this page serves app users
 * too; they are always signed in, so they only ever see the first branch.
 */
export default function PersonalInviteClient() {
  const t = useT(m);
  const a = useT(auth);
  return (
    <Suspense fallback={<InvitationShell title={t.title}><p className="text-sm text-muted-foreground text-center">{a.loading}</p></InvitationShell>}>
      <PersonalInviteContent />
    </Suspense>
  );
}

/** The page's heading: where focus goes when the contact offer is turned down. */
const INVITE_HEADING = "personal-invite-heading";

function PersonalInviteContent() {
  const token = useParams().token as string;
  const t = useT(m);
  const a = useT(auth);

  const { data: me, isPending: mePending } = useMe();
  const link = usePublicPersonalInviteLink(token);

  if (link.isPending || mePending) {
    return (
      <InvitationShell title={t.title}>
        <p className="text-sm text-muted-foreground text-center">{a.loading}</p>
      </InvitationShell>
    );
  }

  // A deactivated link and one that never existed are the same 404.
  if (!link.data) {
    return (
      <InvitationShell>
        <InvitationMessage heading={t.invalidLinkHeading}>{t.invalidLink}</InvitationMessage>
      </InvitationShell>
    );
  }

  const { inviter, groups, message } = link.data;
  const here = `/invitationer/personlig/${token}`;
  // Who invited you and, since "Inviter en ven" (2026-12-04), what they wrote
  // to you: their own words, so above everything else on the page.
  const who = (
    <div className="flex flex-col items-center gap-4">
      <Avatar url={inviter.avatar.medium} name={inviter.name} alt="" size="xl" />
      <div className="w-full flex flex-col gap-4">
        <h1 id={INVITE_HEADING} tabIndex={-1} className="text-2xl font-bold leading-8 text-center text-foreground">
          {me && groups.length > 0 ? t.recommends(inviter.name) : t.invitedToTheta(inviter.name)}
        </h1>
        {message && <p className="text-sm font-light text-foreground whitespace-pre-line break-words">{message}</p>}
      </div>
    </div>
  );

  if (me) {
    return (
      <InvitationShell>
        {who}
        {/* Kontakter (OSO-2340, D4): above the groups, as the reason the link was sent. */}
        <LinkContactOffer token={token} inviterName={inviter.name ?? ""} state={link.data.contactState ?? null} />
        {groups.length > 0 ? (
          <RecommendedGroups groups={groups} signedIn tiles />
        ) : (
          <p className="text-sm text-muted-foreground text-center">{t.alreadyOnTheta}</p>
        )}
        <Button asChild size="lg" variant="outline" className={ACTION}>
          <Link href="/feed">{t.goToFeed}</Link>
        </Button>
      </InvitationShell>
    );
  }

  return (
    <InvitationShell>
      {who}

      <div className="flex flex-col gap-6">
        {groups.length > 0 && (
          <section aria-label={t.recommends(inviter.name)} className="flex flex-col gap-1">
            <h2 className="text-sm font-medium text-muted-foreground">{t.recommends(inviter.name)}</h2>
            <RecommendedGroups groups={groups} signedIn={false} tiles />
          </section>
        )}

        {/* The open sign-up's own page, as from a group's link: it records
            who invited the account, and tells them. */}
        <Button asChild size="lg" className={ACTION}>
          <Link href={signUpHref(here)}>{a.createAccount}</Link>
        </Button>

        <p className="text-sm text-foreground text-center">
          {a.haveAccount}{" "}
          <Link href={loginHref(here)} className="text-primary hover:underline">
            {a.signIn}
          </Link>
        </p>
      </div>

      <GetTheApp />
    </InvitationShell>
  );
}

/**
 * "{navn} VIL GERNE VÆRE DIN KONTAKT" (OSO-2340, spec D4), for a signed-in
 * opener of somebody else's personal link. The token is the owner's consent,
 * so Accepter makes the two contacts at once. Afvis records nothing and tells
 * nobody: it only hides the offer. Already contacts, it says so; on your own
 * link, or where either has blocked the other (`null`), there is nothing.
 *
 * Accepting is a write: known unverified, it opens the verification sheet
 * instead, and the server's `403 identityVerificationRequired` does the same.
 */
function LinkContactOffer({
  token,
  inviterName,
  state,
}: {
  token: string;
  inviterName: string;
  state: "none" | "contact" | "own" | null;
}) {
  const t = useT(contacts);
  const accept = useAcceptLinkContact(token);
  const { intercept } = useVerificationGate();
  const [declined, setDeclined] = useState(false);
  /** One press, from the first click: `disabled` is drawn a tick late, and a double click sent two. */
  const lock = useSubmitLock();
  const status = useRef<HTMLParagraphElement>(null);
  const nowContacts = accept.isSuccess && state === "contact";

  // The offer's buttons are gone once answered: focus goes to what replaced them,
  // the "I er nu kontakter" line, or (Afvis) the page's heading.
  useEffect(() => {
    if (nowContacts) status.current?.focus();
  }, [nowContacts]);
  useEffect(() => {
    if (declined) document.getElementById(INVITE_HEADING)?.focus();
  }, [declined]);

  // The verification sheet says its own; anything else in the server's words.
  const failed =
    accept.isError && !isThetaError(accept.error, "identityVerificationRequired")
      ? errorText(accept.error, t.actionFailed)
      : null;
  // Answered, it waits for the page's own read to say contacts (a blocked pair's 204 made nothing).
  const offering = state === "none" && !declined && !accept.isSuccess;

  if (state == null || state === "own") return null;
  return (
    <>
      {state === "contact" && !accept.isSuccess && (
        <p className="text-sm text-center text-muted-foreground">{t.alreadyContacts}</p>
      )}
      {offering && (
        <section aria-labelledby="link-contact-offer" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
          <h2 id="link-contact-offer" className="text-base font-semibold text-foreground">
            {t.wantsToBeContact(inviterName)}
          </h2>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={accept.isPending}
              onClick={() => {
                // Accepting is a write: read-only, the verification sheet instead.
                if (intercept() || accept.isPending) return;
                lock(() => accept.mutateAsync());
              }}
            >
              {t.accept}
            </Button>
            <Button variant="outline" className="flex-1" disabled={accept.isPending} onClick={() => setDeclined(true)}>
              {t.decline}
            </Button>
          </div>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {failed}
            </p>
          )}
        </section>
      )}
      {/* Mounted before it has words, so they are read out when they come. */}
      <p
        ref={status}
        role="status"
        tabIndex={-1}
        className="text-sm font-semibold text-center text-foreground empty:hidden"
      >
        {nowContacts ? t.nowContacts : ""}
      </p>
    </>
  );
}
