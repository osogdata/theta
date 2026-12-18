"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { BackLink } from "@/components/BackLink";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Card } from "@/components/ui/Card";
import { cn } from "@/components/ui/cn";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { LoadGate } from "@/components/ui/Loading";
import { Textarea } from "@/components/ui/Textarea";
import {
  getFeedbackFaq,
  saveFeedbackFaq,
  type FeedbackFaq,
  type FeedbackFaqTopic,
} from "@/lib/api/feedbackFaq";
import { FAQ_PATH } from "@/lib/support";
import { showNotice } from "@/lib/notice";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/feedbackFaq";
import aboutMessages from "@/lib/i18n/messages/about";
import { ABOUT_COLUMN_CLASS } from "../aboutColumn";
import { Faq, type FaqTopic } from "../Faq";
import { FaqText } from "../FaqText";
import { SectionIcon } from "../SectionIcon";

const KEY = ["v1", "feedback-faq"];
const H1 = "font-display text-[26px] leading-tight tracking-[-0.02em] text-foreground";
/** As Om Theta's other boxes' headings (`H2` in app/om/page.tsx). */
const H2 = "pt-1.5 text-xl leading-7 font-semibold text-foreground";
const BODY = "text-[15px] leading-relaxed text-foreground";

/** The list, seeded by the server's read when the page had one (`loadFaq`), so the answers are in the first HTML. */
function useFaq(initial?: FeedbackFaq | null) {
  return useQuery({
    queryKey: KEY,
    queryFn: getFeedbackFaq,
    retry: retryUnlessRefused,
    ...(initial ? { initialData: initial } : {}),
  });
}

/**
 * OFTE STILLEDE SPØRGSMÅL: its own page (`/om/faq`), the bulb's menu's first
 * row, with a link up to Om Theta.
 */
export function FeedbackFaqPage({ initial }: { initial?: FeedbackFaq | null }) {
  const t = useT(m);
  const about = useT(aboutMessages);
  useTitle(t.pageTitle);
  const query = useFaq(initial);

  return (
    <div className="min-h-screen bg-ground">
      <LoadGate ready={!query.isPending} className={ABOUT_COLUMN_CLASS}>
        {() => (
          <>
            {/* Up to Om Theta, as the user guide's; in the app the header's own back button does this. */}
            <BackLink href="/om" className="native:hidden">
              {about.heading}
            </BackLink>
            <FaqCard initial={initial} page className="mt-2 native:mt-0" />
          </>
        )}
      </LoadGate>
    </div>
  );
}

/**
 * THE FAQ, ONE BOX FOR TWO PLACES: the whole of `/om/faq`, and a box on Om
 * Theta (`/om#faq`). Filled from the server, the one list the site's admins
 * keep in Redigér, which a site admin gets beside the heading in both.
 * `page` makes its heading the page's h1; on Om Theta it is a box's h2.
 */
export function FaqCard({
  initial,
  page = false,
  id,
  className,
}: {
  initial?: FeedbackFaq | null;
  page?: boolean;
  id?: string;
  className?: string;
}) {
  const t = useT(m);
  const query = useFaq(initial);
  const Heading = page ? "h1" : "h2";
  return (
    <Card id={id} className={cn("p-5 lg:p-6", className)}>
      <div className={cn("flex gap-3", page ? "items-end" : "items-start")}>
        <SectionIcon mark="faq" />
        <Heading className={cn("min-w-0 flex-1 break-words hyphens-auto", page ? H1 : H2)}>{t.title}</Heading>
        {query.data?.can.edit && (
          <Button variant="secondary" asChild className="shrink-0">
            <Link href={EDIT_PATH}>{t.edit}</Link>
          </Button>
        )}
      </div>
      <p className={`mt-3 ${BODY}`}>{t.intro}</p>
      <div className="mt-4">
        {/* Only with nothing to show: a failed refetch keeps the list. */}
        {query.isError && !query.data ? (
          <LoadFailed onRetry={() => void query.refetch()} busy={query.isFetching} />
        ) : query.data ? (
          <Answers topics={query.data.topics} topLevel={page} />
        ) : null}
      </div>
    </Card>
  );
}

const EDIT_PATH = `${FAQ_PATH}/rediger`;

/**
 * REDIGÉR, ITS OWN PAGE: a back link to the questions, then the form of the
 * whole list: topics and questions to rename, add and delete. Nothing is kept
 * until Gem ændringer, one for the whole list, awake once anything differs;
 * saved, the form stays, with "Gemt". Anyone but a site
 * admin is sent to the questions.
 */
