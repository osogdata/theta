"use client";

import { useId, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { Button } from "./ui/Button";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "./ui/Dialog";
import { Textarea } from "./ui/Textarea";
import { GROUP_REPORT_REASONS, reportGroup, type GroupReportReason } from "@/lib/api/groupReports";
import { errorText } from "@/lib/errors";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupReport";
import common from "@/lib/i18n/messages/common";

/** The Anmeld page's address for a group: `/anmeld?gruppe=5` with nothing else named. */
export function groupReportHref(groupId: number): string {
  return `/anmeld?gruppe=${groupId}`;
}

/**
 * ANMELD GRUPPE — OSO-1527. One fixed reason, an optional text, and the
 * receipt once it went: the report goes to Theta's own team, never to the
 * group's admins. A second report while the first is open is the server's
 * 409, said as such. `onDone` is the receipt's close.
 */
export function GroupReportForm({ groupId, onDone }: { groupId: number; onDone: () => void }) {
  const t = useT(m);
  return (
    <ReasonReportForm
      reasons={GROUP_REPORT_REASONS}
      t={t}
      send={(reason: GroupReportReason, text) => reportGroup(groupId, { reason, text })}
      onDone={onDone}
    />
  );
}

/** The words a reason form says; a group's (`groupReport`) and a profile's (`userReport`) both fit. */
export interface ReasonReportCopy<R extends string> {
  intro: string;
  why: string;
  reason: (reason: R) => string;
  more: string;
  send: string;
  sending: string;
  failed: string;
  already: string;
  thanks: string;
  receipt: string;
}

/**
 * A REPORT TO THETA'S TEAM WITH ONE FIXED REASON: a group (above) or a person
 * from their profile (`UserReport`). `send` is the write; its `409` is "you
 * already did", said as such; any other failure says the server's own words
 * where it has them, as the daily cap's `429` (OSO-2216).
 */
export function ReasonReportForm<R extends string>({
  reasons,
  t,
  send,
  onDone,
}: {
  reasons: readonly R[];
  t: ReasonReportCopy<R>;
  send: (reason: R, text: string | null) => Promise<unknown>;
  onDone: () => void;
}) {
  const tc = useT(common);
  const ids = useId();
  const [reason, setReason] = useState<R | null>(null);
  const [text, setText] = useState("");
  const [state, setState] = useState<"form" | "sending" | "sent" | "already" | "failed">("form");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!reason) return;
    setState("sending");
    try {
      await send(reason, text.trim() || null);
      setState("sent");
    } catch (e) {
      if (isThetaError(e, "conflict")) {
        setState("already");
      } else {
        // The server's own words where it has them: the daily cap (OSO-2216).
        setError(errorText(e, t.failed));
        setState("failed");
      }
    }
  };

  if (state === "sent" || state === "already") {
    return (
      <div className="space-y-3">
        <div role="status">
          {state === "sent" ? (
            <>
              <p className="font-semibold text-foreground">{t.thanks}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t.receipt}</p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t.already}</p>
          )}
        </div>
        <div className="flex justify-end">
          <Button onClick={onDone}>{tc.close}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t.intro}</p>
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-foreground">{t.why}</legend>
        {reasons.map((r) => (
          // The whole row picks the reason, and is at least 44px to tap.
          <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 py-1.5">
            <input
              type="radio"
              name={`${ids}-reason`}
              value={r}
              checked={reason === r}
              onChange={() => setReason(r)}
              className="h-4 w-4 shrink-0 accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:forced-color-adjust-auto"
            />
            <span className="text-sm text-foreground">{t.reason(r)}</span>
          </label>
        ))}
      </fieldset>
      <div>
        <label htmlFor={`${ids}-text`} className="mb-1 block text-sm font-medium text-foreground">
          {t.more}
        </label>
        <Textarea id={`${ids}-text`} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} rows={3} />
      </div>
      {state === "failed" && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button variant="destructive" onClick={() => void submit()} disabled={!reason || state === "sending"}>
          {state === "sending" ? t.sending : t.send}
        </Button>
      </div>
    </div>
  );
}

/**
 * "Anmeld gruppe" from the group's "⋯" or membership menu: a dialog from `sm`
 * up and the Anmeld page on a phone (OSO-1532's split). `start` opens it,
 * `dialog` is where the caller draws it.
 */
export function useGroupReport(groupId: number) {
  const t = useT(m);
  const { open, start, close } = usePageOrDialog(() => groupReportHref(groupId));
  const dialog = open ? (
    <Dialog open onClose={close} align="top">
      <DialogHeader onClose={close}>
        <DialogTitle>{t.reportGroup}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <GroupReportForm groupId={groupId} onDone={close} />
      </DialogBody>
    </Dialog>
  ) : null;
  return { start: () => start(), dialog };
}
