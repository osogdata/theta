"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { CriiptoVerifyProvider, useCriiptoVerify } from "@criipto/verify-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { InvitationMessage, InvitationShell } from "@/components/InvitationLanding";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisations";
import {
  confirmErhvervRequest,
  erhvervRequestLogin,
  erhvervRequestState,
  fetchPublicErhvervRequest,
  publicErhvervRequestKey,
  type ErhvervRequestLogin,
} from "@/lib/api/organisations";

const reasonOf = (err: unknown, fallback: string) => (isThetaError(err) && err.message ? err.message : fallback);

/** This tab's storage, or none (Firefox with site storage off): MitID's PKCE verifier lives there. */
function hasTabStorage(): boolean {
  try {
    return window.sessionStorage !== null;
  } catch {
    return false;
  }
}

/**
 * SOMEBODY ELSE'S MITID ERHVERV (backend drizzle/0220). The would-be owner of
 * an organisation's account sent this link to whoever holds the
 * organisation's business login, who may have no Theta account. The page says
 * who asks and what they get, logs in with MitID Erhverv (redirect URI
 * /verificer, state "org.<token>": middleware.ts sends the callback back
 * here), shows which organisation the login is for, and "Giv adgang" gives
 * the person access to create and run its account.
 */
export default function OrganisationConfirmationPage() {
  const t = useT(m);
  useTitle(t.holdTitle);
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => {
    // `window` is there only after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOrigin(window.location.origin);
  }, []);
  if (!origin) {
    return (
      <InvitationShell>
        <p className="text-sm text-muted-foreground text-center">{t.holdLoading}</p>
      </InvitationShell>
    );
  }
  return (
    <CriiptoVerifyProvider
      domain={process.env.NEXT_PUBLIC_IDURA_DOMAIN!}
      clientID={process.env.NEXT_PUBLIC_IDURA_CLIENT_ID!}
      redirectUri={`${origin}/verificer`}
    >
      <InvitationShell>
        <Flow />
      </InvitationShell>
    </CriiptoVerifyProvider>
  );
}

function Flow() {
  const { token } = useParams<{ token: string }>();
  const t = useT(m);
  const { result, loginWithRedirect } = useCriiptoVerify();
  const [noStorage] = useState(() => !hasTabStorage());
  const request = useQuery({ queryKey: publicErhvervRequestKey(token), queryFn: () => fetchPublicErhvervRequest(token), retry: false });
  const [login, setLogin] = useState<ErhvervRequestLogin | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<"given" | "declined" | null>(null);
  /** The id token is read once: a development double effect, or a re-render, must not send it twice. */
  const read = useRef(false);

  useEffect(() => {
    if (!result || read.current) return;
    read.current = true;
    // The code is spent: a reload should start over, not finish again.
    window.history.replaceState(null, "", window.location.pathname);
    if (!("id_token" in result) || !result.id_token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoginError(t.holdFailed);
      return;
    }
    erhvervRequestLogin(token, result.id_token)
      .then(setLogin)
      .catch((err: unknown) => setLoginError(reasonOf(err, t.holdFailed)));
  }, [result, token, t.holdFailed]);

  const confirm = useMutation({
    mutationFn: () => confirmErhvervRequest(token, login!.confirmation),
    onSuccess: () => setAnswer("given"),
  });

  const person = request.data?.requester.name ?? "";

  if (answer === "given") return <InvitationMessage heading={t.holdTitle}>{t.holdDone(person)}</InvitationMessage>;
  if (answer === "declined") return <InvitationMessage heading={t.holdTitle}>{t.holdDeclined}</InvitationMessage>;
  if (request.isPending) return <p className="text-sm text-muted-foreground text-center">{t.holdLoading}</p>;
  if (!request.data) {
    return <InvitationMessage heading={t.holdTitle}>{reasonOf(request.error, t.holdGone)}</InvitationMessage>;
  }

  if (login) {
    const blocked = login.existing && !login.existing.canTakeOver;
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold text-foreground text-center">
          {blocked ? t.holdTitle : t.holdConfirmTitle(person, login.officialName)}
        </h1>
        {blocked ? (
          <p className="text-sm text-foreground">{t.holdExistingNo(login.existing!.name)}</p>
        ) : (
          <>
            <p className="text-sm text-foreground">
              {login.existing ? t.holdConfirmTakeOver(person, login.officialName) : t.holdConfirmBody(person, login.officialName, login.cvr)}
            </p>
            <p className="text-sm text-muted-foreground">{t.holdTrust}</p>
            {confirm.isError && <Notice tone="destructive" role="alert">{reasonOf(confirm.error, t.holdFailed)}</Notice>}
            <div className="flex flex-col gap-2">
              <Button className="w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
                {t.holdGive}
              </Button>
              <Button className="w-full" variant="secondary" disabled={confirm.isPending} onClick={() => setAnswer("declined")}>
                {t.holdDecline}
              </Button>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-foreground text-center">{t.holdTitle}</h1>
      <p className="text-sm text-foreground">{t.holdAsks(person)}</p>
      <div>
        <h2 className="text-sm font-medium text-foreground">{t.holdWhatTitle}</h2>
        <ul className="list-disc pl-5 text-sm text-foreground space-y-1">
          <li>{t.holdWhatOwn}</li>
          <li>{t.holdWhatName}</li>
          <li>{t.holdWhatWrite}</li>
        </ul>
      </div>
      <p className="text-sm text-muted-foreground">{t.holdTrust}</p>
      <p className="text-sm text-muted-foreground">{t.holdNoAccount}</p>
      <p className="text-sm text-muted-foreground">{t.cprNote}</p>
      {loginError && <Notice tone="destructive" role="alert">{loginError}</Notice>}
      {noStorage ? (
        <Notice tone="warning">{t.holdNoStorage}</Notice>
      ) : (
        <Button
          className="w-full"
          onClick={() => {
            setLoginError(null);
            void loginWithRedirect({ acrValues: "urn:grn:authn:dk:mitid:business", state: erhvervRequestState(token) });
          }}
        >
          {t.holdLogin}
        </Button>
      )}
    </div>
  );
}
