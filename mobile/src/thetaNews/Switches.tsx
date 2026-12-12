import * as Notifications from "expo-notifications";
import { AccessibilityInfo, Linking } from "react-native";

import { useT } from "../i18n";
import m from "../i18n/messages/thetaNews";
import settingsNotifications from "../i18n/messages/settingsNotifications";
import { usePushPermission } from "../notifications/pushPermission";
import { ButtonRow, NavRow, Section, SwitchRow } from "../ui/List";
import { useThetaNewsSettings, useTurnPushOn, useUpdateThetaNewsSettings } from "./hooks";

/**
 * "NOTIFIKATIONER OM NYHEDER" AND "VIS I MIT FEED": at the top of the index and
 * in Indstillinger › Notifikationer, one stored value read through one query
 * (push is on by default). Nothing until it has loaded: a switch drawn off before it knows would
 * read as the member's answer. `title`: the section's heading, in Notifikationer.
 *
 * Push on where this phone will not show it stays on (the bell rows come), and
 * says so under the switch, with Notifikationer's way to turn it on: "Slå push
 * til" while the phone may still ask, else "Åbn indstillinger". In
 * Notifikationer (`title`) only the words: that screen's own push section has
 * the button, and two would each refresh only their own permission read.
 */
export function ThetaNewsSwitches({ title }: { title?: string }) {
  const tm = useT(m);
  const ts = useT(settingsNotifications);
  const settings = useThetaNewsSettings();
  const update = useUpdateThetaNewsSettings();
  const pushOn = useTurnPushOn();
  const permission = usePushPermission();
  const s = settings.data;
  if (!s) return null;
  const blocked = s.push && permission !== null && !permission.granted;
  const turnOn = async () => {
    const { blocked: no } = await pushOn();
    permission?.refresh();
    if (no) AccessibilityInfo.announceForAccessibility(tm.pushBlocked);
  };
  return (
    // "Turn them on in the phone's settings" only where the phone will not ask
    // again: where it can, the "Slå push til" row below asks in place (review of #257).
    <Section title={title} footer={blocked && !permission.canAskAgain ? tm.pushBlocked : undefined}>
      <SwitchRow label={tm.pushSwitch} value={s.push} onChange={(on) => (on ? turnOn() : update({ push: false }))} />
      {blocked && !title &&
        (permission.canAskAgain ? (
          <ButtonRow label={ts.turnOnPush} onPress={() => void Notifications.requestPermissionsAsync().then(permission.refresh)} />
        ) : (
          <NavRow label={ts.openSettings} external onPress={() => void Linking.openSettings()} />
        ))}
      <SwitchRow label={tm.feedSwitch} value={s.inFeed} onChange={(on) => update({ inFeed: on })} />
    </Section>
  );
}
