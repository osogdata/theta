"use client";

import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Input } from "./ui/Input";
import { Select } from "./ui/Select";
import type { PollDefinitionInput } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPolls";

type T = (typeof m)["da"];

/**
 * WHEN THE RESULT MAY BE LOOKED AT — `polls.results`, and the four arms of
 * `pollResultsVisibleTo` (backend/src/data/content.ts). Writable since OSO-548;
 * theta-internal/port/API-V1-BUILD-LOG.md O-30 has why it was not before.
 */
export type PollResults = "always" | "on_vote" | "on_close" | "staff_only";

/** The label under "Hvem må se resultatet?", in the order they are offered. */
const RESULTS_CHOICES = [
  { value: "always", label: "resultsAlways" },
  { value: "on_vote", label: "resultsOnVote" },
  { value: "on_close", label: "resultsOnClose" },
  { value: "staff_only", label: "resultsStaffOnly" },
] as const satisfies readonly { value: PollResults; label: keyof T }[];

export interface PollConfig {
  question: string;
  options: string[];
  type: "regular" | "multiple";
  anonymous: boolean;
  results: PollResults;
  /**
   * The `datetime-local` value — LOCAL WALL TIME, not ISO, and `""` for a poll
   * that stays open. `pollToInput` is where it becomes an instant, so the one
   * `new Date(...)` in this file is the one place a timezone is applied.
   */
  closeAt: string;
}

/**
 * THE ADVANCED SECTION'S OWN RULE, MATCHED TO `pollDefinitionIssues`
 *
 * The server refuses both of these with a 422 naming `polls.0.closeAt`
 * (backend/src/modules/content/write.ts), and that answer arrives only after
 * the whole post has been written and rejected — the same late-422 problem
 * OSO-443 fixed for duplicate options, and the reason the check lives here too.
 *
 * `on_close` WITHOUT A CLOSING TIME IS A RESULT NOBODY EVER SEES: nothing
 * writes `status = 'closed'`, so a poll closes only by `closeAt` passing. A
 * closing time in the PAST is refused on every arm — a poll created already
 * closed cannot be voted in at all.
 *
 * `now` IS A PARAMETER, and that is not ceremony. Reading the clock while
 * rendering is impure — the React compiler rejects it outright — and it is
 * also wrong: the answer would be recomputed on renders that changed nothing
 * and never on the tick that actually made it false. Both callers are events
 * (a change in the section, and the save itself), so the clock is read at the
 * only two moments the answer can change for a reason.
 *
 * `null` rather than a string when there is nothing wrong, so the section can
 * ask "is the save button waiting on me?" without matching on prose.
 */
export function advancedIssueFor(
  results: PollResults,
  closeAt: string,
  now: number,
  t: T,
): string | null {
  if (results === "on_close" && closeAt === "") {
    return t.issueCloseAtRequired;
  }
  if (closeAt === "") return null;
  const at = new Date(closeAt).getTime();
  if (Number.isNaN(at) || at <= now) {
    return t.issueCloseAtPast;
  }
  return null;
}

/** Imperative handle so a parent (e.g. PostComposer) can check whether the
 *  builder has content that would be silently lost if it's not saved. */
export interface PollBuilderHandle {
  hasUnsavedContent: () => boolean;
}

export const PollBuilder = forwardRef<
  PollBuilderHandle,
  {
    onSave: (poll: PollConfig) => void;
    onCancel: () => void;
  }
