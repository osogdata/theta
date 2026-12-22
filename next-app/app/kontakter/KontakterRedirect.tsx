"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { SignInToSee } from "@/components/SignInToSee";
import { Loader } from "@/components/ui/Loading";
import { PageHeader } from "@/components/ui/PageHeader";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";

/** `/kontakter` when the server could not tell who asked (`page.tsx`): a way in, or on to your profile's section. */
export function KontakterRedirect() {
  const t = useT(m);
  useTitle(t.title);
  const router = useRouter();
  const { data: me } = useMe();
  const signedIn = useSignedIn();
  useEffect(() => {
    if (me) router.replace(`/profil/${me.id}#kontakter`);
  }, [me, router]);

  return (
    <div className="max-w-[548px] mx-auto px-6 py-10 sm:py-16">
      <PageHeader title={t.title} />
      {signedIn === false ? <SignInToSee what={t.signInToSeeWhat} className="py-0 text-left" /> : <Loader />}
    </div>
  );
}
