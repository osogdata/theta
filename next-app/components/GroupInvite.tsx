"use client";

import dynamic from "next/dynamic";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError, type Group } from "@theta/api-client";
import { errorText } from "@/lib/errors";
import {
  useCreateGroupInviteLink,
  useCreateInvite,
  useGroupInviteLink,
  useGroupInviteLinkUrl,
  useInviteLinkUrl,
  useRevokeGroupInviteLink,
  type InviteTarget,
} from "@/lib/hooks/useInvites";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { ParticipantPicker } from "@/app/beskeder/ParticipantPicker";
import { personNameIn } from "@/app/beskeder/participants";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog, DialogBody, DialogHeader, DialogTitle, useInsideDialog } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { cn } from "@/components/ui/cn";
import { useLocale, useT } from "@/lib/i18n/client";
import qr from "@/lib/i18n/messages/cQr";
import m from "@/lib/i18n/messages/groupsAdmin2";
import tree from "@/lib/i18n/messages/cSubGroupTree";

// Loaded on the first press: the QR encoder is not worth carrying on every visit (OSO-1543).
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

/**
 * INVITING TO A GROUP (2026-12-03) — the two ways in, on Administration ›
 * Invitationer. The open link is also Del gruppen's "Inviter til gruppen"
 * dialog (2026-12-12), which replaced the card's Inviter button.
 *
 * Who may use them is `group.can.invite`: every member of a public group, and
 * in a private or hidden one whoever the group's "Hvem kan invitere" names
 * (drizzle/0177). Deleting the open link, its join count and the list of
 * invitations sent stay with the admins (`manage`).
 *
 * The open link's own story (one live link per group, minted on click, never
 * in a list) and the picker's (picking sends) are told in
 * `app/grupper/[slug]/admin/invitationer/InvitationsBody.tsx`.
 */

/** The card each part sits on: white on the admin page, grey inside the dialog. */
export type InviteSurface = "card" | "inset";

const SURFACE: Record<InviteSurface, string> = {
  card: "rounded-card border border-border bg-surface p-5",
  inset: "rounded-card bg-surface-2 p-5",
};

const SECTION_TITLE = "text-base font-semibold text-foreground";
const SECTION_HELP = "text-sm font-normal text-subtle-foreground";

/**
 * ÅBENT INVITATIONSLINK. "Opret link" makes the group's link AND copies it in
 * the same click: the press is for sharing it, so it lands on the clipboard
 * without a second press. Once there is a link it is shown, with Kopiér and a
 * QR code; an admin (`manage`) may also delete it and sees how many joined.
 */
