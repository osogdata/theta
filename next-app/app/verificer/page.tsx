"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { CriiptoVerifyProvider, useCriiptoVerify } from "@criipto/verify-react";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError, type ProblemCode } from "@theta/api-client";
import { takeOverIdentityVerification, verifyIdentity } from "@/lib/api/session";
import { meKey } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/verify";
import { MY_GROUPS_KEY } from "@/lib/hooks/useMyGroups";
import type { VerificationCompleted } from "@/lib/hooks/useVerification";
import gate from "@/lib/i18n/messages/verificationGate";
import dmInvite from "@/lib/i18n/messages/dmInvite";
import { conversationsKey } from "@/lib/hooks/useConversations";
import { shareViewPath } from "@/lib/groupSlug";
import { safeRedirect } from "@/app/login/redirect";
import { fetchTwoStep, mitidResetNonce, resetTwoStepWithMitid } from "@/lib/api/twoStep";
import { forgetResume, markMitidReset, MITID_RESET_PURPOSE, mitidResetUnderWay } from "@/lib/twoStep";
import { TwoStepResetState, type ResetOutcome } from "./TwoStepResetState";
import {
  ERHVERV_PURPOSE,
  ORGANISATIONS_PATH,
  erhvervLogin,
  erhvervUnderWay,
  keepErhvervLogin,
  markErhverv,
} from "@/lib/api/organisations";

type Status = "loading" | "success" | "error" | "takeover";
type Takeover = { maskedEmail: string; token: string };

export default function VerificerPage() {
  const t = useT(m);
  useTitle(t.title);
  const [origin, setOrigin] = useState<string | null>(null);

  useEffect(() => {
    // `window` doesn't exist until after hydration, so the origin can only be
    // read once mounted — there is no non-effect form of this.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOrigin(window.location.origin);
  }, []);

  if (!origin) {
    return <VerificationShell><LoadingState /></VerificationShell>;
  }

  return (
    <CriiptoVerifyProvider
      domain={process.env.NEXT_PUBLIC_IDURA_DOMAIN!}
      clientID={process.env.NEXT_PUBLIC_IDURA_CLIENT_ID!}
      redirectUri={`${origin}/verificer`}
    >
      <VerificationShell>
        <Suspense fallback={<LoadingState />}>
          <VerificationFlow />
        </Suspense>
      </VerificationShell>
    </CriiptoVerifyProvider>
  );
}

