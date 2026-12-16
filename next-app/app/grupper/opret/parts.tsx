"use client";

import { CREATE_PAGE_TITLE, PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { Place } from "@/components/PlaceField";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Checkbox } from "@/components/ui/Checkbox";
import { Fold } from "@/components/ui/Fold";
import { COVER_ASPECT_CLASS } from "@/lib/coverAspect";
import { MAX_GROUP_RULES } from "@/lib/api/groupRules";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupCreate";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import {
  CREATE_TABS,
  PRIVACY_OPTIONS,
  TAB_TEXT,
  MAX_SUB_GROUPS,
  approvalNeeded,
  withSubGroups,
  type CreateFields,
  type PrivacyLevel,
} from "@/lib/groupKinds";
import { Badge } from "@/components/ui/Badge";
import { Textarea } from "@/components/ui/Textarea";
import { BUTTON_EDGE, CHOSEN_FILL } from "@/components/ui/forcedColors";
import { FormSection } from "./FormSection";
import { foldingRows } from "@/lib/useFoldingRows";

/**
 * THE FIELDS HURTIG OPRETTELSE AND TRIN FOR TRIN SHARE (OSO-1174). Both edit
 * one set of answers (`Answers`, owned by the page), so each control is
 * written once here and placed by the form and by the wizard's steps.
 */

export type Rule = { title: string; body: string };

/** What the page holds besides the cover, handed to the form and the wizard alike. */
export interface Answers {
  fields: CreateFields;
  setFields: (update: (f: CreateFields) => CreateFields) => void;
  name: string;
  setName: (name: string) => void;
  about: string;
  setAbout: (about: string) => void;
  /** "Placering": an area or a pin (OSO-1329). It lives in the page's state only, never in the URL. */
  place: Place;
  setPlace: (place: Place) => void;
  rules: Rule[];
  setRules: Dispatch<SetStateAction<Rule[]>>;
  questions: string[];
  setQuestions: Dispatch<SetStateAction<string[]>>;
}

/** The caps `POST /groups` holds besides the rules' (`MAX_GROUP_RULES`). */
const MAX_QUESTIONS = 5;

export const FIELD_CLASS =
  "w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent";
const ADD_CLASS = "text-sm font-medium text-primary hover:text-primary-muted-foreground hover:underline";
const LABEL_CLASS = "mb-1 block text-sm font-medium text-foreground";
const useFoldingRows = foldingRows({ useEffect, useRef, useState });
/** How long a removed row folds shut before it leaves the answers (`useFoldingRows`): the fold, and a frame more. */
const rowFoldMs = () => (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 340);
/** A rule's, a question's or a sub-group's row: its gap under it is inside its fold, so it goes with it. */
const ROW_CLASS = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 pb-2";
/**
 * A card drawn as a choice (a radio inside it), chosen or not. `transition`:
 * what it animates — one class, since two `transition-*` classes on one
 * element override each other and only the stylesheet's later one works.
 * Being chosen shows at once: a change animates by the new look's transition,
 * so the chosen look has none for its colours (`chosenTransition`: what it
 * still animates), and only the card left fades back.
 * Its focus ring is a shadow, which high contrast drops, and the radio inside
 * is hidden: there the card takes the outline the focused radio cannot show.
 */
export const choiceCard = (chosen: boolean, transition = "transition-colors", chosenTransition = "") =>
  `cursor-pointer rounded-lg border ${chosen ? chosenTransition : transition} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring forced-colors:has-[:focus-visible]:outline-2 forced-colors:has-[:focus-visible]:outline-solid forced-colors:has-[:focus-visible]:outline-offset-2 forced-colors:has-[:focus-visible]:outline-[color:Highlight] ${
    chosen
      ? `border-ring bg-primary-muted ${CHOSEN_FILL}`
      : `border-border hover:bg-surface-2 ${BUTTON_EDGE}`
  }`;

