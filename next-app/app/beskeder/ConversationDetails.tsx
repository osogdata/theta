"use client";

import { NameBadge } from "@/components/NameBadge";
import { ConversationAvatar } from "@/components/ConversationAvatar";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Avatar } from "@/components/ui/Avatar";
import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useConversation } from "@/lib/hooks/useConversation";
import {
  conversationTitle,
  otherParticipants,
  participantNames,
  personNameIn,
  titleParticipants,
} from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";
import invite from "@/lib/i18n/messages/dmInvite";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useRemoveParticipant, useRevokeConversationInviteLink } from "@/lib/hooks/useConversationInvite";
import type { UserSummary } from "@/lib/api/messages";
import { AddParticipantsDialog, addAnyoneLabel, canAddAnyone } from "./AddParticipantsDialog";
import menu from "@/lib/i18n/messages/dmsMenu";

/**
 * "Medlem i 3 måneder" — how long someone has been in a group.
 *
 * Deliberately coarse: the useful signal is "just joined" versus "has been
 * around for years", not a precise duration.
 */
function membershipTenure(joinedAt: string | null, t: (typeof m)["da"]): string {
  if (!joinedAt) return t.tenureMember;
  const joined = new Date(joinedAt).getTime();
  if (Number.isNaN(joined)) return t.tenureMember;

  const days = Math.floor((Date.now() - joined) / 86_400_000);
  if (days < 1) return t.tenureToday;
  if (days < 7) return t.tenureDays(days);

  const weeks = Math.floor(days / 7);
  if (days < 60) return t.tenureWeeks(weeks);

  const months = Math.floor(days / 30);
  if (days < 365) return t.tenureMonths(months);

  const years = Math.floor(days / 365);
  const rest = Math.floor((days % 365) / 30);
  return t.tenureYears(years, rest);
}

