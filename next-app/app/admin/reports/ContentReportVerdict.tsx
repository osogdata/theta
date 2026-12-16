"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { STAFF_CONTENT_REPORTS_KEY } from "@/lib/hooks/useStaffDmReports";
import { decideContentReport, type AdminReportedContent, type StaffVerdictAction } from "@/lib/api/contentReports";
import { Button, SUCCESS_BUTTON } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Textarea } from "@/components/ui/Textarea";
import { ReporterReply } from "@/components/ReporterReply";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/staffVerdicts";

/**
 * THETA'S VERDICT ON A REPORTED POST OR COMMENT (OSO-1595), at the foot of its
 * card on `/admin/reports`: Skjul / Slet / Afvis while a report on it is open,
 * or "Vis igen" on content Theta hid. Each asks first, with a note: on Skjul
 * and Slet it goes to the author and the group's admins, on Afvis to nobody,
 * never to the reporters, and the field says which. Afvis has a
 * second field, a reply that does go to the reporters. A verdict
 * acts on the content, so it closes every open report on it; it is sent with
 * the newest open report's id (the newest report's, for "Vis igen").
 */
export function ContentReportVerdict({ item }: { item: AdminReportedContent }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<StaffVerdictAction | null>(null);
  const [note, setNote] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const what = item.kind === "comment" ? t.theComment : t.thePost;
  const openReport = item.reports.find((r) => r.status === "pending");
  const reportId = (openReport ?? item.reports[0])?.id;

  const decide = useMutation({
    mutationFn: (action: StaffVerdictAction) =>
      decideContentReport(reportId!, action, action === "unhide" ? null : note.trim() || null, reply.trim() || null),
    onSuccess: () => {
      setAsking(null);
      setNote("");
      setReply("");
      void queryClient.invalidateQueries({ queryKey: STAFF_CONTENT_REPORTS_KEY });
    },
    onError: () => setError(t.failed),
  });

  const ask = (action: StaffVerdictAction) => {
    setError(null);
    setNote("");
    setReply("");
    setAsking(action);
  };

  const pending = openReport !== undefined;
  const removable = pending && (item.contentState === "visible" || item.contentState === "hidden");
  const dialog = asking
    ? {
        hide: { title: t.hideTitle, hint: t.hideHint, label: t.hide },
        delete: { title: t.deleteTitle, hint: t.deleteHint, label: t.delete },
        dismiss: { title: t.dismissTitle, hint: t.dismissHint, label: t.dismiss },
        unhide: { title: t.unhideTitle, hint: t.unhideHint, label: t.unhide },
      }[asking]
    : null;

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        {removable && (
          <>
            <Button size="sm" variant="secondary" onClick={() => ask("hide")} aria-label={t.hideFor(what)}>
              {t.hide}
            </Button>
            <Button size="sm" variant="destructive" onClick={() => ask("delete")} aria-label={t.deleteFor(what)}>
              {t.delete}
            </Button>
          </>
        )}
        {pending && (
          <Button size="sm" variant="outline" onClick={() => ask("dismiss")} aria-label={t.dismissFor(what)}>
            {t.dismiss}
          </Button>
        )}
        {item.contentState === "staffHidden" && reportId !== undefined && (
          <button
            type="button"
            onClick={() => ask("unhide")}
            aria-label={t.unhideFor(what)}
            className={`min-h-8 px-3 py-1 text-xs ${SUCCESS_BUTTON} rounded-lg font-medium transition-colors`}
          >
            {t.unhide}
          </button>
        )}
      </div>

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.title ?? ""}
        description={dialog?.hint}
        confirmLabel={dialog?.label}
        variant={asking === "delete" ? "destructive" : "primary"}
        pending={decide.isPending}
        onConfirm={() => asking && decide.mutate(asking)}
        onCancel={() => setAsking(null)}
      >
        {asking !== "unhide" && (
          <>
            <label htmlFor={`verdict-note-${item.postId}`} className="block text-sm font-medium text-foreground">
              {t.noteLabel}
            </label>
            <Textarea
              id={`verdict-note-${item.postId}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-describedby={`verdict-note-hint-${item.postId}`}
              maxLength={1000}
              rows={3}
            />
            <p id={`verdict-note-hint-${item.postId}`} className="text-xs text-subtle-foreground">
              {asking === "dismiss" ? t.noteHintDismiss : t.noteHint}
            </p>
          </>
        )}
        {asking === "dismiss" && (
          <ReporterReply id={`verdict-reply-${item.postId}`} value={reply} onChange={setReply} />
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
