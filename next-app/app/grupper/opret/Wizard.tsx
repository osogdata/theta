"use client";

import Link from "next/link";
import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import type { Group } from "@theta/api-client";
import { PlaceField } from "@/components/PlaceField";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { useLocale, useT } from "@/lib/i18n/client";
import { CHECK, KIND_ICON, TO_END_ICON } from "@/lib/createGroupIcons";
import { linkParts } from "@/lib/linkParts";
import { CHOSEN_INVERSE } from "@/components/ui/forcedColors";
import m from "@/lib/i18n/messages/groupCreate";
import pinMessages from "@/lib/i18n/messages/cPin";
import { locationLabel, lookupLocation } from "@/lib/locations";
import {
  KIND_CHOICES,
  KIND_TEXT,
  STEP_TEXT,
  WIZARD_STEPS,
  approvalNeeded,
  kindFields,
  namedSubGroups,
  postsText,
  privacyText,
  proposalText,
  stepOf,
  stepProposal,
  tabsText,
  type CreateFields,
  type KindChoice,
  type SubGroupNames,
  type TopicId,
  type WizardStepId,
} from "@/lib/groupKinds";
import {
  AboutField,
  ChatChoice,
  CoverField,
  CHEVRON_LEFT,
  WAITING_CLASS,
  Icon,
  NameField,
  Notice,
  PrivacyChoice,
  PostsChoice,
  QuestionsEditor,
  RulesEditor,
  SubGroupsEditor,
  TabsChoice,
  choiceCard,
  type Answers,
} from "./parts";


export interface WizardProps {
  /** 1-based, into `WIZARD_STEPS`. */
  step: number;
  created: Group | null;
  kind: KindChoice | null;
  /** A kind, or `null` when the chosen one is clicked again (what it set up stays). */
  onPickKind: (kind: KindChoice | null) => void;
  answers: Answers;
  names: SubGroupNames;
  cover: ReactNode;
  hasCover: boolean;
  nameError: boolean;
  /** Go to a step. */
  onGo: (step: number) => void;
  /** A summary row's Ændr: go to its step, offering the way straight back. */
  onChangeFromSummary: (step: number) => void;
  /** Reached through Ændr and not back at the summary yet: "Tilbage til opsummeringen" shows. */
  backToSummary: boolean;
  /** Næste on the current step (it never stops: every step can be left as it is); `toSummary` goes straight on to the summary. */
  onNext: (toSummary?: boolean) => void;
  /** The summary's "Giv gruppen et navn": back to the name, flagged. */
  onToName: () => void;
  onCreate: () => void;
  creating: boolean;
  createFailed: boolean;
  pinProblem: { pin?: string };
  /** Field ids the page focuses after a press that needed them. */
  nameId: string;
  /** A field to put the cursor in on arriving at the next step, in place of its heading. */
  pendingFocusRef: RefObject<string | null>;
}

const CHEVRON_RIGHT = ["m9 6 6 6-6 6"] as const;

/**
 * TRIN FOR TRIN (OSO-1174): the step list (a column on a wide screen; on a
 * phone the top line and the bar carry it) and one step at a time, each
 * explaining its setting with the kind's tip and, where the kind has a view,
 * its proposal. Every step can be opened at any time and left as it is, so
 * Næste is the only way on; only Opret needs the name. All ten steps are drawn
 * on top of each other with only the current one shown, and only that one takes
 * room: each step is its own height, as in Native. Once the group
 * exists, steps 1–9 can still be looked at but no longer changed. The page
 * owns the answers and the history entries.
 */
