"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { isThetaError, type components } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Segmented } from "@/components/ui/Segmented";
import { Textarea } from "@/components/ui/Textarea";
import { MessagesIcon } from "@/components/HeaderIcons";
import { VerifiedBadge } from "@/components/MitidBadge";
import { NameBadge } from "@/components/NameBadge";
import { errorText } from "@/lib/errors";
import { formatMonthYear, formatShortDateTime } from "@/lib/dates";
import { useSendMessageById } from "@/lib/hooks/useSendMessageById";
import {
  useAttendanceDecision,
  useAttendanceRequests,
  type AttendanceDecision,
  type AttendanceRequest,
  type AttendanceRequestStatus,
} from "@/lib/hooks/useAttendanceRequests";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/eventAttendanceAdmin";
import composeMessages from "@/lib/i18n/messages/dmsCompose";
import profileMessages from "@/lib/i18n/messages/cProfile";

/**
 * THE "ANMODNINGER" TAB OF AN INVITE-ONLY EVENT (invite-only events spec) —
 * beside Deltagere / Interesserede, for its editors (`can.manageAttendance`).
 *
 * Pending requests, oldest first, each approved or declined on its own row or
 * ticked and decided together; and "Afviste", where an earlier decline can be
 * undone ("Godkend alligevel"). A decline may carry one message, sent as from
 * "arrangørerne" — never the editor's name.
 *
 * Approving past the seats is refused whole (`409 eventAtCapacity`): nothing
 * is approved, and the editor is told to raise the seats first.
 */

type UserId = components["schemas"]["UserSummary"]["id"];

/** A decline's message, as the server caps it. */
export const MAX_DECLINE_MESSAGE = 500;

function decisionError(err: unknown, t: { atCapacity: string; decisionFailed: string }): string {
  return isThetaError(err, "eventAtCapacity") ? t.atCapacity : errorText(err, t.decisionFailed);
}

