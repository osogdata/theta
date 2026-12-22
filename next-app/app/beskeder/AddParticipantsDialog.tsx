"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import type { Conversation, GroupSummary, UserSummary } from "@/lib/api/messages";
import { isThetaError } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useAddParticipants } from "@/lib/hooks/useConversation";
import { useStartConversation } from "@/lib/hooks/useConversations";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { conversationTitle, newConversationWith, otherParticipants, personNameIn } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmsMenu";
import mc from "@/lib/i18n/messages/common";
import composeMessages from "@/lib/i18n/messages/dmsCompose";
import invite from "@/lib/i18n/messages/dmInvite";
import { errorText } from "@/lib/errors";
import { MAX_PARTICIPANTS, ParticipantPicker } from "./ParticipantPicker";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useReadGroupRecipients } from "@/lib/hooks/useRecipientSearch";
import { useUsersMessaging } from "@/lib/hooks/useUserMessaging";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { ConversationInviteLink } from "./ConversationInviteLink";

/**
 * THE CHAT JUST STARTED FROM A 1:1'S "DEL ET LINK", on its way to its page,
 * where "Tilføj deltagere" opens with the link made at once. Handed over in
 * memory and honoured ONCE, never in the address: a `?tilfoej=link` could be
 * bookmarked or crafted, and opening it would quietly make a link again in a
 * chat whose link had been switched off.
 */
let arriving: number | null = null;
export const arrivingForLink = (conversationId: number) => arriving === conversationId;
export function arrivedForLink() {
  arriving = null;
}

/**
 * May the viewer bring anybody in at all: by picking them, or by the link
 * (OSO-1713), or, in a 1:1, into a new group with the other person
 * (`can.startGroup`: a 1:1 never grows).
 */
export function canAddAnyone(conversation: Conversation): boolean {
  return conversation.can.addParticipants || conversation.can.inviteLink || startGroupWith(conversation) != null;
}

/**
 * Whom "Start en gruppe" starts a group with: the 1:1's other person, when
 * the server says `can.startGroup` and they are not a bot. A new conversation
 * takes no bot (Ny besked leaves them out), so with a bot it would be a 1:1
 * with whoever was picked: no entry at all.
 */
export function startGroupWith(conversation: Conversation): UserSummary | null {
  if (!conversation.can.startGroup) return null;
  const others = otherParticipants(conversation.participants);
  return others.length === 1 && !others[0]!.isBot ? others[0]! : null;
}

/** The menu's and "Om samtalen"'s words for this dialog: a 1:1 starts a group, a group adds people. */
export function addAnyoneLabel(conversation: Conversation, t: { addParticipants: string; startGroup: string }): string {
  return startGroupWith(conversation) ? t.startGroup : t.addParticipants;
}

/**
 * "TILFØJ DELTAGERE": ONE WAY IN FOR BOTH (Niels, 2026-12-06). The link and
 * its QR code on top, where the viewer `can.inviteLink` (a group
 * conversation), then the search for people on Theta, where they
 * `can.addParticipants`. A full conversation has the link part alone (there
 * to see and replace, never to make).
 *
 * A 1:1 NEVER GROWS (`can.startGroup`): its dialog is "Start en gruppe". The
 * same search, but what it makes is a NEW group conversation with the other
 * person and whoever is picked, through Ny besked (`startNewGroupChat`), and a
 * link part that starts one with the two of them (`StartGroupWithLink`).
 * Opened from the ⋮ menu, from "Om samtalen", and by Ny besked for a chat
 * just made with a name alone (`linkAtOnce`). Mount it to open it.
 *
 * `linkAtOnce` IS THE LINK PART ALONE (Niels, 2026-12-06): the reader just
 * asked for a link, so there is no search and no "Tilføj", only the link, its
 * QR code and "Gå til samtalen". The search is in the menu, as ever.
 *
 * FOCUS: with a link part the order is the page's, link then search, from the
 * dialog's start; the search takes the caret at once only where it is alone.
 *
 * Picking asks before it adds (OSO-1563), in this same dialog.
 */
