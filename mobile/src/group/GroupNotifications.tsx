import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ScrollView } from "react-native";

import { useApi } from "../dm/hooks";
import { FEED_KEY } from "../cachePolicy";
import { myGroupsKey } from "../groups/hooks";
import { Sheet } from "../ui/Sheet";
import { useTheme } from "../ui/theme";
import { Feather } from "../ui/icons";
import { prefsMutation, rereadPrefsIfLast, useNotificationPrefs } from "../settings/hooks";
import {
  accountDefaults,
  CHANNEL_CHOICES,
  draftFrom,
  INHERIT,
  notificationPrefsKey,
  resolve,
  saysNothing,
  summaryOf,
  SWITCHES,
  withSwitch,
  type Draft,
} from "../settings/logic";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, ChoiceRow, Section, SwitchRow } from "../ui/List";
import { SheetTitle } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { Loader } from "../ui/Loading";
import type { GroupOverride, NotificationPreferences } from "./api";
import type { Group } from "../post/types";
import { useT } from "../i18n";
import m from "../i18n/messages/group";

/**
 * What this reader hears from one group — the web's bell panel
 * (GroupNotificationBell) and the settings page's per-group dialog, as one
 * body in two places: the group card's bell and Medlem sheet (its drawer, below) and
 * Indstillinger → Notifikationer → a group (src/settings/, which adds the
 * dialog's "Kanaler" — the finer per-channel choice the bell leaves out, as
 * on the web). Each change is saved at once (a whole-row PUT);
 * the web dialog's Gem is a web-ism (spec 2026-09-25 §2.4).
 */
export function GroupNotificationsBody({
  group,
  channels = false,
  feed,
}: {
  group: { id: number; slug: string };
  channels?: boolean;
  /** The group card's: "Skal gruppen med i dit feed?" too, first of all. */
  feed?: Group;
}) {
  const t = useTheme();
  const tm = useT(m);
  const { sayFailed } = useConfirm();
  const api = useApi();
  const qc = useQueryClient();
  const prefs = useNotificationPrefs();
  const [pending, setPending] = useState<Draft | null>(null);
  // By slug too: a link to the settings' group screen may carry no id.
  const isThis = (o: GroupOverride) => o.groupId === group.id || o.group?.slug === group.slug;
  const stored = prefs.data?.groupOverrides.find(isThis);
  // Left the group: the row can only be removed (the server refuses a change with a 403).
  // Kept simple: a group left with no row yet is not caught — rare, and its 403 still alerts.
  const locked = !!stored && !stored.can.update;
  const defaults = accountDefaults(prefs.data);
  const draft = pending ?? draftFrom(stored);
  const muted = summaryOf(draft, defaults) === "lydloes";
  const resolved = resolve(draft, defaults);

  const splice = (row: GroupOverride | null) =>
    qc.setQueryData<NotificationPreferences>(notificationPrefsKey, (p) =>
      p ? { ...p, groupOverrides: [...p.groupOverrides.filter((o) => !isThis(o) && o.groupId !== row?.groupId), ...(row ? [row] : [])] } : p,
    );
  /**
   * Each change is a whole-row PUT in the prefs' one mutation scope
   * (settings/hooks.ts), so they land in the order they were made, and each
   * answer is spliced in turn. The reader's choice shows (`pending`) until the
   * newest has answered — `mutate`'s own callbacks fire for the newest call
   * only — and only its failure is worth an alert. A row that
   * would say nothing (the web's `saysNothing`) is cleared instead of stored.
   */
  const { mutate } = useMutation({
    ...prefsMutation,
    mutationFn: async (next: Draft) => {
      if (!saysNothing(next)) return (await api.setGroupNotifications(group.slug, next)).data;
      await api.clearGroupNotifications(group.slug);
      return null;
    },
    onSuccess: splice,
    onSettled: () => rereadPrefsIfLast(qc),
  });
  const save = (next: Draft) => {
    setPending(next);
    mutate(next, { onError: () => sayFailed(tm.settingNotSaved), onSettled: () => setPending(null) });
  };

  if (!prefs.data) {
    return prefs.isError ? <Text style={{ color: t.muted, fontSize: 15, margin: 16 }}>{tm.settingsLoadFailed}</Text> : <Loader label={tm.loadingSettings} />;
  }
  return (
    <>
      {/* First, as on the web: whether the group is in the feed at all is the
          bigger choice, and it should not wait below the fold. */}
      {feed && <FeedSwitch group={feed} />}
      {/* The questions in sentence case, not as the list's uppercase
          section titles: they are questions the reader answers. */}
      <Question>{tm.whenQuestion}</Question>
      {/* All four off says so in words, not only in four switch positions. */}
      <Section footer={muted ? tm.mutedStatus : undefined}>
        {SWITCHES.map(({ field, key }) => (
          <SwitchRow
            key={field}
            label={tm.toggleLabel(key)}
            hint={tm.toggleHint(key)}
            value={resolved[key]}
            disabled={locked}
            onChange={(v) => save(withSwitch(draft, field, v))}
          />
        ))}
      </Section>
      <Question>{tm.digestQuestion}</Question>
      <Section>
        <SwitchRow label={tm.digestLabel} value={resolved.digest} disabled={locked} onChange={(v) => save(withSwitch(draft, "digestOverride", v))} />
      </Section>
      {channels &&
        (["pushOverride", "emailOverride"] as const).map((field) => (
          <Section key={field} title={tm.channel(field)}>
            {CHANNEL_CHOICES.map(({ value }) => (
              <ChoiceRow key={String(value)} label={tm.channelChoice(value)} selected={draft[field] === value} disabled={locked} onPress={() => save({ ...draft, [field]: value })} />
            ))}
          </Section>
        ))}
      {stored?.can.remove && (
        <Section>
          <ButtonRow label={tm.reset} onPress={() => save(INHERIT)} />
        </Section>
      )}
    </>
  );
}

