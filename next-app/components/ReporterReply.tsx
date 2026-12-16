"use client";

import { Textarea } from "@/components/ui/Textarea";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/staffVerdicts";

/** The server's `REPORT_REPLY_MAX`: it is read in the notification list. */
const REPLY_MAX = 300;

/**
 * The optional words to whoever reported, in both of `/admin/reports`' dismiss
 * dialogs. Apart from the internal note above it, and saying that it is sent.
 */
export function ReporterReply({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const t = useT(m);
  return (
    <>
      <label htmlFor={id} className="block text-sm font-medium text-foreground">
        {t.replyLabel}
      </label>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-hint`}
        maxLength={REPLY_MAX}
        rows={3}
      />
      <p id={`${id}-hint`} className="text-xs text-subtle-foreground">
        {t.replyHint}
      </p>
    </>
  );
}
