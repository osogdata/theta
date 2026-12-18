"use client";

import dynamic from "next/dynamic";
import type { components } from "@theta/api-client";
import type { EventMapPin } from "@/lib/hooks/useEvents";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import { Loader } from "./ui/Loading";

type Point = components["schemas"]["Point"];

// Leaflet touches `window` at import time, so the map never renders on the server.
const MapInner = dynamic(() => import("./EventsMapInner"), {
  ssr: false,
  loading: () => <MapLoading />,
});

function MapLoading() {
  const t = useT(m);
  return <Loader fill={false} label={t.loadingMap} className="h-full w-full items-center" />;
}

/**
 * BEGIVENHEDER'S KORT (OSO-2360): every event in the time window that has a
 * place, as a small date leaf, so the map says when as well as where; only
 * the time applies, and the reader pans to a place. It opens on the list's
 * place, if there is one (`focus`), else on Denmark.
 *
 * `busy`: a new window is on its way. The map stays, with the last dots and a
 * loader over them.
 */
export function EventsMap({
  events,
  focus,
  waiting = false,
  busy,
}: {
  events: EventMapPin[];
  focus: Point | null;
  /** The place is not known yet: the map opens once it is. */
  waiting?: boolean;
  busy: boolean;
}) {
  const t = useT(m);
  return (
    <div className="relative h-full w-full">
      <MapInner events={events} focus={focus} waiting={waiting} />
      {busy && (
        <div className="pointer-events-none absolute inset-x-0 top-3 z-[1000] flex justify-center px-4">
          <span className="rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground shadow">{t.loadingMap}</span>
        </div>
      )}
    </div>
  );
}
