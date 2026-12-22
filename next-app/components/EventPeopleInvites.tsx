"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ParticipantPicker } from "@/app/beskeder/ParticipantPicker";
import { personNameIn } from "@/app/beskeder/participants";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import type { UserSummary } from "@/lib/api/messages";
import { errorText } from "@/lib/errors";
import {
  useEventPeopleInvites,
  useInvitePeople,
  useWithdrawPeopleInvite,
  type NamedInvitee,
} from "@/lib/hooks/useEventInvitees";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/eventAttendanceAdmin";

/**
 * "INVITER PERSONER" (OSO-2342, Kontakter D10 and R14): an event's organizers
 * (`can.edit`) invite people on Theta by name, on any event. On an invite-only
 * event the invite lets them in, as an invited e-mail address does.
 *
 * The picker opens on your contacts and searches as Ny besked does, but
 * offers only whom an invite would add (`invitableToEvent`). The send can
 * still leave somebody out (a cap, a race) without a word, so the answer says
 * how many and never who or why (a block must not show). Taking an invite
 * back asks nothing: inviting again undoes it.
 */

/** The server's cap on one send (`InvitePeopleBodySchema`). */
export const MAX_PEOPLE_PER_INVITE = 50;

export function InvitePeopleButton({ event }: { event: ThetaEvent }) {
  const t = useT(m);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /**
   * Focus back on the button by hand: the picker takes focus with `autoFocus`
   * before the dialog can note who had it, so the dialog's own restore has
   * nobody to give it back to.
   */
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  return (
    <>
      <Button ref={buttonRef} type="button" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <line x1="19" y1="8" x2="19" y2="14" />
          <line x1="22" y1="11" x2="16" y2="11" />
        </svg>
        {t.invitePeople}
      </Button>
      {open && <InvitePeopleDialog event={event} onClose={close} />}
    </>
  );
}

type Outcome = { added: number; notAdded: number; autoApproved: number } | "pickFirst";

export function InvitePeopleDialog({ event, onClose }: { event: ThetaEvent; onClose: () => void }) {
  const t = useT(m);
  const pickerId = useId();
  const listQuery = useEventPeopleInvites(event.id);
  const people = listQuery.data?.people;
  const invite = useInvitePeople(event.id);
  const lock = useSubmitLock();
  const [picked, setPicked] = useState<UserSummary[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  /**
   * NEVER `disabled`, while sending or with nobody picked: a button that
   * disables itself under the press drops the keyboard's focus on the page.
   * A second press while sending does nothing (`lock`); one with nobody
   * picked says what to do.
   */
  function send() {
    setError(null);
    if (picked.length === 0) {
      setOutcome("pickFirst");
      return;
    }
    const userIds = picked.map((u) => u.id);
    lock(async () => {
      try {
        const result = await invite.mutateAsync(userIds);
        setPicked([]);
        setOutcome({
          added: result.added,
          notAdded: Math.max(0, userIds.length - result.added),
          autoApproved: result.autoApproved,
        });
      } catch (e) {
        setOutcome(null);
        // Over a daily cap the server's own sentence (429/422) says what to do.
        setError(errorText(e, t.inviteFailed));
      }
    });
  }

  return (
    <Dialog open onClose={onClose} align="top">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.invitePeople}</DialogTitle>
      </DialogHeader>
      {/* Not a scrolling body: the picker's suggestions hang below the field
          and a scroll box would clip them. The list below scrolls instead,
          taking what room the dialog has left. */}
      <DialogBody scroll={false} className="flex min-h-0 flex-1 flex-col gap-6">
        <section className="flex shrink-0 flex-col gap-2">
          <label htmlFor={pickerId} className="text-sm font-semibold text-foreground">
            {t.invitePeopleLabel}
          </label>
          <ParticipantPicker
            id={pickerId}
            value={picked}
            onChange={(next) => {
              setPicked(next);
              if (outcome === "pickFirst") setOutcome(null);
            }}
            // Only whom an invite would add (D10): a closed group's fellow members, nobody already invited.
            invitableToEvent={event.id}
            // The server leaves the invited out too; this keeps them out of an answer cached before the invite.
            excludeIds={people?.map((p) => p.user.id) ?? []}
            maxOthers={MAX_PEOPLE_PER_INVITE}
            tooMany={t.invitePeopleTooMany}
            placeholder={t.invitePeoplePlaceholder}
            autoFocus
            // Your contacts as the field opens, then the usual search (D9).
            browse="contacts"
          />
          <p className="text-xs text-subtle-foreground">
            {event.inviteOnly ? `${t.inviteOnlyLetsIn} ${t.invitePeopleHelp}` : t.invitePeopleHelp}
          </p>
          <Button type="button" className="mt-1 self-start" onClick={send}>
            {invite.isPending ? t.inviteSending : t.inviteSend}
          </Button>
          {/* Always in the page, so the answer is read out when it arrives. */}
          <div role="status" className="flex flex-col gap-1 empty:hidden">
            {outcome === "pickFirst" ? (
              <p className="text-sm text-foreground">{t.invitePickFirst}</p>
            ) : (
              outcome && (
                <>
                  {outcome.added > 0 && <Notice tone="success">{t.invitedN(outcome.added)}</Notice>}
                  {/* How many, never who or why: a block must not show. */}
                  {outcome.notAdded > 0 && <p className="text-sm text-foreground">{t.notInvitedN(outcome.notAdded)}</p>}
                  {outcome.autoApproved > 0 && (
                    <p className="text-sm text-foreground">{t.autoApprovedN(outcome.autoApproved)}</p>
                  )}
                </>
              )
            )}
          </div>
          {error && (
            <Notice tone="destructive" role="alert">
              {error}
            </Notice>
          )}
        </section>
        <NamedInviteeList eventId={event.id} people={people} failed={listQuery.isError} />
      </DialogBody>
    </Dialog>
  );
}

