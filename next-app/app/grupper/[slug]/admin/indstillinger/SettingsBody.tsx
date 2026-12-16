"use client";

import { useEffect, useId, useMemo, useState } from "react";
import type { components, Group } from "@theta/api-client";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useDeleteGroup, useUpdateGroup } from "@/lib/hooks/useGroups";
import { useRouter } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import { errorText, pinProblem } from "@/lib/errors";
import { showNotice } from "@/lib/notice";
import { PlaceField, type Place } from "@/components/PlaceField";
import { placePatch } from "@/lib/point";
import { GroupRulesEditor } from "@/components/GroupRulesEditor";
import { EventFaqEditor, faqBody, faqDrafts, type FaqDraft } from "@/components/EventFaqEditor";
import { isTextCard, withListCards } from "@/lib/sidebarCards";
import cardMessages from "@/lib/i18n/messages/groupSidebarCards";
import { Input } from "@/components/ui/Input";
import { RichTextInput } from "@/components/RichTextInput";
import { editorRoundTrip } from "@/lib/richText/roundTrip";
import { Switch } from "@/components/ui/Switch";
import { BobSetting } from "@/experiments/bob/BobSetting";
import { Card } from "@/components/ui/Card";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin";
import createMessages from "@/lib/i18n/messages/groupCreate";
import { AdminPageTitle } from "@/components/GroupAdminFrame";
import { TwoStepNudgeCard } from "@/components/TwoStepNudgeCard";
import { BUTTON_EDGE, CHOSEN_FILL } from "@/components/ui/forcedColors";
import { isSubGroup } from "@/lib/groupAncestry";
import { useUnsavedChangesGuard } from "@/lib/hooks/useUnsavedChangesGuard";
import { UnsavedChangesBar } from "@/components/UnsavedChangesBar";
import { AudienceSetting } from "./AudienceSetting";
import { MoveSection } from "./MoveSection";
import { Badge } from "@/components/ui/Badge";
import { Field } from "@/components/ui/Field";

/**
 * ONE PATCH FOR THREE LEGACY VERBS (§2.14).
 *
 * `PUT /theta/groups/:id`, `…/activitypub` and `…/moderation/settings` merge
 * into `PATCH /groups/{ref}`, so this page has one mutation instead of four
 * and `setGroupActivityPub` — a whole route whose body was `{enabled}` — is
 * gone. §1.7 semantics: an absent key is untouched, an explicit `null` clears,
 * and a server-owned field is refused BY NAME rather than silently ignored,
 * which is why `handleSave` below sends only what actually changed.
 *
 * THERE IS NO FEDIVERSE SWITCH HERE — RULING O-23
 *
 * This page shipped "Del på fediverset", a modal promising that "folk på
 * Mastodon og lignende tjenester kan følge gruppen", and a toggle writing
 * `activityPubEnabled`. O-23 REMOVED THAT FEATURE: `activityPubEnabled` is in
 * `READ_ONLY_GROUP_FIELDS` precisely because "there is no longer any way to
 * set it", so `PATCH /groups/{ref}` answered `400 readOnlyField` by name
 * before touching anything — and unlike the privacy and delete mutations
 * beside it, this one had no `onError` and no `isError`, so the modal never
 * closed, the switch never moved, and nothing was said.
 *
 * The whole affordance is gone rather than disabled: an admin cannot act on
 * it, and a promise the platform no longer keeps should not be printed on a
 * settings page. OSO-418 then took `activityPubEnabled` and
 * `activityPubAvailable` off the group representation too — the second was
 * `privacyLevel === "public_group"` under another name, so the contract was
 * advertising federation as available on every public group.
 */
type PrivacyLevel = Group["privacyLevel"];
type UpdateGroupInput = components["schemas"]["UpdateGroupBodyInput"];

/** A section's heading on this page, as the move card's own (`MoveSection`). */
const SETTINGS_SECTION_HEADING = "font-semibold text-foreground";

