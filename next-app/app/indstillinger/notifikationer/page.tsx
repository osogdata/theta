"use client";

import { useState, useId } from "react";
import { useTitle } from "@/lib/hooks/useTitle";
import {
  useNotificationPreferences,
  useUpdateNotificationPreferences,
  useTurnOffAllEmails,
  useSetGroupOverride,
  useDeleteGroupOverride,
} from "@/lib/hooks/useNotificationPreferences";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { usePushSubscription } from "@/lib/hooks/usePushSubscription";
import { useAppPushPhones } from "@/lib/hooks/useAppPushPhones";
import { useInNativeShell } from "@/lib/nativeBridge";
import { useBodyScrollLock } from "@/lib/hooks/useBodyScrollLock";
import {
  accountDefaults,
  deriveSummary,
  draftFrom,
  GroupNotificationSettings,
  summaryLabel,
  saysNothing,
  type GroupOverrideDraft,
} from "@/components/GroupNotificationSettings";
import type { NotificationPreferences } from "@/lib/api/notification-preferences";
import { Switch } from "@/components/ui/Switch";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settingsNotifications";
import mc from "@/lib/i18n/messages/common";
import { SettingsPage } from "@/components/SettingsSidebar";
import { ThetaNewsSwitches } from "@/components/thetaNews/ThetaNewsSwitches";
import mn from "@/lib/i18n/messages/thetaNews";
import { BUTTON_EDGE, DOT_FILL } from "@/components/ui/forcedColors";

type T = (typeof m)["da"];