function VerificationFlow() {
  const { result, loginWithRedirect } = useCriiptoVerify();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>("loading");
  const [errorReason, setErrorReason] = useState<string | null>(null);
  const [completed, setCompleted] = useState<VerificationCompleted | null>(null);
  const [takeover, setTakeover] = useState<Takeover | null>(null);
  const [moving, setMoving] = useState(false);
  const [resetOutcome, setResetOutcome] = useState<ResetOutcome | null>(null);
  /** The server's own sentence, for a refused MitID Erhverv login (it says why). */
  const [errorDetail, setErrorDetail] = useState<string | null>(null);

  /**
   * MITID ERHVERV FOR AN ORGANISATION ACCOUNT (backend drizzle/0202), not a
   * verification of this person: started from Indstillinger → Organisationer
   * with `?formaal=organisation`, remembered for this tab through the trip to
   * MitID as the two-step reset below is. The answer goes back to that page.
   */
  const [erhverv] = useState(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get("formaal") === ERHVERV_PURPOSE) {
      markErhverv(true);
      return true;
    }
    if (!params.has("code") && !params.has("error")) {
      markErhverv(false);
      return false;
    }
    return erhvervUnderWay();
  });

  /**
   * A TWO-STEP RESET (OSO-2225, spec D7.2), not a verification: started from
   * the two-step screen with `?formaal=nulstil-totrin`, remembered for this
   * tab through the trip to MitID. A visit that starts without it is a
   * verification, and forgets any reset that was abandoned.
   */
  const [resetting] = useState(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get("formaal") === MITID_RESET_PURPOSE) {
      markMitidReset(true);
      return true;
    }
    if (!params.has("code") && !params.has("error")) {
      markMitidReset(false);
      return false;
    }
    return mitidResetUnderWay();
  });

  // Preserve returnTo through the OAuth redirect via sessionStorage.
  // On the initial visit (?return=...) we save it; on the callback (?code=...)
  // the search param is gone so we read it back from sessionStorage.
  const [returnTo] = useState(() => {
    if (typeof window === "undefined") return "/feed";
    /**
     * `?return=` IS WHATEVER THE LINK SAID, and it becomes the "Fortsæt" and
     * "Afbryd" links: only a path on this site is kept (`safeRedirect`: one
     * leading `/`, same origin once parsed), anything else is the feed. The
     * stored copy goes through it too; storage is no more ours than the URL.
     */
    const fromSearch = new URLSearchParams(window.location.search).get("return");
    if (fromSearch) {
      const safe = safeRedirect(fromSearch);
      sessionStorage.setItem("mitid_return", safe);
      return safe;
    }
    return safeRedirect(sessionStorage.getItem("mitid_return"));
  });

  function onVerified(verified: Awaited<ReturnType<typeof verifyIdentity>>) {
    // OSO-1577: what being verified just ran, the joins and the launch page's community that were kept.
    setCompleted(verified.completed ?? null);
    sessionStorage.removeItem("mitid_return");
    /**
     * `["v1","user"]` — the key EVERY read of `GET /users/{id}` uses:
     * `ProfileClient`, `ProfileCompletionNudge` and
     * /indstillinger/verificering. This said `["v1","profile"]`, which
     * after the last of those three moved onto the shared key matches
     * nothing at all — so the one moment the badge changes would have
     * dropped no cached profile.
     */
    queryClient.invalidateQueries({ queryKey: ["v1", "user"] });
    queryClient.invalidateQueries({ queryKey: meKey });
    // New memberships: the group documents and "Mine grupper" say so.
    if (verified.completed?.conversationJoins?.length) queryClient.invalidateQueries({ queryKey: conversationsKey });
    if (verified.completed?.joins.length || verified.completed?.createdGroups.length) {
      queryClient.invalidateQueries({ queryKey: ["v1", "group"] });
      queryClient.invalidateQueries({ queryKey: MY_GROUPS_KEY });
    }
    setStatus("success");
  }

  useEffect(() => {
    if (result) return;
    const hasCode = new URLSearchParams(window.location.search).has("code");
    if (hasCode) return;
    if (erhverv) {
      loginWithRedirect({ acrValues: "urn:grn:authn:dk:mitid:business" });
      return;
    }
    const acrValues = "urn:grn:authn:dk:mitid:substantial";
    if (!resetting) {
      loginWithRedirect({ acrValues });
      return;
    }
    /**
     * A RESET'S LOGIN CARRIES THE SESSION'S NONCE: `POST
     * /two-step/mitid-reset` refuses an id token without it. The SDK puts a
     * per-call `nonce` into the authorize request as it is (the provider's
     * prop, when set, wins over it; it neither makes one nor checks the token
     * for it), so nothing is kept for the way back.
     */
    mitidResetNonce()
      .then((nonce) => loginWithRedirect({ acrValues, nonce }))
      .catch((err: unknown) => setResetOutcome({ kind: isThetaError(err, "conflict") ? "notPossible" : "failed" }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!result) return;

    if (!("id_token" in result)) {
      // A MitID abort arrives as `access_denied` with the reason in the
      // description (Criipto's OAuth2Error), so the description is read first.
      // Prod also sends it as "User cancelled" (THETA-APP-S, 2026-10-06).
      const { error, error_description } = result as { error?: unknown; error_description?: unknown };
      const reason =
        error_description === "user_aborted" || error_description === "User cancelled" || error === "user_aborted"
          ? "user_aborted"
          : error !== undefined
            ? String(error)
            : "auth_failed";
      // TODO: this OIDC result handling is a state machine that wants modelling as
      // one reducer rather than status/errorReason set from an effect. Left as-is
      // deliberately: it's the live MitID login path and has no test coverage yet.
      if (resetting) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setResetOutcome({ kind: "failed" });
        return;
      }
      if (erhverv) markErhverv(false);
      setErrorReason(reason);
      setStatus("error");
      return;
    }

    if (result.id_token && erhverv) {
      erhvervLogin(result.id_token)
        .then((login) => {
          markErhverv(false);
          keepErhvervLogin(login);
          window.location.replace(ORGANISATIONS_PATH);
        })
        .catch((err: unknown) => {
          markErhverv(false);
          // 403/422: not granted, not verified, a private login; the server's sentence says which.
          if (isThetaError(err) && (err.status === 403 || err.status === 422)) setErrorDetail(err.message);
          setErrorReason(isThetaError(err) ? err.code : "internalError");
          setStatus("error");
        });
      return;
    }

    if (result.id_token && resetting) {
      /** A full session now: what was read as pending is read again, and a kept redeem is pressed again by hand. */
      const signedIn = (kind: "reset" | "alreadyOff") => {
        markMitidReset(false);
        sessionStorage.removeItem("mitid_return");
        forgetResume();
        void queryClient.invalidateQueries({ queryKey: meKey });
        setResetOutcome({ kind });
      };
      resetTwoStepWithMitid(result.id_token)
        .then(() => signedIn("reset"))
        .catch(async (err: unknown) => {
          // 422: not this account's MitID, or one that cannot be checked; the server's sentence says which.
          if (isThetaError(err) && err.status === 422) return setResetOutcome({ kind: "refused", message: err.message });
          if (isThetaError(err, "conflict")) {
            // Two 409s: no MitID on the account ("Kontakt os"), or no two-step left to reset (signed in already).
            const now = await fetchTwoStep().catch(() => null);
            return now && !now.enabled ? signedIn("alreadyOff") : setResetOutcome({ kind: "notPossible" });
          }
          setResetOutcome({ kind: "failed" });
        });
      return;
    }

    if (result.id_token) {
      /**
       * THE FIELD IS `idToken` AND THE ROUTE IS `POST
       * /me/identity-verification`. The backend verifies the broker's RS256
       * token against its JWKS with the algorithm taken from OUR list and
       * never from the token, and stores an HMAC of `sub` — the CPR itself is
       * never stored, which is how one identity can be stopped from backing
       * two accounts without the service ever holding the identifier.
       */
      verifyIdentity(result.id_token)
        .then(onVerified)
        .catch((err: unknown) => {
          /**
           * D5 KILLED THE MACHINE-CODE ERROR BODY the legacy endpoint had
           * (quirk A5) — `{error: "already_verified"}` parsed back out of a
           * `Response`. Every endpoint carries a code from the closed
           * vocabulary now, so this is `isThetaError`, never a string match on
           * a message.
           */
          // OSO-1606: the MitID verifies another account, and may be moved here.
          if (isThetaError(err, "cprAlreadyBound") && err.takeover) {
            setTakeover(err.takeover);
            setStatus("takeover");
            return;
          }
          setErrorReason(isThetaError(err) ? err.code : "internalError");
          setStatus("error");
        });
    }
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = () => {
    if (!takeover || moving) return;
    setMoving(true);
    takeOverIdentityVerification(takeover.token)
      .then(onVerified)
      .catch((err: unknown) => {
        // An offer that ran out (ten minutes) is "try again": MitID once more makes a new one.
        setErrorReason(isThetaError(err) ? err.code : "internalError");
        setStatus("error");
      })
      .finally(() => setMoving(false));
  };

  if (resetOutcome) return <TwoStepResetState outcome={resetOutcome} returnTo={returnTo} />;
  if (status === "takeover" && takeover) {
    return <TakeoverState maskedEmail={takeover.maskedEmail} moving={moving} onMove={move} returnTo={returnTo} />;
  }
  if (status === "success") return <SuccessState returnTo={returnTo} completed={completed} />;
  if (status === "error") {
    return <ErrorState reason={errorReason} detail={errorDetail} returnTo={erhverv ? ORGANISATIONS_PATH : returnTo} />;
  }
  return <LoadingState />;
}

function SuccessState({ returnTo, completed }: { returnTo: string; completed: VerificationCompleted | null }) {
  const t = useT(m);
  const tg = useT(gate);
  const ti = useT(dmInvite);
  /**
   * WHERE THEY WERE GOING (OSO-1577). A community kept from the launch page
   * now exists: on to its "inviter" view, as creating it would have gone.
   * Otherwise back where MitID was started, which for a kept join is the
   * group's own page.
   */
  const created = completed?.createdGroups ?? [];
  const joined = (completed?.joins ?? []).filter((j) => j.status === "active");
  const requested = (completed?.joins ?? []).filter((j) => j.status === "pending");
  // OSO-1713 (D18): a seat an invitation link kept is taken now, and the chat is where they were going.
  const chats = completed?.conversationJoins ?? [];
  const continueHref = created[0]
    ? shareViewPath(created[0].slug)
    : chats[0]
      ? `/beskeder/${chats[0].conversation.id}`
      : returnTo.includes("?")
      ? `${returnTo}&mitid=verified`
      : `${returnTo}?mitid=verified`;
  const outcomes: [string, { id: number; name: string }[]][] = [
    [tg.createdGroups, created],
    [tg.joinedGroups, joined.map((j) => j.group)],
    [tg.requestedGroups, requested.map((j) => j.group)],
    [ti.joinedConversations, chats.map((c) => ({ id: c.conversation.id, name: c.conversation.name ?? ti.aGroupChat }))],
  ];

  return (
    <div className="space-y-6">
      <div className="w-16 h-16 rounded-full bg-havgroen-100 dark:bg-havgroen-800/30 flex items-center justify-center mx-auto">
        <svg className="w-8 h-8 text-havgroen-500 dark:text-havgroen-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <div className="space-y-1">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
          {t.verified}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t.verifiedIntro}
        </p>
        {outcomes.map(
          ([label, groups]) =>
            groups.length > 0 && (
              <p key={label} className="text-sm text-foreground">
                {label} <strong>{groups.map((g) => g.name).join(", ")}</strong>
              </p>
            ),
        )}
      </div>
      <Link
        href={continueHref}
        className="block w-full bg-[#0060e6] hover:bg-[#0050c8] text-white rounded-lg py-2.5 text-sm font-medium transition-colors"
      >
        {t.continue}
      </Link>
    </div>
  );
}

