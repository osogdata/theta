"use client";

import { useEffect, useId, useRef, useState } from "react";
import { isThetaError, type Group } from "@theta/api-client";
import { errorText } from "@/lib/errors";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useUpdateGroup } from "@/lib/hooks/useGroups";
import { useRouter } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import { useInviteLink, useResendInvite, useRevokeInvite, useV1Invites } from "@/lib/hooks/useInvites";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { personNameIn } from "@/app/beskeder/participants";
import { choiceCard } from "@/app/grupper/opret/parts";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/groupsAdmin2";
import { AdminPage } from "@/components/GroupAdminFrame";
import { InvitePerson, OpenInviteLink } from "@/components/GroupInvite";
import { OrganisationAdmins } from "@/components/OrganisationAdmins";
import { Badge } from "@/components/ui/Badge";
import { Notice } from "@/components/ui/Notice";

/**
 * THE INVITE LIST NO LONGER CARRIES A CREDENTIAL
 *
 * `GET /theta/groups/:id/invites` returned `invite_url` on every row — a
 * working join token, for every outstanding invitation, in the body of a page
 * an admin leaves open. A9 removed it: the list carries no token and no URL,
 * and "Kopiér link" is `POST /invites/{id}/link`, which mints ONE link for ONE
 * invitation when somebody actually asks. The result is used and dropped; it is
 * never stored in state, in the query cache, or in the DOM.
 *
 * The create call also stopped being two shapes: `{success, existing_user,
 * invite}` is one `Invite`, and `invite.user` is non-null when the address
 * already has an account.
 *
 * ONE FIELD, TWO ROADS IN (OSO-441)
 *
 * "Invitationer til en gruppe skal enten fungere ved at man kan skrive en
 * email … eller ved at man skriver display navnet på en bruger man deler
 * gruppe med." So the address input is gone and the field is the SAME picker
 * that starts a DM (`app/beskeder/ParticipantPicker`) — one control, searching
 * the people you share a group with, with the typed address offered underneath
 * as the fallback for somebody the platform has never heard of.
 *
 * IT IS THE PICKER AND NOT A COPY OF IT. The search behind it is
 * `?messageableBy=me`, which is the shared-group scope itself — so the list
 * cannot offer a person the invite would then be refused for, and nothing here
 * re-derives who may be found.
 *
 * PICKING SENDS. There is no chip and no second button: the picker's value is
 * held empty, so a click (or Enter) on either kind of row is the whole
 * gesture, and the outcome is named in the status line under the field. An
 * invitation is revocable and listed below, which is what makes a one-click
 * send an honest simplification rather than a missing confirmation step.
 *
 * THE OPEN LINK, AND THE MISSING REVOKE (OSO-409)
 *
 * TWO WAYS TO LET SOMEBODY IN, and they answer different questions. An
 * invitation names a person; the OPEN LINK names nobody and is meant to be
 * posted — in a group chat, a newsletter, on a poster. One live link per
 * group, revocable, and the URL is minted on click exactly as an invitation's
 * is, because this token is NOT spent by being used: a copy of it anywhere is
 * a standing door into the group until somebody revokes it.
 *
 * `DELETE /invites/{id}` has existed since the port with nothing in front of
 * it — an address invited by mistake stayed invited for good — so "Slet" is
 * here too. Both destructive actions go through `ConfirmDialog`; neither is
 * undoable, and re-inviting is not the same as never having invited.
 *
 * THREE CARDS SINCE 2026-12-03: the open link, inviting a person with the
 * invitations sent under it, and — for a private or hidden group — who may
 * invite. The first two are `components/GroupInvite.tsx`; the open link is
 * also Del gruppen's "Inviter til gruppen" dialog, for everybody the group
 * lets invite.
 *
 * "SLET" AND NOT "TILBAGEKALD". The dialog's own cancel button says
 * "Annullér", so a confirm button reading "Annullér" would be two buttons
 * with one name meaning opposite things — and "tilbagekald" is stiff Danish
 * for what is, to the person doing it, deleting a link.
 *
 * THE ADDRESS IS THE SERVER'S TO DISCLOSE. `Invite.email` is `null` for every
 * invitation that names an account, so the list below shows the PERSON for
 * those rows — see the note on `InviteSchema.email` in the backend for why
 * echoing a resolved address back would turn this screen into an address book.
 */

