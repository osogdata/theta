import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Linking, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";

import { useAuthMaybe } from "../auth/AuthProvider";
import { SwipeAction } from "../dm/ConversationListScreen";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { GroupNotificationsBody } from "../group/GroupNotifications";
import { useMyGroups } from "../groups/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/settingsNotifications";
import settings from "../i18n/messages/settings";
import { SettingsTabs } from "./SettingsTabs";
import ui from "../i18n/messages/ui";
import { useShell } from "../shell/Shell";
import { ButtonRow, ChoiceRow, ListScreen, NavRow, Section, SwitchRow, ValueRow } from "../ui/List";
import { Loader } from "../ui/Loading";
import { useToast } from "../ui/Toast";
import { groupNotificationsRoute, prefsMutation, rereadPrefsIfLast, useNotificationPrefs, useSettingsPush, useUpdatePrefs } from "./hooks";
import { RowAction } from "../ui/RowAction";
import { useGroup } from "../group/hooks";
import common from "../i18n/messages/common";
import { LoadFailed } from "../ui/LoadFailed";
import thetaNews from "../i18n/messages/thetaNews";
import { ThetaNewsSwitches } from "../thetaNews/Switches";
import {
  CATEGORIES,
  categorySummary,
  digestSummary,
  fieldOf,
  HOURS,
  inAppFieldOf,
  hourLabel,
  notificationPrefsKey,
  presetLabel,
  quietSummary,
  type GroupOverride,
  type NotificationPreferences,
} from "./logic";

/**
 * Notifikationer (next-app/app/indstillinger/notifikationer/page.tsx),
 * reworked for a phone (spec 2026-09-25 §2.4): the web's Push | E-mail matrix
 * becomes one row per category opening its own two switches, the push card
 * reads THIS phone's permission, and a group's override is a row opening the
 * group's own screen. Everything saves the moment it changes.
 */
export function NotificationSettingsScreen() {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const ts = useT(settings);
  const tu = useT(ui);
  const tn = useT(thetaNews);
  const { dockSpace } = useShell();
  const push = useSettingsPush();
  const prefs = useNotificationPrefs();
  const update = useUpdatePrefs();
  const permission = usePushPermission();
  const p = prefs.data;
  const pushOff = permission !== null && !permission.granted;
  const justGranted = !!permission?.justGranted;
  useEffect(() => {
    if (justGranted) AccessibilityInfo.announceForAccessibility(tm.pushJustOnFooter);
  }, [justGranted, tm]);

  // In the prefs' one scope; a failure's re-read at the end puts the row back.
  const { mutate: removeOverride } = useMutation({
    ...prefsMutation,
    mutationFn: (o: GroupOverride) => api.clearGroupNotifications(String(o.groupId)),
    onMutate: (o) =>
      qc.setQueryData<NotificationPreferences>(notificationPrefsKey, (d) => (d ? { ...d, groupOverrides: d.groupOverrides.filter((x) => x.groupId !== o.groupId) } : d)),
    onError: () => toast(tu.changeNotSaved),
    onSettled: () => rereadPrefsIfLast(qc),
  });

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ts.title }} />
      <SettingsTabs active="notifikationer" />
      {permission && (
        <Section title={tm.pushOnPhone} footer={pushOff ? tm.pushOffFooter : justGranted ? tm.pushJustOnFooter : tm.pushOnFooter}>
          <ValueRow label={tm.pushNotifications} value={pushOff ? tm.off : tm.on} />
          {/* iOS asks once; after a no, only the Settings app can change it. */}
          {pushOff && permission.canAskAgain && <ButtonRow label={tm.turnOnPush} onPress={() => void Notifications.requestPermissionsAsync().then(permission.refresh)} />}
          {pushOff && !permission.canAskAgain && <NavRow label={tm.openSettings} external onPress={() => void Linking.openSettings()} />}
        </Section>
      )}
      {!p ? (
        prefs.isError ? <Section footer={tm.loadFailed} /> : <Loader label={tm.loading} />
      ) : (
        <>
          <Section title={tm.whatYouHear} footer={pushOff ? tm.pushInactive : undefined}>
            {CATEGORIES.map((c) => (
              <NavRow key={c.id} label={tm.category(c.id)} value={categorySummary(p, c, tm)} onPress={() => push(`/indstillinger/kategori/${c.id}`)} />
            ))}
          </Section>
          {/* Nyheder fra Theta (OSO-2326, D12): the blog's two switches, the same value as at its top. */}
          <ThetaNewsSwitches title={tn.title} />
          <Section title={tm.newsHeading} footer={tm.newsHint}>
            <SwitchRow label={tm.newsToggle} value={p.emailNews} disabled={!p.can.update} onChange={(v) => update({ emailNews: v })} />
          </Section>
          <Section title={tm.quietAndDigest}>
            <NavRow label={tm.quietHours} value={quietSummary(p, tm)} onPress={() => push("/indstillinger/stille-timer")} />
            <NavRow label={tm.digest} value={digestSummary(p, tm)} onPress={() => push("/indstillinger/opsummering")} />
          </Section>
          <Section title={tm.groups} footer={tm.groupsFooter}>
            {p.groupOverrides.map((o) => {
              const row = (
                <View key={o.groupId} style={{ backgroundColor: t.bg, flexDirection: "row", alignItems: "center" }}>
                  <View style={{ flex: 1 }}>
                    <NavRow
                      label={o.group?.name ?? tm.unknownGroup}
                      value={presetLabel(o, p, tm)}
                      onPress={() => o.group && push(groupNotificationsRoute(o.group))}
                      disabled={!o.group}
                    />
                  </View>
                  {/* The swipe's Fjern in one tap (OSO-1339, WCAG 2.5.1). */}
                  {o.can.remove && <RowAction icon="trash-outline" label={`${tm.remove}: ${o.group?.name ?? tm.unknownGroup}`} ask={{ title: `${tm.remove} «${o.group?.name ?? tm.unknownGroup}»?`, action: tm.remove }} onPress={() => removeOverride(o)} />}
                </View>
              );
              return o.can.remove ? (
                <ReanimatedSwipeable
                  key={o.groupId}
                  friction={1.6}
                  rightThreshold={60}
                  renderRightActions={(progress) => (
                    <SwipeAction t={t} progress={progress} side="right" tone="danger" icon="trash-outline" label={tm.remove} onPress={() => removeOverride(o)} />
                  )}
                >
                  {row}
                </ReanimatedSwipeable>
              ) : (
                row
              );
            })}
            <ButtonRow label={tm.addGroup} icon="add" onPress={() => push("/indstillinger/vaelg-gruppe")} />
          </Section>
        </>
      )}
    </ListScreen>
  );
}

