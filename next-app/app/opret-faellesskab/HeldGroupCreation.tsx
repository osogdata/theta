"use client";

import { useCallback } from "react";
import Link from "next/link";
import { MitidButton } from "@/components/MitidButton";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/verificationGate";
import { openVerificationSheet } from "@/lib/verificationSheet";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THE LAUNCH PAGE'S LAST STEP, ONCE VERIFICATION IS MANDATORY (OSO-1577).
 *
 * The server answered `403 groupCreationHeld`: it did not create the community
 * but KEPT it, and creates it the moment its creator is verified. So nothing
 * typed is lost, and what is left is MitID (after which `/verificer` goes on
 * to the new community's "inviter" view) or, without MitID, the meeting with
 * Theta, after which the community is simply there.
 */
export function HeldGroupCreation({ groupName }: { groupName: string }) {
  const t = useT(m);
  // Focused when it comes, so a screen reader hears that the form is gone.
  const focusOnArrival = useCallback((el: HTMLElement | null) => el?.focus(), []);
  return (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-surface px-5 py-6">
      <h1 ref={focusOnArrival} tabIndex={-1} className={`${PAGE_TITLE} outline-none`}>
        {t.launchTitle}
      </h1>
      <p className="text-foreground">{t.launchBody(groupName)}</p>
      <MitidButton returnTo="/feed" />
      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <p className="text-sm text-muted-foreground">{t.launchMeeting}</p>
        <Button type="button" variant="outline" onClick={() => openVerificationSheet()}>
          {t.noMitid}
        </Button>
        <Button asChild variant="ghost">
          <Link href="/indstillinger/verificering#hvorfor">{t.whyLink}</Link>
        </Button>
      </div>
    </section>
  );
}