export function InvitationsBody({ slug }: { slug: string }) {
  const t = useT(m);
  const { data: group, isLoading } = useV1Group(slug);
  const router = useRouter();
  useTitle(group ? t.invitationsTitle(group.name) : undefined);

  // Invitations are ADMIN-only; everyone below gets the same 404 a group that
  // does not exist gives (D7), so the page is gated on the capability rather
  // than on a role that included moderators the server would refuse.
  const isAdmin = group?.can.administer ?? false;

  useEffect(() => {
    if (!isLoading && group && !isAdmin) {
      router.replace(`/grupper/${slug}`);
    }
  }, [isLoading, group, isAdmin, router, slug]);

  const invitesQuery = useV1Invites(slug, { enabled: isAdmin });

  if (isLoading || !group) return null;
  if (!isAdmin) return null;

  return (
    // The cards come together — they used to come one by one, and "Opret link"
    // stood where a link would land.
    <AdminPage title={t.invitations} ready={!invitesQuery.isLoading}>
      <OpenInviteLink group={group} manage />
      <InvitePerson group={group}>
        <SentInvitations slug={slug} query={invitesQuery} />
      </InvitePerson>
      <OrganisationAdmins group={group} />
      {/* A public group lets every member invite: there is nothing to choose. */}
      {/* Not a members-only sub-group: only its admins invite there, whatever it says. */}
      {group.privacyLevel !== "public_group" && group.audience !== "members_only" && <WhoCanInvite group={group} />}
    </AdminPage>
  );
}