export function NameField({
  id,
  answers,
  placeholder,
  error,
  autoFocus,
  help,
}: {
  id: string;
  answers: Answers;
  placeholder: string;
  /** "Giv gruppen et navn.": after a press that needed one. */
  error: boolean;
  autoFocus?: boolean;
  /** What the field is for, under its label (the wizard). */
  help?: string;
}) {
  const t = useT(m);
  return (
    <div>
      <label htmlFor={id} className={LABEL_CLASS}>
        {t.groupName} <span aria-hidden className="text-destructive">*</span>
      </label>
      <FieldHelp id={`${id}-help`} text={help} />
      <Input
        id={id}
        type="text"
        aria-required
        value={answers.name}
        onChange={(e) => answers.setName(e.target.value)}
        placeholder={placeholder}
        className={FIELD_CLASS}
        aria-invalid={error || undefined}
        aria-describedby={[help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined}
        autoFocus={autoFocus}
      />
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-destructive">
          {t.groupNameMissing}
        </p>
      )}
    </div>
  );
}

/** A field's label, with "valgfrit" after it in the wizard, where the name is the one that isn't. */
function FieldLabel({ htmlFor, text, optional }: { htmlFor?: string; text: string; optional?: boolean }) {
  const t = useT(m);
  const Tag = htmlFor ? "label" : "p";
  return (
    <Tag htmlFor={htmlFor} className={LABEL_CLASS}>
      {text}
      {optional && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{t.optional}</span>}
    </Tag>
  );
}

/** A field's "what is this for", under its label (the wizard's fields). */
function FieldHelp({ id, text }: { id?: string; text?: ReactNode }) {
  return text ? (
    <p id={id} className="-mt-0.5 mb-1.5 text-xs text-muted-foreground">
      {text}
    </p>
  ) : null;
}

/** `placeholder`: the kind's example, beside the name's (`KIND_TEXT[kind].about`). */
export function AboutField({ id, answers, placeholder, optional, help }: { id: string; answers: Answers; placeholder: string; optional?: boolean; help?: string }) {
  const t = useT(m);
  return (
    <div>
      <FieldLabel htmlFor={id} text={t.aboutGroup} optional={optional} />
      <FieldHelp id={`${id}-help`} text={help} />
      <Textarea
        id={id}
        aria-describedby={help ? `${id}-help` : undefined}
        value={answers.about}
        onChange={(e) => answers.setAbout(e.target.value)}
        rows={3}
        placeholder={placeholder}
        className={FIELD_CLASS}
      />
    </div>
  );
}

export function CoverField({ children, optional, help }: { children: ReactNode; optional?: boolean; help?: string }) {
  const t = useT(m);
  return (
    <div>
      <FieldLabel text={t.coverImage} optional={optional} />
      <FieldHelp text={help} />
      {children}
    </div>
  );
}

/**
 * Synlighed, and under Offentlig its Kræver godkendelse, or under Privat and
 * Skjult that they always approve. `proposed` badges the kind's level in the
 * wizard.
 */
