"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { twoStepOffered } from "@/lib/api/twoStep";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { OFFER_PATH, noteOfferDue, offerDue, offerWaits } from "@/lib/twoStep";

/**
 * THE OFFER AFTER A SIGN-IN (decision 6), in the root layout: a sign-in
 * noted one (`noteOfferDue`, `lib/api/session.ts`), so the first page it
 * lands on that is not a step of its own goes to "Beskyt din konto", once,
 * and comes back after. The sign-in forms go there directly
 * (`afterSignIn`); this catches the rest (an event sign-up, a community
 * confirmed by link or code, a password reset).
 */
export function TwoStepOfferHost() {
  const pathname = usePathname();
  const router = useRouter();
  const { data: me } = useMe();
  useEffect(() => {
    if (!me || !offerDue() || offerWaits(pathname)) return;
    noteOfferDue(false);
    const here = `${pathname}${window.location.search}${window.location.hash}`;
    if (twoStepOffered(me)) router.replace(`${OFFER_PATH}?redirect=${encodeURIComponent(here)}`);
  }, [me, pathname, router]);
  return null;
}
