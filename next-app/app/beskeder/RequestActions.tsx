"use client";

import { useState } from "react";
import { SUCCESS_BUTTON } from "@/components/ui/Button";
import type { Conversation } from "@/lib/api/messages";
import {
  useAcceptRequest,
  useDeclineRequest,
} from "@/lib/hooks/useConversation";
import { useReportPerson } from "./ReportDialog";
import { requestSender } from "./participants";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";

/**
 * Acceptér / Afvis / Anmeld for a conversation the viewer has not yet
 * accepted. Rendered by RequestBanner, which stands in for the thread until
 * the decision is made.
 *
 * All three buttons are drawn from `can`, never from `isRequest`: accepting an
 * already-accepted conversation is a 200 that changes nothing, so `can.accept`
 * is true for any live seat — and a `can` that said false for an operation the
 * route accepts is exactly the divergence D11 exists to stop.
 */
export function RequestActions({
  conversation,
}: {
  conversation: Conversation;
}) {
  const t = useT(m);
  const [error, setError] = useState<string | null>(null);
  const report = useReportPerson({ conversationId: conversation.id, defaultBlock: true });

  const accept = useAcceptRequest(conversation.id);
  const decline = useDeclineRequest(conversation.id);

  // Who the request is from (OSO-1630). Nobody to name, no Rapportér here:
  // without a person the report is a 422 every time.
  const sender = requestSender(conversation);

  async function handleAccept() {
    setError(null);
    try {
      await accept.mutateAsync();
    } catch {
      setError(t.acceptFailed);
    }
  }

  async function handleDecline() {
    if (!confirm(t.declineConfirm)) return;
    setError(null);
    try {
      await decline.mutateAsync();
    } catch {
      setError(t.declineFailed);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleAccept}
          disabled={!conversation.can.accept || accept.isPending}
          className={`px-3 py-1.5 text-sm font-medium ${SUCCESS_BUTTON} rounded-xl transition-colors disabled:opacity-50`}
        >
          {accept.isPending ? t.accepting : t.accept}
        </button>
        <button
          type="button"
          onClick={handleDecline}
          disabled={!conversation.can.decline || decline.isPending}
          className="px-3 py-1.5 text-sm font-medium text-foreground bg-muted rounded-xl hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
        >
          {decline.isPending ? t.declining : t.decline}
        </button>
        {conversation.can.report && sender && (
          <button
            type="button"
            onClick={() => report.start(sender.id)}
            className="px-3 py-1.5 text-sm font-medium text-destructive rounded-xl hover:bg-red-50 dark:hover:bg-red-950 transition-colors"
          >
            {t.report}
          </button>
        )}
      </div>

      {error && (
        <p className="text-xs text-destructive">{error}</p>
      )}

      {report.dialog}
    </>
  );
}