export function OpenInviteLink({
  group,
  manage = false,
  surface = "card",
}: {
  group: Group;
  manage?: boolean;
  surface?: InviteSurface;
}) {
  const t = useT(m);
  const tt = useT(tree);
  const tq = useT(qr);
  const headingId = useId();
  const queryClient = useQueryClient();
  const linkQuery = useGroupInviteLink(group.slug, { enabled: group.can.invite });
  const link = linkQuery.data ?? null;
  const createLink = useCreateGroupInviteLink(group.slug);
  const mintUrl = useInviteLinkUrl();
  const revokeLink = useRevokeGroupInviteLink(group.slug);
  // Shown, not just copied: nobody can decide whether to post a link they may not look at.
  const urlQuery = useGroupInviteLinkUrl(link?.id ?? null);
  const url = urlQuery.data?.url ?? null;
  const copier = useCopyToClipboard();
  const [status, setStatus] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  // By id: when the link goes (deleted in another tab), its QR code goes with it.
  const [qrLinkId, setQrLinkId] = useState<number | null>(null);

  function create() {
    setStatus(null);
    // Started inside the click, so the browser still lets it copy when the URL arrives.
    const made = createLink.mutateAsync().then(async (created) => {
      const { url: minted } = await mintUrl.mutateAsync(created.id);
      // The shown link is this one: no second round trip to fetch it again.
      queryClient.setQueryData(["v1", "invite-link-url", created.id], { url: minted });
      return minted;
    });
    void copier.copy(made).then(async (copied) => {
      try {
        await made;
        if (!copied) setStatus(t.couldNotCopyLink);
      } catch {
        setStatus(t.couldNotCreateLink);
      }
    });
  }

  async function copy() {
    if (!url) return;
    setStatus(null);
    if (!(await copier.copy(url))) setStatus(t.couldNotCopyLink);
  }

  const creating = createLink.isPending || mintUrl.isPending;
  return (
    <section aria-labelledby={headingId} className={cn(SURFACE[surface], "flex flex-col gap-4")}>
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className={SECTION_TITLE}>
          {t.openLink}
        </h2>
        <p className={SECTION_HELP}>{t.openLinkHelp}</p>
      </div>

      {link ? (
        <div className="flex flex-col gap-2">
          {/* THE LINK ITSELF, not just a button that copies it. Read-only so it
              can be selected by hand on a phone where the clipboard is unreliable,
              and an input scrolls its own overflow instead of breaking the row. */}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              readOnly
              value={url ?? t.fetchingLink}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={t.inviteLinkLabel}
              className="min-w-0 flex-1 bg-surface font-mono text-xs"
            />
            <Button type="button" variant="outline" size="sm" disabled={!url} onClick={() => void copy()}>
              {copier.status === "copied" ? t.copiedBang : t.copy}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={!url} onClick={() => setQrLinkId(link.id)}>
              {tq.open}
            </Button>
            {manage && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setRevoking(true)}>
                {t.delete}
              </Button>
            )}
          </div>
          {manage && <p className="text-xs text-subtle-foreground">{t.joinCount(link.joinCount)}</p>}
          {/* OSO-1495 (D9): the parents the link also opens. */}
          {(link.alsoJoins?.length ?? 0) > 0 && (
            <p className="text-xs text-foreground">{tt.linkAlsoJoins(link.alsoJoins.map((g) => g.name))}</p>
          )}
        </div>
      ) : (
        <Button type="button" size="sm" className="self-start" disabled={creating || linkQuery.isLoading} onClick={create}>
          {creating ? t.creating : t.createLink}
        </Button>
      )}

      {/* Always in the page, so "Kopieret!" is read out also when Opret link
          copied it: a live region that arrives with its text says nothing. */}
      <span role="status" className="sr-only">
        {copier.status === "copied" ? t.copiedBang : ""}
      </span>

      {status && (
        <p role="alert" className="text-xs text-destructive">
          {status}
        </p>
      )}

      {url && link && qrLinkId === link.id && <QrDialog url={url} name={group.name} onClose={() => setQrLinkId(null)} />}

      {manage && (
        <ConfirmDialog
          open={revoking}
          title={t.deleteLinkTitle}
          description={t.deleteLinkDescription}
          confirmLabel={t.delete}
          pending={revokeLink.isPending}
          pendingLabel={t.deleting}
          onConfirm={() => {
            if (!link) return;
            setStatus(null);
            revokeLink.mutate(link.id, {
              onSuccess: () => setRevoking(false),
              // SAY SO: a failed revoke otherwise looks like a link that came back.
              onError: (error) => {
                setRevoking(false);
                setStatus(isThetaError(error, "notFound") ? t.linkAlreadyDeleted : t.couldNotDeleteLink);
              },
            });
          }}
          onCancel={() => setRevoking(false)}
        />
      )}
    </section>
  );
}

type InviteAnswer = { type: "success" | "error"; message: string; parents: string | null };

/**
 * INVITER EN PERSON. The same picker that starts a DM, searching the people
 * you share a group with, with a typed address offered underneath. Picking
 * sends; the outcome is said under the field. `children` is what an admin
 * sees under it: the invitations sent.
 */