export function AddParticipantsDialog({
  conversation,
  onClose,
  linkAtOnce = false,
  closeLabel,
}: {
  conversation: Conversation;
  onClose: () => void;
  /** Make the link as the dialog opens: only where the reader just asked for a chat to invite by link. */
  linkAtOnce?: boolean;
  /** A named way out beside "Tilføj": "Gå til samtalen" after creating one. */
  closeLabel?: string;
}) {
  const t = useT(m);
  const tc = useT(mc);
  const ti = useT(invite);
  const tCompose = useT(composeMessages);
  const locale = useLocale();
  const personName = personNameIn(locale);
  const router = useRouter();
  const ids = useId();
  const add = useAddParticipants(conversation.id);
  const [picked, setPicked] = useState<UserSummary[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  /**
   * "Tilføj" pressed: the dialog asks first (OSO-1563), naming who will see
   * every earlier message, and offers a new group chat instead — the history
   * is the reason somebody might not want to add them here.
   */
  const [confirmingAdd, setConfirmingAdd] = useState(false);
  /**
   * Whom of the people picked the add reaches as a request (OSO-1576): asked
   * once "Tilføj" is pressed, one lookup each — the 1:1's own query. Any
   * participant may add (OSO-1630), and request-ness is keyed on the adder:
   * the viewer.
   */
  const pickedMessaging = useUsersMessaging(confirmingAdd ? picked.map((u) => u.id) : []);
  const addRequested = confirmingAdd
    ? picked.filter((_, i) => pickedMessaging[i]?.data?.firstMessageIsRequest === true).map(personName)
    : [];
  const others = otherParticipants(conversation.participants);
  const { addParticipants: canAdd, inviteLink: canLink } = conversation.can;
  /** The one other of a 1:1, where a group means a new conversation with them (`startGroupWith`). */
  const linkWith = startGroupWith(conversation);
  const startGroup = linkWith != null;
  /** People are picked to add them here, or (a 1:1) for a new group with the other person. */
  const canPick = canAdd || startGroup;
  const hasLinkPart = canLink || linkWith != null;
  /** Opened on a link just asked for: that link and the way on, nothing else. */
  const linkOnly = linkAtOnce && canLink;
  const showPicker = canPick && !linkOnly;
  const wayOut = closeLabel ?? (linkOnly ? ti.goToConversation : undefined);

  /**
   * "Vælg alle fra <gruppe>" (OSO-910): the members of a group the whole room
   * shares who are not in it yet. Since OSO-1576 the route no longer needs one
   * group to hold everyone, so this is a choice of which groups to offer, not
   * the add's rule (each newcomer is decided as a recipient of the adder).
   * Read when PRESSED: everybody read counts against the day's allowance
   * (backend people-allowance.ts), and a room can share many groups. So it is
   * only then that nobody new, or too many, can be said. One at a time, and
   * "Tilføj" waits: its question names everybody it adds.
   */
  const readGroup = useReadGroupRecipients();
  const [reading, setReading] = useState(false);
  async function pickGroup(group: GroupSummary) {
    setAddError(null);
    setReading(true);
    try {
      const { items, hasMore } = await readGroup(group.slug);
      const room = MAX_PARTICIPANTS - conversation.participantCount;
      const here = new Set(conversation.participants.map((p) => p.user.id));
      const members = items.filter((u) => !u.isBot && !here.has(u.id));
      /** On top of the people picked NOW: the search is open while the group is read. */
      const withMembers = (now: UserSummary[]) => [...now, ...members.filter((u) => !now.some((p) => p.id === u.id))];
      if (hasMore || withMembers(picked).length > room) setAddError(tCompose.tooMany);
      else if (withMembers(picked).length === picked.length) setAddError(t.nobodyNewIn(group.name));
      else setPicked((now) => (withMembers(now).length > room ? now : withMembers(now)));
    } catch (e) {
      setAddError(errorText(e, t.addFailed));
    } finally {
      setReading(false);
    }
  }

  /**
   * A refused add is said IN the dialog, in the server's words ("Alle i en
   * gruppesamtale …, og du deler ingen gruppe med …").
   */
  async function handleAdd() {
    setAddError(null);
    try {
      await add.mutateAsync(picked.map((p) => p.id));
      onClose();
    } catch (e) {
      setConfirmingAdd(false);
      setAddError(isThetaError(e) && e.status < 500 ? e.message : t.addFailed);
    }
  }

  /**
   * "Opret ny gruppechat i stedet" (OSO-1563): Ny besked with everyone here
   * and the people just picked, so the history stays with the people who had
   * it. A conversation that already has exactly them is shown there in place.
   */
  function startNewGroupChat() {
    // Not the room's AI bots, as "Vælg alle" leaves them out: nobody choosing this means them.
    const everyone = [...others.filter((u) => !u.isBot), ...picked].map((u) => u.id);
    onClose();
    router.push(newConversationWith(everyone));
  }

  if (confirmingAdd) {
    return (
      <Dialog open onClose={add.isPending ? undefined : onClose} align="top">
        {/* The question in place of the picker, in the same dialog: one
            layer, so Escape and the ✕ still mean "never mind". */}
        <DialogHeader onClose={onClose} closeDisabled={add.isPending}>
          <DialogTitle>{t.addSeesHistory(picked.map(personName))}</DialogTitle>
          {/* OSO-1576: the newcomers with no prior contact get it as a request. */}
          {addRequested.length > 0 && <p className="text-sm text-muted-foreground">{t.addAsRequest(addRequested)}</p>}
        </DialogHeader>
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" onClick={onClose} disabled={add.isPending}>
            {tc.cancel}
          </Button>
          <Button variant="outline" onClick={startNewGroupChat} disabled={add.isPending}>
            {t.newGroupChatInstead}
          </Button>
          <Button onClick={handleAdd} disabled={add.isPending} autoFocus>
            {add.isPending ? t.adding : t.addAnyway}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} align="top">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{addAnyoneLabel(conversation, t)}</DialogTitle>
        {linkWith && <p className="text-sm text-muted-foreground">{t.startGroupIntro(personName(linkWith))}</p>}
      </DialogHeader>
      {/* The search alone does not scroll: its suggestions hang below the field,
          over the footer. With the link and its QR code over it the body is
          taller than a phone, so it scrolls, and the search makes room under
          itself for its suggestions while the caret is in it. */}
      <DialogBody scroll={canLink} className="flex flex-col gap-5">
        {canLink && (
          <section aria-labelledby={`${ids}-link`} className="flex flex-col gap-2">
            <h3 id={`${ids}-link`} className="text-sm font-semibold text-foreground">
              {ti.shareLink}
            </h3>
            <ConversationInviteLink
              conversationId={conversation.id}
              name={conversationTitle(conversation, { locale })}
              createAtOnce={linkAtOnce}
            />
          </section>
        )}
        {linkWith && (
          <section aria-labelledby={`${ids}-link`} className="flex flex-col gap-2">
            <h3 id={`${ids}-link`} className="text-sm font-semibold text-foreground">
              {ti.shareLink}
            </h3>
            <StartGroupWithLink other={linkWith} onStarted={onClose} />
          </section>
        )}
        {showPicker && (
          <section
            aria-labelledby={hasLinkPart ? `${ids}-people` : undefined}
            className={`flex flex-col ${canLink ? "focus-within:pb-56" : ""}`}
            onFocus={canLink ? (e) => e.currentTarget.scrollIntoView?.({ block: "start" }) : undefined}
          >
            {/* Alone, the dialog's title is the search's heading. */}
            {hasLinkPart && (
              <h3 id={`${ids}-people`} className="mb-2 text-sm font-semibold text-foreground">
                {ti.addPeopleOnTheta}
              </h3>
            )}
            <ParticipantPicker
              value={picked}
              onChange={setPicked}
              excludeIds={conversation.participants.map((p) => p.user.id)}
              maxOthers={Math.max(0, MAX_PARTICIPANTS - conversation.participantCount)}
              autoFocus={!hasLinkPart}
              browse="everyone"
            />
            {addError && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {addError}
              </p>
            )}
            <div className="flex flex-wrap gap-1 mt-2 empty:hidden">
              {conversation.sharedGroups
                .filter((g) => g.members.length === others.length)
                .map(({ group }) => (
                  <PickGroup key={group.id} group={group} disabled={reading} onPress={() => void pickGroup(group)} />
                ))}
            </div>
          </section>
        )}
      </DialogBody>
      {(showPicker || wayOut) && (
        <DialogFooter>
          {wayOut && (
            <Button variant={showPicker ? "ghost" : "primary"} onClick={onClose}>
              {wayOut}
            </Button>
          )}
          {showPicker && (
            <button
              type="button"
              onClick={() => {
                // A 1:1 asks nothing: the new group has no history to show anybody.
                if (startGroup) return startNewGroupChat();
                setAddError(null);
                setConfirmingAdd(true);
              }}
              disabled={picked.length === 0 || reading}
              className={`px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-xl hover:bg-primary-solid-hover transition-colors disabled:opacity-50`}
            >
              {startGroup ? t.startGroup : tc.add}
            </button>
          )}
        </DialogFooter>
      )}
    </Dialog>
  );
}