/**
 * "INVITERET VED NAVN", each with where they stand, in the e-mail list's
 * words, and a Fjern that takes the invite back. The row's own button goes
 * with it, so focus moves to the next row's (the previous one's after the
 * last), or to the heading when the list is empty.
 */
function NamedInviteeList({
  eventId,
  people,
  failed,
}: {
  eventId: number;
  people: NamedInvitee[] | undefined;
  failed: boolean;
}) {
  const t = useT(m);
  const locale = useLocale();
  const personName = personNameIn(locale);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  /** Where focus goes once the row taken back has left the list. */
  const focusNext = useRef<number | "heading" | null>(null);
  /** One request per person at a time: a double press sent two. */
  const inFlight = useRef(new Set<number>());
  const withdraw = useWithdrawPeopleInvite(eventId);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const statusLabel: Record<NamedInvitee["status"], string> = {
    attending: t.statusAttending,
    declined: t.statusDeclined,
    not_responded: t.statusNotResponded,
  };

  /** Focus where `focusNext` says, once that element is in the page. */
  function moveFocus() {
    const target = focusNext.current;
    if (target == null) return;
    const el = target === "heading" ? headingRef.current : buttons.current.get(target);
    if (!el) return;
    focusNext.current = null;
    el.focus();
  }
  // The list re-rendered without the row taken back.
  useEffect(moveFocus, [people]);

  async function takeBack(person: NamedInvitee) {
    const id = person.user.id;
    if (inFlight.current.has(id) || !people) return;
    inFlight.current.add(id);
    setError(null);
    const ids = people.map((p) => p.user.id);
    const at = ids.indexOf(id);
    const next = ids[at + 1] ?? ids[at - 1];
    try {
      // Awaited, not `onSuccess`: TanStack calls only the latest `mutate`'s own callbacks.
      await withdraw.mutateAsync(id);
      focusNext.current = next ?? "heading";
      setNote(t.withdrawnNamed(personName(person.user)));
      // The list may already be drawn without the row: then the effect has been.
      if (!buttons.current.has(id)) moveFocus();
    } catch (e) {
      setNote("");
      setError(errorText(e, t.withdrawFailed));
    } finally {
      inFlight.current.delete(id);
    }
  }

  return (
    <section aria-labelledby={headingId} className="flex min-h-0 flex-col gap-2">
      <h3 ref={headingRef} id={headingId} tabIndex={-1} className="text-sm font-semibold text-foreground">
        {t.namedHeading}
      </h3>
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {note}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {failed && !people ? (
        <p role="alert" className="text-sm text-destructive">
          {t.listUnreadable}
        </p>
      ) : !people ? (
        <p className="text-sm text-muted-foreground">{t.loading}</p>
      ) : people.length === 0 ? (
        <p className="text-sm text-subtle-foreground">{t.namedNone}</p>
      ) : (
        <ul className="min-h-28 divide-y divide-border overflow-y-auto">
          {people.map((person) => {
            const name = personName(person.user);
            return (
              <li key={person.user.id} className="flex items-center gap-3 py-2">
                <Avatar url={person.user.avatar.small} name={name} alt="" size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{name}</p>
                  <p className="text-xs text-muted-foreground">{statusLabel[person.status]}</p>
                </div>
                <Button
                  ref={(el) => {
                    if (el) buttons.current.set(person.user.id, el);
                    else buttons.current.delete(person.user.id);
                  }}
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={t.withdrawNamed(name)}
                  onClick={() => void takeBack(person)}
                >
                  {t.remove}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
