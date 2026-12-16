"use client";

import { useEffect, useState } from "react";
import type { components } from "@theta/api-client";
import { PinPicker } from "@/components/PinPicker";
import { PlaceField, type Place } from "@/components/PlaceField";
import { Button } from "@/components/ui/Button";
import { reportPin, postNative, useNativeCap } from "@/lib/nativeBridge";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/pinPage";

type Point = components["schemas"]["Point"];

/**
 * Full-bleed picker and a fixed "Brug"; the app closes the screen on `close`.
 * `group`: a group's "Placering" (an area or a pin), else an event's pin.
 */
export function PinPage({ start, group = false, token = null }: { start: Point | null; group?: boolean; token?: string | null }) {
  const t = useT(m);
  const inApp = useNativeCap("pin-picker");
  // Not the "only in the app" line before the app's answer is known: it would flash in the app.
  const [mounted, setMounted] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setMounted(true), []);
  const [place, setPlace] = useState<Place>({ baseLocation: token, point: start, address: null });

  /**
   * AN EVENT'S PIN IS KEPT AS IT IS PLACED (OSO-1494, Niels): Back after
   * placing it read as done, and threw the pin away. So each change goes to
   * the app at once; Brug only closes. A group's Placering still waits for
   * Brug, since its settings save what they are handed. A drag hands back no
   * address: the one the pin already has stays, as in the forms.
   */
  function pickPoint(point: Point | null, address?: string | null) {
    const next = { baseLocation: null, point, address: point ? (address ?? place.address ?? null) : null };
    setPlace(next);
    reportPin(next.point, next.address);
  }

  function use() {
    const sent = group
      ? reportPin(place.point, place.address ?? null, place.baseLocation)
      : reportPin(place.point, place.address ?? null);
    if (sent) postNative("close", { type: "close" });
  }

  return (
    <div className="fixed inset-0 z-50 overflow-auto bg-surface p-3 pb-24">
      <h1 className="sr-only">{t.heading}</h1>
      {group ? (
        <PlaceField areas value={place} onChange={setPlace} />
      ) : (
        <PinPicker value={place.point} onChange={pickPoint} />
      )}
      <div data-bottom-bar className="fixed inset-x-0 bottom-0 border-t border-border bg-surface p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {!mounted ? null : inApp ? (
          <Button type="button" className="w-full" onClick={use}>
            {t.use}
          </Button>
        ) : (
          <p role="status" className="text-sm text-subtle-foreground">
            {t.onlyInApp}
          </p>
        )}
      </div>
    </div>
  );
}