/** One person in the "Deltagere" list; a deleted account has no profile to link to. */
function PersonRow({
  avatarUrl,
  name,
  href,
  children,
  onRemove,
  nameVerified,
}: {
  avatarUrl: string;
  name: string;
  href?: string;
  /** "Navn bekræftet": the blue check after the name. */
  nameVerified?: boolean;
  children: ReactNode;
  /** "Fjern fra samtalen" for this person, where the viewer may (OSO-1713). */
  onRemove?: () => void;
}) {
  const ti = useT(invite);
  const nameClass = "block text-sm font-medium text-foreground truncate";
  return (
    <li className="flex items-start gap-2.5">
      <Avatar url={avatarUrl} name={name} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1">
          {href ? (
            <Link
              href={href}
              className={`${nameClass} hover:text-primary transition-colors`}
            >
              {name}
            </Link>
          ) : (
            <p className={nameClass}>{name}</p>
          )}
          <NameBadge nameVerified={nameVerified} />
        </div>
        {children}
        {onRemove && (
          <button
            type="button"
            aria-label={ti.removePerson(name)}
            onClick={onRemove}
            className="mt-0.5 text-xs text-destructive hover:underline"
          >
            {ti.removeFromConversation}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * Who you are talking to, and what you have in common. Shared between the
 * desktop right-hand pane (MessengerLayout's DetailsPane) and the mobile
 * "info" dialog opened from ConversationHeader (OSO-368) — the sidebar it
 * lives in on desktop is `hidden` below `xl`, so mobile has no other way to
 * reach this.
 *
 * Reads the same conversation document the thread already has — `/details` is
 * FOLDED IN as `sharedGroups` with tenure (§2.14), so this pane costs no
 * request at all now, where it used to cost one of its own.
 */
export function ConversationDetailsContent({ conversationId }: { conversationId: number }) {
  const { data: conversation } = useConversation(conversationId);
  const t = useT(m);
  const locale = useLocale();
  const personName = personNameIn(locale);
  const tm = useT(menu);
  const [inviting, setInviting] = useState(false);
  /** The person "Fjern fra samtalen" is asking about. */
  const [removing, setRemoving] = useState<UserSummary | null>(null);
  if (!conversation) return null;

  const { isGroup, participantCount, sharedGroups } = conversation;
  const participants = otherParticipants(conversation.participants);
  const self = conversation.participants.find((p) => p.isSelf)?.user;
  const title = titleParticipants(conversation);
  const gone = !isGroup && !conversation.group && title.allLeft ? title : null;

  // A group everyone shares is one whose member list covers every other
  // participant. The viewer is implicitly in all of them, and never listed in
  // `members`: the document only carries groups the viewer is active in.
  const commonGroups = sharedGroups.filter(
    (g) => g.members.length === participants.length
  );

  // Per participant, the shared groups they are in — so the list can say
  // something about EVERY participant, not only the ones who happen to be in
  // the first group.
  const groupsByUser = new Map<
    number,
    { name: string; slug: string; joinedAt: string | null }[]
  >();
  for (const { group, members } of sharedGroups) {
    for (const member of members) {
      const list = groupsByUser.get(member.user.id) ?? [];
      list.push({ name: group.name, slug: group.slug, joinedAt: member.joinedAt });
      groupsByUser.set(member.user.id, list);
    }
  }

  // The face and name lead where they stand for (OSO-2359): a group's own chat
  // to the group, a chat with one person to their profile. A group of people
  // has no one page.
  const faceHref = conversation.group
    ? `/grupper/${conversation.group.slug}`
    : !isGroup && participants.length === 1
      ? `/profil/${participants[0].id}`
      : null;
  const face = (
    <>
      {/* The conversation's face as the inbox shows it (OSO-949). */}
      <ConversationAvatar conversation={conversation} name={conversationTitle(conversation, { locale })} size="lg" />
      {/* The hover only shows inside the link (`group/face`). */}
      <p className="mt-3 text-base font-semibold text-foreground group-hover/face:text-primary transition-colors">
        {conversationTitle(conversation, { locale })}
      </p>
    </>
  );

  return (
    <>
      <div className="flex flex-col items-center text-center px-4 py-6">
        {faceHref ? (
          <Link href={faceHref} className="group/face flex flex-col items-center rounded-lg">
            {face}
          </Link>
        ) : (
          face
        )}
        {/* A NAMED group still has to say who is in it — the name replaces the
            roster in the header, and this pane is the one place that would
            otherwise stop answering "who am I talking to". */}
        {/* A group's own chat says whose it is below, instead. */}
        {!conversation.group && conversation.name && participants.length > 0 && (
          <p className="mt-1 text-xs text-subtle-foreground">
            {participantNames(participants, { locale })}
          </p>
        )}
        {isGroup && (
          <p className="text-xs text-subtle-foreground mt-0.5">
            {t.participantCount(participantCount)}
          </p>
        )}
      </div>

      {conversation.group ? (
        // A group's own chat (OSO-1016): every member is in it, so the group
        // is the answer to "why these people" — and one tap away. "I er begge
        // medlemmer af" is a DM's line, about people who found each other.
        <p className="px-4 pb-4 text-sm text-muted-foreground">
          {t.groupChatFor(
            <Link
              href={`/grupper/${conversation.group.slug}`}
              className="font-medium text-foreground hover:text-primary transition-colors"
            >
              {conversation.group.name}
            </Link>,
            conversation.group.name,
          )}
        </p>
      ) : commonGroups.length > 0 && (
        <p className="px-4 pb-4 text-sm text-muted-foreground">
          {participants.length === 1 ? t.bothMembersOf : t.allMembersOf}
          {commonGroups.map(({ group }, i) => (
            <span key={group.id}>
              {t.listSeparator(i, commonGroups.length)}
              <Link
                href={`/grupper/${group.slug}`}
                className="font-medium text-foreground hover:text-primary transition-colors"
              >
                {group.name}
              </Link>
            </span>
          ))}
        </p>
      )}

      <div className="px-4 pb-6">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
          {t.participantsHeading}
        </h3>
        <ul className="space-y-3">
          {/* In a group conversation you are one of the "N deltagere" too. A
              1:1 lists only the other person: there, you are a given. */}
          {(isGroup || conversation.isSelfConversation) && self && (
            <PersonRow avatarUrl={self.avatar.small} name={personName(self)} href={`/profil/${self.id}`} nameVerified={self.nameVerified}>
              <p className="text-xs text-subtle-foreground">{t.youParticipant}</p>
            </PersonRow>
          )}
          {participants.map((participant) => {
            const theirGroups = groupsByUser.get(participant.id) ?? [];
            return (
              <PersonRow
                key={participant.id}
                avatarUrl={participant.avatar.small}
                name={personName(participant)}
                href={`/profil/${participant.id}`}
                nameVerified={participant.nameVerified}
                onRemove={conversation.can.removeParticipants ? () => setRemoving(participant) : undefined}
              >
                {conversation.group ? null : theirGroups.length === 0 ? (
                  <p className="text-xs text-subtle-foreground">
                    {t.noSharedGroupsWithYou}
                  </p>
                ) : (
                  theirGroups.map((group) => (
                    <p
                      key={group.slug}
                      className="text-xs text-muted-foreground"
                    >
                      {group.name} · {membershipTenure(group.joinedAt, t)}
                    </p>
                  ))
                )}
              </PersonRow>
            );
          })}
          {/* A 1:1 whose other half has gone lists them as the title names
              them, rather than under an empty heading. */}
          {gone && gone.users.map((user) => (
            <PersonRow key={user.id} avatarUrl={user.avatar.small} name={personName(user)} href={`/profil/${user.id}`} nameVerified={user.nameVerified}>
              <p className="text-xs text-subtle-foreground">{t.allLeft}</p>
            </PersonRow>
          ))}
          {gone?.deleted && (
            <PersonRow avatarUrl={conversation.avatar.small} name={t.deletedPerson}>
              <p className="text-xs text-subtle-foreground">{t.allLeft}</p>
            </PersonRow>
          )}
        </ul>
        {/* A group's chat sends its first seats only (OSO-1029): the rest are
            the group's member list. */}
        {conversation.group && participantCount > participants.length + (self ? 1 : 0) && (
          <Link
            href={`/grupper/${conversation.group.slug}/medlemmer`}
            className="mt-3 inline-block text-sm text-primary hover:underline"
          >
            {t.andMoreMembers(participantCount - participants.length - (self ? 1 : 0))}
          </Link>
        )}
        {/* People and the link, in the ⋮ menu's own dialog (OSO-1713). */}
        {canAddAnyone(conversation) && (
          <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setInviting(true)}>
            {addAnyoneLabel(conversation, tm)}
          </Button>
        )}
        {/* No new link can be made (the conversation is full), but the old one can be closed. */}
        {!conversation.can.inviteLink && conversation.can.removeParticipants && <RevokeLink conversationId={conversationId} />}
        {inviting && <AddParticipantsDialog conversation={conversation} onClose={() => setInviting(false)} />}
        {removing && (
          <RemoveParticipantConfirm
            conversationId={conversationId}
            person={removing}
            name={personName(removing)}
            onClose={() => setRemoving(null)}
          />
        )}
      </div>
    </>
  );
}

/** "Slå invitationslinket fra", behind its question; the outcome is said in its place. */
function RevokeLink({ conversationId }: { conversationId: number }) {
  const t = useT(invite);
  const revoke = useRevokeConversationInviteLink(conversationId);
  const [asking, setAsking] = useState(false);
  return (
    <div className="mt-4 space-y-1">
      {revoke.isSuccess ? (
        <p role="status" className="text-xs text-muted-foreground">{t.revoked}</p>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setAsking(true)}>
          {t.revokeLink}
        </Button>
      )}
      {revoke.isError && (
        <p role="alert" className="text-xs text-destructive">
          {t.revokeFailed}
        </p>
      )}
      <ConfirmDialog
        open={asking}
        title={t.revokeTitle}
        description={t.revokeBody}
        confirmLabel={t.revokeLink}
        pending={revoke.isPending}
        onConfirm={() => revoke.mutate(undefined, { onSettled: () => setAsking(false) })}
        onCancel={() => setAsking(false)}
      />
    </div>
  );
}

/**
 * "Vil du fjerne Bo fra samtalen?" (OSO-1713, D19). Never silent: the
 * question says the room will see it. Mounted while it is asked.
 */
function RemoveParticipantConfirm({
  conversationId,
  person,
  name,
  onClose,
}: {
  conversationId: number;
  person: UserSummary;
  name: string;
  onClose: () => void;
}) {
  const t = useT(invite);
  const remove = useRemoveParticipant(conversationId);
  return (
    <ConfirmDialog
      open
      title={t.removeTitle(name)}
      description={t.removeBody(name)}
      confirmLabel={t.remove}
      pending={remove.isPending}
      pendingLabel={t.removing}
      onConfirm={() => remove.mutate(person.id, { onSuccess: onClose })}
      onCancel={onClose}
    >
      {remove.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t.removeFailed}
        </p>
      )}
    </ConfirmDialog>
  );
}

/**
 * The details folded to a rail (2026-11-30): the group's picture, when it is a
 * group's chat, then the faces of the people in it, you first. Unlike the
 * details, a 1:1 shows you too (Niels: "my own avatar should be in the list"). Pictures only: the whole rail is the one way into the details
 * (`MessengerLayout`), so the thread keeps the room. A group's chat sends its
 * first seats only (OSO-1029); the rest are "+N".
 */
export function ConversationDetailsRail({ conversationId }: { conversationId: number }) {
  const { data: conversation } = useConversation(conversationId);
  const t = useT(m);
  const locale = useLocale();
  const personName = personNameIn(locale);
  if (!conversation) return null;

  const others = otherParticipants(conversation.participants);
  const self = conversation.participants.find((p) => p.isSelf)?.user;
  const title = titleParticipants(conversation);
  // A 1:1 whose other half has gone shows them as the title names them, as
  // the details do (the same rule as `ConversationDetailsContent`'s `gone`).
  const gone = !conversation.isGroup && !conversation.group && title.allLeft ? title : null;
  const people = [...(self ? [self] : []), ...others, ...(gone ? gone.users : [])];
  const more = conversation.participantCount - others.length - (self ? 1 : 0);

  return (
    <>
      {conversation.group && (
        <>
          <ConversationAvatar conversation={conversation} name={conversation.group.name} />
          {/* A span, not an `hr`: this is inside the rail's button. */}
          <span aria-hidden className="block h-px w-8 shrink-0 bg-border" />
        </>
      )}
      {people.map((person) => (
        <Avatar key={person.id} url={person.avatar.small} name={personName(person)} alt="" size="md" />
      ))}
      {gone?.deleted && <Avatar url={conversation.avatar.small} name={t.deletedPerson} alt="" size="md" />}
      {conversation.group && more > 0 && (
        <span className="size-10 shrink-0 grid place-items-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
          +{more}
        </span>
      )}
    </>
  );
}

/** "Om samtalen" as a page, on a phone (OSO-1532): `app/beskeder/om/[id]`. */
export function conversationAboutHref(conversationId: number): string {
  return `/beskeder/om/${conversationId}`;
}

/**
 * "Om samtalen" as a dialog: from `sm` to `xl` on /beskeder, and from the chat
 * dock's (i). A title row with the X, as every dialog has. On a phone it is
 * its own page (`conversationAboutHref`).
 */
export function ConversationInfoDialog({
  conversationId,
  open,
  onClose,
  closeOnLink = false,
}: {
  conversationId: number;
  open: boolean;
  onClose: () => void;
  /** The dock outlives navigation, so a link followed from it closes the dialog. */
  closeOnLink?: boolean;
}) {
  const t = useT(m);
  return (
    <Dialog open={open} onClose={onClose} className="max-w-sm max-h-[80vh] overflow-y-auto">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.aboutConversation}</DialogTitle>
      </DialogHeader>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- listens for clicks bubbling up from links inside; Enter on a link fires the same click */}
      <div
        // The content keeps its own 16px sides (it is also a side panel); with
        // these, the dialog's 32.
        className="px-4"
        onClick={
          closeOnLink
            ? (e) => {
                if ((e.target as HTMLElement).closest("a")) onClose();
              }
            : undefined
        }
      >
        <ConversationDetailsContent conversationId={conversationId} />
      </div>
    </Dialog>
  );
}