export function FeedbackFaqEditPage() {
  const t = useT(m);
  const title = `${t.edit}: ${t.title}`;
  useTitle(title);
  const router = useRouter();
  const query = useQuery({ queryKey: KEY, queryFn: getFeedbackFaq, retry: retryUnlessRefused });
  const refused = query.data !== undefined && !query.data.can.edit;
  useEffect(() => {
    if (refused) router.replace(FAQ_PATH);
  }, [refused, router]);

  return (
    <div className="min-h-screen bg-ground">
      <LoadGate ready={!query.isPending} className={ABOUT_COLUMN_CLASS}>
        {() => (
          <>
            <BackLink href={FAQ_PATH}>{t.title}</BackLink>
            <Card className="mt-2 p-5 lg:p-6">
              <div className="flex items-end gap-3">
                <SectionIcon mark="faq" />
                <h1 className={`min-w-0 flex-1 break-words hyphens-auto ${H1}`}>{title}</h1>
              </div>
              <div className="mt-4">
                {query.isError && !query.data ? (
                  <LoadFailed onRetry={() => void query.refetch()} busy={query.isFetching} />
                ) : query.data?.can.edit ? (
                  <Editor
                    topics={query.data.topics}
                    onDone={() => showNotice(t.saved)}
                  />
                ) : null}
              </div>
            </Card>
          </>
        )}
      </LoadGate>
    </div>
  );
}

function LoadFailed({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  const t = useT(m);
  const tc = useT(common);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className={BODY}>{t.loadFailed}</p>
      <Button variant="secondary" onClick={onRetry} disabled={busy}>
        {tc.tryAgain}
      </Button>
    </div>
  );
}

function Answers({ topics, topLevel }: { topics: FeedbackFaqTopic[]; topLevel: boolean }) {
  const t = useT(m);
  if (topics.length === 0) return <p className="text-sm text-muted-foreground">{t.empty}</p>;
  const shown: FaqTopic[] = topics.map((topic) => ({
    name: topic.name,
    count: t.questionCount(topic.questions.length),
    questions: topic.questions.map((q) => ({
      question: q.question,
      answer: <FaqText text={q.answer} />,
    })),
  }));
  return <Faq topics={shown} topicsLabel={t.topics} topLevel={topLevel} />;
}

/** A row in the form, with a key of its own so a deleted row takes its fields with it. */
type DraftQuestion = { key: number; question: string; answer: string };
type DraftTopic = { key: number; name: string; questions: DraftQuestion[] };

let nextKey = 0;
const blankQuestion = (): DraftQuestion => ({ key: nextKey++, question: "", answer: "" });
/** The list as text, keys left out: Gem ændringer wakes once the form's differs from the saved one's. */
const asText = (topics: { name: string; questions: { question: string; answer: string }[] }[]) =>
  JSON.stringify(topics.map((topic) => [topic.name, topic.questions.map((q) => [q.question, q.answer])]));

/** A topic's or a question's number, big and set apart on the left, so a row is easy to find again; at least one width, so the fields line up up to 9.9. */
const NUMBER = "min-w-12 shrink-0 font-display text-2xl leading-none text-primary tabular-nums";

/** A field's label, with its number for screen readers: the eye gets it on the left. */
const numbered = (label: string, n: string) => (
  <>
    {label}
    <span className="sr-only"> {n}</span>
  </>
);

const draftOf = (topics: FeedbackFaqTopic[]): DraftTopic[] =>
  topics.map((topic) => ({
    key: nextKey++,
    name: topic.name,
    questions: topic.questions.map((q) => ({ key: nextKey++, ...q })),
  }));

/**
 * The form once saved: each field still as it was sent takes its trimmed
 * value, as the server keeps it, so Gem ændringer sleeps; a field typed in
 * while the save was under way keeps what was typed.
 */
const settled = (all: DraftTopic[], sent: DraftTopic[]): DraftTopic[] => {
  const was = new Map<string, string>();
  for (const tp of sent) {
    was.set(`${tp.key}`, tp.name);
    for (const q of tp.questions) {
      was.set(`${q.key}q`, q.question);
      was.set(`${q.key}a`, q.answer);
    }
  }
  const trim = (key: string, now: string) => (was.get(key) === now ? now.trim() : now);
  return all.map((tp) => ({
    ...tp,
    name: trim(`${tp.key}`, tp.name),
    questions: tp.questions.map((q) => ({ ...q, question: trim(`${q.key}q`, q.question), answer: trim(`${q.key}a`, q.answer) })),
  }));
};

