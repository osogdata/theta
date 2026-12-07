"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { STAFF_CONTENT_REPORTS_KEY } from "@/lib/hooks/useStaffDmReports";
import { decideContentReport, type AdminContentReport, type StaffVerdictAction } from "@/lib/api/contentReports";
import { Button, SUCCESS_BUTTON } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Textarea } from "@/components/ui/Textarea";
import { unlinkHashtags } from "@/components/PostHtml";
import { personNameIn } from "@/app/beskeder/participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/staffVerdicts";
import suspensionMessages from "@/lib/i18n/messages/accountSuspension";
import { SuspendAccountDialog } from "@/components/AccountSuspension";

/**
 * THETA'S VERDICT ON A REPORTED POST OR COMMENT (OSO-1595), under its row on
 * `/admin/reports`: the copy of what was reported, who wrote it, where it
 * stands now, and Skjul / Slet / Afvis while the report is open, or "Vis
 * igen" on content Theta hid. Each asks first, with a note that goes to the
 * author and the group's admins and never to the reporter.
 */
export function ContentReportVerdict({ report }: { report: AdminContentReport }) {
  const t = useT(m);
  const ts = useT(suspensionMessages);
  const name = personNameIn(useLocale());
  const [suspending, setSuspending] = useState(false);
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<StaffVerdictAction | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const what = report.kind === "comment" ? t.theComment : t.thePost;

  const decide = useMutation({
    mutationFn: (action: StaffVerdictAction) =>
      decideContentReport(report.id, action, action === "unhide" ? null : note.trim() || null),
    onSuccess: () => {
      setAsking(null);
      setNote("");
      void queryClient.invalidateQueries({ queryKey: STAFF_CONTENT_REPORTS_KEY });
    },
    onError: () => setError(t.failed),
  });

  const ask = (action: StaffVerdictAction) => {
    setError(null);
    setNote("");
    setAsking(action);
  };

  const pending = report.status === "pending";
  const removable = pending && (report.contentState === "visible" || report.contentState === "hidden");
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
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground">
          {t.state(report.contentState)}
        </span>
        {report.status !== "pending" && (
          <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground">
            {report.status === "dismissed" ? t.closed("dismissed") : report.outcome ? t.closed(report.outcome) : null}
          </span>
        )}
        <span className="text-subtle-foreground">
          {report.author ? t.author(name(report.author)) : t.anonymousAuthor}
        </span>
      </div>

      <div>
        <p className="text-xs font-medium text-subtle-foreground mb-1">{t.reported}</p>
        {report.snapshot ? (
          <div className="text-sm text-foreground bg-surface rounded-lg p-3 border border-border max-h-40 overflow-y-auto">
            {report.snapshot.title && <p className="font-semibold mb-1">{report.snapshot.title}</p>}
            <div
              /* The post's own sanitized HTML, as ModerationQueue shows it. */
              className="prose prose-sm dark:prose-invert prose-p:my-1 prose-headings:my-2 theta-emoji-scale"
              dangerouslySetInnerHTML={{ __html: unlinkHashtags(report.snapshot.bodyHtml) }}
            />
          </div>
        ) : (
          <p className="text-sm text-subtle-foreground">{t.noCopy}</p>
        )}
      </div>

      {report.note && <p className="text-sm text-muted-foreground">{t.noteShown(report.note)}</p>}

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
        {report.author && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSuspending(true)}
            aria-label={ts.suspendAuthorFor(name(report.author))}
          >
            {ts.suspendAuthor}
          </Button>
        )}
        {report.contentState === "staffHidden" && (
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

      {report.author && (
        <SuspendAccountDialog
          userId={report.author.id}
          name={name(report.author)}
          open={suspending}
          onClose={() => setSuspending(false)}
        />
      )}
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
            <label htmlFor={`verdict-note-${report.id}`} className="block text-sm font-medium text-foreground">
              {t.noteLabel}
            </label>
            <Textarea
              id={`verdict-note-${report.id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-describedby={`verdict-note-hint-${report.id}`}
              maxLength={1000}
              rows={3}
            />
            <p id={`verdict-note-hint-${report.id}`} className="text-xs text-subtle-foreground">
              {t.noteHint}
            </p>
          </>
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
