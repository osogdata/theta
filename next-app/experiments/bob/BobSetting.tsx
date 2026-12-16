"use client";

import type { Group } from "@theta/api-client";
import { Switch } from "@/components/ui/Switch";
import { useT } from "@/lib/i18n/client";
import { useGroupBob, useSetGroupBob } from "./useBob";
import m from "./messages";

/**
 * The group admins' switch, on the group's Indstillinger page. Shown only to
 * an admin of a group that staff have granted `bob`; it starts off. Saves on
 * its own, at once, like the page's other switches.
 */
export function BobSetting({ group }: { group: Group }) {
  const t = useT(m);
  const { data } = useGroupBob(group);
  const setBob = useSetGroupBob(group.slug);
  if (!group.can.administer || !data?.granted) return null;
  const checked = setBob.isPending && setBob.variables !== undefined ? setBob.variables : data.enabled;
  return (
    <section className="space-y-4">
      <h2 className="font-semibold text-foreground">{t.settingsHeading}</h2>
      <div className="flex items-center justify-between">
        <div>
          <label id="bob-setting-label" className="text-sm font-medium text-foreground">
            {t.settingLabel}
          </label>
          <p id="bob-setting-help" className="text-xs text-muted-foreground mt-0.5">
            {t.settingHelp}
          </p>
        </div>
        <Switch
          checked={checked}
          disabled={setBob.isPending}
          aria-labelledby="bob-setting-label"
          aria-describedby="bob-setting-help"
          onChange={(next) => setBob.mutate(next)}
          className="ml-4"
        />
      </div>
      {setBob.isError && <p role="alert" className="text-sm text-destructive">{t.settingFailed}</p>}
    </section>
  );
}
