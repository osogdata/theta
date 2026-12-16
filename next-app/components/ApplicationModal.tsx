"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cApplication";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Field } from "@/components/ui/Field";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";

/**
 * The questions a group asks an applicant, and the answers going back.
 *
 * IT LIVES HERE RATHER THAN IN `GroupHeader` (OSO-763), which was its only
 * caller until the join prompt under a post learned to send the request
 * itself. The server refuses a `PUT /groups/{ref}/membership` unless every
 * question is answered (`answersFor`, `routes/v1/memberships.ts`), so the
 * form cannot be private to one component.
 */
export function ApplicationModal({
  questions,
  onSubmit,
  onClose,
  isPending,
  error = null,
}: {
  questions: string[];
  onSubmit: (answers: Record<string, string>) => void;
  onClose: () => void;
  isPending: boolean;
  /**
   * The server's refusal, shown where the answers are: a caller's own error
   * line would sit behind this component's backdrop, unread. `GroupHeader`
   * passes none.
   */
  error?: string | null;
}) {
  const t = useT(m);
  const [answers, setAnswers] = useState<Record<string, string>>(
    Object.fromEntries(questions.map((q) => [q, ""]))
  );

  const allAnswered = questions.every((q) => answers[q]?.trim());

  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.title}</DialogTitle>
        <p className="text-xs text-muted-foreground">{t.intro}</p>
      </DialogHeader>
      <DialogBody className="space-y-4">
        {questions.map((question, i) => (
          <Field key={i} label={question}>
            {(input) => (
              <textarea
                {...input}
                value={answers[question] ?? ""}
                onChange={(e) =>
                  setAnswers({ ...answers, [question]: e.target.value })
                }
                rows={2}
                className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent resize-vertical"
              />
            )}
          </Field>
        ))}
      </DialogBody>
      <DialogFooter className="flex-wrap gap-2">
        {error && (
          <p role="alert" className="mr-auto text-sm text-destructive">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={() => onSubmit(answers)}
          disabled={!allAnswered || isPending}
          className={`px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
        >
          {isPending ? t.sendingDots : t.submit}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