export function InvitePerson({
  group,
  surface = "card",
  children,
}: {
  group: Group;
  surface?: InviteSurface;
  children?: React.ReactNode;
}) {
  const locale = useLocale();
  const t = useT(m);
  const tt = useT(tree);
  const pickerId = useId();
  const inviteMutation = useCreateInvite(group.slug);
  /**
   * What the last invitations answered, each with the parents it also joins
   * (OSO-1495, D9). Several when several were on their way at once: each
   * says its own.
   */
  const [answers, setAnswers] = useState<InviteAnswer[]>([]);
  /** Invited by name here, this visit: left out of the picker from then on. */
  const [invitedIds, setInvitedIds] = useState<number[]>([]);
  /**
   * ONE INVITATION PER PERSON OR ADDRESS AT A TIME. A double Enter or click
   * picked the same person twice: two POSTs, and the second one's refusal
   * said "serverfejl" over an invitation that had worked. A ref, so it holds
   * from the first press; by target, so Bo picked while Anna's is on its way
   * is still sent.
   */
  const inFlight = useRef(new Set<string>());
  /** The next answer replaces those shown: nothing else was on its way when its invitation went. */
  const fresh = useRef(true);
  const [sending, setSending] = useState(0);

  async function send(target: InviteTarget) {
    const key = "userId" in target ? `u${target.userId}` : `e${target.email}`;
    if (inFlight.current.has(key)) return;
    if (inFlight.current.size === 0) fresh.current = true;
    inFlight.current.add(key);
    setSending((n) => n + 1);
    // Out of the picker at once, so it is not offered while on its way; back if refused.
    if ("userId" in target) setInvitedIds((ids) => [...ids, target.userId]);
    let answer: InviteAnswer;
    try {
      // Awaited, not `onSuccess`: TanStack calls only the latest `mutate`'s own callbacks.
      const invite = await inviteMutation.mutateAsync(target);
      const joins = (invite.alsoJoins ?? []).map((g) => g.name);
      const who = invite.user ? personNameIn(locale)(invite.user) : (invite.email ?? "");
      answer = {
        type: "success",
        // `invite.user` carries the NAME, the only thing worth confirming when the address is redacted.
        message: invite.user ? t.invitationSentTo(personNameIn(locale)(invite.user)) : t.invitationSent,
        parents: joins.length > 0 ? tt.inviteeAlsoJoins(who, joins) : null,
      };
    } catch (error) {
      if ("userId" in target) setInvitedIds((ids) => ids.filter((id) => id !== target.userId));
      // Every refusal is a precise sentence from the server ("… er allerede medlem af gruppen.").
      answer = { type: "error", message: errorText(error, t.somethingWentWrong), parents: null };
    } finally {
      inFlight.current.delete(key);
      setSending((n) => n - 1);
    }
    // The last answer stays until the next one replaces it: clearing it first
    // would shrink the dialog only to grow it again a moment later.
    const replace = fresh.current;
    fresh.current = false;
    setAnswers((shown) => (replace ? [answer] : [...shown, answer]));
  }

  return (
    <section className={cn(SURFACE[surface], "flex flex-col gap-6")}>
      <div className="flex flex-col gap-1">
        {/* The field's name, not the placeholder (WCAG 2.4.6). */}
        <label htmlFor={pickerId} className={SECTION_TITLE}>
          {t.invitePerson}
        </label>
        {/* `value` is held EMPTY on purpose: picking is the whole gesture. */}
        <ParticipantPicker
          id={pickerId}
          value={[]}
          excludeIds={invitedIds}
          onChange={(picked) => {
            const person = picked[0];
            if (person) void send({ userId: person.id });
          }}
          placeholder={t.namePlaceholder}
          // Invited by name only from a shared group or your contacts: the route refuses anybody else.
          sharedGroupsOnly
          // Nobody already in the group, with nothing typed or by name (OSO-2343).
          notInGroup={String(group.id)}
          // Your contacts as the field opens (OSO-2340); the group's own members would be noise.
          browse="contacts"
          emailOption={{
            label: (email) => t.sendInvitationTo(email),
            onSelect: (email) => void send({ email }),
          }}
        />
        <p className="text-xs font-normal text-subtle-foreground">{t.inviteHelp}</p>
        {/* The answer eases in, so the dialog grows instead of jumping; read
            out as it changes. While the next invitation is on its way the
            last answer is dimmed, so it does not read as this one's. */}
        <EaseHeight>
          <div aria-live="polite" className={cn("transition-opacity", sending > 0 && "opacity-50")}>
            {answers.map((answer, i) => (
              <div key={i}>
                <Notice tone={answer.type === "success" ? "success" : "destructive"} className="mt-2">
                  {answer.message}
                </Notice>
                {answer.parents && <p className="mt-1 text-sm text-foreground">{answer.parents}</p>}
              </div>
            ))}
          </div>
        </EaseHeight>
      </div>
      {children}
    </section>
  );
}

/**
 * A BOX THAT EASES TO ITS CONTENT'S HEIGHT, so a message appearing under a
 * field grows the dialog around it smoothly instead of in one jump. Without
 * ResizeObserver (old browsers, tests) it is a plain box; with reduced motion
 * it changes at once.
 */
function EaseHeight({ children }: { children: React.ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  // In a dialog the panel eases itself (ui/Dialog).
  const inDialog = useInsideDialog();
  useLayoutEffect(() => {
    const el = inner.current;
    if (inDialog || !el || typeof ResizeObserver === "undefined") return;
    setHeight(el.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [inDialog]);
  return (
    <div style={height === null ? undefined : { height }} className="overflow-hidden transition-[height] duration-200 ease-out motion-reduce:transition-none">
      {/* flow-root: the Notice's top margin stays inside what is measured. */}
      <div ref={inner} className="flow-root">
        {children}
      </div>
    </div>
  );
}

/**
 * "INVITER TIL GRUPPEN" — Del gruppen's row for everybody the group lets
 * invite (`can.invite`), admins included (2026-12-12): the open link alone.
 * Inviting a person, the list of invitations sent and the link's deletion
 * are the admin page's.
 */
export function GroupInviteDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = useT(m);
  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.inviteToGroup}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <OpenInviteLink group={group} surface="inset" />
      </DialogBody>
    </Dialog>
  );
}
