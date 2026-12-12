"use client";

import { useId } from "react";
import { Switch } from "@/components/ui/Switch";
import { cn } from "@/components/ui/cn";
import { useThetaNewsSettings, useUpdateThetaNewsSettings } from "@/lib/hooks/useThetaNews";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

/**
 * "NOTIFIKATION VED NYT" AND "VIS I MIT FEED" (OSO-2326, D9, D10, D12): one
 * stored value, drawn at the top of `/om/nyheder` and in Indstillinger ›
 * Notifikationer, both on `["v1", "me", "theta-news"]` so the two agree.
 * A push never answered (`null`) is drawn off: not asked counts as no.
 */
export function ThetaNewsSwitches({ className }: { className?: string }) {
  const t = useT(m);
  const { data, isLoading } = useThetaNewsSettings();
  const { save, isError } = useUpdateThetaNewsSettings();
  const pushId = useId();
  const feedId = useId();
  const rows = [
    { id: pushId, label: t.pushSwitch, checked: data?.push === true, change: (v: boolean) => save({ push: v }) },
    { id: feedId, label: t.feedSwitch, checked: data?.inFeed ?? true, change: (v: boolean) => save({ inFeed: v }) },
  ];
  return (
    <div className={cn("divide-y divide-border", className)}>
      {rows.map((row) => (
        <div key={row.id} className="flex min-h-11 items-center justify-between gap-4 py-2">
          <label htmlFor={row.id} className="cursor-pointer text-sm font-medium text-foreground">
            {row.label}
          </label>
          <Switch id={row.id} checked={row.checked} onChange={row.change} unknown={isLoading || !data} />
        </div>
      ))}
      {isError && (
        <p role="alert" className="pt-2 text-xs text-destructive">
          {t.switchFailed}
        </p>
      )}
    </div>
  );
}
