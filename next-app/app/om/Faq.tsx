"use client";

import { useId, useState, type ReactNode } from "react";
import { Fold } from "@/components/ui/Fold";
import { BUTTON_EDGE, CHOSEN_FILL } from "@/components/ui/forcedColors";
import { cn } from "@/components/ui/cn";

export type FaqTopic = {
  name: string;
  /** "4 spørgsmål", said after the name on a phone. */
  count: string;
  questions: { question: string; answer: ReactNode }[];
};

/**
 * OFTE STILLEDE SPØRGSMÅL (OSO-1684): topics, each with its questions,
 * one answer open at a time.
 *
 * TWO SHAPES FOR ONE CHOICE. On a computer the topics are a list on the left
 * and the chosen topic's questions stand beside it. On a phone there is no
 * room beside, so each topic is a shaded band that folds its questions out
 * under itself, one topic at a time; tapping the open one closes it. Both
 * read the same state, so a window that changes width keeps its place. Each
 * shape is drawn by CSS alone (`lg:`), so the page never changes shape after
 * it has loaded.
 *
 * A topic and a question must not look alike: the topic is a band with its
 * question count and a plain chevron, the question a bare row with a ring.
 */
export function Faq({
  topics,
  topicsLabel,
  topLevel = false,
}: {
  topics: FaqTopic[];
  topicsLabel: string;
  /** Under the page's h1 (Spørgsmål og svar), not under a box's h2: topics are h2, questions h3. */
  topLevel?: boolean;
}) {
  const TopicHeading = topLevel ? "h2" : "h3";
  const id = useId();
  /** -1 is no topic open, which only a phone can show; the page opens with
   *  everything folded (a computer shows the first topic, its questions shut). */
  const [topic, setTopic] = useState(-1);
  const [question, setQuestion] = useState<number | null>(null);
  // A list that shrank under an open topic (the server's, refetched) falls back to the first.
  const shown = topic < 0 || topic >= topics.length ? 0 : topic;

  const pick = (next: number) => {
    // An open answer stays open while its topic stays the one shown.
    if ((next < 0 ? 0 : next) !== shown) setQuestion(null);
    setTopic(next);
  };
  const toggle = (q: number) => setQuestion((open) => (open === q ? null : q));

  return (
    <>
      {/* A computer: the topics beside the questions. */}
      <div className="hidden lg:grid lg:grid-cols-[210px_minmax(0,1fr)] lg:items-start lg:gap-6">
        <ul
          aria-label={topicsLabel}
          className="sticky top-[4.5625rem] space-y-1"
        >
          {topics.map((t, i) => {
            const chosen = i === shown;
            return (
              <li key={`${i}-${t.name}`}>
                <button
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => pick(i)}
                  className={cn(
                    "w-full min-h-10 rounded-lg border px-3 py-2 text-left text-sm leading-snug transition-colors motion-reduce:transition-none",
                    chosen
                      ? `border-primary-muted bg-primary-muted font-bold text-primary-muted-foreground ${CHOSEN_FILL}`
                      : "border-transparent font-medium text-foreground hover:bg-muted high-contrast:border-border",
                  )}
                >
                  {t.name}
                </button>
              </li>
            );
          })}
        </ul>
        <div>
          <TopicHeading className="sr-only">{topics[shown].name}</TopicHeading>
          <Questions
            idPrefix={`${id}-d${shown}`}
            topLevel={topLevel}
            questions={topics[shown].questions}
            open={question}
            onToggle={toggle}
          />
        </div>
      </div>

      {/* A phone: each topic folds its questions out under itself. */}
      <div className="lg:hidden">
        {topics.map((t, i) => {
          const open = i === topic;
          const panel = `${id}-p${i}`;
          return (
            <div key={`${i}-${t.name}`} className="mt-2">
              <TopicHeading>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panel}
                  onClick={() => pick(open ? -1 : i)}
                  className={`flex w-full min-h-[52px] items-center gap-2.5 rounded-[10px] bg-muted px-3.5 py-3 text-left text-foreground high-contrast:border high-contrast:border-foreground ${BUTTON_EDGE}`}
                >
                  {/* A long word ("samarbejdspartnere") breaks inside the band rather than widening the page. */}
                  <span className="min-w-0 flex-1 break-words hyphens-auto text-lg leading-tight font-semibold">
                    {t.name}
                  </span>
                  <span className="shrink-0 text-[13px] text-subtle-foreground">
                    {t.count}
                  </span>
                  <Chevron
                    className={cn(
                      "shrink-0 transition-transform duration-300 motion-reduce:transition-none",
                      open && "rotate-180",
                    )}
                  />
                </button>
              </TopicHeading>
              <Fold open={open}>
                <span id={panel} className="block pl-3.5">
                  <Questions
                    idPrefix={panel}
                    topLevel={topLevel}
                    questions={t.questions}
                    open={open ? question : null}
                    onToggle={toggle}
                  />
                </span>
              </Fold>
            </div>
          );
        })}
      </div>
    </>
  );
}

function Questions({
  idPrefix,
  questions,
  open,
  onToggle,
  topLevel,
}: {
  idPrefix: string;
  topLevel: boolean;
  questions: FaqTopic["questions"];
  open: number | null;
  onToggle: (q: number) => void;
}) {
  const QuestionHeading = topLevel ? "h3" : "h4";
  return (
    <div className="divide-y divide-border">
      {questions.map((q, i) => {
        const isOpen = open === i;
        const answer = `${idPrefix}-a${i}`;
        return (
          <div key={`${i}-${q.question}`}>
            <QuestionHeading>
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={answer}
                onClick={() => onToggle(i)}
                className="group flex w-full min-h-12 items-center gap-3 py-2 text-left text-[15px] font-semibold leading-snug text-accent hover:underline"
              >
                <span className="flex-1">{q.question}</span>
                <Ring open={isOpen} />
              </button>
            </QuestionHeading>
            <Fold open={isOpen}>
              <span
                id={answer}
                className="block pb-4 text-sm leading-relaxed text-muted-foreground"
              >
                {q.answer}
              </span>
            </Fold>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The question's mark: a ring that fills with the accent and turns over when
 * its answer is open, so open and closed differ in shape as well as colour.
 */
function Ring({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-[transform,background-color,border-color] duration-300 motion-reduce:transition-none",
        open
          ? "rotate-180 border-accent bg-accent text-surface forced-colors:forced-color-adjust-none forced-colors:border-[color:Highlight] forced-colors:bg-[color:Highlight] forced-colors:text-[color:HighlightText]"
          : "border-subtle-foreground text-subtle-foreground forced-colors:border-[color:ButtonText]",
      )}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <path
          d="M2.5 4.5 6 8l3.5-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function Chevron({ className }: { className?: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 12 12"
      aria-hidden
      className={className}
    >
      <path
        d="M2.5 4.5 6 8l3.5-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
