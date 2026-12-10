"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { thetaApi } from "@/lib/api/theta";
import { removeIdentityVerification } from "@/lib/api/session";
import { useTitle } from "@/lib/hooks/useTitle";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { MitidButton } from "@/components/MitidButton";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/settingsVerification";
import { SettingsPage } from "@/components/SettingsSidebar";
import { MembershipSettings } from "@/components/interop/MembershipSettings";
import { Fold } from "@/components/ui/Fold";
import { VerificationRequestForm, formatDay, formatRuleDate } from "@/components/VerificationSheet";
import { VerificationData, VerificationWhy } from "@/components/VerificationWhy";
import { useCompleteHeld, useMyVerification, useVerificationGate, useWithdrawHeld } from "@/lib/hooks/useVerification";
import gate from "@/lib/i18n/messages/verificationGate";
import dmInvite from "@/lib/i18n/messages/dmInvite";
import explained from "@/lib/i18n/messages/verificationExplained";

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

  /**
   * WHICH FOLD IS OPEN (OSO-1821). "Hvorfor skal jeg verificere mig?" in the
   * sheet and on the launch page lands on `#hvorfor`: that fold opens and is
   * scrolled to, on arrival and when the sheet is used on this page itself
   * (it sets the hash, so `hashchange` says so).
   */
  const [open, setOpen] = useState<Folded | null>(null);
  useEffect(() => {
    const follow = () => {
      if (window.location.hash !== "#hvorfor") return;
      setOpen("why");
      requestAnimationFrame(() => document.getElementById("hvorfor")?.scrollIntoView());
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [isLoading]);
  const toggle = (fold: Folded) => setOpen((now) => (now === fold ? null : fold));

  // The sheet's own sentences (OSO-1821), so the page and the sheet say the same thing.
  const why =
    rule?.requiredFrom && !rule.enforced ? tg.sheetWhyAnnounced(formatRuleDate(rule.requiredFrom, locale)) : tg.sheetWhy;

  return (
    <SettingsPage path="/indstillinger/verificering" ready={!isLoading}>
      <div className="space-y-2">
        <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-6">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t.mitidHeading}
          </h3>

          {isVerified || thetaVerifiedAt ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <span className="shrink-0 size-9 flex items-center justify-center rounded-full border border-success bg-success text-success-foreground">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </span>
                <div className="min-w-0 text-success-muted-foreground">
                  <p className="text-sm font-semibold">{isVerified ? t.verified : tg.verifiedByTheta}</p>
                  <p className="text-xs">
                    {isVerified
                      ? `${t.confirmedWithMitid} · ${new Date(verifiedAt!).toLocaleDateString(INTL_TAG[locale], {
                          day: "numeric",
                          month: "long",
                          year: "numeric",
                        })}`
                      : tg.confirmedByTheta(formatDay(thetaVerifiedAt!, locale))}
                  </p>
                </div>
              </div>
              <div className="space-y-5 text-sm text-muted-foreground">
                <p>{isVerified ? t.badgeExplained : tg.byThetaExplained}</p>
                <p>{t.canTakePart}</p>
              </div>

              {isVerified ? (
                <div className="border-t border-border pt-4 space-y-2">
                  <p className="text-sm text-muted-foreground">{t.removeExplained}</p>
                  {removal.isError && <p className="text-sm text-destructive">{t.removeFailed}</p>}
                  <Button variant="outline" onClick={() => setConfirmingRemoval(true)} disabled={removal.isPending}>
                    {t.remove}
                  </Button>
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
              ) : (
                // Verified by Theta: MitID may still be added, and then the badge says MitID.
                me && (
                  <div className="max-w-xs">
                    <MitidButton returnTo={`/profil/${me.id}?mitid=verified`} />
                  </div>
                )
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <span className="shrink-0 size-9 flex items-center justify-center rounded-full border border-warning bg-warning-muted text-warning-muted-foreground">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  </svg>
                </span>
                <p className="text-sm font-semibold text-warning-muted-foreground">{t.notVerified}</p>
              </div>
              <h4 className="text-xl font-semibold text-foreground">{tg.sheetTitle}</h4>
              <div className="space-y-5 text-sm text-muted-foreground">
                <p>{why}</p>
                <p>{tg.sheetMitidHint}</p>
                <p>{tg.mitidPromise}</p>
              </div>
              {me && (
                <div className="max-w-xs">
                  <MitidButton returnTo={`/profil/${me.id}?mitid=verified`} />
                </div>
              )}
            </div>
          )}
        </div>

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
          <FoldCard label={tg.noMitid} open={open === "meeting"} onToggle={() => toggle("meeting")}>
            <VerificationRequestForm />
          </FoldCard>
        )}
        {/* Why we ask, and what we keep: every sentence a promise about the code (see the messages file). */}
        <FoldCard id="hvorfor" label={tg.whyLink} open={open === "why"} onToggle={() => toggle("why")}>
          <VerificationWhy />
        </FoldCard>
        <FoldCard label={te.dataHeading} open={open === "data"} onToggle={() => toggle("data")}>
          <VerificationData />
        </FoldCard>
      </div>

      {/* Contracts §6: memberships confirmed by an organisation. Draws
          nothing on an instance with no verification providers. */}
      <MembershipSettings />
    </SettingsPage>
  );
}

type Folded = "meeting" | "why" | "data";

/**
 * A CARD THAT FOLDS OUT (OSO-1821): the row is the button, its text the
 * question, and the answer slides open under it (`ui/Fold`, shut and out of
 * the tab order while closed).
 */
function FoldCard({
  id,
  label,
  open,
  onToggle,
  children,
}: {
  id?: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const panel = useId();
  return (
    <div id={id} className="scroll-mt-24 bg-surface rounded-2xl border border-border shadow-sm">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={onToggle}
          className="flex w-full items-center gap-4 rounded-2xl p-6 text-left text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1">{label}</span>
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={`shrink-0 text-foreground transition-transform duration-300 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </h3>
      <Fold open={open}>
        <span id={panel} className="block px-6 pb-6">
          {children}
        </span>
      </Fold>
    </div>
  );
}
