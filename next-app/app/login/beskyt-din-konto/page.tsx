"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard } from "@/app/login/AuthCard";
import { safeRedirect } from "@/app/login/redirect";
import { TwoStepOffer } from "@/components/TwoStepOffer";
import { Loader } from "@/components/ui/Loading";
import { twoStepOffered } from "@/lib/api/twoStep";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";

export default function TwoStepOfferPage() {
  return (
    <Suspense>
      <OfferStep />
    </Suspense>
  );
}

/**
 * `/login/beskyt-din-konto` (decision 6): the step after a sign-in whose
 * `Me` says `twoStepOffer`, opened once by `TwoStepOfferHost`, then on to
 * `?redirect=`. Not offered (any more): straight on.
 */
function OfferStep() {
  const t = useT(m);
  useTitle(t.offerHeading);
  const router = useRouter();
  const to = safeRedirect(useSearchParams().get("redirect"));
  const { data: me } = useMe();
  const offered = twoStepOffered(me);
  useEffect(() => {
    if (me === null) router.replace(`/login?redirect=${encodeURIComponent(to)}`);
    else if (me && !offered) router.replace(to);
  }, [me, offered, router, to]);
  return (
    <AuthCard title={offered ? undefined : t.offerHeading}>
      {offered ? <TwoStepOffer next={to} onSkipped={() => router.replace(to)} /> : <Loader fill={false} />}
    </AuthCard>
  );
}
