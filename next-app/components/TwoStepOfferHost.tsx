"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { twoStepOffered } from "@/lib/api/twoStep";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { OFFER_PATH, SETUP_PATH, noteOfferDue, offerDue } from "@/lib/twoStep";

/** Pages the offer waits behind: a sign-in step, the welcome (which has its own), the setup, MitID. */
const NOT_HERE = ["/login", "/adgang", "/velkommen", SETUP_PATH, "/verificer", "/u/"];

/**
 * THE OFFER AFTER A SIGN-IN (decision 6), in the root layout: a sign-in
 * noted one (`noteOfferDue`, `lib/api/session.ts`), so the first page it
 * lands on that is not a step of its own goes to "Beskyt din konto", once,
 * and comes back after. Whatever sign-in page led there, this is the one
 * place that knows.
 */
export function TwoStepOfferHost() {
  const pathname = usePathname();
  const router = useRouter();
  const { data: me } = useMe();
  useEffect(() => {
    if (!me || !offerDue() || NOT_HERE.some((p) => pathname.startsWith(p))) return;
    noteOfferDue(false);
    if (twoStepOffered(me)) router.replace(`${OFFER_PATH}?redirect=${encodeURIComponent(`${pathname}${window.location.search}`)}`);
  }, [me, pathname, router]);
  return null;
}