function Toggle({
  label,
  checked,
  onChange,
  disabled,
  unknown,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** Not loaded yet (`Switch`). */
  unknown?: boolean;
}) {
  return (
    <label className={`flex items-center justify-between py-2 ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <span className="text-sm text-foreground">{label}</span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} unknown={unknown} />
    </label>
  );
}

function BareToggle({
  checked,
  onChange,
  disabled,
  unknown,
  muted,
  ariaLabel,
  ariaDescribedBy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** Not loaded yet (`Switch`). */
  unknown?: boolean;
  // The preference cannot be delivered on this device. Drawn grey (`Switch`)
  // so an enabled toggle is never mistaken for working notifications.
  muted?: boolean;
  ariaLabel?: string;
  ariaDescribedBy?: string;
}) {
  return (
    <Switch
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      unknown={unknown}
      muted={muted}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
    />
  );
}

/**
 * THREE STATES, BECAUSE THE STORED VALUE HAS THREE (OSO-391).
 * `pushOverride` / `emailOverride` are `boolean | null`, and `null` — "I have
 * said nothing about this channel for this group" — is the value that matters
 * most: `shouldSendPush` and `shouldSendEmail` read an explicit override
 * BEFORE anything else, so a boolean here beats the account-wide switch AND
 * the opt-in rule that keeps a new event silent.
 *
 * A two-position toggle could not express that, so it did not: it opened at
 * push=ON and saved a boolean either way, which meant opening this dialog to
 * change e-mail turned push on for every new event in the group. A control
 * that cannot say "nothing" will invent an answer.
 */
const channelLabel = (v: boolean | null, t: T) =>
  v === null ? t.channelInherit : v ? t.channelOn : t.channelOff;

function ChannelChoice({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean | null;
  onChange: (v: boolean | null) => void;
}) {
  const t = useT(m);
  return (
    <label className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-sm text-foreground">{label}</span>
      <select
        value={value === null ? "inherit" : value ? "on" : "off"}
        onChange={(e) =>
          onChange(e.target.value === "inherit" ? null : e.target.value === "on")
        }
        className="px-3 py-1.5 text-sm bg-surface border border-border rounded-xl text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
      >
        <option value="inherit">{t.channelInheritOption}</option>
        <option value="on">{t.channelOnOption}</option>
        <option value="off">{t.channelOffOption}</option>
      </select>
    </label>
  );
}

/**
 * THE SAME QUESTION THE GROUP HEADER'S BELL ASKS, and literally the same
 * component (`components/GroupNotificationSettings`) — the two surfaces cannot
 * drift about what "Lydløs" means, which they already had once.
 *
 * What is different here is only the part that has to be: this dialog does not
 * know which group it is about, so it keeps the `<select>`; it saves on a
 * button rather than on every tap; and it keeps the two per-CHANNEL choices,
 * which the popover deliberately does not offer. Those are the finer, older
 * control — "this group, but only by e-mail" — and this is the screen for
 * somebody who wants it.
 */
function GroupOverrideModal({
  isOpen,
  onClose,
  onReset,
  groups,
  prefs,
}: {
  isOpen: boolean;
  onClose: () => void;
  /** Clear the group's whole row. The dialog's own "there is nothing to save". */
  onReset: (groupId: number) => void;
  groups: { id: number; name: string }[];
  prefs: NotificationPreferences | undefined;
}) {
  const t = useT(m);
  const tc = useT(mc);
  const groupSelectId = useId();
  const setOverride = useSetGroupOverride();
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const defaults = accountDefaults(prefs);
  const stored = prefs?.groupOverrides.find((o) => o.groupId === selectedGroupId);
  const [draft, setDraft] = useState<GroupOverrideDraft | null>(() => draftFrom(stored));

  // EVERY group the member is in, not only the ones with no override yet. The
  // dialog edits a row now rather than composing one from nothing, so
  // "Alle dine grupper har allerede en tilpasset indstilling" — a dead end
  // that appeared as soon as you had covered your groups — is gone with the
  // filter that produced it.
  //
  // Both resets happen during render (React's pattern for state that follows
  // a prop), not in an effect: opening picks the first group, and a new
  // stored row — another group picked, or the saved one coming back —
  // replaces the draft.
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) setSelectedGroupId(groups.length > 0 ? groups[0].id : null);
  }
  const [draftFor, setDraftFor] = useState(stored);
  if (draftFor !== stored) {
    setDraftFor(stored);
    setDraft(draftFrom(stored));
  }

  useBodyScrollLock(isOpen);

  if (!isOpen) return null;

  /**
   * A ROW THAT SAYS NOTHING IS NOT A ROW. Every field on inherit stores exactly
   * what applies with no row at all, and then lists the group under
   * "Gruppespecifikke indstillinger" as though the member had chosen
   * something. Saving is refused instead of writing it; clearing an existing
   * one is what "Nulstil" below is for.
   */
  const emptyCustom = draft != null && saysNothing(draft);

  const handleSave = () => {
    if (selectedGroupId == null || draft == null) return;
    /**
     * A WHOLE-ROW UPSERT: an absent field is CLEARED TO NULL. That is what
     * "Nulstil" depends on, and every switch writes the whole row
     * it shows. The legacy PUT's merge-only-what-was-sent
     * semantics are deliberately gone; two verbs on one path with two merge
     * rules is how a dialog silently keeps a setting somebody thought they had
     * replaced. `draft` is always a complete row, which is what makes sending
     * it safe.
     */
    setOverride.mutate({ ref: selectedGroupId, input: draft });
    onClose();
  };

  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.overrideHeading}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div className="mb-4">
          <label htmlFor={groups.length === 0 ? undefined : groupSelectId} className="block text-sm font-medium text-foreground mb-1">
            {t.chooseGroup}
          </label>
          {groups.length === 0 ? (
            <p className="text-sm text-subtle-foreground">
              {t.noGroups}
            </p>
          ) : (
            <select
              id={groupSelectId}
              value={selectedGroupId ?? ""}
              onChange={(e) => setSelectedGroupId(Number(e.target.value))}
              className="w-full px-4 py-2.5 text-sm bg-surface border border-border rounded-xl text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {draft && (
          <div className="space-y-4">
            <GroupNotificationSettings
              draft={draft}
              defaults={defaults}
              onChange={setDraft}
              onReset={stored ? () => onReset(stored.groupId) : undefined}
              idPrefix="indstillinger"
            />

            {/* The per-CHANNEL choices, which the group header's popover does
                not offer. They govern every type that has no tri-state of its
                own, and OSO-391's reason for the third option is on
                `ChannelChoice` above — a control that cannot say "nothing"
                invents an answer. */}
            <div className="pt-3 border-t border-border space-y-1">
              <p className="text-sm font-medium text-foreground">{t.channels}</p>
              <ChannelChoice
                label={t.pushNotifications}
                value={draft.pushOverride}
                onChange={(v) => setDraft({ ...draft, pushOverride: v })}
              />
              <ChannelChoice
                label={t.emailNotifications}
                value={draft.emailOverride}
                onChange={(v) => setDraft({ ...draft, emailOverride: v })}
              />
            </div>

            {emptyCustom && (
              <p className="text-xs text-muted-foreground">
                {t.nothingToSave}
              </p>
            )}
          </div>
        )}
      </DialogBody>

      {/* Closing is the ✕ in the header, as in every dialog with a title. */}
      <DialogFooter>
        <button
          onClick={handleSave}
          disabled={selectedGroupId == null || draft == null || emptyCustom}
          className={`px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} hover:bg-primary-solid-hover rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          {tc.save}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

export default function NotifikationerPage() {
  const t = useT(m);
  const tn = useT(mn);
  const quietId = useId();
  const newsHintId = useId();
  const locale = useLocale();
  useTitle(t.title);

  const { data: prefs, isLoading: prefsLoading } = useNotificationPreferences();
  const updatePrefs = useUpdateNotificationPreferences();
  const turnOffEmails = useTurnOffAllEmails();
  const deleteOverride = useDeleteGroupOverride();
  const { data: myGroups } = useMyGroups();
  const [overrideModalOpen, setOverrideModalOpen] = useState(false);
  const { supported, permission, subscribed, loading: pushLoading, subscribe, unsubscribe } = usePushSubscription();

  /**
   * THE SIXTEEN-FIELD DEFAULT LITERAL THAT USED TO STAND HERE IS DELETED.
   *
   * A viewer who has never saved anything gets THE DEFAULTS from the server,
   * not nulls — there is no "unset" state for any toggle — so the client's own
   * copy of them was a second definition that could disagree with the one that
   * actually applies. While the first read is in flight there is nothing to
   * render yet, which is what `prefsLoading` already says.
   *
   * `groupOverrides` is EMBEDDED in the same document (D9), bounded by the
   * viewer's own group count, so the settings screen is one request.
   */
  const groupOverrides = prefs?.groupOverrides ?? [];

  /** "Lydløs" / "Kun når det angår mig" / "Tilpasset", read off the switches. */
  const presetLabel = (override: (typeof groupOverrides)[number]): string =>
    summaryLabel(deriveSummary(draftFrom(override), accountDefaults(prefs)), locale);

  // Push delivery is per *device* — a subscription belongs to this browser — while
  // the toggles below are account-wide preferences. When this device has no live
  // subscription the Push column must not read as "on", or it promises
  // notifications that will never arrive here.
  // In the app this page is a WebView without web push: the app pushes
  // natively, and the phones registered through it are what counts (OSO-826).
  const inApp = useInNativeShell();
  const appPush = useAppPushPhones(inApp);
  const pushActiveHere = inApp ? appPush.phones > 0 : supported && permission === "granted" && subscribed;
  const pushInactiveHere = inApp ? !appPush.loading && !pushActiveHere : !pushLoading && !pushActiveHere;
  // The page comes with what it says about this device, and the switches.
  const ready = !prefsLoading && !(inApp ? appPush.loading : pushLoading);

  return (
    <SettingsPage path="/indstillinger/notifikationer" ready={ready}>

      {/* What you get notified about, straight under the page's "Notifikationer"
          (Thea, 2026-11-27): no heading of its own, and no box of its own for this
          device's push. Off, the note below says so and turns it on; on, one line
          here turns it off. */}
      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        {!inApp && supported && permission === "granted" && subscribed && (
          <div className="mb-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full bg-havgroen-400 shrink-0 ${DOT_FILL}`} />
              <p className="text-sm text-foreground">{t.pushOn}</p>
            </div>
            <button
              onClick={() => unsubscribe()}
              disabled={pushLoading}
              className="text-sm font-medium text-destructive hover:text-red-700 dark:hover:text-red-300 transition-colors disabled:opacity-50"
            >
              {t.unsubscribe}
            </button>
          </div>
        )}

        {pushInactiveHere && (
          <div
            id="push-inactive-note"
            className="mb-4 flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 px-4 py-3"
          >
            <span className={`w-2 h-2 mt-1.5 rounded-full bg-amber-500 shrink-0 ${DOT_FILL}`} />
            <p className="text-sm text-amber-900 dark:text-amber-200">
              {t.pushInactiveNote}{" "}
              {inApp
                ? `${t.pushAppHow} `
                : !supported
                  ? `${t.pushUnsupportedHow} `
                  : permission === "denied"
                    ? `${t.pushBlockedHow} `
                    : null}
              {!inApp && supported && permission !== "denied" && (
                <button
                  onClick={() => subscribe()}
                  disabled={pushLoading}
                  className="font-medium underline underline-offset-2 hover:no-underline disabled:opacity-50"
                >
                  {t.enableOnThisDevice}
                </button>
              )}
            </p>
          </div>
        )}

        {/* What the three columns are (OSO-1686): "push" alone told a reader
            nothing about where it shows up. */}
        <div className="text-xs text-muted-foreground mb-3 space-y-1">
          <dl className="space-y-1">
            {([
              [t.columnPush, t.pushMeans],
              [t.columnEmail, t.emailMeans],
              [t.columnInApp, t.inAppMeans],
            ] as const).map(([term, means]) => (
              <div key={term}>
                <dt className="inline font-medium text-foreground">{term}:</dt> <dd className="inline">{means}</dd>
              </div>
            ))}
          </dl>
          <p>{t.allOffNote}</p>
        </div>

        <div className="flex items-end mb-2">
          <div className="flex-1" />
          <div className="flex gap-2 sm:gap-4">
            <span className="w-11 text-center text-xs font-medium text-muted-foreground uppercase">
              {t.columnPush}
            </span>
            <span className="w-11 text-center text-xs font-medium text-muted-foreground uppercase">
              {t.columnEmail}
            </span>
            <span className="w-11 text-center text-xs font-medium text-muted-foreground uppercase leading-tight">
              {t.columnInApp}
            </span>
          </div>
        </div>

        <div className="divide-y divide-muted">
          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.activity}</p>
              <p className="text-xs text-muted-foreground">{t.activityHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushActivity ?? false}
                onChange={(v) => updatePrefs.mutate({ pushActivity: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.activityPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailActivity ?? false}
                onChange={(v) => updatePrefs.mutate({ emailActivity: v })}
                unknown={prefsLoading}
                ariaLabel={t.activityEmail}
              />
              <BareToggle
                checked={prefs?.inAppActivity ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppActivity: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.activity)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.reactions}</p>
              <p className="text-xs text-muted-foreground">{t.reactionsHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushReactions ?? false}
                onChange={(v) => updatePrefs.mutate({ pushReactions: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.reactionsPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailReactions ?? false}
                onChange={(v) => updatePrefs.mutate({ emailReactions: v })}
                unknown={prefsLoading}
                ariaLabel={t.reactionsEmail}
              />
              <BareToggle
                checked={prefs?.inAppReactions ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppReactions: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.reactions)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.mentions}</p>
              <p className="text-xs text-muted-foreground">{t.mentionsHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushMentions ?? false}
                onChange={(v) => updatePrefs.mutate({ pushMentions: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.mentionsPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailMentions ?? false}
                onChange={(v) => updatePrefs.mutate({ emailMentions: v })}
                unknown={prefsLoading}
                ariaLabel={t.mentionsEmail}
              />
              <BareToggle
                checked={prefs?.inAppMentions ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppMentions: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.mentions)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.messages}</p>
              <p className="text-xs text-muted-foreground">{t.messagesHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushMessages ?? false}
                onChange={(v) => updatePrefs.mutate({ pushMessages: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.messagesPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailMessages ?? false}
                onChange={(v) => updatePrefs.mutate({ emailMessages: v })}
                unknown={prefsLoading}
                ariaLabel={t.messagesEmail}
              />
              {/* A message has its own inbox, never a bell row: no third switch. */}
              <span className="w-11" aria-hidden="true" />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">
                {t.posts}
              </p>
              {/* Deliberately NOT folded into "Grupper" below, which is about
                  membership. Off by default: a notification per opslag is the
                  loudest thing this app can switch on for somebody, and the
                  klokke-ikonet i gruppehovedet er stedet man siger ja til
                  det for de grupper man faktisk følger. */}
              <p className="text-xs text-muted-foreground">
                {t.postsHint}
              </p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushPosts ?? false}
                onChange={(v) => updatePrefs.mutate({ pushPosts: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.postsPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailPosts ?? false}
                onChange={(v) => updatePrefs.mutate({ emailPosts: v })}
                unknown={prefsLoading}
                ariaLabel={t.postsEmail}
              />
              <BareToggle
                checked={prefs?.inAppPosts ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppPosts: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.posts)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.groups}</p>
              <p className="text-xs text-muted-foreground">{t.groupsHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushGroups ?? false}
                onChange={(v) => updatePrefs.mutate({ pushGroups: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.groupsPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailGroups ?? false}
                onChange={(v) => updatePrefs.mutate({ emailGroups: v })}
                unknown={prefsLoading}
                ariaLabel={t.groupsEmail}
              />
              <BareToggle
                checked={prefs?.inAppGroups ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppGroups: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.groups)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.events}</p>
              {/* The two toggles share this line, and neither of them covers a
                  NEW event any more: OSO-391 made that case opt-in on both
                  instant channels, so neither toggle can switch it back on.
                  Saying so is the alternative to two controls that quietly
                  claim a case they do not reach.

                  "SOM UDGANGSPUNKT" IS NOT HEDGING. A per-group override is
                  read BEFORE the opt-in list in `shouldSendPush` and
                  `shouldSendEmail`, so a member who set "Altid til" for a
                  group does get new events there — that is the opt-in path,
                  and an unconditional "hverken push eller e-mail" would tell
                  them something the code contradicts.

                  IT IS WRITTEN FORWARD, NOT BACKWARD, and that is the point:
                  drizzle/0030 clears every `push_override = true` on this same
                  deploy, so "har du sat" would be a promise about a setting
                  that no longer exists. The changelog says the reset happened;
                  this line says what to do about it. */}
              <p className="text-xs text-muted-foreground">
                {t.eventsHint}
              </p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushEvents ?? false}
                onChange={(v) => updatePrefs.mutate({ pushEvents: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.eventsPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailEvents ?? false}
                onChange={(v) => updatePrefs.mutate({ emailEvents: v })}
                unknown={prefsLoading}
                ariaLabel={t.eventsEmail}
              />
              <BareToggle
                checked={prefs?.inAppEvents ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppEvents: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.events)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.moderation}</p>
              <p className="text-xs text-muted-foreground">{t.moderationHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushModeration ?? false}
                onChange={(v) => updatePrefs.mutate({ pushModeration: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.moderationPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailModeration ?? false}
                onChange={(v) => updatePrefs.mutate({ emailModeration: v })}
                unknown={prefsLoading}
                ariaLabel={t.moderationEmail}
              />
              <BareToggle
                checked={prefs?.inAppModeration ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppModeration: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.moderation)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between py-3">
            <div className="flex-1 min-w-0 pr-2 sm:pr-4">
              <p className="text-sm font-medium text-foreground">{t.invites}</p>
              <p className="text-xs text-muted-foreground">{t.invitesHint}</p>
            </div>
            <div className="flex gap-2 sm:gap-4">
              <BareToggle
                checked={prefs?.pushInvites ?? false}
                onChange={(v) => updatePrefs.mutate({ pushInvites: v })}
                unknown={prefsLoading}
                muted={pushInactiveHere}
                ariaLabel={t.invitesPush}
                ariaDescribedBy={pushInactiveHere ? "push-inactive-note" : undefined}
              />
              <BareToggle
                checked={prefs?.emailInvites ?? false}
                onChange={(v) => updatePrefs.mutate({ emailInvites: v })}
                unknown={prefsLoading}
                ariaLabel={t.invitesEmail}
              />
              <BareToggle
                checked={prefs?.inAppInvites ?? false}
                onChange={(v) => updatePrefs.mutate({ inAppInvites: v })}
                unknown={prefsLoading}
                ariaLabel={t.inAppFor(t.invites)}
              />
            </div>
          </div>
        </div>

        {/* OSO-924: every email switch, the digest and every group's email,
            in one go — the same server action as the link in a mail. */}
        <div className="mt-4 pt-4 border-t border-border">
          <Button
            variant="outline"
            onClick={() => turnOffEmails.mutate()}
            disabled={prefsLoading}
          >
            {t.allEmailsOff}
          </Button>
          <p role="status" className="text-sm text-foreground mt-2">
            {/* Until a toggle is touched after it. */}
            {turnOffEmails.isSuccess && turnOffEmails.submittedAt > updatePrefs.submittedAt
              ? t.allEmailsOffDone
              : ""}
          </p>
        </div>
      </div>

      {/* OSO-2326 (D12): the blog's two switches, the same stored value as at
          the top of /om/nyheder. Push here follows this device's like the rows above. */}
      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-2">
          {tn.title}
        </h3>
        <ThetaNewsSwitches />
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.newsHeading}
        </h3>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{t.newsToggle}</p>
            <p id={newsHintId} className="text-xs text-muted-foreground">
              {t.newsHint}
            </p>
          </div>
          <BareToggle
            checked={prefs?.emailNews ?? false}
            onChange={(v) => updatePrefs.mutate({ emailNews: v })}
            unknown={prefsLoading}
            ariaLabel={t.newsToggle}
            ariaDescribedBy={newsHintId}
          />
        </div>
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.quietHoursHeading}
        </h3>
        <p className="text-sm text-muted-foreground mb-4">
          {t.quietHoursIntro}
        </p>
        <Toggle
          label={t.quietHoursToggle}
          checked={prefs != null && prefs.quietHoursStart !== null}
          onChange={(v) => {
            if (v) {
              updatePrefs.mutate({ quietHoursStart: 22, quietHoursEnd: 7 });
            } else {
              updatePrefs.mutate({ quietHoursStart: null, quietHoursEnd: null });
            }
          }}
          unknown={prefsLoading}
        />
        {prefs != null && prefs.quietHoursStart !== null && (
          <div className="flex items-center gap-3 mt-3">
            <div>
              <label htmlFor={`${quietId}-from`} className="block text-xs font-medium text-muted-foreground mb-1">
                {t.from}
              </label>
              <select
                id={`${quietId}-from`}
                value={prefs?.quietHoursStart ?? 22}
                onChange={(e) =>
                  updatePrefs.mutate({ quietHoursStart: Number(e.target.value) })
                }
                disabled={prefsLoading}
                className="px-3 py-2 text-sm bg-surface border border-border rounded-xl text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {t.hourOption(String(h).padStart(2, "0"))}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-subtle-foreground mt-5">—</span>
            <div>
              <label htmlFor={`${quietId}-to`} className="block text-xs font-medium text-muted-foreground mb-1">
                {t.to}
              </label>
              <select
                id={`${quietId}-to`}
                value={prefs?.quietHoursEnd ?? 7}
                onChange={(e) =>
                  updatePrefs.mutate({ quietHoursEnd: Number(e.target.value) })
                }
                disabled={prefsLoading}
                className="px-3 py-2 text-sm bg-surface border border-border rounded-xl text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {t.hourOption(String(h).padStart(2, "0"))}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.digestHeading}
        </h3>
        <div className="space-y-3">
          <Toggle
            label={t.digestToggle}
            checked={prefs?.dailyDigest ?? false}
            onChange={(v) => updatePrefs.mutate({ dailyDigest: v })}
            unknown={prefsLoading}
          />
          {prefs?.dailyDigest && (
            <div>
              <label htmlFor={`${quietId}-digest`} className="block text-sm font-medium text-foreground mb-1">
                {t.digestTime}
              </label>
              <select
                id={`${quietId}-digest`}
                value={prefs?.digestHour ?? 8}
                onChange={(e) =>
                  updatePrefs.mutate({ digestHour: Number(e.target.value) })
                }
                disabled={prefsLoading}
                className="w-full max-w-xs px-4 py-2.5 text-sm bg-surface border border-border rounded-xl text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {t.hourOption(String(h).padStart(2, "0"))}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {t.digestHint}
          </p>
        </div>
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.overridesHeading}
        </h3>
        <p className="text-sm text-muted-foreground mb-4">
          {t.overridesIntro}
        </p>

        {groupOverrides.length > 0 && (
          <div className="divide-y divide-muted mb-4">
            {groupOverrides.map((override) => (
              <div
                key={override.groupId}
                className="flex items-center justify-between py-3"
              >
                <div className="flex-1 min-w-0 pr-2 sm:pr-4">
                  {/* The override EMBEDS its group summary — no second lookup
                      against the viewer's group list to turn an id into a
                      name, which used to render blank for a group the list
                      had not loaded. */}
                  <p className="text-sm font-medium text-foreground">
                    {override.group?.name ?? t.unknownGroup}
                  </p>
                  {/* The SAME derivation both editors use, so a row cannot
                      describe itself differently from the dialog that opens
                      onto it — the old line read the two channel columns and
                      called every row "Tilpasset". The channels are still
                      shown when the member has actually set one; `null` is a
                      third answer and used to render as ✕ ("off"), which is
                      the opposite of what it means. */}
                  <p className="text-xs text-muted-foreground">
                    {presetLabel(override)}
                    {!override.muted &&
                      (override.pushOverride !== null ||
                        override.emailOverride !== null) && (
                        <span className="inline-flex gap-2 ml-2">
                          <span>{t.pushIs(channelLabel(override.pushOverride, t))}</span>
                          <span>{t.emailIs(channelLabel(override.emailOverride, t))}</span>
                        </span>
                      )}
                  </p>
                </div>
                <button
                  onClick={() =>
                    deleteOverride.mutate({
                      ref: override.groupId,
                      groupId: override.groupId,
                    })
                  }
                  disabled={!override.can.remove}
                  className="w-8 h-8 flex items-center justify-center rounded-full text-subtle-foreground hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950 transition-colors shrink-0 disabled:opacity-40"
                  aria-label={t.removeOverrideFor(override.group?.name)}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

        <button
          onClick={() => setOverrideModalOpen(true)}
          className="text-sm font-medium text-primary hover:text-primary-muted-foreground hover:underline transition-colors"
        >
          {t.editOverride}
        </button>
      </div>

      <GroupOverrideModal
        isOpen={overrideModalOpen}
        onClose={() => setOverrideModalOpen(false)}
        onReset={(groupId) => {
          deleteOverride.mutate({ ref: groupId, groupId });
          setOverrideModalOpen(false);
        }}
        groups={myGroups ?? []}
        prefs={prefs}
      />
    </SettingsPage>
  );
}
