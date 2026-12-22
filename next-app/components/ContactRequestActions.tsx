"use client";

import { useEffect, useRef, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { personNameIn } from "@/app/beskeder/participants";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { errorText } from "@/lib/errors";
import { useAcceptContactRequest, useDeclineContactRequest, useMyContacts } from "@/lib/hooks/useContacts";
import type { Notification } from "@/lib/hooks/useNotifications";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";

/**
 * Edged in the link colour: on an unread row's violet ground (`UNREAD_ROW_GROUND`)
 * Accepter's fill is the ground itself in Lys, and the outline's grey edge
 * vanished in both themes. `--primary` holds 3:1 (WCAG 1.4.11) on it, and on a
 * read row, in every theme.
 */
const BUTTON = "min-h-11 border border-primary aria-disabled:opacity-50";

/**
 * ACCEPTER / AFVIS ON A CONTACT REQUEST'S NOTIFICATION (OSO-2340, spec D6),
 * under the row's link, on /notifikationer and in the bell's dropdown alike.
 * Nothing for any other notification, nor for several requests rolled into
 * one row (R17): one pair of buttons cannot answer five people, so that row
 * only opens Kontakter, where each is answered. The server sends such a row
 * without a request id as well.
 *
 * ONLY WHILE THE REQUEST WAITS: the buttons show while `GET /me/contacts`
 * lists it among the requests to you, and not before that has answered. It
 * is read again as the row mounts, and when the notification is newer than
 * the last read: a request that came with the bell's poll is not in it yet.
 * A request answered on Kontakter, on a profile or earlier, or withdrawn,
 * shows nothing; Kontakter is the record.
 *
 * Answered here, the buttons give way to what happened ("I er nu kontakter",
 * "Anmodningen er afvist."), which takes focus, as the buttons that had it are
 * gone: read once, as focus lands. Only in the row it was given in: mounted
 * again (the bell reopened), the row shows nothing. One gone meanwhile says
 * so quietly. The answer marks the notification read (`useContacts`).
 */
export function ContactRequestActions({ n, className }: { n: Notification; className?: string }) {
  if (n.notificationType !== "contact_request" || n.uniqueActorCount > 1) return null;
  const requestId = n.template.params.contactRequestId;
  if (typeof requestId !== "number") return null;
  return <Answer n={n} requestId={requestId} className={className} />;
}

function Answer({ n, requestId, className }: { n: Notification; requestId: number; className?: string }) {
  const t = useT(m);
  const locale = useLocale();
  const who = n.actor ? personNameIn(locale)(n.actor) : String(n.template.params.actorName ?? "");
  const contacts = useMyContacts({ refetchOnMount: "always" });
  const waiting = contacts.data?.incoming.some((r) => r.id === requestId) ?? false;
  // A notification newer than the list it is checked against: read once more, once.
  const askedFor = useRef<string | null>(null);
  const { dataUpdatedAt, isFetching, refetch } = contacts;
  useEffect(() => {
    if (!dataUpdatedAt || isFetching || askedFor.current === n.createdAt) return;
    if (Date.parse(n.createdAt) <= dataUpdatedAt) return;
    askedFor.current = n.createdAt;
    void refetch();
  }, [n.createdAt, dataUpdatedAt, isFetching, refetch]);
  const accept = useAcceptContactRequest();
  const decline = useDeclineContactRequest();
  const { intercept } = useVerificationGate();
  /** One press, from the first click: `isPending` is drawn a tick late. */
  const lock = useSubmitLock();
  const [outcome, setOutcome] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = accept.isPending || decline.isPending;

  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!outcome) return;
    const active = document.activeElement;
    if (!active || active === document.body) said.current?.focus();
  }, [outcome]);

  const settle = setOutcome;
  const onError = (error: unknown) => {
    if (isThetaError(error, "notFound")) settle(t.requestGone);
    // The verification sheet says its own.
    else if (!isThetaError(error, "identityVerificationRequired")) setFailed(errorText(error, t.actionFailed));
  };

  if (!outcome && !waiting && !failed) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {!outcome && waiting && (
        <div className="flex gap-2">
          <Button
            size="sm"
            aria-disabled={busy || undefined}
            className={BUTTON}
            aria-label={t.acceptFrom(who)}
            onClick={() => {
              // Accepting is a write: read-only, the verification sheet instead.
              if (busy || intercept()) return;
              setFailed(null);
              lock(() =>
                accept.mutateAsync(requestId, {
                  // "Contact" is the only answer that made you contacts (a block answers "none"): anything else, gone.
                  onSuccess: (rel) => settle(rel.state === "contact" ? t.nowContacts : t.requestGone),
                  onError,
                }),
              );
            }}
          >
            {t.accept}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-disabled={busy || undefined}
            className={BUTTON}
            aria-label={t.declineFrom(who)}
            onClick={() => {
              if (busy) return;
              setFailed(null);
              lock(() => decline.mutateAsync(requestId, { onSuccess: () => settle(t.declined), onError }));
            }}
          >
            {t.decline}
          </Button>
        </div>
      )}
      {failed && !outcome && (
        <p role="alert" className="text-xs text-destructive">
          {failed}
        </p>
      )}
      {/* Not a live region: it is read as focus lands on it, and only once. */}
      {outcome && (
        <p ref={said} tabIndex={-1} className="text-sm text-muted-foreground">
          {outcome}
        </p>
      )}
    </div>
  );
}