/**
 * OSO-1606: THE MITID VERIFIES ANOTHER ACCOUNT. The person has just proved
 * they hold it, so they may move the verification to this account. Only a
 * masked address of the other account is shown, never its name or profile:
 * MitID proves the credential, not whose hands it is in.
 */
function TakeoverState({ maskedEmail, moving, onMove, returnTo }: { maskedEmail: string; moving: boolean; onMove: () => void; returnTo: string }) {
  const t = useT(m);
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">{t.takeoverTitle}</h1>
        <p className="text-sm text-foreground">{t.takeoverBody(maskedEmail)}</p>
        <p className="text-sm text-muted-foreground">{t.takeoverConsequence}</p>
      </div>
      <div className="flex flex-col gap-2">
        <button
          onClick={onMove}
          disabled={moving}
          className="w-full bg-[#0060e6] hover:bg-[#0050c8] disabled:opacity-60 text-white rounded-lg py-2.5 text-sm font-medium transition-colors"
        >
          {moving ? t.takeoverMoving : t.takeoverConfirm}
        </button>
        <Link
          href={returnTo}
          className="block w-full text-center text-sm text-muted-foreground hover:text-gray-700 dark:hover:text-gray-200 py-2"
        >
          {t.abort}
        </Link>
      </div>
      {/* The other way round: keep the old account. Its address cannot move here while this account holds it. */}
      <div className="space-y-2 border-t border-border pt-4 text-sm text-muted-foreground">
        <p>{t.takeoverOtherAccount}</p>
        <p>{t.takeoverOtherEmail}</p>
      </div>
    </div>
  );
}