function Editor({
  topics,
  onDone,
}: {
  topics: FeedbackFaqTopic[];
  onDone: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => draftOf(topics));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A delete waits for "Er du sikker?" in a dialog: one tap too many must not lose a question.
  const [asking, setAsking] = useState<
    { topicKey: number; questionKey?: number; text: string } | null
  >(null);

  const changed = asText(draft) !== asText(topics);

  const setTopic = (key: number, change: (topic: DraftTopic) => DraftTopic) =>
    setDraft((all) => all.map((topic) => (topic.key === key ? change(topic) : topic)));
  const setQuestion = (topicKey: number, key: number, change: Partial<DraftQuestion>) =>
    setTopic(topicKey, (topic) => ({
      ...topic,
      questions: topic.questions.map((q) => (q.key === key ? { ...q, ...change } : q)),
    }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = draft.map((topic) => ({
      name: topic.name.trim(),
      questions: topic.questions.map((q) => ({ question: q.question.trim(), answer: q.answer.trim() })),
    }));
    if (body.some((topic) => !topic.name || topic.questions.some((q) => !q.question || !q.answer))) {
      setError(t.fillAll);
      return;
    }
    const sent = draft;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveFeedbackFaq(body);
      queryClient.setQueryData<FeedbackFaq>(KEY, saved);
      // Stay on the form, as saved: Gem ændringer sleeps until the next change.
      setDraft((all) => settled(all, sent));
      setSaving(false);
      onDone();
    } catch {
      setError(t.saveFailed);
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} noValidate>
      <div className="space-y-4">
        {draft.map((topic, i) => (
          <fieldset key={topic.key} className="rounded-xl border border-border p-4">
            <legend className="sr-only">{`${t.topicName} ${i + 1}${topic.name ? `: ${topic.name}` : ""}`}</legend>
            <div className="flex items-start gap-4">
              <span aria-hidden className={NUMBER}>
                {i + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2">
                <Field label={numbered(t.topicName, `${i + 1}`)} className="min-w-[12rem] flex-1">
                  {(input) => (
                    <Input
                      {...input}
                      value={topic.name}
                      maxLength={120}
                      onChange={(e) => setTopic(topic.key, (x) => ({ ...x, name: e.target.value }))}
                    />
                  )}
                </Field>
                <Button
                  variant="destructive"
                  aria-label={topic.name ? `${t.deleteTopic}: ${topic.name}` : undefined}
                  onClick={() => setAsking({ topicKey: topic.key, text: topic.name })}
                >
                  {t.deleteTopic}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setTopic(topic.key, (x) => ({ ...x, questions: [blankQuestion(), ...x.questions] }))}
                >
                  {t.addQuestion}
                </Button>
              </div>
            </div>
            <div className="mt-2 divide-y divide-border">
              {topic.questions.map((q, j) => {
                const n = `${i + 1}.${j + 1}`;
                return (
                  <div key={q.key} className="flex items-start gap-4 py-4">
                    <span aria-hidden className={NUMBER}>
                      {n}
                    </span>
                    <div className="min-w-0 flex-1 space-y-3">
                      <Field label={numbered(t.question, n)}>
                        {(input) => (
                          <Input
                            {...input}
                            value={q.question}
                            maxLength={300}
                            onChange={(e) => setQuestion(topic.key, q.key, { question: e.target.value })}
                          />
                        )}
                      </Field>
                      <Field label={numbered(t.answer, n)}>
                        {(input) => (
                          <>
                            <Textarea
                              {...input}
                              aria-describedby={`${input.id}-hint`}
                              rows={5}
                              value={q.answer}
                              maxLength={8000}
                              onChange={(e) => setQuestion(topic.key, q.key, { answer: e.target.value })}
                            />
                            <p id={`${input.id}-hint`} className="mt-1 text-xs text-muted-foreground">
                              {t.answerHint}
                            </p>
                          </>
                        )}
                      </Field>
                      <Button
                        variant="destructive"
                        size="sm"
                        aria-label={q.question ? `${t.deleteQuestion}: ${q.question}` : undefined}
                        onClick={() => setAsking({ topicKey: topic.key, questionKey: q.key, text: q.question })}
                      >
                        {t.deleteQuestion}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      <Button
        variant="secondary"
        className="mt-4"
        onClick={() => setDraft((all) => [...all, { key: nextKey++, name: "", questions: [blankQuestion()] }])}
      >
        {t.addTopic}
      </Button>
      {/* One Gem ændringer for every change, held at the bottom of the window while the form scrolls. */}
      <div data-bottom-bar className="sticky bottom-0 z-10 -mx-5 mt-4 flex flex-wrap items-center justify-end gap-3 border-t border-border bg-surface px-5 py-3 lg:-mx-6 lg:px-6">
        {error && (
          <p role="alert" className="mr-auto text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={saving || !changed}>
          {t.saveChanges}
        </Button>
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={asking?.questionKey === undefined ? t.sureTopic : t.sureQuestion}
        description={asking?.text ? `“${asking.text}”` : undefined}
        confirmLabel={tc.delete}
        cancelLabel={tc.cancel}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (!asking) return;
          const { topicKey, questionKey } = asking;
          if (questionKey === undefined) setDraft((all) => all.filter((x) => x.key !== topicKey));
          else setTopic(topicKey, (x) => ({ ...x, questions: x.questions.filter((y) => y.key !== questionKey) }));
          setAsking(null);
        }}
      />
    </form>
  );
}
