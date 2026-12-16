"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useStepBack } from "@/components/BackLink";
import { LoginCard } from "@/components/LoginCard";
import { useTitle } from "@/lib/hooks/useTitle";
import { signUpHref } from "@/lib/loginHref";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import connect from "@/lib/i18n/messages/connect";
import { AUTH_HEADING, AuthCard } from "../AuthCard";
import { ConnectingAppNotice, useConnectingApp } from "../ConnectingApp";
import { safeRedirect } from "../redirect";
import { afterSignIn } from "@/lib/twoStep";

export default function SignInPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}

/**
 * `/login/log-ind?redirect=…` — "LOG IND" FROM A PAGE (2026-12-02).
 *
 * The sign-in alone, in the layout "Opret konto" has (`AuthCard`): a round
 * back to the page the reader came from, the form, and back to that page once
 * signed in. Every "Log ind" a page draws for a signed-out reader comes here
 * (`loginHref`), the header's included. `/login` is the welcome screen, with
 * the pitch, for somebody who opens Theta from nothing.
 *
 * The form is `/login`'s own (`LoginCard`): password, a code by mail, and
 * "Glemt adgangskode". Its "Ny på Theta? Opret konto" is the page's own
 * sign-up — an invitation's, when the page was one (`signUpHref`).
 */
function SignIn() {
  const t = useT(m);
  const c = useT(connect);
  useTitle(t.signInTitle);
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect");
  const to = safeRedirect(redirect);
  // Sent here by an app signing the reader in with Theta: say so.
  const app = useConnectingApp(redirect);
  // Back to the page the reader came from: the browser's own Back when that
  // is where they came from (`useStepBack`), else a link to it.
  const stepBack = useStepBack();
  const back = { href: redirect ? to : "/login", onClick: stepBack };

  return (
    <AuthCard back={back}>
      <LoginCard
        heading={app ? c.signInHeading : t.signInHeading}
        headingClassName={AUTH_HEADING}
        newHereHref={signUpHref(redirect ? to : "")}
        notice={app && <ConnectingAppNotice app={app} />}
        onSignedIn={(fullLoad) => {
          // The offer of two-step first, when the sign-in noted one.
          const next = afterSignIn(to);
          // Replace either way: Back must not return to the form, signed in.
          if (fullLoad) window.location.replace(next);
          else router.replace(next);
        }}
      />
    </AuthCard>
  );
}