/**
 * The sentence for each refusal this flow can produce.
 *
 * KEYED ON THE PROBLEM CODE, not on a message. `cprAlreadyBound` is the only
 * one that says anything about another account, and it is the one case a user
 * genuinely has to act on. Re-verifying an identity already bound to YOURSELF
 * SUCCEEDS — deliberately, so a phone retrying a request it never saw the
 * answer to is not told it failed — so there is no "already verified" arm any
 * more; that path now reaches `SuccessState`.
 *
 * `user_aborted` is not a problem code: it is the BROKER's own reason, which
 * arrives on the OIDC result before any request is made, and is kept as a key
 * of its own. So are `server_error` and `temporarily_unavailable`: MitID's
 * own client did not load ("The MitID core client could not be loaded",
 * THETA-APP-S, 2026-11-01). Idura says that happens now and then in
 * production and trying again almost always works (OSO-1265), so the member
 * is told that rather than "uventet fejl". Still reported: a burst of them
 * is how a MitID outage would show.
 */
type BrokerReason = "user_aborted" | "server_error" | "temporarily_unavailable";
const VERIFY_MESSAGES: Partial<Record<ProblemCode | BrokerReason, Exclude<keyof (typeof m)["da"], "takeoverBody">>> = {
  cprAlreadyBound: "cprAlreadyBound",
  validationFailed: "notConfirmed",
  badRequest: "notConfirmed",
  unauthenticated: "signInFirst",
  rateLimited: "rateLimited",
  user_aborted: "aborted",
  server_error: "mitidUnavailable",
  temporarily_unavailable: "mitidUnavailable",
};