export function EventAttendanceRequests({ event }: { event: ThetaEvent }) {
  const t = useT(m);
  const locale = useLocale();
  const [status, setStatus] = useState<AttendanceRequestStatus>("pending");
  const [selected, setSelected] = useState<Set<UserId>>(new Set());
  /** Who the decline dialog is about to decline, or null while it is closed. */
  const [declining, setDeclining] = useState<UserId[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = useAttendanceRequests(event.id, status);
  const decide = useAttendanceDecision(event.id);
  const requests = query.data?.pages.flatMap((page) => page.items) ?? [];
  // What is ticked and still on screen: a decided row leaves the list.
  const ticked = requests.filter((r) => selected.has(r.user.id)).map((r) => r.user.id);
  const pending = status === "pending";

  function run(decision: AttendanceDecision, after?: () => void) {
    setNotice(null);
    setError(null);
    decide.mutate(decision, {
      onSuccess: (result) => {
        setSelected(new Set());
        setNotice(decision.decision === "approve" ? t.approvedN(result.approved) : t.declinedN(result.declined));
        after?.();
      },
      onError: (err) => setError(decisionError(err, t)),
    });
  }

  function toggle(id: UserId) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const allTicked = requests.length > 0 && ticked.length === requests.length;

  return (
    <div className="space-y-3">
      <Segmented
        label={t.requestsView}
        value={status}
        onChange={(next) => {
          setStatus(next);
          setSelected(new Set());
          setNotice(null);
          setError(null);
        }}
        options={[
          { value: "pending", label: t.pending },
          { value: "declined", label: t.declined },
        ]}
      />

      {/* Announced where it lands: the row it was about is gone by now. */}
      <div aria-live="polite" className="text-sm">
        {notice && <p className="text-success-muted-foreground">{notice}</p>}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {pending && requests.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Checkbox
            checked={allTicked}
            onChange={() => setSelected(allTicked ? new Set() : new Set(requests.map((r) => r.user.id)))}
            label={<span className="text-sm text-foreground">{t.selectAll}</span>}
          />
          <div className="ml-auto flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={ticked.length === 0 || decide.isPending}
              onClick={() => run({ userIds: ticked, decision: "approve" })}
            >
              {t.approveSelected(ticked.length)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={ticked.length === 0 || decide.isPending}
              onClick={() => setDeclining(ticked)}
            >
              {t.declineSelected(ticked.length)}
            </Button>
          </div>
        </div>
      )}

      {query.isPending ? (
        <p className="py-4 text-center text-sm text-subtle-foreground">{t.loading}</p>
      ) : query.isError && requests.length === 0 ? (
        <p role="alert" className="py-4 text-center text-sm text-destructive">
          {t.requestsUnreadable}
        </p>
      ) : requests.length === 0 ? (
        <p className="py-4 text-center text-sm text-subtle-foreground">{pending ? t.noPending : t.noDeclined}</p>
      ) : (
        <ul className="divide-y divide-border">
          {requests.map((request) => (
            <RequestRow
              key={request.user.id}
              request={request}
              locale={locale}
              selected={selected.has(request.user.id)}
              onToggle={() => toggle(request.user.id)}
              busy={decide.isPending}
              onApprove={() => run({ userIds: [request.user.id], decision: "approve" })}
              onDecline={() => setDeclining([request.user.id])}
            />
          ))}
        </ul>
      )}

      {query.hasNextPage && (
        <button
          type="button"
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          className="w-full py-3 text-sm text-primary hover:underline disabled:opacity-50"
        >
          {query.isFetchingNextPage ? t.loading : t.showMore}
        </button>
      )}

      <DeclineDialog
        count={declining?.length ?? 0}
        open={declining !== null}
        pending={decide.isPending}
        error={declining !== null ? error : null}
        onCancel={() => {
          setDeclining(null);
          setError(null);
        }}
        onConfirm={(message) =>
          declining && run({ userIds: declining, decision: "decline", message }, () => setDeclining(null))
        }
      />
    </div>
  );
}

function RequestRow({
  request,
  locale,
  selected,
  onToggle,
  busy,
  onApprove,
  onDecline,
}: {
  request: AttendanceRequest;
  locale: ReturnType<typeof useLocale>;
  selected: boolean;
  onToggle: () => void;
  busy: boolean;
  onApprove: () => void;
  onDecline: () => void;
}) {
  const t = useT(m);
  /**
   * "Skriv": the profile's "Send besked", the same hook — into the 1:1 there
   * is, or a new one. Not asked ahead (`false`): a page of rows would be a
   * request each; the click asks for its own person.
   */
  const dm = useSendMessageById(request.user.id, false, request.user.name ?? "");
  const name = request.user.name ?? "";
  const pending = request.status === "pending";
  const when =
    pending || !request.decidedAt
      ? t.requestedAt(formatShortDateTime(request.createdAt, locale))
      : t.declinedAt(formatShortDateTime(request.decidedAt, locale));
  return (
    <li className="flex flex-wrap items-start gap-3 py-3">
      {pending && (
        <div className="pt-1.5">
          <Checkbox
            checked={selected}
            onChange={onToggle}
            aria-label={t.select(name)}
            label={<span className="sr-only">{t.select(name)}</span>}
          />
        </div>
      )}
      <Link href={`/profil/${request.user.id}`} className="shrink-0">
        <Avatar url={request.user.avatar.medium} name={name} size="sm" />
      </Link>
      <div className="min-w-0 flex-1">
        <Link href={`/profil/${request.user.id}`} className="text-sm font-medium text-foreground hover:underline">
          {name}
        </Link>
        <NameBadge nameVerified={request.user.nameVerified} className="ml-1" />
        <p className="text-xs text-muted-foreground">{when}</p>
        <RequesterContext request={request} locale={locale} />
        {request.note && (
          <p className="mt-1 whitespace-pre-line break-words text-sm text-foreground">
            <span className="sr-only">{t.theirNote} </span>
            {request.note}
          </p>
        )}
        {!pending && request.responseMessage && (
          <p className="mt-1 whitespace-pre-line break-words text-xs text-muted-foreground">
            {t.yourAnswer} {request.responseMessage}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
        {request.can.message && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            // NOT `disabled`: a disabled button drops keyboard focus to <body> while the
            // click's lookup runs. `aria-disabled` says it, the guard keeps a double tap out.
            aria-disabled={dm.dmBusy || undefined}
            onClick={() => {
              if (!dm.dmBusy) void dm.handleSendMessage();
            }}
            aria-label={t.writeTo(name)}
            className="gap-1.5 aria-disabled:opacity-50"
          >
            <MessagesIcon size={14} />
            {t.write}
          </Button>
        )}
        {pending ? (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={onApprove} aria-label={t.approveOne(name)}>
              {t.approve}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onDecline}
              aria-label={t.declineOne(name)}
            >
              {t.decline}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onApprove}
            aria-label={t.approveAnywayOne(name)}
          >
            {t.approveAnyway}
          </Button>
        )}
      </div>
      {/* Under the row, full width: inside the button column it squeezed the text at phone width. */}
      {dm.dmError && (
        <p role="alert" className="w-full text-xs text-destructive">
          {dm.dmError}
        </p>
      )}
    </li>
  );
}

