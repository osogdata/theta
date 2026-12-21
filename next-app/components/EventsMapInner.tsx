"use client";

import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { MapContainer, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet.markercluster";
import type { components } from "@theta/api-client";
import type { EventMapPin } from "@/lib/hooks/useEvents";
import { TILES } from "@/lib/mapTiles";
import { BUBBLE_CLASS } from "@/lib/groupMap";
import { eventWhen, THETA_TIME_ZONE, zonedDate } from "@/lib/dates";
import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import cm from "@/lib/i18n/messages/cEvents";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { MapPopover } from "./GroupMapPreview";

type Point = components["schemas"]["Point"];

const DENMARK_CENTER: [number, number] = [56.1, 10.2];
const DENMARK_BOUNDS = L.latLngBounds([54.55, 8.05], [57.75, 12.7]);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * AN EVENT ON THE MAP IS A DATE LEAF: its day large, its month small, the way
 * the list's cards wear their date, so the map answers when as well as where.
 * 44 px to hit (WCAG 2.5.5). Its name for a screen reader is the event's
 * title and time; Leaflet makes it a focusable button, and Enter or Space
 * opens it (`Markers`).
 */
function leafIcon(event: EventMapPin, locale: Locale, more: string | null): L.DivIcon {
  const { day } = zonedDate(event.startsAt, THETA_TIME_ZONE);
  const month = new Intl.DateTimeFormat(INTL_TAG[locale], { month: "short", timeZone: THETA_TIME_ZONE }).format(new Date(event.startsAt));
  const spoken = [event.title, eventWhen(event.startsAt, event.endsAt, locale), more].filter(Boolean).join(", ");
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
type Selected = { event: EventMapPin; latlng: L.LatLng; click: number; leaf?: HTMLElement };
let clicks = 0;

function Markers({ events, onSelect }: { events: EventMapPin[]; onSelect: (s: Selected | null) => void }) {
  const map = useMap();
  const locale = useLocale();
  const t = useT(m);
  const tc = useT(cm);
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
      const latlng = L.latLng(event.point.lat, event.point.lng);
      const marker = L.marker(latlng, { icon: leafIcon(event, locale, event.laterCount > 0 ? tc.moreDates(event.laterCount) : null), title: "" });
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
  }, [map, events, locale, t, tc, onSelect]);
  return null;
}

/**
 * WHERE THE MAP OPENS (OSO-2360): about 10 km around the chosen place when
 * the list has one, else all of Denmark; again only when that place changes.
 * The dots never move it: the reader pans and zooms. Slides there, unless the
 * reader asked for less motion.
 */
function Framer({ focus, waiting }: { focus: Point | null; waiting: boolean }) {
  const map = useMap();
  const lat = focus?.lat ?? null;
  const lng = focus?.lng ?? null;
  // The first frame is where the map opens, at once; only a later change slides.
  const opened = useRef(false);
  useEffect(() => {
    if (waiting) return;
    const animate = opened.current && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    opened.current = true;
    if (lat !== null && lng !== null) map.fitBounds(L.latLng(lat, lng).toBounds(FOCUS_KM * 2000), { animate });
    // All of Denmark, whatever the frame's shape: a phone's narrow map too.
    else map.fitBounds(DENMARK_BOUNDS, { animate });
  }, [map, lat, lng, waiting]);
  return null;
}

/** How much around a chosen place the map first shows. */
const FOCUS_KM = 10;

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
  focus,
  waiting = false,
}: {
  events: EventMapPin[];
  /** The list's place, where the map opens; `null`: all of Denmark. */
  focus: Point | null;
  /** The place is not known yet (Mit område, the server's): open nowhere until it is. */
  waiting?: boolean;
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
        <Markers events={events} onSelect={setSelected} />
        <Framer focus={focus} waiting={waiting} />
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
          <EventMapCard event={selected.event} />
        </MapPopover>
      )}
    </div>
  );
}

/** What a date leaf opens: when, what, its other dates, whose pin, and the way to the event. */
function EventMapCard({ event }: { event: EventMapPin }) {
  const t = useT(m);
  const tc = useT(cm);
  const locale = useLocale();
  return (
    <div className="w-[260px] max-w-[calc(100vw-4rem)] p-3">
      <p className="text-xs font-medium text-primary">{eventWhen(event.startsAt, event.endsAt, locale)}</p>
      {event.laterCount > 0 && <p className="mt-0.5 text-xs text-muted-foreground">{tc.moreDates(event.laterCount)}</p>}
      <p className="mt-1 text-sm font-semibold leading-snug text-foreground">{event.title}</p>
      {event.groupName && <p className="mt-0.5 text-xs text-muted-foreground">{event.groupName}</p>}
      <Link
        href={`/begivenheder/${event.id}`}
        className={`mt-2.5 inline-flex min-h-9 items-center rounded-control border border-border bg-surface px-3 text-sm font-medium text-foreground no-underline transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${BUTTON_EDGE}`}
      >
        {t.openEvent}
      </Link>
    </div>
  );
}