/** "Vælg alle fra <gruppe>", only for a group one conversation can hold. Its size names nobody, so nobody is counted. */
function PickGroup({ group, disabled, onPress }: { group: GroupSummary; disabled: boolean; onPress: () => void }) {
  const t = useT(m);
  const { data } = useV1Group(group.slug);
  if (!data || data.memberCount > MAX_PARTICIPANTS) return null;
  return (
    <Button variant="ghost" size="sm" disabled={disabled} onClick={onPress}>
      {t.selectAllFrom(group.name)}
    </Button>
  );
}

/**
 * "DEL ET LINK" IN A 1:1 (OSO-1713, Niels 2026-12-06). A 1:1 never becomes a
 * group by a link: pressing it starts a new group conversation with the two
 * of them, no name and no message, and goes there with "Tilføj deltagere"
 * open on the new chat's link (`arrivingForLink`). The line says so before the press.
 */
function StartGroupWithLink({ other, onStarted }: { other: UserSummary; onStarted: () => void }) {
  const t = useT(invite);
  const locale = useLocale();
  const router = useRouter();
  const start = useStartConversation();
  // A double press must not make two conversations: `isPending` is only true a render later.
  const lock = useSubmitLock();
  return (
    <>
      <p className="text-sm text-muted-foreground">{t.linkStartsNewChat(personNameIn(locale)(other))}</p>
      {start.isError && (
        <p role="alert" className="text-sm text-destructive">
          {isThetaError(start.error) && start.error.status < 500 ? start.error.message : t.newGroupFailed}
        </p>
      )}
      <Button
        variant="outline"
        className="self-start"
        disabled={start.isPending || start.isSuccess}
        onClick={() =>
          lock(async () => {
            const made = await start.mutateAsync({ startAsGroup: true, recipientUserIds: [other.id] });
            onStarted();
            arriving = made.id;
            router.push(`/beskeder/${made.id}`);
          })
        }
      >
        {start.isPending ? t.newGroupCreating : t.shareLink}
      </Button>
    </>
  );
}
