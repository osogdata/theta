"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { thetaApi } from "@/lib/api/theta";
import { removeIdentityVerification } from "@/lib/api/session";
import { useTitle } from "@/lib/hooks/useTitle";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { MitidChoice } from "@/components/MitidChoice";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/settingsVerification";
import { SettingsPage } from "@/components/SettingsSidebar";
import { MembershipSettings } from "@/components/interop/MembershipSettings";
import { VerificationRequestForm, formatDay, formatRuleDate } from "@/components/VerificationSheet";
import { VerificationData, VerificationWhy } from "@/components/VerificationWhy";
import { useCompleteHeld, useMyVerification, useVerificationGate, useWithdrawHeld } from "@/lib/hooks/useVerification";
import gate from "@/lib/i18n/messages/verificationGate";
import dmInvite from "@/lib/i18n/messages/dmInvite";
import explained from "@/lib/i18n/messages/verificationExplained";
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

  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const queryClient = useQueryClient();

  /**
   * OSO-566 — remove my own verification.
   *
   * INVALIDATES THE SHARED `["v1","user", id]` ENTRY, the one this page reads
   * on purpose (see the comment on the query above): the profile page, the
   * completion nudge and this page all render off it, so the
   * badge has to disappear from all three at once or the next screen the user
   * opens still claims they are verified.
   */
  const removal = useMutation({
    mutationFn: removeIdentityVerification,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["v1", "user", me?.id] });
    },
    /**
     * CLOSED WHICHEVER WAY IT WENT, and `onSettled` rather than `onSuccess`
     * is the whole of that.
     *
     * Closing only on success left a FAILED removal looking like a no-op: the
     * dialog stayed up, its confirm button flipped back from "Fjerner…" to
     * "Fjern verificering", and the error paragraph rendered in the page body
     * BEHIND `Dialog`'s full-screen backdrop — so a 500 or an offline confirm
     * was invisible until the user gave up and pressed Annullér.
     *
     * The alternative was an error slot inside the dialog. `ConfirmDialog` is
     * the app's one "are you sure?" primitive and has no such slot; adding one
     * for a single caller is a change to a shared component to solve a problem
     * that closes instead. The question the dialog asks has been answered
     * either way — what is left is the OUTCOME, and it belongs beside the
     * button that produced it, which is also where the retry is.
     */
    onSettled: () => setConfirmingRemoval(false),
  });

  return (
    <SettingsPage path="/indstillinger/verificering" ready={!isLoading}>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.mitidHeading}
        </h3>

        {isVerified ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-4 rounded-xl bg-success-muted border border-havgroen-200 dark:border-havgroen-700">
              <span className="shrink-0 w-9 h-9 flex items-center justify-center rounded-full border border-success-border bg-success text-success-foreground">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-success-muted-foreground">
                  {t.verified}
                </p>
                <p className="text-xs text-success-muted-foreground mt-0.5">
                  {t.confirmedWithMitid}
                  {verifiedAt && (
                    <>
                      {" "}·{" "}
                      {new Date(verifiedAt).toLocaleDateString(INTL_TAG[locale], {
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                      })}
                    </>
                  )}
                </p>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              {t.badgeExplained}
            </p>

            <div className="border-t border-border pt-4 space-y-2">
              <p className="text-sm text-muted-foreground">
                {t.removeExplained}
              </p>
              {removal.isError && (
                <p className="text-sm text-destructive">
                  {t.removeFailed}
                </p>
              )}
              <Button
                variant="outline"
                onClick={() => setConfirmingRemoval(true)}
                disabled={removal.isPending}
              >
                {t.remove}
              </Button>
            </div>

            <ConfirmDialog
              open={confirmingRemoval}
              title={t.removeConfirmTitle}
              description={t.removeConfirmBody}
              confirmLabel={t.remove}
              pending={removal.isPending}
              pendingLabel={t.removing}
              onConfirm={() => removal.mutate()}
              onCancel={() => setConfirmingRemoval(false)}
            />
          </div>
        ) : thetaVerifiedAt ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-4 rounded-xl bg-success-muted border border-havgroen-200 dark:border-havgroen-700">
              <span className="shrink-0 w-9 h-9 flex items-center justify-center rounded-full border border-success-border bg-success text-success-foreground">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-success-muted-foreground">{tg.verifiedByTheta}</p>
                <p className="text-xs text-success-muted-foreground mt-0.5">
                  {tg.confirmedByTheta(formatDay(thetaVerifiedAt, locale))}
                </p>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">{tg.byThetaExplained}</p>
            {me && (
              <div className="max-w-xs">
                <MitidChoice returnTo={`/profil/${me.id}?mitid=verified`} />
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-4 rounded-xl bg-warning-muted border border-amber-200 dark:border-amber-800">
              <span className="shrink-0 w-9 h-9 flex items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/60 text-warning-muted-foreground">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-warning-muted-foreground">
                  {t.notVerified}
                </p>
                <p className="text-xs text-warning-muted-foreground mt-0.5">
                  {/* OSO-1577: once verification has a date, what it means for them. */}
                  {rule?.enforced
                    ? tg.enforcedBody
                    : rule?.requiredFrom
                      ? tg.announcedBody(formatRuleDate(rule.requiredFrom, locale))
                      : t.notVerifiedHint}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {t.intro}{" "}
                <a href="#hvorfor" className="text-primary hover:underline">{t.introMore}</a>
              </p>

              {me && (
                <div className="pt-2 max-w-xs">
                  <MitidChoice returnTo={`/profil/${me.id}?mitid=verified`} />
                </div>
              )}
            </div>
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
