"use client";

import type {
  GroupNotificationOverride,
  NotificationPreferences,
} from "@/lib/api/notification-preferences";
import { useState, type ReactNode } from "react";
import { Switch as UiSwitch } from "@/components/ui/Switch";
import { useSetHiddenFromFeed } from "@/lib/hooks/useMembers";
import { useT } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/cGroupNotifications";

/** The row labels and hints — the plain-string messages. */
type MessageKey = Extract<keyof (typeof m)["da"], `toggle${string}`>;

/**
 * "Hvornår vil du have Theta-notifikationer?" — one body, two surfaces.
 *
 * The bell in the group header and the "Gruppespecifik indstilling" dialog on
 * /indstillinger/notifikationer ask the same question and write the same row,
 * so the question lives here and each surface supplies only what differs: the
 * dialog picks a group from a `<select>` and saves on a button, the popover
 * knows its group and saves on every tap.
 *
 * FOUR SWITCHES, ANY COMBINATION, AND NOTHING ELSE. There used to be three
 * presets over the same switches, folded under "Avanceret" — a member saw the
 * shortcuts but not what they set, and a fourth "Tilpasset" that could not be
 * pressed. Now every switch is one thing that arrives, and the two names the
 * presets had are READINGS of the switches: all four off is "Lydløs", only
 * "Når det angår mig" on is "Kun når det angår mig" (`deriveSummary`, which
 * the bell's tooltip and the settings page's list still say).
 *
 * The daily e-mail is a separate question underneath, and independent: a quiet
 * group can stay in the digest.
 *
 * THE OLD `muted` COLUMN IS READ, NEVER WRITTEN. A row muted before this
 * change is drawn as what it delivers — four switches off and out of the
 * e-mail — and the first tap rewrites it in those terms (`fromMuted`), so the
 * switch that moved is the only thing that changes.
 *
 * Switches render in their RESOLVED position: `null` means "inherit my
 * account-wide setting", and a member who has never touched this group has
 * nothing but nulls — see `accountDefaults`.
 */

/**
 * The whole row, because the PUT is a whole-row upsert and an absent field is
 * cleared. A draft carrying only what this component draws would silently wipe
 * the rest of the row every time somebody tapped a switch.
 *
 * Which is why `pushOverride` / `emailOverride` are here even though no control
 * in this file touches them: they are the per-channel vocabulary ("this group,
 * but only by e-mail"), they govern every type that has no switch of its own,
 * and the settings dialog still edits them — see `ChannelChoice` in
 * app/indstillinger/notifikationer/page.tsx. Here they are carried through.
 */
export interface GroupOverrideDraft {
  muted: boolean;
  postsOverride: boolean | null;
  commentsOverride: boolean | null;
  eventsOverride: boolean | null;
  digestOverride: boolean | null;
  /** "Når det angår mig". Only `false` is read by the server (drizzle/0094). */
  aboutMeOverride: boolean | null;
  pushOverride: boolean | null;
  emailOverride: boolean | null;
}

export const INHERIT_EVERYTHING: GroupOverrideDraft = {
  muted: false,
  postsOverride: null,
  commentsOverride: null,
  eventsOverride: null,
  digestOverride: null,
  aboutMeOverride: null,
  pushOverride: null,
  emailOverride: null,
};

/**
 * A row that says nothing at all — identical in effect to having no row. The
 * settings dialog refuses to SAVE one (it would be a listed override that does
 * nothing, and noise in a list is worse than an empty list).
 */
export function saysNothing(draft: GroupOverrideDraft): boolean {
  return (
    !draft.muted &&
    draft.postsOverride === null &&
    draft.commentsOverride === null &&
    draft.eventsOverride === null &&
    draft.digestOverride === null &&
    draft.aboutMeOverride === null &&
    draft.pushOverride === null &&
    draft.emailOverride === null
  );
}

/** What each switch does when this group has no opinion of its own. */
export interface AccountDefaults {
  posts: boolean;
  comments: boolean;
  events: boolean;
  digest: boolean;
}

/** Every switch's resolved position, "Når det angår mig" included. */
export interface ResolvedSwitches extends AccountDefaults {
  aboutMe: boolean;
}

/**
 * The account-wide answer per switch. A switch is channel-agnostic — it says
 * whether you hear about the thing at all — so "on account-wide" means either
 * channel is on, the same union the server resolves with.
 *
 * `null` prefs (the document has not loaded) resolve to the shipped defaults
 * rather than to `false`, so the popover does not flash a wrong answer.
 *
 * `events` is deliberately not `pushEvents || emailEvents`. `eventCreated` — the
 * only type this switch governs — is in `INSTANT_OPT_IN_TYPE_IDS` (OSO-391): it
 * is silent on push and e-mail unless something explicitly asks for it, whatever
 * the account-wide `events` switch says, because that switch also covers "the
 * event you are going to tomorrow was cancelled". So this switch's inherited
 * position is off; reading the account switch here would draw a switch that is
 * on while nothing arrives.
 *
 * "Når det angår mig" has no entry: inherited, it is always on. It can only
 * silence this group, never overrule the account-wide switches.
 */