/** AFVENTENDE INVITATIONER: copy one's link, send it again, or delete it. */
function SentInvitations({ slug, query }: { slug: string; query: ReturnType<typeof useV1Invites> }) {
  const locale = useLocale();
  const t = useT(m);
  const invites = query.data?.pages.flatMap((page) => page.items) ?? [];
  /** Keyed, so only the row that was clicked relabels. */
  const inviteCopy = useCopyToClipboard();
  const [resendStatus, setResendStatus] = useState<{ id: number; type: "success" | "error"; message: string } | null>(null);
  const [revoking, setRevoking] = useState<{ id: number; label: string } | null>(null);
  const resendMutation = useResendInvite(slug);
  const linkMutation = useInviteLink();
  const revokeMutation = useRevokeInvite(slug);

  function resend(inviteId: number) {
    setResendStatus(null);
    resendMutation.mutate(inviteId, {
      onSuccess: () => setResendStatus({ id: inviteId, type: "success", message: t.invitationResent }),
      onError: (error) => {
        // One per invitation per minute, staff included — a typed `rateLimited`.
        const message = isThetaError(error, "notFound")
          ? t.invitationNoLongerValid
          : isThetaError(error, "rateLimited")
            ? t.waitBeforeResend
            : t.somethingWentWrong;
        setResendStatus({ id: inviteId, type: "error", message });
      },
    });
  }

  /**
   * The link is fetched WHEN CLICKED and goes straight to the clipboard. It is
   * never held in component state — a token that lives no longer than the call
   * is a token that cannot be re-read from a rendered page.
   */
  function handleCopyLink(inviteId: number) {
    setResendStatus(null);
    linkMutation.mutate(inviteId, {
      onSuccess: async ({ url }) => {
        if (!(await inviteCopy.copy(url, inviteId))) {
          setResendStatus({ id: inviteId, type: "error", message: t.couldNotCopyLink });
        }
      },
      onError: () => setResendStatus({ id: inviteId, type: "error", message: t.couldNotFetchLink }),
    });
  }

  function revoke(inviteId: number) {
    setResendStatus(null);
    revokeMutation.mutate(inviteId, {
      onSuccess: () => setRevoking(null),
      onError: (error) => {
        setRevoking(null);
        setResendStatus({
          id: inviteId,
          type: "error",
          message: isThetaError(error, "notFound") ? t.invitationNoLongerValid : t.couldNotDeleteInvitation,
        });
      },
    });
  }

  if (invites.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-semibold text-subtle-foreground">{t.pendingInvitations}</h3>
      <ul className="flex flex-col gap-1">
        {invites.map((invite) => {
          const isResending = resendMutation.isPending && resendMutation.variables === invite.id;
          const status = resendStatus?.id === invite.id ? resendStatus : null;
          // The PERSON when there is one, the address when there is not — the
          // server has made that choice by sending `email: null` for an account.
          const name = invite.user ? personNameIn(locale)(invite.user) : invite.email;
          return (
            <li
              key={invite.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-2 py-2 pl-2 pr-3"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="flex size-10 shrink-0 items-center justify-center">
                  {invite.user ? (
                    <Avatar url={invite.user.avatar?.small ?? null} name={name ?? ""} size="sm" />
                  ) : (
                    <span className="flex size-8 items-center justify-center rounded-full bg-surface text-foreground" aria-hidden>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m22 2-7 20-4-9-9-4Z" />
                        <path d="M22 2 11 13" />
                      </svg>
                    </span>
                  )}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-muted-foreground">{name}</p>
                  {/* A word or two when it worked; a failure can be the server's whole sentence. */}
                  {status?.type === "success" && <Badge tone="success" className="mt-1">{status.message}</Badge>}
                  {status && status.type !== "success" && (
                    <Notice tone="destructive" className="mt-1 text-xs">{status.message}</Notice>
                  )}
                </div>
              </div>
              <p className="text-right text-xs font-normal text-subtle-foreground">
                {t.sentOn(new Date(invite.createdAt).toLocaleDateString(INTL_TAG[locale]))}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <Button type="button" variant="outline" size="sm" disabled={isResending} onClick={() => resend(invite.id)}>
                  {isResending ? t.sending : t.resend}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={linkMutation.isPending}
                  onClick={() => handleCopyLink(invite.id)}
                >
                  {inviteCopy.statusOf(invite.id) === "copied" ? t.copiedBang : t.copyLink}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRevoking({ id: invite.id, label: name ?? t.theInvitation })}
                >
                  {t.delete}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <button
          type="button"
          onClick={() => query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          className="mt-2 self-start text-sm text-primary hover:underline disabled:opacity-50"
        >
          {query.isFetchingNextPage ? t.loading : t.showMore}
        </button>
      )}

      <ConfirmDialog
        open={revoking !== null}
        title={t.deleteInvitationTitle}
        description={revoking ? t.deleteInvitationDescription(revoking.label) : undefined}
        confirmLabel={t.delete}
        pending={revokeMutation.isPending}
        pendingLabel={t.deleting}
        onConfirm={() => revoking && revoke(revoking.id)}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}

type InvitePolicy = Group["whoCanInvite"];

/**
 * HVEM KAN INVITERE (drizzle/0177) — a private or hidden group only; in a
 * public one every member may. Saved on choosing, like the settings
 * page's switches. "Alle medlemmer" is recommended; "Kun administratorer" is
 * where every group starts, so nobody gains the right without an admin
 * choosing it.
 */
function WhoCanInvite({ group }: { group: Group }) {
  const t = useT(m);
  const name = useId();
  const update = useUpdateGroup(group.slug);
  const [error, setError] = useState<string | null>(null);
  // Shown at once; the group document catches up when the save lands.
  const [chosen, setChosen] = useState<InvitePolicy | null>(null);
  const value = chosen ?? group.whoCanInvite;
  // One save at a time, the last choice winning: arrow keys move through the
  // radios and choose each one, so the radios are never disabled (that would
  // drop the keyboard's focus) and a choice made mid-save waits its turn.
  const queued = useRef<InvitePolicy | null>(null);
  const options: { value: InvitePolicy; label: string; help: string; recommended?: boolean }[] = [
    { value: "members", label: t.inviteByMembers, help: t.inviteByMembersHelp, recommended: true },
    { value: "moderators", label: t.inviteByModerators, help: t.inviteByModeratorsHelp },
    { value: "admins", label: t.inviteByAdmins, help: t.inviteByAdminsHelp },
  ];

  function save(next: InvitePolicy) {
    update.mutate(
      { whoCanInvite: next },
      {
        onSuccess: () => {
          const waiting = queued.current;
          queued.current = null;
          if (waiting && waiting !== next) save(waiting);
          else setChosen(null);
        },
        onError: (e) => {
          queued.current = null;
          setChosen(null);
          setError(errorText(e, t.couldNotSaveInvitePolicy));
        },
      },
    );
  }

  function choose(next: InvitePolicy) {
    setError(null);
    setChosen(next);
    if (update.isPending) queued.current = next;
    else save(next);
  }

  return (
    <fieldset className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5">
      <legend className="sr-only">{t.whoCanInvite}</legend>
      <div aria-hidden className="flex flex-col gap-1">
        <p className="text-base font-semibold text-foreground">{t.whoCanInvite}</p>
        <p className="text-sm font-normal text-subtle-foreground">{t.whoCanInviteHelp}</p>
      </div>
      {/* The cards Synlighed is chosen on (Opret gruppe), so a group's choices look alike. */}
      <div className="space-y-2">
        {options.map((option) => (
          <label key={option.value} className={`flex items-start gap-3 p-3 ${choiceCard(value === option.value)}`}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => choose(option.value)}
              // The system draws the radio in high contrast, its own
              // circle clear on the chosen card's Highlight.
              className="mt-0.5 accent-primary forced-colors:forced-color-adjust-auto"
            />
            <span className="flex flex-col">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                {option.label}
                {option.recommended && <Badge tone="success">{t.recommended}</Badge>}
              </span>
              <span className="text-xs text-muted-foreground">{option.help}</span>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
