"use client";

import dynamic from "next/dynamic";
import type { components } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import common from "@/lib/i18n/messages/common";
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
 */
export function EventsMap({
  events,
  origin,
  withinKm,
  isLoading,
  isError,
  onRetry,
}: {
  events: ThetaEvent[];
  /** The chosen place, and the distance around it, when there is one. */
  origin: Point | null;
  withinKm: number | null;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  if (isError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground">
        {t.mapFailed}
        <button type="button" onClick={onRetry} className="text-primary underline">
          {tc.tryAgain}
        </button>
      </div>
    );
  }
  if (isLoading) return <MapLoading />;
  return <MapInner events={events} origin={origin} withinKm={withinKm} />;
}