export function PrivacyChoice({
  answers,
  proposed,
  help,
}: {
  answers: Answers;
  proposed?: PrivacyLevel | null;
  /** What visibility decides, under its name (the wizard). */
  help?: string;
}) {
  const t = useT(m);
  const ids = useId();
  const { privacyLevel, requiresApproval } = answers.fields;
  return (
    <div className="space-y-3">
      <fieldset aria-describedby={help ? `${ids}-privacy-help` : undefined}>
        <legend className={`${help ? "mb-1" : "mb-2"} text-sm font-medium text-foreground`}>{t.privacy}</legend>
        {help && (
          <p id={`${ids}-privacy-help`} className="mb-2 text-xs text-muted-foreground">
            {help}
          </p>
        )}
        <div className="space-y-2">
          {PRIVACY_OPTIONS.map((option) => (
            <label key={option.value} className={`flex items-start gap-3 p-3 ${choiceCard(privacyLevel === option.value)}`}>
              <input
                type="radio"
                name={`${ids}-privacy`}
                value={option.value}
                checked={privacyLevel === option.value}
                onChange={() => answers.setFields((f) => ({ ...f, privacyLevel: option.value }))}
                // The system draws the radio in high contrast, its own
                // circle clear on the chosen card's Highlight.
                className="mt-0.5 accent-violet-600 forced-colors:forced-color-adjust-auto"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t[option.label]}
                  {proposed === option.value && (
                    <Badge tone="primary" className="ml-2">
                      {t.proposalBadge}
                    </Badge>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">{t[option.description]}</p>
              </div>
            </label>
          ))}
        </div>
      </fieldset>

      {/* Privat and Skjult always ask for approval; only Offentlig has the choice. Both
          sit in one cell, the other unseen, so nothing below moves when the level changes. */}
      <div className="grid">
        <div
          inert={privacyLevel !== "public_group"}
          aria-hidden={privacyLevel !== "public_group" || undefined}
          className={`col-start-1 row-start-1 flex items-start justify-between gap-3 ${privacyLevel === "public_group" ? "" : "invisible"}`}
        >
          <div>
            <p id={`${ids}-approval`} className="text-sm font-medium text-foreground">
              {t.requiresApproval}
            </p>
            <p id={`${ids}-approval-help`} className="mt-0.5 text-xs text-muted-foreground">
              {t.approvalHelp}
            </p>
          </div>
          <Switch
            aria-labelledby={`${ids}-approval`}
            aria-describedby={`${ids}-approval-help`}
            checked={requiresApproval}
            onChange={() => answers.setFields((f) => ({ ...f, requiresApproval: !f.requiresApproval }))}
          />
        </div>
        <p
          aria-hidden={privacyLevel === "public_group" || undefined}
          className={`col-start-1 row-start-1 self-center text-xs text-muted-foreground ${privacyLevel === "public_group" ? "invisible" : ""}`}
        >
          {t.approvalAlways}
        </p>
      </div>
    </div>
  );
}

/**
 * A checkbox, not a switch (OSO-1034 #8): it says what is made with the group.
 * Taking the chat away again deletes it, on the Gruppechat page (OSO-1693).
 * Its name is set as the field names are.
 */
export function ChatChoice({ answers }: { answers: Answers }) {
  const t = useT(m);
  return (
    <Checkbox
      label={<span className="font-medium">{t.groupChat}</span>}
      description={t.groupChatHelp}
      checked={answers.fields.chat}
      onChange={() => answers.setFields((f) => ({ ...f, chat: !f.chat }))}
    />
  );
}

/** A tab's own question under Faner: radios that fade in and out where they stand. */
function Choices<V extends string>({ shown, name, question, help, options, value, onChange }: {
  shown: boolean;
  name: string;
  question: string;
  help?: string;
  options: readonly (readonly [V, string])[];
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <fieldset
      inert={!shown}
      aria-hidden={!shown || undefined}
      aria-describedby={help ? `${name}-help` : undefined}
      className={`transition-[opacity,visibility] duration-300 ease-in-out motion-reduce:transition-none ${shown ? "opacity-100" : "invisible opacity-0"}`}
    >
      <legend className="text-sm font-medium text-foreground">{question}</legend>
      {help && (
        <p id={`${name}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      <div className="mt-2 space-y-1.5">
        {options.map(([option, label]) => (
          <label key={option} className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
            <input
              type="radio"
              name={name}
              checked={value === option}
              onChange={() => onChange(option)}
              className="accent-violet-600 forced-colors:forced-color-adjust-auto"
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Anonyme and offentlige opslag, as the group's settings page asks them. Public
 * posts only mean something in a Privat or Skjult group, so that tick folds
 * away under Offentlig (as the settings page leaves it out there).
 */
export function PostsChoice({ answers }: { answers: Answers }) {
  const t = useT(m);
  const f = answers.fields;
  return (
    <div>
      <Checkbox
        label={<span className="font-medium">{t.allowAnonymous}</span>}
        description={t.allowAnonymousHelp}
        checked={f.anonymousPosts}
        onChange={() => answers.setFields((g) => ({ ...g, anonymousPosts: !g.anonymousPosts }))}
      />
      <Fold open={f.privacyLevel !== "public_group"}>
        <div className="pt-3">
          <Checkbox
            label={<span className="font-medium">{t.allowPublicPosts}</span>}
            description={t.allowPublicPostsHelp}
            checked={f.publicPosts}
            onChange={() => answers.setFields((g) => ({ ...g, publicPosts: !g.publicPosts }))}
          />
        </div>
      </Fold>
    </div>
  );
}

/**
 * Undergrupper: a row per sub-group, as the rules, from "+ Tilføj
 * undergruppe"; ✕ takes one away. The first row shows the Undergrupper tab and
 * the last one gone hides it (`withSubGroups`). Empty rows are not sent.
 * `title`: the form's name over it (the wizard's topic heading says it there).
 */
export function SubGroupsEditor({ answers, title, help }: { answers: Answers; title?: string; help?: string }) {
  const t = useT(m);
  const tt = useT(tree);
  const rows = answers.fields.subGroups;
  const folding = useFoldingRows(rows, rowFoldMs());
  // The cursor goes to a row "+ Tilføj" made, not to the rows a step opens with or a proposal brings.
  const [focusNew, setFocusNew] = useState(false);
  const set = (next: string[]) => answers.setFields((f) => withSubGroups(f, next));
  const list = (
    <>
      {rows.length > 0 && (
        <ol>
          {folding.keys.map((key, i) => (
            <li key={key}>
              <Fold open={!folding.leaving(key)} appear={folding.added(key)}>
                <div className={ROW_CLASS}>
                  <Input
                    type="text"
                    value={rows[i]}
                    aria-label={t.subGroupPlaceholder(i + 1)}
                    placeholder={t.subGroupPlaceholder(i + 1)}
                    maxLength={255}
                    autoFocus={focusNew && folding.added(key) && i === rows.length - 1}
                    onFocus={() => setFocusNew(false)}
                    onChange={(e) => {
                      const value = e.target.value;
                      answers.setFields((f) => withSubGroups(f, f.subGroups.map((x, j) => (j === i ? value : x))));
                    }}
                    className={FIELD_CLASS}
                  />
                  <RemoveButton
                    label={t.removeSubGroup(i + 1)}
                    onClick={() => folding.remove(i, (drop) => answers.setFields((f) => withSubGroups(f, drop(f.subGroups))))}
                  />
                </div>
              </Fold>
            </li>
          ))}
        </ol>
      )}
      {rows.length < MAX_SUB_GROUPS && (
        <button
          type="button"
          onClick={() => {
            setFocusNew(true);
            set([...rows, ""]);
          }}
          className={`self-start ${ADD_CLASS}`}
        >
          <span aria-hidden>+ </span>
          {t.addSubGroup}
        </button>
      )}
      {/* D5: what the rows become, said once there is one (OSO-1452). */}
      {rows.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{tt.wizardMembersOnly}</p>}
    </>
  );
  return title ? (
    <FormSection title={title} help={help}>
      {list}
    </FormSection>
  ) : (
    <div className="flex flex-col">{list}</div>
  );
}

/**
 * Faner, Opslag first and ticked for good; in the wizard, then who uploads
 * documents and who adds emojis (each answer kept while its tab is hidden).
 * In columns, so every row holds as many: four to a row in the form, three in
 * the wizard (with "Vises altid" and its topic's heading in place of the
 * legend), two on a phone.
 */
export function TabsChoice({ answers, wizard }: { answers: Answers; wizard?: boolean }) {
  const t = useT(m);
  const ids = useId();
  const { hiddenTabs, documentsWhoCanUpload } = answers.fields;
  const shown = { docs: !hiddenTabs.includes("dokumenter"), emojis: answers.fields.emojis };
  const question = (key: keyof typeof shown, on: boolean) =>
    key === "docs" ? (
      <Choices
        key={key}
        shown={on}
        name={`${ids}-docs`}
        question={t.documentsQuestion}
        help={t.documentsHelp}
        options={[
          ["members", t.documentsAll],
          ["moderators_only", t.documentsModerators],
        ]}
        value={documentsWhoCanUpload}
        onChange={(value) => answers.setFields((f) => ({ ...f, documentsWhoCanUpload: value }))}
      />
    ) : (
      <Choices
        key={key}
        shown={on}
        name={`${ids}-emojis`}
        question={t.emojisQuestion}
        options={[
          ["members", t.documentsAll],
          ["admins_only", t.emojisAdmin],
        ]}
        value={answers.fields.emojisWhoCanAdd}
        onChange={(value) => answers.setFields((f) => ({ ...f, emojisWhoCanAdd: value }))}
      />
    );
  const keys = ["docs", "emojis"] as const;
  return (
    <div>
      <fieldset>
        {/* In the wizard, its topic's heading says it. */}
        <legend className={wizard ? "sr-only" : "text-sm font-medium text-foreground"}>{t.tabs}</legend>
        <div
          className={`grid grid-cols-2 gap-x-3 gap-y-2 ${wizard ? "" : "mt-2"} ${
            wizard ? "sm:grid-cols-3" : "sm:grid-cols-4"
          }`}
        >
          {/* "Vises altid" beside the name, not under it: every box keeps one line, so the rows are evenly spaced. */}
          <Checkbox
            label={
              wizard ? (
                <>
                  {t.tabPosts} <span className="ml-1 text-xs text-muted-foreground">{t.tabAlwaysShown}</span>
                </>
              ) : (
                t.tabPosts
              )
            }
            checked
            disabled
            readOnly
          />
          {CREATE_TABS.map((tab) => (
            <Checkbox
              key={tab}
              label={t[TAB_TEXT[tab]]}
              checked={!hiddenTabs.includes(tab)}
              onChange={() =>
                answers.setFields((f) => ({
                  ...f,
                  hiddenTabs: f.hiddenTabs.includes(tab)
                    ? f.hiddenTabs.filter((x) => x !== tab)
                    : [...f.hiddenTabs, tab],
                }))
              }
            />
          ))}
          {/* Last, as in the group's tab row: its own setting (the group's emoji), not a hidden tab. */}
          <Checkbox
            label={t.tabEmojis}
            checked={answers.fields.emojis}
            onChange={() => answers.setFields((f) => ({ ...f, emojis: !f.emojis }))}
          />
        </div>
      </fieldset>

      {/* Who uploads documents and who adds emojis, the wizard's only (Hurtig asks neither): the box keeps
          room for both, so they fade in and out under the tabs, the shown ones on top. */}
      {wizard && (
        <div className="mt-4 space-y-4">
          {[...keys.filter((k) => shown[k]), ...keys.filter((k) => !shown[k])].map((k) => question(k, shown[k]))}
        </div>
      )}
    </div>
  );
}

/** Regler: no rows until "+ Tilføj regel"; a row's body shows once it has a title. Empty rows are not sent. */
export function RulesEditor({ answers, help }: { answers: Answers; help?: ReactNode }) {
  const t = useT(m);
  const { rules, setRules } = answers;
  const folding = useFoldingRows(rules, rowFoldMs());
  return (
    <FormSection title={t.rules} help={help}>
      <ol>
        {folding.keys.map((key, i) => (
          // The ✕ sits beside the title, centred on it; the body slides open under the title once it has one.
          <li key={key}>
            <Fold open={!folding.leaving(key)} appear={folding.added(key)}>
              <div className={ROW_CLASS}>
                <Input
                  type="text"
                  value={rules[i].title}
                  aria-label={t.ruleTitle(i + 1)}
                  placeholder={t.ruleTitle(i + 1)}
                  maxLength={120}
                  onChange={(e) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, title: e.target.value } : r)))}
                  className={FIELD_CLASS}
                />
                <RemoveButton label={t.removeRule(i + 1)} onClick={() => folding.remove(i, (drop) => setRules(drop))} />
                <Fold open={!!rules[i].title.trim()} className="col-start-1" fadeInDelay="delay-100">
                  <Textarea
                    value={rules[i].body}
                    aria-label={t.ruleBody(i + 1)}
                    placeholder={t.ruleBody(i + 1)}
                    rows={2}
                    maxLength={8000}
                    onChange={(e) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, body: e.target.value } : r)))}
                    className={`${FIELD_CLASS} mb-1 mt-1.5 min-h-0`}
                  />
                </Fold>
              </div>
            </Fold>
          </li>
        ))}
      </ol>
      {rules.length < MAX_GROUP_RULES && (
        <button type="button" onClick={() => setRules((rs) => [...rs, { title: "", body: "" }])} className={`self-start ${ADD_CLASS}`}>
          <span aria-hidden>+ </span>
          {t.addRule}
        </button>
      )}
    </FormSection>
  );
}

/** Ansøgningsspørgsmål: locked while nobody applies; what was typed stays, and is sent once someone does. */
export function QuestionsEditor({ answers, help, locked }: { answers: Answers; help?: string; locked: string }) {
  const t = useT(m);
  const { questions, setQuestions } = answers;
  const folding = useFoldingRows(questions, rowFoldMs());
  return (
    <FormSection title={t.questions} help={help} locked={approvalNeeded(answers.fields) ? null : locked}>
      <ol>
        {folding.keys.map((key, i) => (
          <li key={key}>
            <Fold open={!folding.leaving(key)} appear={folding.added(key)}>
              <div className={ROW_CLASS}>
                <Input
                  type="text"
                  value={questions[i]}
                  aria-label={t.question(i + 1)}
                  placeholder={t.question(i + 1)}
                  onChange={(e) => setQuestions((qs) => qs.map((x, j) => (j === i ? e.target.value : x)))}
                  className={FIELD_CLASS}
                />
                <RemoveButton
                  label={t.removeQuestion(i + 1)}
                  onClick={() => folding.remove(i, (drop) => setQuestions(drop))}
                />
              </div>
            </Fold>
          </li>
        ))}
      </ol>
      {questions.length < MAX_QUESTIONS && (
        <button type="button" onClick={() => setQuestions((qs) => [...qs, ""])} className={`self-start ${ADD_CLASS}`}>
          <span aria-hidden>+ </span>
          {t.addQuestion}
        </button>
      )}
    </FormSection>
  );
}

/**
 * The cover: a box in the crop's shape (lib/coverAspect.ts) to drop a picture
 * on or click, which then shows the picture — click it again to change it.
 */
export function CoverDropZone({
  previewUrl,
  busy,
  onFile,
  label,
  dropLabel,
  tapLabel,
  previewAlt,
}: {
  previewUrl: string | null;
  busy: boolean;
  onFile: (file: File) => void;
  /** Uploading or changing; `null` for an empty box, which offers the drop where one can drag. */
  label: string | null;
  dropLabel: string;
  tapLabel: string;
  previewAlt: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = "";
        }}
      />
      {/* `aria-disabled`, not `disabled`: a disabled button gets no drop
          events, and a picture dropped on it would open in the tab instead. */}
      <button
        type="button"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) input.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const file = e.dataTransfer.files[0];
          if (file?.type.startsWith("image/") && !busy) onFile(file);
        }}
        className={`relative flex w-full ${COVER_ASPECT_CLASS} items-center justify-center overflow-hidden rounded-lg border-2 border-dashed transition-colors aria-disabled:cursor-wait ${
          over ? "border-ring bg-primary-muted" : "border-border hover:bg-surface-2"
        }`}
      >
        {previewUrl && <img src={previewUrl} alt={previewAlt} className="absolute inset-0 h-full w-full object-cover" />}
        <span
          className={`relative flex items-center gap-2 px-3 text-center text-sm ${
            previewUrl ? "rounded-full bg-black/60 py-1 text-white" : "text-muted-foreground"
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="9" cy="9" r="2" />
            <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
          </svg>
          {label ?? (
            <>
              {/* Nothing to drag from on a phone or in the app: there it is a box to tap. */}
              <span className="pointer-coarse:hidden native:hidden">{dropLabel}</span>
              <span className="hidden pointer-coarse:inline native:inline">{tapLabel}</span>
            </>
          )}
        </span>
      </button>
    </>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="flex h-[38px] w-[38px] items-center justify-center rounded-lg text-subtle-foreground transition-colors hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    </button>
  );
}

const NOTICE = {
  warn: {
    box: "border-warning bg-warning-muted text-warning-muted-foreground",
    icon: ["M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"],
  },
  ok: {
    box: "border-success-border bg-success-muted text-success-muted-foreground",
    icon: ["M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z", "M12 8v5", "M12 16h.01"],
  },
} as const;

/**
 * Why something can't be done yet (Opret without a name, the invite step
 * before the group exists): the icon (a triangle or a circle, so the tone is
 * not told by colour alone) and the two lines beside it, and the way to fix it
 * in the bottom left corner. Yellow warns, green only tells.
 */
export function Notice({
  tone,
  title,
  text,
  action,
  role,
  id,
}: {
  id?: string;
  tone: keyof typeof NOTICE;
  title: string;
  text: string;
  action?: { label: string; onClick: () => void };
  role?: "alert" | "status";
}) {
  return (
    <div id={id} role={role} className={`flex flex-col items-start gap-1 rounded-[10px] border px-3.5 pt-3 ${action ? "pb-1.5" : "pb-3"} ${NOTICE[tone].box}`}>
      <div className="flex w-full items-start gap-2.5">
        <Icon paths={NOTICE[tone].icon} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{title}</p>
          <p className="mt-0.5 text-xs text-foreground">{text}</p>
        </div>
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="-ml-0.5 inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Icon paths={CHEVRON_LEFT} size={16} />
          {action.label}
        </button>
      )}
    </div>
  );
}

/** An inline icon, drawn from its paths (the kinds', the start cards'). */
export function Icon({ paths, size = 20, className }: { paths: readonly string[]; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export const CHEVRON_LEFT = ["m15 18-6-6 6-6"] as const;
export const CHEVRON_DOWN = ["m6 9 6 6 6-6"] as const;

/**
 * A button that waits (Opret before the name): `aria-disabled`, not `disabled`,
 * so it stays in the Tab order and a screen reader reaches it and the reason
 * tied to it (`aria-describedby`). Its click handler must check for itself.
 * No hover look while it waits (a primary button's: the only kind it is used on).
 */
export const WAITING_CLASS = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary";

/** The title and the start box: the form's width, above the wider wizard too. */
export const TOP_WIDTH = "mx-auto w-full max-w-2xl";

/** The page's title above its cards (`CREATE_PAGE_TITLE`), and under it the parent group's line for a sub-group. */
export function PageTitle({ title, line, children }: { title: string; line?: string | null; children?: ReactNode }) {
  return (
    <PageHeader title={title} className={`${TOP_WIDTH} native:mb-0`} titleClassName={CREATE_PAGE_TITLE}>
      {children}
      {line && <p className="basis-full text-xs text-muted-foreground">{line}</p>}
    </PageHeader>
  );
}
