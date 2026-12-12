import { useT } from "../i18n";
import m from "../i18n/messages/thetaNews";
import { Section, SwitchRow } from "../ui/List";
import { useThetaNewsSettings, useTurnPushOn, useUpdateThetaNewsSettings } from "./hooks";

/**
 * "NOTIFIKATION VED NYT" AND "VIS I MIT FEED" (D9, D10, D12): at the top of the
 * blog and in Indstillinger › Notifikationer, one stored value read through one
 * query. Nothing until it has loaded: a switch drawn off before it knows would
 * read as the member's answer. `title`: the section's heading, in Notifikationer.
 */
export function ThetaNewsSwitches({ title }: { title?: string }) {
  const tm = useT(m);
  const settings = useThetaNewsSettings();
  const update = useUpdateThetaNewsSettings();
  const pushOn = useTurnPushOn();
  const s = settings.data;
  if (!s) return null;
  return (
    <Section title={title}>
      <SwitchRow label={tm.pushSwitch} value={s.push === true} onChange={(on) => (on ? pushOn() : update({ push: false }))} />
      <SwitchRow label={tm.feedSwitch} value={s.inFeed} onChange={(on) => update({ inFeed: on })} />
    </Section>
  );
}
