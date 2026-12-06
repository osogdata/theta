"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";
import { closeReportedGroup, reopenReportedGroup, type AdminGroupReport } from "@/lib/api/groupReports";
import { STAFF_GROUP_REPORTS_KEY } from "@/lib/hooks/useStaffDmReports";
import { TimeAgo } from "@/components/TimeAgo";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Textarea } from "@/components/ui/Textarea";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupClose";

/**
 * "LUK GRUPPEN" / "GENÅBN GRUPPEN" on a group report in the staff queue
 * (OSO-1722). Closing asks for a note, which the group's admins get by mail;
 * reopening asks only to be sure. Both answer the report as it now stands,
 * and the whole queue is read anew: closing closes the group's other pending
 * reports too, and every row about the group shows it closed.
 */
export function GroupCloseControls({ report }: { report: AdminGroupReport }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<"close" | "reopen" | null>(null);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);

  const act = useMutation({
    mutationFn: (what: "close" | "reopen") =>
      what === "close" ? closeReportedGroup(report.id, note.trim()) : reopenReportedGroup(report.id),
    // After a 409 too: somebody else closed or reopened it, and the row shows that.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: STAFF_GROUP_REPORTS_KEY }),
  });

  // A server from before the fields (a rolling deploy) offers neither.
  const closedAt = report.groupClosedAt ?? null;
  const group = report.group;
  if (!group) return null;

  function ask(what: "close" | "reopen") {
    setNote("");
    setFailed(false);
    setAsking(what);
  }

  async function confirm() {
    if (!asking) return;
    setFailed(false);
    try {
      await act.mutateAsync(asking);
      setAsking(null);
    } catch (error) {
      // Already done by somebody else: nothing to retry, the row is read anew.
      if (error instanceof ThetaError && error.status === 409) setAsking(null);
      // Otherwise the dialog stays open with the note, so trying again is one click.
      else setFailed(true);
    }
  }

  return (
    <>
      {closedAt && (
        <p className="w-full text-xs font-medium text-foreground">
          {t.closed(<TimeAgo date={closedAt} />)}
          {!report.can.reopenGroup && <span className="block font-normal text-muted-foreground">{t.closedWithParent}</span>}
        </p>
      )}
      {report.can.closeGroup && (
        <Button size="sm" variant="destructive" onClick={() => ask("close")} aria-label={t.closeFor(group.name)}>
          {t.close}
        </Button>
      )}
      {report.can.reopenGroup && (
        <Button size="sm" variant="secondary" onClick={() => ask("reopen")} aria-label={t.reopenFor(group.name)}>
          {t.reopen}
        </Button>
      )}

      <ConfirmDialog
        open={asking !== null}
        title={asking === "reopen" ? t.reopenTitle(group.name) : t.closeTitle(group.name)}
        description={asking === "reopen" ? t.reopenBody : t.closeBody}
        confirmLabel={asking === "reopen" ? t.reopen : t.close}
        variant={asking === "reopen" ? "primary" : "destructive"}
        pending={act.isPending}
        confirmDisabled={asking === "close" && note.trim() === ""}
        onConfirm={confirm}
        onCancel={() => setAsking(null)}
      >
        {asking === "close" && (
          <>
            <label htmlFor={`close-note-${report.id}`} className="block text-sm font-medium text-foreground">
              {t.note}
            </label>
            <Textarea
              id={`close-note-${report.id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-describedby={`close-note-hint-${report.id}`}
              maxLength={500}
              rows={3}
              required
              autoFocus
            />
            <p id={`close-note-hint-${report.id}`} className="text-xs text-muted-foreground">
              {t.noteHint}
            </p>
          </>
        )}
        {failed && (
          <p role="alert" className="text-xs text-destructive">
            {asking === "reopen" ? t.reopenFailed : t.closeFailed}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
