"use client";

import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Circle, CircleMarker, MapContainer, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet.markercluster";
import type { components } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { TILES } from "@/lib/mapTiles";
import { BUBBLE_CLASS } from "@/lib/groupMap";
import { eventWhen, THETA_TIME_ZONE, zonedDate } from "@/lib/dates";
import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { MapPopover } from "./GroupMapPreview";
import { EventDistance } from "./EventCard";

type Point = components["schemas"]["Point"];

const DENMARK_CENTER: [number, number] = [56.1, 10.2];

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * AN EVENT ON THE MAP IS A DATE LEAF: its day large, its month small, the way
 * the list's cards wear their date, so the map answers when as well as where.
 * 44 px to hit (WCAG 2.5.5). Its name for a screen reader is the event's
 * title and time; Leaflet makes it a focusable button, and Enter or Space
 * opens it (`Markers`).
 */
function leafIcon(event: ThetaEvent, locale: Locale): L.DivIcon {
  const { day } = zonedDate(event.startsAt, THETA_TIME_ZONE);
  const month = new Intl.DateTimeFormat(INTL_TAG[locale], { month: "short", timeZone: THETA_TIME_ZONE }).format(new Date(event.startsAt));
  const spoken = `${event.title}, ${eventWhen(event.startsAt, event.endsAt, locale)}`;
  return L.divIcon({
    html: `<span class="em-leaf shadow-md" aria-hidden="true"><span class="em-day">${day}</span><span class="em-month">${escapeHtml(month)}</span></span><span class="sr-only">${escapeHtml(spoken)}</span>`,
    className: "em-icon",
    iconSize: L.point(44, 48),
  });
}

function clusterIcon(count: number, spoken: string): L.DivIcon {
  return L.divIcon({
    html: `<div><span aria-hidden="true">${count}</span><span class="sr-only">${escapeHtml(spoken)}</span></div>`,
    className: BUBBLE_CLASS,
    iconSize: L.point(40, 40),
  });
}

/** `leaf`: opened from the keyboard, the leaf the focus goes back to on Escape. */
type Selected = { event: ThetaEvent; latlng: L.LatLng; click: number; leaf?: HTMLElement };
let clicks = 0;

function Markers({ events, onSelect }: { events: ThetaEvent[]; onSelect: (s: Selected | null) => void }) {
  const map = useMap();
  const locale = useLocale();
  const t = useT(m);
  useEffect(() => {
    const cluster = L.markerClusterGroup({
      chunkedLoading: true,
      showCoverageOnHover: false,
      maxClusterRadius: 50,
      // Events at one place (a group's pin) never come apart by zooming: they fan out.
      spiderfyOnMaxZoom: true,
      iconCreateFunction: (c) => clusterIcon(c.getChildCount(), t.eventsHere(c.getChildCount())),
    });
    cluster.on("clusterclick", () => onSelect(null));
    for (const event of events) {
      if (!event.mapPoint) continue;
      const latlng = L.latLng(event.mapPoint.lat, event.mapPoint.lng);
      const marker = L.marker(latlng, { icon: leafIcon(event, locale), title: "" });
      marker.on("click", () => onSelect({ event, latlng, click: ++clicks }));
      // A focused leaf is a div Leaflet calls a button: no browser turns a key into its click.
      marker.on("keydown", (e: L.LeafletKeyboardEvent) => {
        const key = e.originalEvent.key;
        if (key !== "Enter" && key !== " ") return;
        e.originalEvent.preventDefault();
        onSelect({ event, latlng, click: ++clicks, leaf: marker.getElement() });
      });
      cluster.addLayer(marker);
    }
    map.addLayer(cluster);
    return () => {
      map.removeLayer(cluster);
    };
  }, [map, events, locale, t, onSelect]);
  return null;
}

/**
 * WHAT THE MAP FRAMES, once an answer is in: the chosen place's circle when
 * there is one, else every event on it, else Denmark. Again when the place or
 * the distance changes; with no place, again for a new answer, unless the
 * reader has moved the map since, which a new time or Mine then leaves be.
 * Slides there, unless the reader asked for less motion.
 */