const MEMBER_REASONS = new Set(["user_aborted", "cprAlreadyBound", "rateLimited"]);
const KNOWN_REASONS = new Set([
  // Ours: problem codes this flow can meet, and the SDK's non-OAuth failure.
  "validationFailed", "badRequest", "unauthenticated", "integrationNotConfigured", "internalError", "auth_failed",
  // The broker's: RFC 6749 §4.1.2.1 authorization errors.
  "invalid_request", "unauthorized_client", "access_denied", "unsupported_response_type",
  "invalid_scope", "server_error", "temporarily_unavailable",
]);

function ErrorState({ reason, detail, returnTo }: { reason: string | null; detail?: string | null; returnTo: string }) {
  const t = useT(m);
  const key = VERIFY_MESSAGES[(reason ?? "") as ProblemCode | BrokerReason];
  const message = detail ?? (key ? t[key] : t.unexpected);

  // Every unexpected failure reaches Sentry, tagged with why — not the
  // member's own situations (an abort, an identity on another account, too
  // many tries). The tag is a known code or "other": `?error=` is in the URL,
  // and a URL must not be able to mint tag values.
  useEffect(() => {
    if (reason && MEMBER_REASONS.has(reason)) return;
    Sentry.captureMessage("MitID verification failed", {
      level: "error",
      tags: { mitid_reason: reason && KNOWN_REASONS.has(reason) ? reason : "other" },
    });
  }, [reason]);

  return (
    <div className="space-y-6">
      <div className="w-16 h-16 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mx-auto">
        <svg className="w-8 h-8 text-destructive" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </div>
      <div className="space-y-1">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
          {t.failed}
        </h1>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      <div className="flex flex-col gap-2">
        <button
          onClick={() => { window.location.href = window.location.pathname; }}
          className="w-full bg-[#0060e6] hover:bg-[#0050c8] text-white rounded-lg py-2.5 text-sm font-medium transition-colors"
        >
          {t.tryAgain}
        </button>
        <Link
          href={returnTo}
          className="block w-full text-center text-sm text-muted-foreground hover:text-gray-700 dark:hover:text-gray-200 py-2"
        >
          {t.abort}
        </Link>
      </div>
    </div>
  );
}

function VerificationShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-ground flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="bg-surface rounded-2xl border border-border p-8 shadow-sm text-center">
          {children}
        </div>
      </div>
    </div>
  );
}

function LoadingState() {
  const t = useT(m);
  return (
    <div className="space-y-4">
      <div className="w-12 h-12 rounded-full border-2 border-[#0060e6] border-t-transparent animate-spin mx-auto" />
      <p className="text-sm text-muted-foreground">
        {t.redirecting}
      </p>
    </div>
  );
}
