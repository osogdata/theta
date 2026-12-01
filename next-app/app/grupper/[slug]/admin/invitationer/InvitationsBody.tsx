"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { errorText } from "@/lib/errors";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useRouter } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import {
  useCreateGroupInviteLink,
  useCreateInvite,
  useGroupInviteLink,
  useGroupInviteLinkUrl,
  useInviteLink,
  useResendInvite,
  useRevokeGroupInviteLink,
  useRevokeInvite,
  useV1Invites,
  type InviteTarget,
} from "@/lib/hooks/useInvites";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { ParticipantPicker } from "@/app/beskeder/ParticipantPicker";
import { personNameIn } from "@/app/beskeder/participants";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import qr from "@/lib/i18n/messages/cQr";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/groupsAdmin2";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import { AdminCard } from "@/components/GroupAdminFrame";
import { Badge } from "@/components/ui/Badge";
import { Notice } from "@/components/ui/Notice";

// Loaded on the first press: the QR encoder is not worth carrying on every visit (OSO-1543).
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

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
  const locale = useLocale();
  const t = useT(m);
  const pickerId = useId();
  const { data: group, isLoading } = useV1Group(slug);
  const router = useRouter();
  useTitle(group ? t.invitationsTitle(group.name) : undefined);

  const [inviteStatus, setInviteStatus] = useState<{ type: "success" | "error"; message: string } | null>(null);
  /** OSO-1495 (D9): the last invitation also joins these parents, said under the picker. */
  const [inviteParents, setInviteParents] = useState<string | null>(null);
  const tt = useT(tree);
  /**
   * ONE MACHINE, TWO USES. The per-invite "Kopiér link" is keyed, so only the
   * row that was clicked relabels; the open link's own button is the keyless
   * `status`. Both used to be hand-rolled here, and neither cleared its timer.
   */
  const inviteCopy = useCopyToClipboard();
  const openLink = useCopyToClipboard();
  const [resendStatus, setResendStatus] = useState<{ id: number; type: "success" | "error"; message: string } | null>(null);
  const [revoking, setRevoking] = useState<{ id: number; label: string } | null>(null);
  const [linkStatus, setLinkStatus] = useState<string | null>(null);
  const [revokingLink, setRevokingLink] = useState(false);
  // The link whose QR code is open, by id: when that link goes (deleted in
  // another tab), the dialog goes with it and does not come back for the next one.
  const [qrLinkId, setQrLinkId] = useState<number | null>(null);
  const tq = useT(qr);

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
  const invites = invitesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  const inviteMutation = useCreateInvite(slug);
  const resendMutation = useResendInvite(slug);
  const linkMutation = useInviteLink();
  const revokeMutation = useRevokeInvite(slug);

  const inviteLinkQuery = useGroupInviteLink(slug, { enabled: isAdmin });
  const inviteLink = inviteLinkQuery.data ?? null;
  const createLinkMutation = useCreateGroupInviteLink(slug);
  const revokeLinkMutation = useRevokeGroupInviteLink(slug);
  // Shown, not just copied: an admin cannot decide whether to post a link they
  // are not allowed to look at.
  const linkUrlQuery = useGroupInviteLinkUrl(inviteLink?.id ?? null);
  const linkUrl = linkUrlQuery.data?.url ?? null;

  function sendInvite(target: InviteTarget) {
    setInviteStatus(null);
    setInviteParents(null);
    inviteMutation.mutate(target, {
      onSuccess: (invite) => {
        const parents = (invite.alsoJoins ?? []).map((g) => g.name);
        const who = invite.user ? personNameIn(locale)(invite.user) : (invite.email ?? "");
        if (parents.length > 0) setInviteParents(tt.inviteeAlsoJoins(who, parents));
        setInviteStatus({
          type: "success",
          // ONE shape: `invite.user` is the answer the legacy
          // `existing_user` flag was. It also carries the NAME, which is the
          // only thing worth confirming back when the address is redacted.
          message: invite.user
            ? t.invitationSentTo(personNameIn(locale)(invite.user))
            : t.invitationSent,
        });
      },
      onError: (error) => {
        /**
         * SURFACE THE SERVER'S SENTENCE. Every refusal this route makes is a
         * precise Danish one — "Denne bruger er allerede medlem af gruppen.",
         * "Der er allerede sendt en invitation til denne bruger.", "Kun
         * gruppens administratorer kan invitere." — and the page used to
         * flatten all of them into a guess about the e-mail. The vocabulary is
         * still closed: `isThetaError` is what says the message came from the
         * API and is safe to render.
         */
        setInviteStatus({
          type: "error",
          message: errorText(error, t.somethingWentWrong),
        });
      },
    });
  }

  function resend(inviteId: number) {
    setResendStatus(null);
    resendMutation.mutate(inviteId, {
      onSuccess: () =>
        setResendStatus({ id: inviteId, type: "success", message: t.invitationResent }),
      onError: (error) => {
        // One per invitation per minute, staff included — a breach is a
        // typed `rateLimited`, not a bare 429 somebody has to parse.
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
        // The row's label is the hook's; the inline error says more than a
        // label can, so the boolean is still read here.
        if (!(await inviteCopy.copy(url, inviteId))) {
          setResendStatus({ id: inviteId, type: "error", message: t.couldNotCopyLink });
        }
      },
      onError: () =>
        setResendStatus({ id: inviteId, type: "error", message: t.couldNotFetchLink }),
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
          message: isThetaError(error, "notFound")
            ? t.invitationNoLongerValid
            : t.couldNotDeleteInvitation,
        });
      },
    });
  }

  async function copyInviteLink() {
    if (!linkUrl) return;
    setLinkStatus(null);
    if (!(await openLink.copy(linkUrl))) {
      setLinkStatus(t.couldNotCopyLink);
    }
  }

  function createLink() {
    setLinkStatus(null);
    createLinkMutation.mutate(undefined, {
      // The URL query is keyed on the new link's id, so it fetches itself.
      onError: () => setLinkStatus(t.couldNotCreateLink),
    });
  }

  if (isLoading || !group) return null;
  if (!isAdmin) return null;

  return (
    // The picker, the open link and the invitations sent come together — they
    // used to come one by one, and "Opret link" stood where a link would land.
    <AdminCard title={t.invitations} ready={!inviteLinkQuery.isLoading && !invitesQuery.isLoading}>
      <div className="p-4 space-y-4">
        <div>
          {/* The field's name, not the placeholder (WCAG 2.4.6). */}
          <label htmlFor={pickerId} className="block text-sm font-medium text-foreground mb-1">{t.invitePerson}</label>
          {/* `value` is held EMPTY on purpose: picking is the whole gesture,
              so there is never a chip to clear. See the file header. */}
          <ParticipantPicker
            id={pickerId}
            value={[]}
            onChange={(picked) => {
              const person = picked[0];
              if (person) sendInvite({ userId: person.id });
            }}
            placeholder={t.namePlaceholder}
            // Invited by name only from a shared group: the route refuses anybody else.
            sharedGroupsOnly
            emailOption={{
              label: (email) => t.sendInvitationTo(email),
              onSelect: (email) => sendInvite({ email }),
            }}
          />
          <p className="mt-1 text-xs text-subtle-foreground">
            {t.inviteHelp}
          </p>
        </div>

        {inviteStatus && (
          <Notice tone={inviteStatus.type === "success" ? "success" : "destructive"}>
            {inviteStatus.message}
          </Notice>
        )}
        {inviteParents && <p className="text-sm text-foreground">{inviteParents}</p>}

        <div className="space-y-4">
          {/* ------------------------------------------------ the open link */}
          <div className="rounded-lg border border-border p-3">
            <h2 className="text-sm font-medium text-foreground">{t.openLink}</h2>
            <p className="mt-0.5 text-xs text-subtle-foreground">
              {t.openLinkHelp}
            </p>

            {inviteLink ? (
              <>
                {/* THE LINK ITSELF, not just a button that copies it. Read-only
                    rather than a `<p>`: it is long, it must be selectable by
                    hand on a phone where the clipboard API is unreliable, and an
                    input scrolls its own overflow instead of breaking the row. */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Input
                    readOnly
                    value={linkUrl ?? t.fetchingLink}
                    onFocus={(e) => e.currentTarget.select()}
                    aria-label={t.inviteLinkLabel}
                    className="min-w-0 flex-1 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!linkUrl}
                    onClick={copyInviteLink}
                  >
                    {openLink.status === "copied" ? t.copiedBang : t.copy}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!linkUrl}
                    onClick={() => setQrLinkId(inviteLink.id)}
                  >
                    {tq.open}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRevokingLink(true)}
                  >
                    {t.delete}
                  </Button>
                </div>
                <p className="mt-2 text-xs text-subtle-foreground">
                  {t.joinCount(inviteLink.joinCount)}
                </p>
                {/* OSO-1495 (D9): the parents the link also opens. */}
                {(inviteLink.alsoJoins?.length ?? 0) > 0 && (
                  <p className="mt-1 text-xs text-foreground">{tt.linkAlsoJoins(inviteLink.alsoJoins.map((g) => g.name))}</p>
                )}
              </>
            ) : (
              <div className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={createLinkMutation.isPending}
                  onClick={createLink}
                >
                  {createLinkMutation.isPending ? t.creating : t.createLink}
                </Button>
              </div>
            )}

            {linkStatus && <p className="mt-2 text-xs text-destructive">{linkStatus}</p>}
          </div>

          {invites.length > 0 && (
              <div>
                <h2 className="text-sm font-medium text-foreground mb-2">
                  {t.pendingInvitations}
                </h2>
                <div className="space-y-2">
                  {invites.map((invite) => {
                    const isResending = resendMutation.isPending && resendMutation.variables === invite.id;
                    const status = resendStatus?.id === invite.id ? resendStatus : null;
                    return (
                      <div
                        key={invite.id}
                        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm bg-surface-2/50 rounded-lg px-3 py-2"
                      >
                        <div className="min-w-0">
                          {/* The PERSON when there is one, the address when
                              there is not — and the server has already made that
                              choice by sending `email: null` for every
                              invitation that names an account. */}
                          <p className="text-foreground truncate">
                            {invite.user ? personNameIn(locale)(invite.user) : invite.email}
                          </p>
                          <p className="text-subtle-foreground text-xs">
                            {t.sentOn(new Date(invite.createdAt).toLocaleDateString(INTL_TAG[locale]))}
                          </p>
                          {/* A word or two when it worked; a failure can be the server's whole sentence. */}
                          {status?.type === "success" && <Badge tone="success" className="mt-1">{status.message}</Badge>}
                          {status && status.type !== "success" && (
                            <Notice tone="destructive" className="mt-1 text-xs">{status.message}</Notice>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={linkMutation.isPending}
                            onClick={() => handleCopyLink(invite.id)}
                          >
                            {inviteCopy.statusOf(invite.id) === "copied"
                              ? t.copiedBang
                              : t.copyLink}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isResending}
                            onClick={() => resend(invite.id)}
                          >
                            {isResending ? t.sending : t.resend}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setRevoking({
                                id: invite.id,
                                label: invite.user
                                  ? personNameIn(locale)(invite.user)
                                  : (invite.email ?? t.theInvitation),
                              })
                            }
                          >
                            {t.delete}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {invitesQuery.hasNextPage && (
                  <button
                    type="button"
                    onClick={() => invitesQuery.fetchNextPage()}
                    disabled={invitesQuery.isFetchingNextPage}
                    className="mt-2 text-sm text-primary hover:underline disabled:opacity-50"
                  >
                    {invitesQuery.isFetchingNextPage ? t.loading : t.showMore}
                  </button>
                )}
              </div>
            )}
        </div>
      </div>

      <ConfirmDialog
        open={revoking !== null}
        title={t.deleteInvitationTitle}
        description={
          revoking
            ? t.deleteInvitationDescription(revoking.label)
            : undefined
        }
        confirmLabel={t.delete}
        pending={revokeMutation.isPending}
        pendingLabel={t.deleting}
        onConfirm={() => revoking && revoke(revoking.id)}
        onCancel={() => setRevoking(null)}
      />

      {linkUrl && inviteLink && qrLinkId === inviteLink.id && (
        <QrDialog url={linkUrl} name={group?.name} onClose={() => setQrLinkId(null)} />
      )}

      <ConfirmDialog
        open={revokingLink}
        title={t.deleteLinkTitle}
        description={t.deleteLinkDescription}
        confirmLabel={t.delete}
        pending={revokeLinkMutation.isPending}
        pendingLabel={t.deleting}
        onConfirm={() => {
          if (!inviteLink) return;
          setLinkStatus(null);
          revokeLinkMutation.mutate(inviteLink.id, {
            onSuccess: () => setRevokingLink(false),
            /**
             * SAY SO. Closing the dialog either way, then refetching, made a
             * failed revoke look exactly like a successful one — the link
             * simply reappeared with no explanation. The emailed-invitation
             * revoke above already names its failures; this one has the same
             * two: somebody else revoked it in another tab, or the write lost.
             */
            onError: (error) => {
              setRevokingLink(false);
              setLinkStatus(
                isThetaError(error, "notFound")
                  ? t.linkAlreadyDeleted
                  : t.couldNotDeleteLink,
              );
            },
          });
        }}
        onCancel={() => setRevokingLink(false)}
      />
    </AdminCard>
  );
}