/**
 * This phone's push permission — read again whenever the screen comes back
 * into view, which is also the way back from the Settings app. When it turns
 * granted while this screen is up ("Slå push til", or the Settings app), the
 * device is registered: a refusal at sign-in left nothing registered.
 */
function usePushPermission() {
  // By ref: auth is a new object on every /me poll, and each would re-read on focus.
  const authNow = useAuthMaybe();
  const auth = useRef(authNow);
  auth.current = authNow;
  const [state, setState] = useState<{ granted: boolean; canAskAgain: boolean; justGranted?: boolean } | null>(null);
  const wasGranted = useRef<boolean | null>(null);
  const refresh = useCallback(() => {
    Notifications.getPermissionsAsync()
      .then((r) => {
        // Just turned on: the footer points at the emails it may now repeat (OSO-925).
        const justGranted = r.granted && wasGranted.current === false;
        setState((s) => ({ granted: r.granted, canAskAgain: r.canAskAgain, justGranted: justGranted || (r.granted && s?.justGranted) }));
        if (justGranted) auth.current?.registerPush();
        wasGranted.current = r.granted;
      })
      .catch(() => setState(null));
  }, []);
  useFocusEffect(refresh);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "active" && refresh());
    return () => sub.remove();
  }, [refresh]);
  return state && { ...state, refresh };
}

/** One category: its Push, E-mail and I appen, the web's help text under them. */
export function CategoryScreen({ id }: { id: string }) {
  const { dockSpace } = useShell();
  const tm = useT(m);
  const { data: p } = useNotificationPrefs();
  const update = useUpdatePrefs();
  const c = CATEGORIES.find((x) => x.id === id);
  if (!c) return null;
  const off = !p?.can.update;
  const label = tm.category(c.id);
  const inApp = inAppFieldOf(c);
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: label }} />
      <Section footer={tm.categoryHelp(c.id)}>
        <SwitchRow label={tm.push} value={!!p?.[fieldOf(c, "push")]} disabled={off} accessibilityHint={tm.pushFor(label)} onChange={(v) => update({ [fieldOf(c, "push")]: v })} />
        <SwitchRow label={tm.email} value={!!p?.[fieldOf(c, "email")]} disabled={off} accessibilityHint={tm.emailFor(label)} onChange={(v) => update({ [fieldOf(c, "email")]: v })} />
        {inApp && (
          <SwitchRow label={tm.inApp} value={!!p?.[inApp]} disabled={off} accessibilityHint={tm.inAppFor(label)} onChange={(v) => update({ [inApp]: v })} />
        )}
      </Section>
      <Section footer={tm.channelsNote} />
    </ListScreen>
  );
}

