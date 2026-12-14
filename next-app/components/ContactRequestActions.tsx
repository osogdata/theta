"use client";

import { useEffect, useRef, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { personNameIn } from "@/app/beskeder/participants";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { errorText } from "@/lib/errors";
import { useAcceptContactRequest, useDeclineContactRequest } from "@/lib/hooks/useContacts";
import { useMarkNotificationRead, type Notification } from "@/lib/hooks/useNotifications";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";

/**
 * ACCEPTER / AFVIS ON A CONTACT REQUEST'S NOTIFICATION (OSO-2340, spec D6),
 * under the row's link, on /notifikationer and in the bell's dropdown alike.
 * Nothing for any other notification.
 *
 * Answered, the buttons give way to what happened ("I er nu kontakter",
 * "Anmodningen er afvist."), read out and given focus, as the buttons that had
 * it are gone. A request already gone (withdrawn, or answered on Kontakter)
 * says so quietly; the notification itself does not know. Answering is
 * reading it, so an unread row is marked read.
 */
export function ContactRequestActions({ n, className }: { n: Notification; className?: string }) {
  if (n.notificationType !== "contact_request") return null;
  const requestId = n.template.params.contactRequestId;
  if (typeof requestId !== "number") return null;
  return <Answer n={n} requestId={requestId} className={className} />;
}

function Answer({ n, requestId, className }: { n: Notification; requestId: number; className?: string }) {
  const t = useT(m);
  const locale = useLocale();
  const who = n.actor ? personNameIn(locale)(n.actor) : String(n.template.params.actorName ?? "");
  const accept = useAcceptContactRequest();
  const decline = useDeclineContactRequest();
  const markRead = useMarkNotificationRead();
  const { intercept } = useVerificationGate();
  /** One press, from the first click: `isPending` is drawn a tick late. */
  const lock = useSubmitLock();
  const [outcome, setOutcome] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = accept.isPending || decline.isPending;

  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!outcome) return;
    const active = document.activeElement;
    if (!active || active === document.body) status.current?.focus();
  }, [outcome]);

  const settle = (said: string) => {
    setOutcome(said);
    if (!n.isRead && n.can.markRead) void markRead(n.id, n.groupedIds);
  };
  const handlers = (done: string) => {
    setFailed(null);
    return {
      onSuccess: () => settle(done),
      onError: (error: unknown) => {
        if (isThetaError(error, "notFound")) settle(t.requestGone);
        // The verification sheet says its own.
        else if (!isThetaError(error, "identityVerificationRequired")) setFailed(errorText(error, t.actionFailed));
      },
    };
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {!outcome && (
        <div className="flex gap-2">
          <Button
            size="sm"
            aria-disabled={busy || undefined}
            className="min-h-11 aria-disabled:opacity-50"
            aria-label={t.acceptFrom(who)}
            onClick={() => {
              // Accepting is a write: read-only, the verification sheet instead.
              if (busy || intercept()) return;
              lock(() => accept.mutateAsync(requestId, handlers(t.nowContacts)));
            }}
          >
            {t.accept}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-disabled={busy || undefined}
            className="min-h-11 aria-disabled:opacity-50"
            aria-label={t.declineFrom(who)}
            onClick={() => !busy && lock(() => decline.mutateAsync(requestId, handlers(t.declined)))}
          >
            {t.decline}
          </Button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {failed}
        </p>
      )}
      {/* Mounted before it has words, so they are read out when they come. */}
      <p ref={status} role="status" tabIndex={-1} className="text-sm text-muted-foreground empty:hidden">
        {outcome ?? ""}
      </p>
    </div>
  );
}