function Question({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ color: t.muted, fontSize: 13, fontWeight: "400", marginHorizontal: 32, marginBottom: 8 }}>
      {children}
    </Text>
  );
}

/**
 * "SKAL GRUPPEN MED I DIT FEED?" (drizzle/0205): the member's own membership,
 * not the notification row, so Nulstil leaves it alone. Off takes the group's
 * posts out of the home feed; the group's page and its notifications stay.
 */
function FeedSwitch({ group }: { group: Group }) {
  const tm = useT(m);
  const api = useApi();
  const qc = useQueryClient();
  const { sayFailed } = useConfirm();
  // The new position at once, until the group document has the answer:
  // the mutation settles only once it and the feed are read again.
  const [pending, setPending] = useState<boolean | null>(null);
  const { mutate } = useMutation({
    mutationFn: (hiddenFromFeed: boolean) => api.updateMembership(group.slug, { hiddenFromFeed }),
    onSuccess: () =>
      Promise.all([
        // The group documents (`["group", slug]`) only, not their posts and chats.
        qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "group" && q.queryKey.length === 2 }),
        qc.invalidateQueries({ queryKey: FEED_KEY }),
        qc.invalidateQueries({ queryKey: myGroupsKey }),
      ]),
  });
  const shown = pending ?? !group.viewerMembership?.hiddenFromFeed;
  return (
    <>
      <Question>{tm.feedQuestion}</Question>
      <Section>
        <SwitchRow
          label={tm.feedLabel}
          value={shown}
          onChange={(show) => {
            setPending(show);
            mutate(!show, { onError: () => sayFailed(tm.settingNotSaved), onSettled: () => setPending(null) });
          }}
        />
      </Section>
    </>
  );
}

/**
 * The group header's bell: struck through when the group is lydløs (all four
 * switches off), as on the web — the line says it in every colour mode. Plain
 * until the document has loaded, rather than guessing.
 */
export function GroupBellIcon({ group }: { group: { id: number; slug: string } }) {
  const t = useTheme();
  const prefs = useNotificationPrefs();
  const stored = prefs.data?.groupOverrides.find((o) => o.groupId === group.id || o.group?.slug === group.slug);
  const muted = !!prefs.data && summaryOf(draftFrom(stored), accountDefaults(prefs.data)) === "lydloes";
  return <Feather name={muted ? "bell-off" : "bell"} size={18} color={t.text} />;
}

/** The group card's bell, and Medlem → Administrer notifikationer: the group's switches in the drawer. */
export function GroupNotificationsSheet({ group, open, onClose }: { group: Group; open: boolean; onClose: () => void }) {
  const tm = useT(m);
  return (
    <Sheet open={open} onClose={onClose} maxHeightRatio={0.85}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <SheetTitle>{tm.notificationsFromGroup}</SheetTitle>
        {open && <GroupNotificationsBody group={group} feed={group} />}
      </ScrollView>
    </Sheet>
  );
}