>(function PollBuilder({ onSave, onCancel }, ref) {
  const t = useT(m);
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [type, setType] = useState<"regular" | "multiple">("regular");
  const [anonymous, setAnonymous] = useState(false);
  const [results, setResults] = useState<PollResults>("always");
  const [closeAt, setCloseAt] = useState("");
  /**
   * State rather than a derivation, because it depends on the clock: see
   * `advancedIssueFor` on `now`. Set only through `raiseAdvancedIssue`.
   */
  const [advancedIssue, setAdvancedIssue] = useState<string | null>(null);
  /**
   * THE BROWSER OWNS THE FOLD; this only ever opens it. The advanced section
   * is collapsed by default — two settings almost every poll leaves alone
   * should not be two more rows above the save button — and it is opened
   * here when something inside it is what is holding the save button down.
   * Written to the element rather than rendered as `open={…}`: the first
   * version computed the prop as "state OR issue", and a click on the summary
   * let the browser drop the attribute while the prop stayed `true`, so React
   * had nothing to re-apply and the reason folded away after all. After this
   * opens it the author may fold it again; the next issue opens it anew.
   */
  const advanced = useRef<HTMLDetailsElement>(null);
  const raiseAdvancedIssue = (issue: string | null) => {
    setAdvancedIssue(issue);
    if (issue !== null && advanced.current) advanced.current.open = true;
  };

  useImperativeHandle(ref, () => ({
    hasUnsavedContent: () =>
      question.trim().length > 0 || options.some((o) => o.trim().length > 0),
  }));

  /**
   * BOTH FIELDS GO THROUGH HERE, with the value being set rather than the one
   * in state: `setResults` has not applied yet when this runs, so reading
   * `results` would validate the previous choice and let the very combination
   * this refuses reach the server once.
   */
  const applyAdvanced = (next: { results?: PollResults; closeAt?: string }) => {
    const nextResults = next.results ?? results;
    const nextCloseAt = next.closeAt ?? closeAt;
    if (next.results !== undefined) setResults(next.results);
    if (next.closeAt !== undefined) setCloseAt(next.closeAt);
    raiseAdvancedIssue(advancedIssueFor(nextResults, nextCloseAt, Date.now(), t));
  };

  const addOption = () => {
    if (options.length < 20) {
      setOptions([...options, ""]);
    }
  };

  const removeOption = (index: number) => {
    if (options.length > 2) {
      setOptions(options.filter((_, i) => i !== index));
    }
  };

  const updateOption = (index: number, value: string) => {
    const updated = [...options];
    updated[index] = value;
    setOptions(updated);
  };

  /**
   * THE VALUES THE SERVER WILL ACTUALLY STORE. `PollDefinitionSchema.options`
   * is `z.string().trim()`, and fastify-type-provider-zod replaces the body
   * with the PARSED value before `pollDefinitionIssues` hashes it — so what
   * this sends untrimmed is not what gets compared. Trimming here makes the
   * two the same string.
   */
  const filledOptions = options.map((o) => o.trim()).filter((o) => o.length > 0);
  /**
   * THE SERVER REFUSES TWO IDENTICAL OPTIONS. SO DOES THIS, BEFORE SUBMITTING.
   *
   * `pollDefinitionIssues` (backend/src/modules/content/write.ts) answers 422
   * with `polls.0.options.1` / "To svarmuligheder kan ikke være ens." — and
   * that arrives after the whole post has been written and refused, which is
   * the worst moment to learn it (OSO-443).
   *
   * MATCHED TO THE SERVER'S RULE, and the first version of this was NOT.
   * `optionDigest` is sha1 of the option text with no casing applied, so "ja"
   * and "Ja" really are two options — but the text it hashes has already been
   * through `z.string().trim()`, so "Ja" and "Ja " are ONE, and comparing the
   * raw values here let exactly the 422 this exists to prevent straight
   * through. Both sides compare the trimmed string now.
   */
  const hasDuplicateOptions = new Set(filledOptions).size !== filledOptions.length;

  /**
   * WHAT IS SET IN THE FOLDED SECTION — `null` when it is all default, so the
   * summary stays the single word "Avanceret" for the polls that never open
   * it. The closing time is the `datetime-local` value with its `T` replaced,
   * not formatted: it is local wall time already, and a second date-formatting
   * rule is a second thing to keep in step with `PollDisplay`.
   *
   * `on_close` is ONE part, not two: its label already says "lukker", so the
   * date is appended to it rather than joined as ", lukker …" after it.
   */
  const wallTime = closeAt.replace("T", " ");
  const resultsChoice = RESULTS_CHOICES.find((c) => c.value === results);
  const resultsLabel =
    results === "always" || !resultsChoice ? null : t[resultsChoice.label];
  const advancedSummary: string | null =
    results === "on_close"
      ? [resultsLabel, closeAt !== "" ? wallTime : null].filter(Boolean).join(" ")
      : [resultsLabel, closeAt !== "" ? t.closesAt(wallTime) : null]
          .filter((part): part is string => part != null)
          .join(", ") || null;

  const canSave =
    question.trim().length > 0 &&
    filledOptions.length >= 2 &&
    !hasDuplicateOptions &&
    advancedIssue === null;

  const handleSave = () => {
    if (!canSave) return;
    /**
     * THE CLOCK MOVED WHILE THE FORM SAT OPEN. `advancedIssue` was decided the
     * last time a field changed; a builder left open past the closing time it
     * names would otherwise send a poll that is already closed and take the
     * server's 422 for it.
     */
    const stale = advancedIssueFor(results, closeAt, Date.now(), t);
    if (stale !== null) {
      raiseAdvancedIssue(stale);
      return;
    }
    onSave({
      question: question.trim(),
      options: filledOptions,
      type,
      anonymous,
      results,
      closeAt,
    });
  };

  return (
    <div className="border border-violet-200 dark:border-violet-800 rounded-xl bg-violet-50/50 dark:bg-violet-950/30 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">
          {t.createPoll}
        </h3>
        <button
          onClick={onCancel}
          aria-label={t.closePoll}
          className="w-7 h-7 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center text-subtle-foreground transition-colors"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <Input
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        aria-label={t.questionLabel}
        placeholder={t.question}
        className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-surface text-foreground placeholder:text-subtle-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        autoFocus
      />

      <div className="space-y-2">
        {options.map((opt, i) => (
          <div key={i} className="flex items-center gap-2">
            <div className="w-4 h-4 rounded-full border-2 border-border-strong shrink-0" />
            <Input
              value={opt}
              onChange={(e) => updateOption(i, e.target.value)}
              aria-label={t.option(i + 1)}
              placeholder={t.option(i + 1)}
              className="flex-1 px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground placeholder:text-subtle-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
            {options.length > 2 && (
              <button
                onClick={() => removeOption(i)}
                aria-label={t.removeOption(i + 1)}
                className="w-7 h-7 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center text-subtle-foreground transition-colors shrink-0"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                >
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        ))}
      </div>

      {options.length < 20 && (
        <button
          onClick={addOption}
          className="flex items-center gap-1.5 text-sm text-primary hover:text-primary-muted-foreground hover:underline font-medium transition-colors"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          {t.addOption}
        </button>
      )}

      <div className="flex items-center gap-4 pt-1">
        <button
          onClick={() => setType(type === "regular" ? "multiple" : "regular")}
          className="flex items-center gap-2 text-xs text-muted-foreground hover:text-gray-900 dark:hover:text-gray-200 transition-colors"
        >
          <div className={`w-8 h-[18px] rounded-full transition-colors relative ${type === "multiple" ? "bg-violet-500" : "bg-gray-300 dark:bg-gray-600"}`}>
            <div className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white shadow transition-transform ${type === "multiple" ? "translate-x-[16px]" : "translate-x-[2px]"}`} />
          </div>
          {t.multipleChoice}
        </button>

        <button
          onClick={() => setAnonymous(!anonymous)}
          className="flex items-center gap-2 text-xs text-muted-foreground hover:text-gray-900 dark:hover:text-gray-200 transition-colors"
        >
          <div className={`w-8 h-[18px] rounded-full transition-colors relative ${anonymous ? "bg-violet-500" : "bg-gray-300 dark:bg-gray-600"}`}>
            <div className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white shadow transition-transform ${anonymous ? "translate-x-[16px]" : "translate-x-[2px]"}`} />
          </div>
          {t.anonymous}
        </button>
      </div>

      {/* ==================================================================
          AVANCERET — collapsed, because almost every poll leaves it alone
          ==================================================================

          `<details>` rather than a button and a conditional: the browser owns
          the open/closed state, the summary is focusable and toggles on Enter
          and Space for free, and the content stays in the DOM — so a find-in-
          page lands on it and the two fields keep their values across a
          collapse.

          It is OPENED when the section becomes what is blocking the save —
          `raiseAdvancedIssue`, which says why it is imperative. A disabled
          button whose reason is folded away is the bug the comment below
          this block already names, made worse by being invisible. */}
      <details
        ref={advanced}
        className="rounded-lg border border-border bg-surface/60"
      >
        <summary className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted-foreground hover:text-gray-900 dark:hover:text-gray-200 transition-colors [&::-webkit-details-marker]:hidden">
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0 transition-transform duration-150 [details[open]_&]:rotate-90"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          {/* Wrapped, not a bare text node: with the summary text below it
              the two read as one string, and "the word Avanceret" stops being
              addressable — by a test, and by anything else asking. */}
          <span>{t.advanced}</span>
          {/* What is set in there, when it is folded away — otherwise the
              only way to find out is to open it. */}
          {advancedSummary && (
            <span className="font-normal text-subtle-foreground">
              · {advancedSummary}
            </span>
          )}
        </summary>

        <div className="space-y-3 border-t border-border px-3 py-3">
          <div>
            <label
              htmlFor="poll-results"
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {t.whoSeesResults}
            </label>
            <Select
              id="poll-results"
              value={results}
              onChange={(e) =>
                applyAdvanced({ results: e.target.value as PollResults })
              }
            >
              {RESULTS_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {t[choice.label]}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label
              htmlFor="poll-close-at"
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {t.closeThePoll}
              {/* Only optional on three of the four arms, and saying so where
                  it stops being true beats a footnote. */}
              {results === "on_close" ? "" : t.optionalSuffix}
            </label>
            <Input
              id="poll-close-at"
              type="datetime-local"
              value={closeAt}
              onChange={(e) => applyAdvanced({ closeAt: e.target.value })}
            />
            <p className="mt-1 text-xs text-subtle-foreground">
              {t.closeAtHint}
            </p>
          </div>

          {advancedIssue && (
            <p role="alert" className="text-xs text-destructive">
              {advancedIssue}
            </p>
          )}
        </div>
      </details>

      {/* A disabled button with no explanation is its own bug. The other two
          conditions are visible in the form; this one is not. */}
      {hasDuplicateOptions && (
        <p role="alert" className="text-xs text-destructive">
          {t.duplicateOptions}
        </p>
      )}

      <button
        onClick={handleSave}
        disabled={!canSave}
        className="w-full py-2 rounded-lg text-sm font-semibold transition-colors bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover disabled:bg-gray-200 dark:disabled:bg-gray-700 disabled:text-subtle-foreground disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {t.addPoll}
      </button>
    </div>
  );
});

/**
 * A poll as the write path takes it — `polls: [{name, type, votersVisible,
 * options}]` on `POST /groups/{ref}/posts` (§1.12).
 *
 * `pollToMarkdown` USED TO LIVE HERE, and it is worth remembering what it was:
 * a `[poll name="…" type="multiple" public="true"]` block appended to the
 * post's BODY, which the server then parsed back out into rows. The question
 * doubled as the block's `name` attribute, so a straight `"` inside it
 * terminated the attribute early and the whole block silently failed to parse
 * — the post published with no poll at all — which is why the question was
 * rewritten to use typographic quotes on the way out. A poll is a row now.
 * There is no quoting rule, because there is no syntax.
 */
export function pollToInput(poll: PollConfig): PollDefinitionInput {
  return {
    name: poll.question,
    type: poll.type,
    votersVisible: !poll.anonymous,
    results: poll.results,
    /**
     * `datetime-local` GIVES LOCAL WALL TIME AND NO ZONE — "2026-09-04T12:00".
     * `new Date(...)` reads exactly that string as local time, which is what
     * the author typed and meant; `.toISOString()` is where the offset is
     * applied, once. The empty string is a poll that stays open, and `null`
     * is how the contract spells that.
     */
    closeAt: poll.closeAt === "" ? null : new Date(poll.closeAt).toISOString(),
    options: poll.options,
  };
}
