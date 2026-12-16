"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { thetaApi } from "@/lib/api/theta";
import { useTitle } from "@/lib/hooks/useTitle";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { MitidChoice } from "@/components/MitidChoice";
import { Button } from "@/components/ui/Button";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settingsVerification";
import { SettingsPage } from "@/components/SettingsSidebar";
import { MembershipSettings } from "@/components/interop/MembershipSettings";
import { VerificationRequestForm, formatDay, formatRuleDate } from "@/components/VerificationSheet";
import { VerificationData, VerificationWhy } from "@/components/VerificationWhy";
import { useCompleteHeld, useMyVerification, useVerificationGate, useWithdrawHeld } from "@/lib/hooks/useVerification";
import gate from "@/lib/i18n/messages/verificationGate";
import dmInvite from "@/lib/i18n/messages/dmInvite";
import explained from "@/lib/i18n/messages/verificationExplained";
import vouchMessages from "@/lib/i18n/messages/organisationVouches";
import { VerifiedNameSection } from "./VerifiedNameSection";

export default function VerificeringPage() {
  const t = useT(m);
  const locale = useLocale();
  useTitle(t.title);
  const { data: me, isLoading: userLoading } = useMe();

  /**
   * BY ID, which is the only way to address a profile (O-21a). `verified_at`
   * became `mitIdVerifiedAt` — the field says which scheme verified it, since
   * MitID is not the only thing that could.
   *
   * ON THE SAME KEY AS EVERY OTHER READ OF THIS DOCUMENT. This was
   * `["v1","profile", id]` while `ProfileClient` and `MitidVerificationBanner`
   * key the IDENTICAL `GET /users/{id}` as `["v1","user", id]` — a second
   * cache entry that nothing in the tree invalidates. Verifying with MitID
   * lands on /profil/<id>?mitid=verified, which drops `["v1","user", id]`;
   * this page then went on serving its own stale copy for the global 60s
   * `staleTime` and told a verified account "Ikke verificeret endnu", having
   * issued a duplicate request for a document already in cache.
   */
  const { data: profile, isLoading: profileLoading } = useQuery({
    queryKey: ["v1", "user", me?.id],
    queryFn: () => thetaApi.user(me!.id),
    enabled: !!me,
    // A 404 here is a REAL ANSWER (D7), not a transport failure worth retrying.
    retry: retryUnlessRefused,
  });

  const isLoading = userLoading || (!!me && profileLoading);
  const verifiedAt = profile?.mitIdVerifiedAt ?? null;
  const isVerified = !!verifiedAt;
  /**
   * OSO-1577: verified by Theta in a meeting, for somebody without MitID. MitID
   * wins when a person has both, so this only shows without it.
   */
  const thetaVerifiedAt = profile?.thetaVerifiedAt ?? null;
  const tg = useT(gate);
  const tv = useT(vouchMessages);
  const vouchedNames = (me?.vouchedBy ?? []).map((o) => o.name).join(", ");
  const te = useT(explained);
  const { verification: rule } = useVerificationGate();
  /**
   * The open meeting request, and what is kept until they are verified. ONLY
   * ONCE VERIFICATION HAS A DATE: with none set this page is the page it was
   * before, with no request form and no extra read.
   */
  const dated = !!rule?.requiredFrom;
  const { data: mine } = useMyVerification(!!me && dated);
  const heldJoins = mine?.heldJoins ?? [];
  const heldGroups = mine?.heldGroupCreations ?? [];
  // OSO-1713: seats in group conversations, kept by an invitation link.
  const heldChats = mine?.heldConversationJoins ?? [];
  const ti = useT(dmInvite);
  // Verified, and something is still kept: the first run was interrupted. Once.
  const { mutate: completeHeld } = useCompleteHeld();
  const stillHeld = !!mine?.isVerified && heldJoins.length + heldGroups.length + heldChats.length > 0;
  const withdraw = useWithdrawHeld();
  const retried = useRef(false);
  useEffect(() => {
    if (!stillHeld || retried.current) return;
    retried.current = true;
    completeHeld();
  }, [stillHeld, completeHeld]);

  return (
    <SettingsPage path="/indstillinger/verificering" ready={!isLoading}>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        {isVerified ? (
          // As Figma's "1a · Slået fra · verificeret med MitID" (PR #203).
          <div className="space-y-4">
            <p className="flex items-center gap-2 text-base font-semibold text-success-muted-foreground">
              <ShieldCheckIcon />
              {t.confirmedWithMitid}
            </p>
            <p className="text-sm text-muted-foreground">{t.badgeExplained}</p>
            {/* A MitID never moves between accounts by itself (drizzle/0201); support moves it. */}
            <p className="border-t border-border pt-4 text-sm text-muted-foreground">{t.moveViaSupport}</p>
          </div>
        ) : thetaVerifiedAt ? (
          <div className="space-y-4">
            <div>
              <p className="flex items-center gap-2 text-base font-semibold text-success-muted-foreground">
                <ShieldCheckIcon />
                {tg.verifiedByTheta}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">{tg.confirmedByTheta(formatDay(thetaVerifiedAt, locale))}</p>
            </div>
            <p className="text-sm text-muted-foreground">{tg.byThetaExplained}</p>
            {me && (
              <MitidChoice returnTo={`/profil/${me.id}?mitid=verified`} />
            )}
          </div>
        ) : (
          // Not verified, as Figma's "2e · Med navn eller uden navn" (PR #203).
          <div className="space-y-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-warning-muted-foreground">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
              {/* Vouched for: say by whom (as the profile's badge does), not "not verified". */}
              {vouchedNames ? tv.vouchedBy(vouchedNames) : t.notVerified}
            </p>
            <h2 className="text-xl font-semibold text-foreground">{t.notVerifiedTitle}</h2>
            {/* OSO-1577: once verification has a date, what it means for them. */}
            {/* Vouched for by an organisation (drizzle/0217): verified in its groups, not elsewhere. */}
            {vouchedNames && <p className="text-sm text-foreground">{tv.settingsLine(vouchedNames)}</p>}
            {!vouchedNames && (rule?.enforced || rule?.requiredFrom) && (
              <p className="text-sm text-warning-muted-foreground">
                {rule.enforced ? tg.enforcedBody : tg.announcedBody(formatRuleDate(rule.requiredFrom!, locale))}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {t.intro}{" "}
              <a href="#hvorfor" className="text-primary hover:underline">{t.introMore}</a>
            </p>
            {me && <MitidChoice returnTo={`/profil/${me.id}?mitid=verified`} />}
          </div>
        )}
      </div>

      {/* Tier 2, "Navn bekræftet": for a verified person only. */}
      {!isLoading && me && (isVerified || thetaVerifiedAt) && (
        <VerifiedNameSection method={isVerified ? "mitid" : "theta"} />
      )}

      {(heldJoins.length > 0 || heldGroups.length > 0 || heldChats.length > 0) && (
        <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{tg.heldHeading}</h3>
          {/* Fortryd: so being verified later does not do what they no longer want. */}
          {withdraw.isError && <p role="alert" className="text-sm text-destructive">{tg.withdrawFailed}</p>}
          {heldJoins.length > 0 && (
            <div>
              <p className="text-sm text-muted-foreground">{tg.heldJoinsIntro}</p>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {heldJoins.map((h) => (
                  <li key={h.group.id}>
                    <Link href={`/grupper/${h.group.slug}`} className="text-primary hover:underline">
                      {h.group.name}
                    </Link>{" "}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={tg.withdrawJoin(h.group.name)}
                      disabled={withdraw.isPending}
                      onClick={() => withdraw.mutate({ join: h.group.slug })}
                    >
                      {tg.withdraw}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {heldChats.length > 0 && (
            <div>
              <p className="text-sm text-muted-foreground">{ti.heldConversationsIntro}</p>
              <ul className="mt-1 list-disc pl-5 text-sm text-foreground">
                {heldChats.map((h) => (
                  <li key={h.conversation.id}>
                    {h.conversation.name ?? ti.aGroupChat}{" "}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={ti.withdrawConversation(h.conversation.name ?? ti.aGroupChat)}
                      disabled={withdraw.isPending}
                      onClick={() => withdraw.mutate({ conversationJoin: h.conversation.id })}
                    >
                      {tg.withdraw}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {heldGroups.length > 0 && (
            <div>
              <p className="text-sm text-muted-foreground">{tg.heldGroupsIntro}</p>
              <ul className="mt-1 list-disc pl-5 text-sm text-foreground">
                {heldGroups.map((g) => (
                  <li key={g.id}>
                    {g.groupName}{" "}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={tg.withdrawGroup(g.groupName)}
                      disabled={withdraw.isPending}
                      onClick={() => withdraw.mutate({ groupCreation: g.id })}
                    >
                      {tg.withdraw}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* The meeting with Theta, for somebody without MitID: the request, or that it is sent. */}
      {dated && !isLoading && me && !isVerified && !thetaVerifiedAt && (
        <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">{tg.meetingHeading}</h3>
          <VerificationRequestForm />
        </div>
      )}

      {/* Contracts §6: memberships confirmed by an organisation. Draws
          nothing on an instance with no verification providers. */}
      <MembershipSettings />

      {/* Why we ask, and what we keep: every sentence a promise about the code (see the messages file). */}
      <div
        id="hvorfor"
        // The banner's "Hvorfor skal jeg verificere mig?" lands here. The box is
        // drawn after the page has its data, so the browser's own jump to the
        // hash has already missed it: jump when it arrives.
        ref={(el) => {
          if (el && window.location.hash === "#hvorfor") el.scrollIntoView();
        }}
        className="scroll-mt-24 bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">{te.whyHeading}</h3>
        <VerificationWhy />
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">{te.dataHeading}</h3>
        <VerificationData />
      </div>
    </SettingsPage>
  );
}

/** Lucide `shield-check` (ISC): verified, beside "Bekræftet med MitID". */
function ShieldCheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}