function Framer({
  points,
  origin,
  withinKm,
  settled,
}: {
  points: L.LatLng[];
  origin: Point | null;
  withinKm: number | null;
  settled: boolean;
}) {
  const map = useMap();
  const framed = useRef<{ place: string; points: L.LatLng[] } | null>(null);
  // The reader's own pan or zoom: a move this component did not start.
  const framing = useRef(false);
  const moved = useRef(false);
  useEffect(() => {
    const onMove = () => {
      if (!framing.current) moved.current = true;
    };
    map.on("movestart", onMove);
    return () => {
      map.off("movestart", onMove);
    };
  }, [map]);
  const place = origin && withinKm ? `${origin.lat},${origin.lng},${withinKm}` : "";
  useEffect(() => {
    if (!settled) return;
    const last = framed.current;
    const newPlace = !last || last.place !== place;
    const newAnswer = !place && last?.points !== points && !moved.current;
    if (!newPlace && !newAnswer) return;
    framed.current = { place, points };
    if (newPlace) moved.current = false;
    const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const bounds =
      origin && withinKm
        ? L.latLng(origin.lat, origin.lng).toBounds(withinKm * 2000)
        : points.length > 0
          ? L.latLngBounds(points)
          : null;
    // This move is not the reader's, until it ends: an animated zoom starts it
    // a frame later, not within the call.
    framing.current = true;
    map.once("moveend", () => {
      framing.current = false;
    });
    if (bounds) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 14, animate });
    else map.setView(DENMARK_CENTER, 7, { animate });
  }, [map, points, origin, withinKm, settled, place]);
  return null;
}

/** Leaflet measures its box once; the frame can change size after. */
function SizeFollower() {
  const map = useMap();
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  return null;
}