export function accountDefaults(
  prefs: NotificationPreferences | undefined,
): AccountDefaults {
  const posts = prefs ? prefs.pushPosts || prefs.emailPosts || prefs.inAppPosts : false;
  return {
    posts,
    comments: posts,
    events: false,
    // The account default while it loads: off, as the digest is opt-in (drizzle/0191).
    digest: prefs ? prefs.dailyDigest : false,
  };
}

export function draftFrom(
  override: GroupNotificationOverride | undefined,
): GroupOverrideDraft {
  if (!override) return INHERIT_EVERYTHING;
  return {
    muted: override.muted,
    postsOverride: override.postsOverride,
    commentsOverride: override.commentsOverride,
    eventsOverride: override.eventsOverride,
    digestOverride: override.digestOverride,
    aboutMeOverride: override.aboutMeOverride,
    pushOverride: override.pushOverride,
    emailOverride: override.emailOverride,
  };
}

/**
 * A muted row in the switches' own terms: everything off and out of the
 * e-mail, which is what a mute delivers. The channel choices are kept.
 */
function fromMuted(draft: GroupOverrideDraft): GroupOverrideDraft {
  if (!draft.muted) return draft;
  return {
    ...draft,
    muted: false,
    postsOverride: false,
    commentsOverride: false,
    eventsOverride: false,
    digestOverride: false,
    aboutMeOverride: false,
  };
}

export function resolveDraft(
  draft: GroupOverrideDraft,
  defaults: AccountDefaults,
): ResolvedSwitches {
  const d = fromMuted(draft);
  return {
    posts: d.postsOverride ?? defaults.posts,
    comments: d.commentsOverride ?? defaults.comments,
    events: d.eventsOverride ?? defaults.events,
    digest: d.digestOverride ?? defaults.digest,
    aboutMe: d.aboutMeOverride !== false,
  };
}

/**
 * The setting in one word, for the places that cannot draw four switches: the
 * bell's tooltip and the settings page's list of groups.
 */
export type GroupSummary = "lydloes" | "mig" | "tilpasset";

export function deriveSummary(
  draft: GroupOverrideDraft,
  defaults: AccountDefaults,
): GroupSummary {
  const r = resolveDraft(draft, defaults);
  if (r.posts || r.comments || r.events) return "tilpasset";
  return r.aboutMe ? "mig" : "lydloes";
}

const SUMMARY_TEXT = {
  lydloes: "summaryMuted",
  mig: "summaryMe",
  tilpasset: "summaryCustom",
} as const;

/** A summary's name in `locale`. */
export function summaryLabel(summary: GroupSummary, locale: Locale): string {
  return m[locale][SUMMARY_TEXT[summary]];
}

/** The fields the switches write. NOT the two channel ones. */
type SwitchField =
  | "postsOverride"
  | "commentsOverride"
  | "eventsOverride"
  | "aboutMeOverride"
  | "digestOverride";

const SWITCHES: {
  field: SwitchField;
  resolved: keyof ResolvedSwitches;
  label: MessageKey;
  hint: MessageKey;
}[] = [
  {
    field: "postsOverride",
    resolved: "posts",
    label: "togglePostsLabel",
    hint: "togglePostsHint",
  },
  {
    field: "commentsOverride",
    resolved: "comments",
    label: "toggleCommentsLabel",
    hint: "toggleCommentsHint",
  },
  {
    field: "eventsOverride",
    resolved: "events",
    label: "toggleEventsLabel",
    hint: "toggleEventsHint",
  },
  {
    field: "aboutMeOverride",
    resolved: "aboutMe",
    label: "toggleAboutMeLabel",
    hint: "toggleAboutMeHint",
  },
];

/**
 * One switch's write. "Når det angår mig" writes `null` for on: its only
 * explicit answer is "no", and an explicit yes would mean nothing the server
 * reads (drizzle/0094).
 */
export function withSwitch(
  draft: GroupOverrideDraft,
  field: SwitchField,
  on: boolean,
): GroupOverrideDraft {
  const value = field === "aboutMeOverride" ? (on ? null : false) : on;
  return { ...fromMuted(draft), [field]: value };
}

function SwitchRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="text-sm text-foreground">{label}</p>
        {hint && (
          <p id={id} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      {/* A `role="switch"` button rather than a checkbox: this project counts
          raw `<input>` elements and the count may only shrink. */}
      <UiSwitch
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        aria-label={label}
        aria-describedby={hint ? id : undefined}
      />
    </div>
  );
}

export function GroupNotificationSettings({
  draft,
  defaults,
  onChange,
  onReset,
  disabled,
  idPrefix = "gruppe-notif",
  feed,
}: {
  draft: GroupOverrideDraft;
  defaults: AccountDefaults;
  onChange: (next: GroupOverrideDraft) => void;
  /**
   * "Nulstil": clear the group's row, every switch back to inherit. Absent
   * when there is nothing saved to clear.
   */
  onReset?: () => void;
  disabled?: boolean;
  /** Distinguishes the two surfaces' `aria-describedby` ids on one page. */
  idPrefix?: string;
  /** The bell's "Skal gruppen med i dit feed?" (`GroupFeedSwitch`), first of all. */
  feed?: ReactNode;
}) {
  const t = useT(m);
  const resolved = resolveDraft(draft, defaults);
  const muted = deriveSummary(draft, defaults) === "lydloes";

  return (
    <div className="space-y-4">
      {/* First: whether the group is in the feed at all is the bigger choice,
          and the bell's panel is capped to the room below the bell, so its
          bottom is what a laptop has to scroll to. */}
      {feed}
      <div
        role="group"
        aria-labelledby={`${idPrefix}-when`}
        className={feed ? "border-t border-border pt-3" : undefined}
      >
        {/* Smaller and grey, with room under it: a heading over the
            rows, not one more row in the same type as the switch labels. */}
        <p id={`${idPrefix}-when`} className="text-xs font-normal text-muted-foreground mb-1">
          {t.whenQuestion}
        </p>
        <div className="divide-y divide-border">
          {SWITCHES.map(({ field, resolved: key, label, hint }) => (
            <SwitchRow
              key={field}
              id={`${idPrefix}-${field}-hint`}
              label={t[label]}
              hint={t[hint]}
              checked={resolved[key]}
              disabled={disabled}
              onChange={(next) => onChange(withSwitch(draft, field, next))}
            />
          ))}
        </div>
        {/* All four off says so in words: reading four switches to learn that
            a group is silent is the work the old "Lydløs" preset saved, and
            the words do not depend on the switches' colour. */}
        {muted && (
          <p
            role="status"
            className="mt-1 rounded-control border border-dashed border-border bg-muted px-3 py-2 text-xs text-muted-foreground"
          >
            {t.mutedStatus}
          </p>
        )}
      </div>

      <div
        role="group"
        aria-labelledby={`${idPrefix}-digest`}
        className="border-t border-border pt-3"
      >
        <p id={`${idPrefix}-digest`} className="text-xs font-normal text-muted-foreground mb-1">
          {t.digestQuestion}
        </p>
        <SwitchRow
          id={`${idPrefix}-digestOverride-hint`}
          label={t.toggleDigestLabel}
          checked={resolved.digest}
          disabled={disabled}
          onChange={(next) => onChange(withSwitch(draft, "digestOverride", next))}
        />
      </div>


      {onReset && (
        <button
          type="button"
          onClick={onReset}
          disabled={disabled}
          className="text-sm font-medium text-primary hover:underline disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {t.reset}
        </button>
      )}
    </div>
  );
}

/**
 * "SKAL GRUPPEN MED I DIT FEED?" (drizzle/0205): the member's own membership,
 * not the notification row, so Nulstil leaves it alone. Off takes the group's
 * posts out of the home feed; the group's page and its notifications stay.
 */
export function GroupFeedSwitch({
  groupSlug,
  hidden,
  idPrefix,
}: {
  groupSlug: string;
  hidden: boolean;
  idPrefix: string;
}) {
  const t = useT(m);
  const save = useSetHiddenFromFeed(groupSlug);
  // The new position at once, until the group document has the answer.
  const [pending, setPending] = useState<boolean | null>(null);
  return (
    <div role="group" aria-labelledby={`${idPrefix}-feed`}>
      <p id={`${idPrefix}-feed`} className="text-xs font-normal text-muted-foreground mb-1">
        {t.feedQuestion}
      </p>
      <SwitchRow
        id={`${idPrefix}-feed-hint`}
        label={t.toggleFeedLabel}
        checked={pending ?? !hidden}
        onChange={(show) => {
          setPending(show);
          save.mutate(!show, { onSettled: () => setPending(null) });
        }}
      />
      {save.isError && (
        <p role="alert" className="text-xs text-destructive">
          {t.feedNotSaved}
        </p>
      )}
    </div>
  );
}
