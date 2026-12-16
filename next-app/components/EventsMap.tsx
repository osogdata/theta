"use client";

import dynamic from "next/dynamic";
import type { components } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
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
 * BEGIVENHEDER'S KORT (OSO-2357): the events the list would show, each at its
 * place (`mapPoint`: its own pin, else its host group's), as a small date
 * leaf, so the map says when as well as where. With a place chosen, its circle
 * is drawn and the map frames it; otherwise the map frames the events.
 *
 * `busy`: a new answer is on its way. The map stays, with the last answer and
 * the reader's pan and zoom, and a loader over it; it frames again once the
 * answer is in, and only if the place changed.
 */
export function EventsMap({
  events,
  origin,
  withinKm,
  busy,
}: {
  events: ThetaEvent[];
  /** The chosen place, and the distance around it, when there is one. */
  origin: Point | null;
  withinKm: number | null;
  busy: boolean;
}) {
  const t = useT(m);
  return (
    <div className="relative h-full w-full">
      <MapInner events={events} origin={origin} withinKm={withinKm} settled={!busy} />
      {busy && (
        <div className="pointer-events-none absolute inset-x-0 top-3 z-[1000] flex justify-center px-4">
          <span className="rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground shadow">{t.loadingMap}</span>
        </div>
      )}
    </div>
  );
}