/** Stille timer: on sets the web's 22–07; Fra and Til each open an hour list. */
export function QuietHoursScreen() {
  const { dockSpace } = useShell();
  const { data: p } = useNotificationPrefs();
  const update = useUpdatePrefs();
  const push = useSettingsPush();
  const tm = useT(m);
  const on = !!p && p.quietHoursStart !== null;
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.quietHours }} />
      <Section footer={tm.quietFooter}>
        <SwitchRow
          label={tm.quietToggle}
          value={on}
          disabled={!p?.can.update}
          onChange={(v) => update(v ? { quietHoursStart: 22, quietHoursEnd: 7 } : { quietHoursStart: null, quietHoursEnd: null })}
        />
        {on && <NavRow label={tm.from} value={hourLabel(p.quietHoursStart!, tm)} onPress={() => push("/indstillinger/tidspunkt/quietHoursStart")} />}
        {on && <NavRow label={tm.to} value={hourLabel(p.quietHoursEnd ?? 7, tm)} onPress={() => push("/indstillinger/tidspunkt/quietHoursEnd")} />}
      </Section>
    </ListScreen>
  );
}

export function DigestScreen() {
  const { dockSpace } = useShell();
  const { data: p } = useNotificationPrefs();
  const update = useUpdatePrefs();
  const push = useSettingsPush();
  const tm = useT(m);
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.digest }} />
      <Section footer={tm.digestFooter}>
        <SwitchRow label={tm.digestToggle} value={!!p?.dailyDigest} disabled={!p?.can.update} onChange={(v) => update({ dailyDigest: v })} />
        {p?.dailyDigest && <NavRow label={tm.digestTime} value={hourLabel(p.digestHour, tm)} onPress={() => push("/indstillinger/tidspunkt/digestHour")} />}
      </Section>
    </ListScreen>
  );
}

/** Each hour field's screen title, a settingsNotifications key. */
const HOUR_FIELDS = { quietHoursStart: "from", quietHoursEnd: "to", digestHour: "digestTime" } as const;

/** The 24 whole hours, a checkmark on the chosen one (no date-picker dependency, spec §2.4). */
export function HourScreen({ field }: { field: string }) {
  const { dockSpace } = useShell();
  const tm = useT(m);
  const { data: p } = useNotificationPrefs();
  const update = useUpdatePrefs();
  if (!Object.hasOwn(HOUR_FIELDS, field) || !p) return null;
  const key = field as keyof typeof HOUR_FIELDS;
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm[HOUR_FIELDS[key]] }} />
      <Section>
        {HOURS.map((h) => (
          <ChoiceRow key={h} label={hourLabel(h, tm)} selected={p[key] === h} disabled={!p.can.update} onPress={() => update({ [key]: h })} />
        ))}
      </Section>
    </ListScreen>
  );
}

/** "Tilføj gruppe": one of my groups, then its screen. A group that already has a setting says which. */
export function GroupPickerScreen() {
  const { dockSpace } = useShell();
  const push = useSettingsPush();
  const { data: p } = useNotificationPrefs();
  const groups = useMyGroups();
  const tm = useT(m);
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.chooseGroup }} />
      {groups.data?.length === 0 && <Section footer={tm.noGroups} />}
      {!groups.data && <Section footer={groups.isError ? tm.groupsLoadFailed : tm.groupsLoading} />}
      <Section>
        {groups.data?.map((g) => {
          const o = p?.groupOverrides.find((x) => x.groupId === g.id);
          return <NavRow key={g.id} label={g.name} value={o ? presetLabel(o, p, tm) : undefined} onPress={() => push(groupNotificationsRoute(g))} />;
        })}
      </Section>
    </ListScreen>
  );
}

/** A group's override (also the group header's bell): its switches, the web dialog's Kanaler and the reset. */
export function GroupOverrideScreen({ id, slug, name }: { id?: number; slug: string; name: string }) {
  const { dockSpace } = useShell();
  const tc = useT(common);
  // The web's `/indstillinger/notifikationer/<slug>` names the group by its slug alone: the rest is looked up.
  const group = useGroup(id ? undefined : slug);
  const groupId = id ?? group.data?.id;
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: name || group.data?.name || "" }} />
      {groupId ? (
        <GroupNotificationsBody group={{ id: Number(groupId), slug }} channels />
      ) : group.isError ? (
        <LoadFailed error={group.error} onRetry={() => group.refetch()} failed={{ title: tc.pageFailed }} />
      ) : (
        <Loader label={tc.loading} />
      )}
    </ListScreen>
  );
}