/**
 * WHO IS ASKING (OSO-1340): what the requester's profile would tell the
 * organiser — the MitID badge, how long they have been on Theta and the groups
 * the two share — so a stranger's request is not a bare name.
 */
function RequesterContext({ request, locale }: { request: AttendanceRequest; locale: ReturnType<typeof useLocale> }) {
  const t = useT(m);
  const tp = useT(profileMessages);
  const td = useT(composeMessages);
  const shared = request.sharedGroups;
  const more = shared ? shared.total - shared.groups.length : 0;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <VerifiedBadge person={request} />
      <span>{tp.memberSince(formatMonthYear(request.memberSince, locale))}</span>
      {shared && (
        <span className="min-w-0 break-words">
          {td.sharedGroups(shared.groups.map((g) => g.name))}
          {more > 0 && (
            <>
              <span aria-hidden="true"> +{more}</span>
              <span className="sr-only"> {t.moreSharedGroups(more)}</span>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/** A decline with an optional message — one message for one person or many. */
export function DeclineDialog({
  open,
  count,
  title,
  description,
  confirmLabel,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  count: number;
  title?: string;
  description?: string;
  confirmLabel?: string;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (message: string) => void;
}) {
  const t = useT(m);
  const [message, setMessage] = useState("");
  const boxId = useId();
  const helpId = useId();
  const counterId = useId();
  // Emptied on each opening: the last decline's words are not this one's.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setMessage("");
  }
  return (
    <Dialog open={open} onClose={pending ? undefined : onCancel}>
      <DialogHeader onClose={onCancel} closeDisabled={pending}>
        <DialogTitle>{title ?? t.declineTitle(count)}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <DialogBody className="space-y-1">
        <label htmlFor={boxId} className="block text-sm font-medium text-foreground">
          {t.declineMessage}
        </label>
        <Textarea
          id={boxId}
          rows={3}
          maxLength={MAX_DECLINE_MESSAGE}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          aria-describedby={`${helpId} ${counterId}`}
        />
        <div className="flex justify-between gap-2 text-xs text-muted-foreground">
          <p id={helpId}>{t.declineMessageHelp}</p>
          <p id={counterId} className="shrink-0 tabular-nums">
            {t.charCount(message.length, MAX_DECLINE_MESSAGE)}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="destructive" onClick={() => onConfirm(message)} disabled={pending}>
          {pending ? t.declining : (confirmLabel ?? t.decline)}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * "FJERN" ON AN ATTENDEE'S ROW — an editor of an invite-only event taking
 * somebody off the list of who is going. Removing is declining (the spec:
 * it beats the list), so it is the same decision and the same message.
 */
export function RemoveAttendeeButton({ event, user }: { event: ThetaEvent; user: { id: UserId; name: string | null } }) {
  const t = useT(m);
  const decide = useAttendanceDecision(event.id);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = user.name ?? "";
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        aria-label={t.removeAttendee(name)}
        className="shrink-0 rounded-control p-1 text-muted-foreground hover:bg-surface-2 hover:text-destructive focus-visible:outline-2 focus-visible:outline-violet-500"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
      <DeclineDialog
        open={open}
        count={1}
        title={t.removeTitle(name)}
        description={t.removeBody}
        confirmLabel={t.remove}
        pending={decide.isPending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={(message) =>
          decide.mutate(
            { userIds: [user.id], decision: "decline", message },
            { onSuccess: () => setOpen(false), onError: (err) => setError(decisionError(err, t)) },
          )
        }
      />
    </>
  );
}
