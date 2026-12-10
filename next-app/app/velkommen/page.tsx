"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CenteredCard } from "@/components/CenteredCard";
import { RecommendedGroups } from "@/components/RecommendedGroups";
import { GetTheApp } from "@/components/GetTheApp";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { useTitle } from "@/lib/hooks/useTitle";
import { useMarkWelcomedOnShow, useWelcome } from "@/lib/hooks/useWelcome";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/welcome";
import { MitidButton } from "@/components/MitidButton";
import { VerificationRequestForm, formatRuleDate } from "@/components/VerificationSheet";
import { VerificationWhy } from "@/components/VerificationWhy";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useMyVerification, useVerificationGate } from "@/lib/hooks/useVerification";
import gate from "@/lib/i18n/messages/verificationGate";
import dmInvite from "@/lib/i18n/messages/dmInvite";
import explained from "@/lib/i18n/messages/verificationExplained";
import { TwoStepOffer } from "@/components/TwoStepOffer";
import { twoStepOffered } from "@/lib/api/twoStep";
import { useMe } from "@/lib/hooks/useCurrentUser";

/**
 * THE WELCOME SCREEN — OSO-974, spec 2026-10-09 §2.
 *
 * Where a newcomer the server says to welcome (`Me.welcome`: never welcomed,
 * in no group) lands — the feed sends them here (`WelcomeRedirect`). ONE
 * screen, top to bottom: who invited them, the groups that person's link
 * recommends with Bliv medlem / Ansøg, a way into search and the directory,
 * on to the feed — whose own welcome card takes over from there — and, last,
 * the app stores (`GetTheApp`), since a web signup has not met the app yet.
 *
 * THE PAGE DRAWS WHATEVER THE FLAG SAYS. It is stamped as shown the moment it
 * is (`useMarkWelcomedOnShow`), so a join here, or coming back from a group
 * page, must not make it vanish or empty under the newcomer: the content is
 * read once and kept (`useWelcome`), and each group row changes in place.
 *
 * LAST, "BESKYT DIN KONTO" (decision 7): for an account `Me.twoStepOffer`
 * names (verified with MitID, so after the MitID card), "Fortsæt" offers
 * two-step before the feed; "Spring over" puts it off as "Ikke nu" does.
 *
 * The app has its own native screen at the same path (mobile/src/welcome).
 */
export default function WelcomePage() {
  const t = useT(m);
  useTitle(t.title);
  useMarkWelcomedOnShow();
  const { data } = useWelcome();
  const inviter = data?.inviter ?? null;
  const groups = data?.groups ?? [];
  /**
   * OSO-1577: once verification has a date, the first thing a new person is
   * asked. Theirs to skip ("Kig dig omkring først"), since reading along
   * needs no verification.
   */
  const { verification: rule } = useVerificationGate();
  const tg = useT(gate);
  const locale = useLocale();
  const [lookingAround, setLookingAround] = useState(false);
  /**
   * "Har du ikke MitID?" and "Hvorfor …?" open over the card, not the whole
   * verification sheet (which would say the card's text again) or the settings
   * page (which would leave the welcome behind).
   */
  const [dialog, setDialog] = useState<"request" | "why" | null>(null);
  const te = useT(explained);
  // The group an invitation led here for is kept, not joined: say so, since
  // the mail and the page before promised the group.
  const { data: mine } = useMyVerification(!!rule?.enforced && !rule.isVerified);
  const keptGroups = (mine?.heldJoins ?? []).map((held) => held.group.name);
  // OSO-1713: so is the group conversation an invitation link led here for.
  const ti = useT(dmInvite);
  const keptChats = (mine?.heldConversationJoins ?? []).map((held) => held.conversation.name ?? ti.aGroupChat);
  const { data: me } = useMe();
  const router = useRouter();
  const [offering, setOffering] = useState(false);
  if (offering) {
    return (
      <CenteredCard>
        <TwoStepOffer welcome next="/feed" onSkipped={() => router.push("/feed")} />
      </CenteredCard>
    );
  }
  if (rule?.requiredFrom && !rule.isVerified && !lookingAround) {
    return (
      <CenteredCard>
        <h1 className="text-xl font-semibold text-foreground mb-2">{tg.signupTitle}</h1>
        <p className="text-sm text-muted-foreground mb-6">
          {rule.enforced ? tg.enforcedBody : tg.announcedBody(formatRuleDate(rule.requiredFrom, locale))}
        </p>
        {keptGroups.length > 0 && (
          <p className="text-sm text-foreground mb-6">{tg.signupKept(new Intl.ListFormat(locale, { type: "conjunction" }).format(keptGroups))}</p>
        )}
        {keptChats.length > 0 && (
          <p className="text-sm text-foreground mb-6">
            {ti.signupKeptConversations(new Intl.ListFormat(locale, { type: "conjunction" }).format(keptChats), keptChats.length)}
          </p>
        )}
        <p className="text-sm text-muted-foreground mb-6">{tg.mitidPromise}</p>
        <MitidButton returnTo="/velkommen" />
        <div className="mt-3 flex flex-col gap-2">
          <Button type="button" variant="outline" onClick={() => setLookingAround(true)}>
            {tg.lookAroundFirst}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setDialog("request")}>
            {tg.noMitid}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setDialog("why")}>
            {tg.whyLink}
          </Button>
        </div>
        <Dialog open={dialog !== null} onClose={() => setDialog(null)} className="max-w-md">
          <DialogHeader onClose={() => setDialog(null)}>
            <DialogTitle>{dialog === "why" ? te.whyHeading : tg.requestTitle}</DialogTitle>
          </DialogHeader>
          <DialogBody>{dialog === "why" ? <VerificationWhy /> : <VerificationRequestForm />}</DialogBody>
        </Dialog>
      </CenteredCard>
    );
  }

  return (
    <CenteredCard>
      {inviter && (
        <div className="flex items-center gap-3 mb-4">
          <Avatar url={inviter.avatar.medium} name={inviter.name} alt="" size="lg" />
          <p className="text-sm text-muted-foreground">{t.invitedBy(inviter.name)}</p>
        </div>
      )}
      <h1 className="text-xl font-semibold text-foreground mb-2">{t.title}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t.intro}</p>

      {inviter && groups.length > 0 && (
        <section aria-labelledby="welcome-recommended" className="mb-6">
          <h2 id="welcome-recommended" className="text-sm font-medium text-foreground">
            {t.recommends(inviter.name)}
          </h2>
          <RecommendedGroups groups={groups} signedIn />
        </section>
      )}

      <section aria-labelledby="welcome-more" className="mb-6">
        <h2 id="welcome-more" className="text-sm font-medium text-foreground mb-2">
          {t.findMore}
        </h2>
        <div className="flex flex-col gap-2">
          <Button asChild variant="outline">
            <Link href="/soeg">{t.search}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/grupper">{t.explore}</Link>
          </Button>
        </div>
      </section>

      {twoStepOffered(me) ? (
        <Button type="button" className="w-full" onClick={() => setOffering(true)}>
          {t.continue}
        </Button>
      ) : (
        <Button asChild className="w-full">
          <Link href="/feed">{t.continue}</Link>
        </Button>
      )}

      <GetTheApp heading="h2" />
    </CenteredCard>
  );
}
