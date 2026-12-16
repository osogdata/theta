"use client";

import { useRef, useState } from "react";
import { newIdempotencyKey } from "@theta/api-client";
import { AdminCard } from "@/components/AdminSection";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { LoadGate } from "@/components/ui/Loading";
import { Notice } from "@/components/ui/Notice";
import { Textarea } from "@/components/ui/Textarea";
import { errorText } from "@/lib/errors";
import {
  useReplyToVerificationRequest,
  useSaveVerificationReplyTemplate,
  useVerificationReplyTemplates,
  type AdminVerificationRequest,
  type VerificationReplyTemplate,
} from "@/lib/hooks/useAdminVerification";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/adminVerification";

/** The tags in the order the page shows them. */
export const TAGS = ["unwilling", "technical", "foreign", "faroese", "other"] as const satisfies readonly VerificationReplyTemplate["tag"][];

/** A subject and a text, and what to do with them: a reply to send, a standard reply to save. */
function MailForm({
  label,
  initial,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial: { subject: string; body: string };
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (mail: { subject: string; body: string }) => void;
  onCancel: () => void;
}) {
  const t = useT(m);
  const [subject, setSubject] = useState(initial.subject);
  const [body, setBody] = useState(initial.body);
  return (
    <form
      className="space-y-3 rounded-lg bg-muted p-3"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ subject: subject.trim(), body: body.trim() });
      }}
    >
      <p className="text-sm font-semibold text-foreground">{label}</p>
      <Field label={t.replySubject}>
        {(input) => <Input {...input} maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} />}
      </Field>
      <Field label={t.replyBody}>
        {(input) => <Textarea {...input} rows={12} maxLength={10_000} value={body} onChange={(e) => setBody(e.target.value)} />}
      </Field>
      <p className="text-xs text-muted-foreground">{t.replyHelp}</p>
      {error != null && <Notice tone="destructive" role="alert">{errorText(error, t.actionFailed)}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || !subject.trim() || !body.trim()}>
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}

/** One button per standard reply; it opens the text, ready to send or change. The request's own tag stands out. */
export function ReplyButtons({ request, onSent }: { request: AdminVerificationRequest; onSent: () => void }) {
  const t = useT(m);
  const templates = useVerificationReplyTemplates();
  const reply = useReplyToVerificationRequest();
  const [template, setTemplate] = useState<VerificationReplyTemplate | null>(null);
  // One key per text: a retry of the same mail is the same send, a changed one is a new.
  const attempt = useRef<{ text: string; key: string } | null>(null);

  const send = async (mail: { subject: string; body: string }) => {
    const text = JSON.stringify(mail);
    if (attempt.current?.text !== text) attempt.current = { text, key: newIdempotencyKey() };
    try {
      // Awaited, not `mutate`'s own `onSuccess`: that is skipped when the refetch has already taken this row away.
      await reply.mutateAsync({ id: request.id, ...mail, idempotencyKey: attempt.current.key });
    } catch {
      return; // `reply.error` says it in the form.
    }
    attempt.current = null;
    setTemplate(null);
    onSent();
  };

  if (template) {
    return (
      <MailForm
        label={t.replyHeading(request.user.name, t.tagName(template.tag))}
        initial={template}
        submitLabel={reply.isPending ? t.replySending : t.replySend}
        pending={reply.isPending}
        error={reply.error}
        onSubmit={(mail) => void send(mail)}
        onCancel={() => {
          reply.reset();
          setTemplate(null);
        }}
      />
    );
  }
  return (
    <div role="group" aria-label={t.replyWithTo(request.user.name)} className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{t.replyWith}</span>
      {TAGS.map((tag) => {
        const found = templates.data?.find((r) => r.tag === tag);
        return (
          <Button
            key={tag}
            type="button"
            size="sm"
            variant={request.tag === tag ? "primary" : "outline"}
            disabled={!found}
            onClick={() => found && setTemplate(found)}
          >
            {t.tagName(tag)}
          </Button>
        );
      })}
    </div>
  );
}

/** The standard replies, for every admin to edit. */
export function ReplyTemplates() {
  const t = useT(m);
  const templates = useVerificationReplyTemplates();
  const save = useSaveVerificationReplyTemplate();
  const [editing, setEditing] = useState<VerificationReplyTemplate["tag"] | null>(null);
  const [saved, setSaved] = useState<VerificationReplyTemplate["tag"] | null>(null);
  return (
    <AdminCard title={t.templatesTitle} subtitle={t.templatesIntro}>
      <LoadGate ready={!templates.isLoading} fill={false}>
        {() =>
          templates.isError ? (
            <p role="alert" className="text-sm text-destructive">{t.templatesFailed}</p>
          ) : (
            <div className="space-y-3">
              {saved && <Notice tone="success" role="status">{t.templateSaved(t.tagName(saved))}</Notice>}
              <ul className="divide-y divide-border">
                {TAGS.map((tag) => {
                  const template = templates.data?.find((r) => r.tag === tag);
                  if (!template) return null;
                  return (
                    <li key={tag} className="py-3 first:pt-0 last:pb-0">
                      {editing === tag ? (
                        <MailForm
                          label={t.tagName(tag)}
                          initial={template}
                          submitLabel={save.isPending ? t.templateSaving : t.templateSave}
                          pending={save.isPending}
                          error={save.error}
                          onSubmit={(mail) =>
                            save.mutate(
                              { tag, ...mail },
                              {
                                onSuccess: () => {
                                  setEditing(null);
                                  setSaved(tag);
                                },
                              },
                            )
                          }
                          onCancel={() => setEditing(null)}
                        />
                      ) : (
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-foreground">{t.tagName(tag)}</p>
                            <p className="text-xs text-muted-foreground break-words">{template.subject}</p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={t.templateEditNamed(t.tagName(tag))}
                            onClick={() => {
                              save.reset();
                              setSaved(null);
                              setEditing(tag);
                            }}
                          >
                            {t.templateEdit}
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )
        }
      </LoadGate>
    </AdminCard>
  );
}
