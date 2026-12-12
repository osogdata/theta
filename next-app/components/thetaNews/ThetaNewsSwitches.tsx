"use client";

import { useId } from "react";
import { Switch } from "@/components/ui/Switch";
import { cn } from "@/components/ui/cn";
import { useThetaNewsSettings, useUpdateThetaNewsSettings } from "@/lib/hooks/useThetaNews";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import { usePushHereHint } from "./pushHint";

/**
 * "NOTIFIKATIONER OM NYHEDER" AND "VIS I MIT FEED" (OSO-2326 v2): one stored
 * value, drawn at the top of `/om/nyheder` and in Indstillinger ›
 * Notifikationer, both on `["v1", "me", "theta-news"]` so the two agree.
 * Notifications (a push and a bell row) are on until the member turns them
 * off. On in a browser that cannot show a push, the switch stays on (the
 * member's phone may) and a line under it says so.
 */
export function ThetaNewsSwitches({ className }: { className?: string }) {
  const t = useT(m);
  const { data, isLoading } = useThetaNewsSettings();
  const { save, isError, pushHere } = useUpdateThetaNewsSettings();
  const hint = usePushHereHint(pushHere);
  const pushId = useId();
  const feedId = useId();
  const hintId = useId();
  const rows = [
    {
      id: pushId,
      label: t.pushSwitch,
      checked: data?.push ?? true,
      change: (v: boolean) => save({ push: v }),
      hint: data?.push === true ? hint : null,
    },
    { id: feedId, label: t.feedSwitch, checked: data?.inFeed ?? true, change: (v: boolean) => save({ inFeed: v }), hint: null },
  ];
  return (
    <div className={cn("divide-y divide-border", className)}>
      {rows.map((row) => (
        <div key={row.id}>
          <div className="flex min-h-11 items-center justify-between gap-4 py-2">
            <label htmlFor={row.id} className="cursor-pointer text-sm font-medium text-foreground">
              {row.label}
            </label>
            <Switch
              id={row.id}
              checked={row.checked}
              onChange={row.change}
              unknown={isLoading || !data}
              aria-describedby={row.hint ? hintId : undefined}
            />
          </div>
          {row.hint && (
            <p id={hintId} className="pb-2 text-xs text-muted-foreground">
              {row.hint}
            </p>
          )}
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