export function Wizard(props: WizardProps) {
  const { step, created, kind, answers } = props;
  const t = useT(m);
  const ids = useId();
  const current = WIZARD_STEPS[step - 1]!;
  const total = WIZARD_STEPS.length;
  const named = !!answers.name.trim();
  const headings = useRef(new Map<WizardStepId, HTMLHeadingElement>());

  // A step change takes the reader to the new step's heading (or to the field
  // the page asked for); arriving in the wizard leaves the focus on its card.
  const shown = useRef(step);
  const { pendingFocusRef } = props;
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    const field = pendingFocusRef.current && document.getElementById(pendingFocusRef.current);
    pendingFocusRef.current = null;
    (field || headings.current.get(current.id))?.focus();
  }, [step, current.id, pendingFocusRef]);

  const proposedLevel = kind && kind !== "andet" ? kindFields(kind, props.names).privacyLevel : null;
  /** The summary's warning stands above the footer, under its own line, so the footer drops its line. */
  const nameWarning = current.id === "review" && !named;
  const nextDisabled = props.creating || (current.id === "invite" && !created);
  const nextLabel =
    current.id === "review" ? (props.creating ? t.creating : t.createGroup) : current.id === "invite" ? t.goToGroup : t.wizardNext;
  const nextContent = (
    <>
      {nextLabel}
      <Icon paths={CHEVRON_RIGHT} size={16} />
    </>
  );

  return (
    <div className="overflow-hidden rounded-card border border-border bg-surface">
      <p className="border-b border-border px-4 py-2.5 text-[0.8125rem] text-muted-foreground">{t.wizardStepOf(step, total)}</p>
      <div
        role="progressbar"
        aria-label={t.wizardProgress}
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={step}
        className="h-1 bg-border forced-colors:border-b forced-colors:border-[color:CanvasText]"
      >
        <span
          className="block h-full bg-primary transition-[width] duration-300 motion-reduce:transition-none forced-colors:bg-[color:Highlight]"
          style={{ width: `${(step / total) * 100}%` }}
        />
      </div>
      {/* Read out when the group has been made; the step shows it too. */}
      <p role="status" className="sr-only">
        {created ? t.inviteCreated(created.name) : ""}
      </p>

      <div className="md:flex">
        <nav aria-label={t.wizardSteps} className="hidden w-56 shrink-0 border-r border-border bg-surface-2 px-2 py-3 md:block">
          <ol className="flex flex-col gap-0.5">
            {WIZARD_STEPS.map(({ id }, i) => {
              const n = i + 1;
              const isCurrent = n === step;
              // Once the group exists, only Inviter folk is left: the others are shut.
              const shut = created !== null && id !== "invite";
              return (
                <li key={id}>
                  {/* The shut steps' way on, above the one step left. */}
                  {id === "invite" && created && (
                    <p className="my-3 px-2 text-xs text-muted-foreground">
                      <LinkedText text={t.createdChangeLater} hrefs={[`/grupper/${created.slug}/admin`]} />
                    </p>
                  )}
                  <button
                    type="button"
                    aria-current={isCurrent ? "step" : undefined}
                    disabled={props.creating || shut}
                    onClick={() => !isCurrent && props.onGo(n)}
                    className={`flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[0.8125rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                      isCurrent
                        ? "bg-surface font-semibold text-foreground shadow-[0_0_0_1px_var(--color-border)] forced-colors:outline forced-colors:outline-1"
                        : "text-muted-foreground enabled:hover:bg-surface"
                    } ${shut ? "cursor-not-allowed opacity-50" : ""}`}
                  >
                    <span
                      aria-hidden
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold ${
                        isCurrent
                          ? "border-primary bg-primary text-primary-foreground forced-colors:border-[color:Highlight] forced-colors:bg-[color:Highlight] forced-colors:text-[color:HighlightText]"
                          : "border-border-strong bg-surface text-subtle-foreground"
                      }`}
                    >
                      {n}
                    </span>
                    <span className="min-w-0">{t[STEP_TEXT[id].name]}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <section aria-labelledby={`${ids}-${current.id}`} className="flex min-w-0 flex-1 flex-col gap-4 px-4 pt-[18px] md:px-7 md:pt-6">
          {/* Filling the room the step list leaves, so a short step's last part (the name's warning) sits on the footer. */}
          <div className="grid flex-1">
            {WIZARD_STEPS.map(({ id, topics }) => {
              const on = id === current.id;
              const text = STEP_TEXT[id];
              const what = id === "review" ? null : id === "invite" ? (created ? t.inviteIntro : null) : text.what && t[text.what];
              return (
                <div
                  key={id}
                  inert={!on}
                  aria-hidden={!on || undefined}
                  // Hidden steps take no room, so each step is its own height.
                  className={on ? "col-start-1 row-start-1 flex min-w-0 flex-col gap-4" : "hidden"}
                >
                  <h2
                    id={`${ids}-${id}`}
                    ref={(el) => {
                      if (el) headings.current.set(id, el);
                    }}
                    tabIndex={-1}
                    className="text-xl font-bold leading-snug text-foreground focus:outline-none"
                  >
                    {t[text.question]}
                  </h2>
                  <div className="flex min-h-0 flex-1 flex-col gap-4">
                    {/* One tip box a step, right under its question; Funktioner's are under each of its topics. */}
                    {topics.length === 1 && <TopicTip {...props} topic={topics[0]!} />}
                    {id === "invite" && created && (
                      <p aria-hidden className="flex items-center gap-2.5 rounded-[10px] border border-border bg-surface-2 px-3 py-2.5 text-sm font-semibold text-success-muted-foreground">
                        <Icon paths={CHECK} size={18} />
                        {t.inviteCreated(created.name)}
                      </p>
                    )}
                    {what && <p className="text-sm text-muted-foreground">{what}</p>}
                    {/* On a phone, where there is no step list. */}
                    {id === "invite" && created && (
                      <p className="text-sm text-muted-foreground md:hidden">
                        <LinkedText text={t.createdChangeLater} hrefs={[`/grupper/${created.slug}/admin`]} />
                      </p>
                    )}
                    {topics.length === 1 ? (
                      <Topic {...props} topic={topics[0]} headingId={`${ids}-${id}`} wizardId={ids} proposedLevel={proposedLevel} />
                    ) : (
                      // Funktioner: each of its topics under its own name, with its own tip. Gruppechat's
                      // box carries its name, so it has no heading over it, and its tip comes under it.
                      topics.map((topic) =>
                        topic === "chat" ? (
                          <section key={topic} className="flex flex-col gap-2">
                            <Topic {...props} topic={topic} headingId={`${ids}-${topic}`} wizardId={ids} proposedLevel={proposedLevel} />
                            <TopicTip {...props} topic={topic} />
                          </section>
                        ) : (
                          <section key={topic} aria-labelledby={`${ids}-${topic}`} className="flex flex-col gap-2">
                            <div>
                              {/* Set as the other steps' field names (Gruppenavn, Placering). */}
                              <h3 id={`${ids}-${topic}`} className="text-sm font-medium text-foreground">
                                {t[STEP_TEXT[topic].name]}
                              </h3>
                              <p className="mt-0.5 text-xs text-muted-foreground">{topic === "subGroup" ? t.subGroupsHelp : t.tabsQuestion}</p>
                            </div>
                            <TopicTip {...props} topic={topic} />
                            <Topic {...props} topic={topic} headingId={`${ids}-${topic}`} wizardId={ids} proposedLevel={proposedLevel} />
                          </section>
                        ),
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-auto bg-surface pb-4 md:pb-5">
            <div className={`flex flex-wrap items-center gap-2 pt-4 ${nameWarning ? "" : "border-t border-border"}`}>
              {step > 1 && !created && (
                <button
                  type="button"
                  disabled={props.creating}
                  onClick={() => props.onGo(step - 1)}
                  className="-ml-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-muted-foreground hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Icon paths={CHEVRON_LEFT} size={16} />
                  {t.wizardBack}
                </button>
              )}
              <div className="ml-auto flex flex-wrap justify-end gap-2">
                {/* After Ændr there is no Næste-ing through every step back (no step list on a phone). */}
                {props.backToSummary && !created && current.id !== "review" && (
                  <Button type="button" variant="secondary" className="gap-1.5" onClick={() => props.onNext(true)}>
                    {t.wizardBackToSummary}
                    <Icon paths={TO_END_ICON} size={16} />
                  </Button>
                )}
                {current.id === "invite" && created ? (
                  <Button asChild className="gap-1.5">
                    <Link href={`/grupper/${created.slug}`}>{nextContent}</Link>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    className={`gap-1.5 ${WAITING_CLASS}`}
                    disabled={nextDisabled}
                    // Without a name Opret waits, reachable, with the warning as its reason.
                    aria-disabled={nameWarning || undefined}
                    aria-describedby={nameWarning ? `${ids}-name-missing` : undefined}
                    onClick={current.id === "review" ? () => !nameWarning && props.onCreate() : () => props.onNext()}
                  >
                    {nextContent}
                  </Button>
                )}
              </div>
            </div>
            {current.id === "review" && props.createFailed && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {props.pinProblem.pin ?? t.createGroupFailed}
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

/**
 * The kind's tip for this step, and its proposal: "Sat op efter forslaget"
 * while the answers hold it, or "Forslag: …" with a button that applies it.
 * The line is a live region, and takes the focus from the button that goes.
 */
function TipBox({
  head,
  tip,
  proposal,
}: {
  head: string;
  tip: string;
  proposal: { label: string; held: boolean; use: () => void } | null;
}) {
  const t = useT(m);
  const line = useRef<HTMLParagraphElement>(null);
  return (
    <div className="rounded-lg border border-border bg-surface-2 p-3">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
        <Icon paths={["M9 18h6", "M10 22h4", "M12 2a7 7 0 0 0-4 12.7V16h8v-1.3A7 7 0 0 0 12 2z"]} size={16} />
        {head}
      </p>
      <p className="mt-1 text-sm text-foreground">{tip}</p>
      {proposal && (
        // The other wording sits unseen in the same cell, so the box is as tall
        // as the taller of the two and nothing below moves when one becomes the other.
        <div className="mt-2 grid text-sm text-foreground">
          <div aria-hidden inert className="invisible col-start-1 row-start-1 flex flex-wrap items-center gap-2">
            <TipLine held={!proposal.held} label={proposal.label} />
            {proposal.held && (
              <Button type="button" size="sm" variant="outline" tabIndex={-1}>
                {t.useProposal}
              </Button>
            )}
          </div>
          <div className="col-start-1 row-start-1 flex flex-wrap items-center gap-2">
            <p ref={line} tabIndex={-1} role="status" className="flex items-center gap-1.5 focus:outline-none">
              <TipLine held={proposal.held} label={proposal.label} />
            </p>
            {/* Outside the live line: a button coming and going is not news. */}
            {!proposal.held && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  proposal.use();
                  line.current?.focus();
                }}
              >
                {t.useProposal}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** "Forslag: …" or "✓ Sat op efter forslaget: …". */
function TipLine({ held, label }: { held: boolean; label: string }) {
  const t = useT(m);
  return held ? (
    <span className="flex items-center gap-1.5">
      <Icon paths={CHECK} size={14} className="shrink-0 text-success-muted-foreground" />
      <span>
        {t.tipHeld} {label}
      </span>
    </span>
  ) : (
    <span>
      {t.tipProposal} <strong>{label}</strong>
    </span>
  );
}

/** `wizardId`: the wizard's id, for what its footer points to (the name's warning). */
type TopicProps = WizardProps & { wizardId: string; headingId: string; proposedLevel: CreateFields["privacyLevel"] | null };

/** One thing the wizard asks about: its controls. */
function Topic({ topic, ...props }: TopicProps & { topic: TopicId }) {
  return <StepControls {...props} id={topic} />;
}

/** A topic's tip box: the kind's tip on it, with its proposal. */
function TopicTip({ topic, kind, answers, created, names }: WizardProps & { topic: TopicId }) {
  const t = useT(m);
  const tip = kind ? KIND_TEXT[kind].tips[topic] : undefined;
  if (!tip || (topic === "invite" && !created)) return null;
  const proposal = stepProposal(topic, kind, answers.fields, names);
  return (
    <TipBox
      head={t[KIND_TEXT[kind!].head]}
      tip={t[tip]}
      proposal={
        proposal && {
          label: proposalText(t, topic, { ...answers.fields, ...proposal.patch }),
          held: proposal.held,
          use: () => answers.setFields((f) => ({ ...f, ...proposal.patch })),
        }
      }
    />
  );
}

function StepControls(props: TopicProps & { id: TopicId }) {
  const { id, answers, kind } = props;
  const t = useT(m);
  const locale = useLocale();
  const ids = useId();
  switch (id) {
    case "type":
      return (
        <div role="radiogroup" aria-labelledby={props.headingId} className="grid gap-2 sm:grid-cols-2">
          {KIND_CHOICES.map((k) => (
            <label key={k} className={`relative flex items-start gap-3 p-3 ${choiceCard(kind === k)}`}>
              <input
                type="radio"
                name={`${ids}-kind`}
                checked={kind === k}
                onChange={() => props.onPickKind(k)}
                // A click on the chosen kind changes nothing for a radio, so it comes here: it un-chooses it.
                onClick={() => kind === k && props.onPickKind(null)}
                className="sr-only" aria-labelledby={`${ids}-${k}-label`} aria-describedby={`${ids}-${k}`} />
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-muted text-primary">
                <Icon paths={KIND_ICON[k]} />
              </span>
              <span className="min-w-0 flex-1">
                <span id={`${ids}-${k}-label`} className="block text-sm font-medium text-foreground">
                  {t[KIND_TEXT[k].label]}
                </span>
                <span id={`${ids}-${k}`} className="block text-xs text-muted-foreground">
                  {t[KIND_TEXT[k].examples]}
                </span>
              </span>
              {/* The tick's room is kept unchosen too, so a pick never rewraps the text. */}
              <span aria-hidden className="flex h-5 w-5 shrink-0">
                {kind === k && (
                  <span className={`flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground ${CHOSEN_INVERSE}`}>
                    <Icon paths={CHECK} size={12} />
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      );
    case "name":
      return (
        <div className="space-y-4">
          <NameField
            id={props.nameId}
            answers={answers}
            placeholder={t[KIND_TEXT[kind ?? "andet"].name]}
            error={props.nameError && !answers.name.trim()}
            help={t.nameHelp}
          />
          <AboutField id={`${ids}-about`} answers={answers} placeholder={t[KIND_TEXT[kind ?? "andet"].about]} optional help={t.aboutHelp} />
          <CoverField optional help={t.coverHelp}>
            {props.cover}
          </CoverField>
        </div>
      );
    case "privacy":
      return <PrivacyChoice answers={answers} proposed={props.proposedLevel} help={t.privacyHelp} />;
    case "location":
      return (
        <PlaceField
          areas
          value={answers.place}
          onChange={answers.setPlace}
          error={props.pinProblem.pin}
          // In a new tab: leaving the page would lose what has been typed.
          help={<LinkedText text={t.locationHelp} hrefs={["/grupper?view=map", "/grupper"]} newTab />}
          active={WIZARD_STEPS[props.step - 1]?.id === "location"}
        />
      );
    case "chat":
      return <ChatChoice answers={answers} />;
    case "subGroup":
      return (
        <SubGroupsEditor answers={answers} />
      );
    case "tabs":
      return <TabsChoice answers={answers} wizard />;
    case "rules":
      return (
        <div className="space-y-5">
          <PostsChoice answers={answers} />
          <RulesEditor
            answers={answers}
            help={
              <>
                {t.rulesHelp}
                <br />
                {t.rulesHelpModeration}
                <br />
                {t.rulesChangeLater}
              </>
            }
          />
          <QuestionsEditor answers={answers} help={t.questionsHelp} locked={t.questionsLockedOpen} />
        </div>
      );
    case "review":
      return (
        <>
          <Summary {...props} locale={locale} />
          {!answers.name.trim() && (
            // Under its own line, in the footer's place; the footer then draws none.
            <div className="mt-auto border-t border-border pt-4">
              <Notice
                id={`${props.wizardId}-name-missing`}
                tone="warn"
                title={t.nameMissingTitle}
                text={t.nameMissingText}
                action={{ label: t.nameMissingGo, onClick: props.onToName }}
              />
            </div>
          )}
        </>
      );
    case "invite":
      return props.created ? (
        <InviteSteps group={props.created} />
      ) : (
        <Notice
          tone="ok"
          title={t.notCreatedTitle}
          text={t.notCreatedText}
          action={{ label: t.stepReview, onClick: () => props.onGo(stepOf("review")) }}
        />
      );
  }
}

/**
 * "Opret gruppen": every answer on a row, each with "Ændr" back to its step.
 */
function Summary(props: WizardProps & { locale: ReturnType<typeof useLocale> }) {
  const { answers, kind } = props;
  const t = useT(m);
  const tp = useT(pinMessages);
  const area = lookupLocation(answers.place.baseLocation);
  const place = answers.place.point
    ? (answers.place.address ?? tp.pinSet)
    : area
      ? locationLabel(area, props.locale)
      : (answers.place.baseLocation ?? t.locationNone);
  const f = answers.fields;
  const rules = answers.rules.filter((r) => r.title.trim()).length;
  const questions = approvalNeeded(f) ? answers.questions.filter((q) => q.trim()).length : null;
  const rows: [TopicId, string, string][] = [
    ["type", t.stepType, kind ? t[KIND_TEXT[kind].label] : t.kindNotChosen],
    ["name", t.summaryName, answers.name.trim() || t.nameMissingValue],
    ["name", t.coverImage, props.hasCover ? t.coverChosen : t.coverNone],
    ["privacy", t.privacy, privacyText(t, f)],
    ["location", t.location, place],
    ["chat", t.groupChat, f.chat ? t.yes : t.no],
    ["subGroup", t.stepSubGroup, namedSubGroups(f).join(", ") || t.subGroupNone],
    ["tabs", t.stepTabs, tabsText(t, f)],
    ["rules", t.tabPosts, postsText(t, f)],
    ["rules", t.stepRules, t.rulesSummary(rules, questions)],
  ];
  return (
    <dl className="divide-y divide-border rounded-xl border border-border px-3.5">
      {rows.map(([step, label, value]) => (
        <div key={label} className="flex items-center gap-3 py-0.5">
          <dt className="w-32 shrink-0 text-[0.8125rem] text-muted-foreground sm:w-[170px]">{label}</dt>
          <dd className="min-w-0 flex-1 text-sm text-foreground">{value}</dd>
          <dd className="shrink-0">
            <button
              type="button"
              aria-label={t.wizardChangeLabel(label)}
              disabled={props.creating}
              onClick={() => props.onChangeFromSummary(stepOf(step))}
              className="min-h-8 text-[0.8125rem] font-medium text-primary hover:underline"
            >
              {t.wizardChange}
            </button>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * After "Opret gruppe": the group exists, and the three ways to bring people
 * in. Its address is the group's own page, `/grupper/<slug>`.
 */
function InviteSteps({ group }: { group: Group }) {
  const t = useT(m);
  const ids = useId();
  const { status, copy } = useCopyToClipboard();
  const address = `${window.location.origin}/grupper/${group.slug}`;
  const item = (n: number, title: ReactNode, body: ReactNode, extra?: ReactNode) => (
    <li className="flex gap-3">
      <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-muted text-sm font-semibold text-primary [.dark.high-contrast_&]:text-primary-muted-foreground">
        {n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="text-sm text-muted-foreground">{body}</p>
        {extra}
      </div>
    </li>
  );
  return (
    <ol className="space-y-4">
      {item(
        1,
        t.inviteShareTitle,
        approvalNeeded(group) ? t.inviteShareApproval : t.inviteShareOpen,
        <>
          <div className="mt-2 flex gap-2">
            <Input
              id={`${ids}-link`}
              readOnly
              value={address}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={t.inviteLinkLabel}
              className="min-w-0 flex-1 font-mono text-xs"
            />
            <Button type="button" variant="outline" onClick={() => void copy(address)}>
              {/* Both words in one cell, the other unseen: the button keeps its width when it says Kopieret. */}
              <span className="grid">
                <span aria-hidden className="invisible col-start-1 row-start-1">
                  {status === "copied" ? t.inviteCopy : t.inviteCopied}
                </span>
                <span aria-live="polite" className="col-start-1 row-start-1">
                  {status === "copied" ? t.inviteCopied : t.inviteCopy}
                </span>
              </span>
            </Button>
          </div>
          {status === "failed" && (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {t.inviteCopyFailed}
            </p>
          )}
        </>,
      )}
      {item(2, t.inviteMembersTitle, <LinkedText text={t.inviteMembersText} hrefs={[`/grupper/${group.slug}/admin/invitationer`]} />)}
      {item(3, t.inviteFirstPostTitle, <LinkedText text={t.inviteFirstPostText} hrefs={[`/grupper/${group.slug}`]} />)}
    </ol>
  );
}

/** A message's text with its [bracketed] words as links, to `hrefs` in turn (`linkParts`). */
function LinkedText({ text, hrefs, newTab }: { text: string; hrefs: string[]; newTab?: boolean }) {
  return (
    <>
      {linkParts(text).map((part, i) =>
        part.link === null ? (
          part.text
        ) : (
          <Link
            key={i}
            href={hrefs[part.link]!}
            target={newTab ? "_blank" : undefined}
            rel={newTab ? "noopener" : undefined}
            className="text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {part.text}
          </Link>
        ),
      )}
    </>
  );
}