const PRIVACY_LABELS = {
  public_group: "privacyPublic",
  private_group: "privacyPrivate",
  secret_group: "privacySecret",
} as const satisfies Record<PrivacyLevel, keyof (typeof m)["da"]>;

const PRIVACY_WARNINGS = {
  public_group: "privacyWarningPublic",
  private_group: "privacyWarningPrivate",
  secret_group: "privacyWarningSecret",
} as const satisfies Record<PrivacyLevel, keyof (typeof m)["da"]>;

export function SettingsBody({ slug }: { slug: string }) {
  const t = useT(m);
  const tc = useT(createMessages);
  const { data: group, isLoading, dataUpdatedAt } = useV1Group(slug);
  const router = useRouter();
  useTitle(group ? t.settingsTitle(group.name) : undefined);

  const [name, setName] = useState("");
  // The description is markdown (OSO-1226): the editor is drawn from it once
  // and shows `descriptionText`; `description` is the markdown it writes.
  const [descriptionText, setDescriptionText] = useState("");
  const [description, setDescription] = useState("");
  const [place, setPlace] = useState<Place>({ baseLocation: null, point: null });
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [applicationQuestions, setApplicationQuestions] = useState<string[]>([]);
  // OSO-594: the cards under Om, in the FAQ editor's shape (title = question, text = answer).
  const [cards, setCards] = useState<FaqDraft[]>([]);
  // Bumped by every seed: the editors draw the seeded text afresh (Fortryd).
  const [editorKey, setEditorKey] = useState(0);
  // OSO-1493: the server's answer to the last save, the saved state until the
  // group is read again after it (or should that read fail).
  const [answer, setAnswer] = useState<{ group: Group; at: number } | null>(null);

  const [privacyLevel, setPrivacyLevel] = useState<PrivacyLevel>("public_group");
  const [pendingPrivacy, setPendingPrivacy] = useState<PrivacyLevel | null>(null);
  const [privacyError, setPrivacyError] = useState(false);

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const fieldId = useId();

  // `PATCH /groups/{ref}` and `DELETE /groups/{ref}` are BOTH admin-gated, so
  // there is one capability here where there used to be two role tests — and
  // the moderator arm the old page drew was a page whose every control the
  // server would have refused.
  const isAdmin = group?.can.administer ?? false;

  useEffect(() => {
    if (!isLoading && group && !isAdmin) {
      router.replace(`/grupper/${slug}`);
    }
  }, [isLoading, group, isAdmin, router, slug]);

  // Seed the form once per group, keyed on its id rather than on the query
  // object. The previous effect depended on `group`, which react-query hands
  // back as a fresh object on every refetch — so a background refetch (window
  // focus, an invalidation from elsewhere) silently reset every field and threw
  // away whatever the admin had typed but not yet saved.
  const [seededGroupId, setSeededGroupId] = useState<number | null>(null);
  /** The form from `g`, on arrival and on Fortryd. */
  function seed(g: Group) {
    setName(g.name);
    setDescriptionText(g.description ?? "");
    setDescription(g.description ?? "");
    setPlace({ baseLocation: g.baseLocation ?? null, point: g.point ?? null });
    setRequiresApproval(g.requiresApproval);
    setApplicationQuestions(g.applicationQuestions);
    // The text cards only (OSO-1510): a list card is edited from the group page, and kept as it is.
    setCards(faqDrafts((g.sidebarCards ?? []).filter(isTextCard).map((c) => ({ question: c.title, answer: c.body, answerHtml: c.bodyHtml, answerBlocks: c.bodyBlocks }))));
    // An editor whose text has not moved does not draw it again (Fortryd after a bold).
    setEditorKey((k) => k + 1);
  }
  if (group && seededGroupId !== group.id) {
    setSeededGroupId(group.id);
    setAnswer(null);
    seed(group);
  }
  // The level follows the server whenever it changes, not only per group: a
  // detach (D13, MoveSection) sets it under the same id, and nothing unsaved
  // lives here, since a level is only ever changed through its own dialog.
  const [seededPrivacy, setSeededPrivacy] = useState<PrivacyLevel | null>(null);
  if (group && seededPrivacy !== group.privacyLevel) {
    setSeededPrivacy(group.privacyLevel);
    setPrivacyLevel(group.privacyLevel);
    // A level change moves approval too (forced on for Privat and Skjult,
    // turned off by a public sub-group answer): the switch shows the server's.
    setRequiresApproval(group.requiresApproval);
  }

  // The settings, the privacy level and the switches are all `PATCH /groups/{ref}`,
  // each with its own mutation: a switch's save is not the form's (OSO-1493).
  const saveMutation = useUpdateGroup(slug);
  const privacyMutation = useUpdateGroup(slug);
  const switchMutation = useUpdateGroup(slug);
  const deleteMutation = useDeleteGroup(slug);

  const addQuestion = () => {
    if (applicationQuestions.length < 5) {
      setApplicationQuestions([...applicationQuestions, ""]);
    }
  };

  const updateQuestion = (index: number, value: string) => {
    const updated = [...applicationQuestions];
    updated[index] = value;
    setApplicationQuestions(updated);
  };

  const removeQuestion = (index: number) => {
    setApplicationQuestions(applicationQuestions.filter((_, i) => i !== index));
  };

  // OSO-1493: dirty is exactly "a save would send something", so every field
  // `changes()` reads counts, the cards included. The baseline is the saved
  // group: the last save's answer until the group is read again after it. The
  // fields keep what is typed; they are compared with it as the server keeps
  // them (trimmed) and markdown as the editor writes it back (`editorRoundTrip`),
  // so an editor's first draw is no change and a change of formatting is one.
  const saved = answer && answer.at > dataUpdatedAt ? answer.group : group;
  const savedDescription = saved?.description ?? "";
  const savedAllCards = saved?.sidebarCards;
  const savedCards = useMemo(() => savedAllCards?.filter(isTextCard), [savedAllCards]);
  const savedDescriptionMd = useMemo(() => editorRoundTrip(savedDescription), [savedDescription]);
  const savedCardBodies = useMemo(() => savedCards?.map((c) => editorRoundTrip(c.body)), [savedCards]);
  const descriptionMd = useMemo(() => editorRoundTrip(description), [description]);
  const cardList = useMemo(() => faqBody(cards), [cards]);
  const cardBodies = useMemo(() => cardList.map((c) => editorRoundTrip(c.answer)), [cardList]);
  const pending = saved && isAdmin ? changes() : {};
  const dirty = Object.keys(pending).length > 0;
  const leaveDialog = useUnsavedChangesGuard(dirty);

  if (isLoading || !group) return null;
  if (!isAdmin) return null;

  const subGroup = isSubGroup(group);
  // "Kræver godkendelse" is a choice only at Offentlig: for a sub-group, while
  // one of the two answers without "efter godkendelse" is saved (D17).
  const isPrivateOrSecret =
    privacyLevel === "private_group" || privacyLevel === "secret_group";
  const effectiveRequiresApproval = isPrivateOrSecret || requiresApproval;

  const problem = pinProblem(saveMutation.error);

  /** What a save sends: only what changed. Nothing, and the form is clean (OSO-1493). */
  function changes(): UpdateGroupInput {
    const data: UpdateGroupInput = {};
    if (name.trim() !== saved!.name.trim()) data.name = name;
    if (descriptionMd !== savedDescriptionMd) data.description = description;
    // Only a place the admin changed: an unchanged pin is never re-sent.
    Object.assign(data, placePatch(place, { baseLocation: saved!.baseLocation ?? null, point: saved!.point ?? null }));
    if (requiresApproval !== saved!.requiresApproval)
      data.requiresApproval = requiresApproval;

    const trimmed = (list: string[]) => list.map((q) => q.trim()).filter(Boolean);
    const questions = trimmed(applicationQuestions);
    if (JSON.stringify(questions) !== JSON.stringify(trimmed(saved!.applicationQuestions))) {
      data.applicationQuestions = questions;
    }
    // A copy without its cards (one cached before they existed) never sends them.
    if (
      savedCards &&
      (cardList.length !== savedCards.length ||
        cardList.some((c, i) => c.question !== savedCards[i]!.title.trim() || cardBodies[i] !== savedCardBodies![i]))
    ) {
      data.sidebarCards = withListCards(savedAllCards!, cardList.map((c) => ({ title: c.question, body: c.answer })));
    }

    return data;
  }

  /** A switch saves at once, on its own: its failure is said where you are. */
  function toggle(patch: UpdateGroupInput) {
    switchMutation.mutate(patch, { onError: (e) => showNotice(errorText(e, t.settingsSaveFailed)) });
  }

  function handleSave() {
    saveMutation.mutate(changes(), {
      // The server sets a pin's area to its kommune: keep what it answered (and the address shown).
      onSuccess: (updated) => {
        setPlace((p) => ({ ...p, baseLocation: updated.baseLocation ?? null, point: updated.point ?? null }));
        // The new baseline at once (OSO-1493); what was typed meanwhile stays, and counts.
        setAnswer({ group: updated, at: Date.now() });
        // Said where you are: the bar that held "Gem" is gone, the line under the form's own button far below.
        showNotice(t.settingsSaved);
      },
    });
  }

  return (
    <>
      {pendingPrivacy && (
        <Dialog open onClose={() => setPendingPrivacy(null)}>
          <DialogHeader onClose={() => setPendingPrivacy(null)}>
            <DialogTitle>{t.changePrivacy}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {/* A sub-group's level is in its own question (AudienceSetting), which asks in its own words. */}
            <p className="text-sm text-muted-foreground">{t[PRIVACY_WARNINGS[pendingPrivacy]]}</p>
          </DialogBody>
          {/* Closing is the ✕ in the header, as in every dialog with a title. */}
          <DialogFooter>
          <button
            type="button"
            disabled={privacyMutation.isPending}
            onClick={() =>
              privacyMutation.mutate(
                { privacyLevel: pendingPrivacy },
                {
                  onSuccess: (updated) => {
                    setPrivacyError(false);
                    setPendingPrivacy(null);
                    setPrivacyLevel(updated.privacyLevel);
                  },
                  onError: () => {
                    setPrivacyError(true);
                    setPendingPrivacy(null);
                  },
                },
              )
            }
            className={`rounded-lg bg-primary-solid ${BUTTON_EDGE} px-4 py-2 text-sm font-medium text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
          >
            {privacyMutation.isPending ? t.changingPrivacy : t.changePrivacy}
          </button>
          </DialogFooter>
        </Dialog>
      )}

      {showDeleteModal && (
        <Dialog open onClose={() => setShowDeleteModal(false)}>
          <DialogHeader onClose={() => setShowDeleteModal(false)}>
            <DialogTitle className="text-destructive-muted-foreground">{t.deleteGroup}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <p className="text-sm text-muted-foreground mb-3">
              {t.deleteGroupWarning(group.name)}
            </p>
            {/* The field's name is the line that asks for it, not the placeholder (WCAG 2.4.6). */}
            <label htmlFor={`${fieldId}-delete`} className="block text-sm text-muted-foreground mb-2">
              {t.typeNameToConfirm}
            </label>
            <Input
              id={`${fieldId}-delete`}
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder={group.name}
              className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:border-transparent"
            />
            {deleteMutation.isError && (
              /**
               * THE SERVER'S REASON, NOT A SHRUG (OSO-562). `DELETE
               * /groups/{ref}` refuses for reasons the admin can act on —
               * "Slet eller flyt gruppens undergrupper, før du sletter
               * gruppen." (422) and "Kun gruppens administratorer kan slette
               * gruppen." (403) — and this branch printed "Prøv igen." over
               * all of them, so the one person who could fix the cause was
               * the one person not told what it was.
               *
               * `errorText` is the shared reader for that: server message
               * when there is one, the sentence below when the failure never
               * reached the server or came back as a proxy's `HTTP 502`.
               */
              <p className="text-sm text-destructive mt-3">
                {errorText(
                  deleteMutation.error,
                  t.deleteGroupFailed,
                )}
              </p>
            )}
          </DialogBody>
          {/* Closing is the ✕ in the header, as in every dialog with a title. */}
          <DialogFooter>
          <button
            type="button"
            disabled={deleteMutation.isPending || deleteConfirmText.trim() !== group.name}
            onClick={() =>
              deleteMutation.mutate(undefined, {
                // OSO-1046: the group is gone, so is its page. A second
                // press used to get the server's 404.
                onSuccess: () => {
                  setShowDeleteModal(false);
                  showNotice(t.groupDeleted);
                  router.replace("/grupper");
                },
              })
            }
            className={`rounded-lg bg-destructive-solid ${BUTTON_EDGE} px-4 py-2 text-sm font-medium text-destructive-foreground hover:bg-destructive-solid-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors`}
          >
            {deleteMutation.isPending ? t.deleting : t.deleteGroup}
          </button>
          </DialogFooter>
        </Dialog>
      )}

      <AdminPageTitle title={t.settings} />
      <TwoStepNudgeCard group={group} />

      <Card className="mt-4 overflow-hidden">

        {/* Four sections, each under a heading that says what it holds
            (OSO-1339): more room between them than inside them. */}
        <div className="p-4 space-y-8">
          <section className="space-y-4">
          <h2 className={SETTINGS_SECTION_HEADING}>{t.sectionGroupInfo}</h2>
          <Field label={t.groupName}>
            {(input) => (
              <Input
                {...input}
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              />
            )}
          </Field>

          <div>
            <label className="block text-sm font-medium text-foreground mb-1">
              {t.aboutGroup}
            </label>
            <RichTextInput
              key={editorKey}
              kind="description"
              ariaLabel={t.aboutGroup}
              value={descriptionText}
              onChange={setDescriptionText}
              onRawChange={setDescription}
              multiline
              minHeight={96}
              className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          </div>

          {/* OSO-594: saved with the rest by "Gem indstillinger"; mirrors MAX_GROUP_SIDEBAR_CARDS and the 80-character title. */}
          <EventFaqEditor key={editorKey} items={cards} onChange={setCards} onSubmit={handleSave} messages={cardMessages} max={10 - ((savedAllCards?.length ?? 0) - (savedCards?.length ?? 0))} titleMax={80} />

          <PlaceField areas value={place} onChange={setPlace} error={problem.pin} />
          </section>

          <section className="space-y-4">
          <h2 className={SETTINGS_SECTION_HEADING}>{t.sectionVisibility}</h2>

          {/* D17 (OSO-1452): a sub-group answers "Hvem kan finde og blive
              medlem?", which sets who it is for AND its level (any of the
              three, whatever the parent's, D7). A top-level group keeps
              Offentlig / Privat / Skjult. */}
          {subGroup ? (
            <AudienceSetting group={group} />
          ) : (
          <div>
            <div className="flex rounded-lg border border-border overflow-hidden">
              {(["public_group", "private_group", "secret_group"] as PrivacyLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => {
                    if (level !== privacyLevel) {
                      setPrivacyError(false);
                      setPendingPrivacy(level);
                    }
                  }}
                  aria-pressed={level === privacyLevel}
                  className={`flex-1 py-2 text-sm font-medium transition-colors ${
                    level === privacyLevel
                      ? `bg-primary text-primary-foreground ${CHOSEN_FILL}`
                      : "text-muted-foreground hover:bg-surface-2"
                  }`}
                >
                  {t[PRIVACY_LABELS[level]]}
                </button>
              ))}
            </div>
            {privacyError && (
              <p className="text-xs text-destructive mt-1">
                {t.privacyChangeFailed}
              </p>
            )}
          </div>
          )}

          {!isPrivateOrSecret && (
            <div className="flex items-center justify-between">
              {/* Says it is about new members, not posts (OSO-1108): the
                  create page's own line, so there is one Greenlandic copy. */}
              <div>
                <label id="requires-approval-label" className="text-sm font-medium text-foreground">
                  {t.requiresApproval}
                </label>
                <p id="requires-approval-help" className="text-xs text-muted-foreground mt-0.5">
                  {tc.requiresApprovalHelp}
                </p>
              </div>
              <Switch
                checked={requiresApproval}
                aria-labelledby="requires-approval-label"
                aria-describedby="requires-approval-help"
                onChange={() => setRequiresApproval(!requiresApproval)}
                className="ml-4"
              />
            </div>
          )}

          {/* A sub-group's answers say it themselves ("efter godkendelse", "Kun inviterede"). */}
          {isPrivateOrSecret && !subGroup && (
            <p className="text-xs text-muted-foreground bg-surface-2/50 rounded-lg px-3 py-2">
              {privacyLevel === "private_group" ? t.approvalRequiredPrivate : t.approvalRequiredSecret}
            </p>
          )}
          </section>

          <section className="space-y-4">
          <h2 className={SETTINGS_SECTION_HEADING}>{t.sectionPostsAndFiles}</h2>

          <div className="flex items-center justify-between">
            <div>
              <label id="allow-anonymous-label" className="text-sm font-medium text-foreground">
                {t.allowAnonymous}
              </label>
              <p id="allow-anonymous-help" className="text-xs text-muted-foreground mt-0.5">
                {t.allowAnonymousHelp}
              </p>
            </div>
            <Switch
              checked={group.allowAnonymousPosts}
              aria-labelledby="allow-anonymous-label"
              aria-describedby="allow-anonymous-help"
              onChange={() => {
                toggle({ allowAnonymousPosts: !group.allowAnonymousPosts });
              }}
              className="ml-4"
            />
          </div>

          {/* OSO-931: only where it means something — a public group's posts
              are visible to everyone already. Read from the SAVED level, so
              the row does not flicker while the privacy form is unsaved. */}
          {group.privacyLevel !== "public_group" && (
            <div className="flex items-center justify-between">
              <div>
                <label id="allow-public-posts-label" className="text-sm font-medium text-foreground">
                  {t.allowPublicPosts}
                </label>
                <p id="allow-public-posts-help" className="text-xs text-muted-foreground mt-0.5">
                  {t.allowPublicPostsHelp}
                </p>
              </div>
              <Switch
                checked={group.allowPublicPosts}
                aria-labelledby="allow-public-posts-label"
                aria-describedby="allow-public-posts-help"
                onChange={() => {
                  toggle({ allowPublicPosts: !group.allowPublicPosts });
                }}
                className="ml-4"
              />
            </div>
          )}

          {/* A SWITCH, NOT A DROPDOWN, even though the column is an enum with
              two values (OSO-717). The question an admin is asking is "må
              medlemmerne selv lægge filer op?", which is yes or no; a select
              with "medlemmer" and "moderatorer" makes them read two labels to
              answer it. The enum keeps room for a third policy later without
              this screen having to be the place that decides there is one. */}
          <div className="flex items-center justify-between">
            <div>
              <label className="text-sm font-medium text-foreground">
                {t.membersMayUpload}
              </label>
              <p className="text-xs text-muted-foreground mt-0.5">
                {t.membersMayUploadHelp}
              </p>
            </div>
            <Switch
              aria-label={t.membersMayUpload}
              checked={group.documentsWhoCanUpload === "members"}
              onChange={() => {
                toggle({
                  documentsWhoCanUpload:
                    group.documentsWhoCanUpload === "members"
                      ? "moderators_only"
                      : "members",
                });
              }}
              className="ml-4"
            />
          </div>

          {/* Numbered single rules (OSO-648), not the old free-text field —
              writes its own mutations, so it sits outside `handleSave`. */}
          </section>

          <section>
            <GroupRulesEditor group={group} />
          </section>

          {/* The `bob` group experiment's switch: nothing unless staff granted it (experiments/bob). */}
          <BobSetting group={group} />

          {effectiveRequiresApproval && (
            <section>
              <h2 className={`${SETTINGS_SECTION_HEADING} mb-1`}>
                {t.applicationQuestions}
              </h2>
              <p className="text-xs text-muted-foreground mb-2">
                {t.applicationQuestionsHelp}
              </p>
              <div className="space-y-2">
                {applicationQuestions.map((q, i) => (
                  <div key={i} className="flex gap-2">
                    <Input
                      type="text"
                      value={q}
                      onChange={(e) => updateQuestion(i, e.target.value)}
                      aria-label={t.questionPlaceholder(i + 1)}
                      placeholder={t.questionPlaceholder(i + 1)}
                      className="flex-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
                    />
                    <button
                      type="button"
                      onClick={() => removeQuestion(i)}
                      className="px-2 text-subtle-foreground hover:text-red-500 transition-colors"
                      aria-label={t.removeQuestion(i + 1)}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
              {applicationQuestions.length < 5 && (
                <button
                  type="button"
                  onClick={addQuestion}
                  className="mt-2 text-sm text-primary hover:text-primary-muted-foreground hover:underline font-medium"
                >
                  {t.addQuestion}
                </button>
              )}
            </section>
          )}

          <div className="pt-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={saveMutation.isPending}
              className={`w-full rounded-lg bg-primary-solid ${BUTTON_EDGE} px-4 py-2 text-sm font-medium text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
            >
              {saveMutation.isPending ? t.saving : t.saveSettings}
            </button>
            {saveMutation.isSuccess && (
              <p className="mt-2 text-center">
                <Badge tone="success">✓ {t.settingsSaved}</Badge>
              </p>
            )}
            {/* A refused pin is already said under the place field. */}
            {saveMutation.isError && !problem.pin && (
              <p className="text-sm text-destructive mt-2 text-center">
                {/* The server's reason when it has one ("Hvert kort skal have en tekst."). */}
                {errorText(saveMutation.error, t.settingsSaveFailed)}
              </p>
            )}
          </div>
        </div>
      </Card>

      {/* OSO-1493: the form's button at the bottom of the screen while there is something to save. */}
      <UnsavedChangesBar
        shown={dirty}
        saving={saveMutation.isPending}
        // The reason only while the form is as it was sent: an edit since is a new attempt.
        error={
          saveMutation.isError && JSON.stringify(saveMutation.variables) === JSON.stringify(pending)
            ? (problem.pin ?? errorText(saveMutation.error, t.settingsSaveFailed))
            : null
        }
        // The saved values back, as on arrival.
        onUndo={() => {
          seed(saved!);
          saveMutation.reset();
        }}
        onSave={handleSave}
      />
      {leaveDialog}

      {group.can.move && <MoveSection group={group} />}

      {isAdmin && (
      <Card className="mt-6 border-red-200 dark:border-red-900/50 overflow-hidden">
        <div className="p-4 border-b border-red-200 dark:border-red-900/50">
          <h2 className="font-bold text-destructive-muted-foreground text-lg">{t.dangerZone}</h2>
        </div>
        <div className="p-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">{t.deleteGroup}</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t.deleteGroupHelp}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDeleteConfirmText("");
              setShowDeleteModal(true);
            }}
            className="shrink-0 rounded-lg border border-red-300 dark:border-red-800 px-4 py-2 text-sm font-medium text-destructive-muted-foreground hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
          >
            {t.deleteGroup}
          </button>
        </div>
      </Card>
      )}
    </>
  );
}