export default function EventsMapInner({
  events,
  origin,
  withinKm,
  settled = true,
  approximate = false,
}: {
  events: ThetaEvent[];
  origin: Point | null;
  withinKm: number | null;
  /** Distances measured from a town or an area's centre, not a point: "ca." */
  approximate?: boolean;
  /** The answer is in: `Framer` frames only then. */
  settled?: boolean;
}) {
  const t = useT(m);
  const [map, setMap] = useState<L.Map | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const close = useCallback(() => setSelected(null), []);
  // A card opened from the keyboard: Escape closes it and puts the focus back on its leaf.
  const leaf = selected?.leaf;
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!leaf) return;
    const onKey = (e: KeyboardEvent) => {
      const inCard = (document.activeElement as Element | null)?.closest('[role="dialog"]');
      if (e.key !== "Escape" || !inCard || !region.current?.contains(inCard)) return;
      // A leaf rebuilt by a new answer, or gone with its event: the map itself.
      if (leaf.isConnected) leaf.focus();
      else map?.getContainer().focus();
    };
    // Capture: before the card's own Escape closes it, which with less motion
    // unmounts it (and this listener) before a bubbling one would run.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [leaf, map]);
  const points = useMemo(
    () => events.flatMap((e) => (e.mapPoint ? [L.latLng(e.mapPoint.lat, e.mapPoint.lng)] : [])),
    [events],
  );
  // New results: a card whose event is gone closes.
  const [shown, setShown] = useState(events);
  if (shown !== events) {
    setShown(events);
    if (selected && !events.some((e) => e.id === selected.event.id)) setSelected(null);
  }

  return (
    // `isolate`: Leaflet's panes sit at z-index 400 and up, above the app's dialogs.
    <div ref={region} role="region" aria-label={t.mapLabel} className="relative isolate h-full w-full">
      <style>{`
        .marker-cluster { cursor: pointer; }
        .gm-cluster { background-color: color-mix(in srgb, var(--primary) 35%, transparent); }
        .gm-cluster div { background-color: var(--primary); font-weight: 600; color: var(--primary-foreground); }
        /* An SVG attribute cannot read a token; the stylesheet can. */
        .em-radius { stroke: var(--primary); fill: var(--primary); fill-opacity: .06; }
        .em-origin { stroke: var(--surface); fill: var(--primary); fill-opacity: 1; }
        .em-icon { display: flex; align-items: flex-start; justify-content: center; background: none; border: 0; }
        .em-icon:focus:not(:focus-visible), .marker-cluster:focus:not(:focus-visible) { outline: none; }
        .em-leaf {
          display: flex; flex-direction: column; align-items: center; justify-content: center;
          width: 40px; height: 44px; box-sizing: border-box; border-radius: 8px;
          background: var(--surface); color: var(--foreground);
          border: 2px solid var(--primary);
          line-height: 1; transition: transform 150ms ease;
        }
        .em-icon:hover .em-leaf, .em-icon:focus-visible .em-leaf { transform: translateY(-2px); }
        .em-day { font-size: 16px; font-weight: 700; }
        .em-month { margin-top: 2px; font-size: 11px; font-weight: 500; color: var(--muted-foreground); }
        @media (prefers-reduced-motion: reduce) { .em-leaf { transition: none; } .em-icon:hover .em-leaf { transform: none; } }
        @media (forced-colors: active) {
          .marker-cluster, .marker-cluster div { forced-color-adjust: none; background: Canvas; color: CanvasText; }
          .marker-cluster div { border: 2px solid CanvasText; }
          .em-leaf { forced-color-adjust: none; background: Canvas; color: CanvasText; border-color: CanvasText; }
          .em-month { color: CanvasText; }
          .em-radius { stroke: CanvasText; fill: none; }
          .em-origin { stroke: Canvas; fill: CanvasText; }
        }
      `}</style>
      <MapContainer
        center={DENMARK_CENTER}
        zoom={7}
        scrollWheelZoom={false}
        ref={setMap}
        className="h-full w-full"
        style={{ background: "var(--muted)" }}
      >
        <TileLayer attribution={TILES.attribution} url={TILES.url} />
        {origin && withinKm && (
          <>
            {/* The chosen place: a quiet ring for the distance, a dot at its centre. */}
            <Circle
              center={[origin.lat, origin.lng]}
              radius={withinKm * 1000}
              interactive={false}
              pathOptions={{ className: "em-radius", weight: 2, dashArray: "6 6" }}
            />
            <CircleMarker
              center={[origin.lat, origin.lng]}
              radius={6}
              interactive={false}
              pathOptions={{ className: "em-origin", weight: 2 }}
            />
          </>
        )}
        <Markers events={events} onSelect={setSelected} />
        <Framer points={points} origin={origin} withinKm={withinKm} settled={settled} />
        <SizeFollower />
      </MapContainer>
      {map && selected && (
        <MapPopover
          key={selected.click}
          map={map}
          latlng={selected.latlng}
          label={selected.event.title}
          onClose={close}
          focusFirst={!!selected.leaf}
        >
          <EventMapCard event={selected.event} approximate={approximate} />
        </MapPopover>
      )}
      {/* Not under the loader's pill, which sits in the same place. */}
      {settled && points.length === 0 && events.length > 0 && (
        <div role="status" className="pointer-events-none absolute inset-x-0 top-3 z-[1000] flex justify-center px-4">
          <span className="rounded-md border border-border bg-surface px-3 py-1.5 text-center text-sm text-foreground shadow">{t.mapNothing}</span>
        </div>
      )}
    </div>
  );
}

/** What a date leaf opens: when, what, where, and the way to the event. */
function EventMapCard({ event, approximate }: { event: ThetaEvent; approximate: boolean }) {
  const t = useT(m);
  const locale = useLocale();
  return (
    <div className="w-[260px] max-w-[calc(100vw-4rem)] p-3">
      <p className="text-xs font-medium text-primary">{eventWhen(event.startsAt, event.endsAt, locale)}</p>
      <p className="mt-1 text-sm font-semibold leading-snug text-foreground">{event.title}</p>
      {(event.location || event.distanceKm != null) && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          <EventDistance event={event} approximate={approximate} />
        </p>
      )}
      <Link
        href={`/begivenheder/${event.id}`}
        className={`mt-2.5 inline-flex min-h-9 items-center rounded-control border border-border bg-surface px-3 text-sm font-medium text-foreground no-underline transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${BUTTON_EDGE}`}
      >
        {t.openEvent}
      </Link>
    </div>
  );
}
