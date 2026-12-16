"use client";

import { TILES } from "@/lib/mapTiles";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import { MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";
import { useCallback, useEffect, useState } from "react";
import L from "leaflet";
import "leaflet.markercluster";
import type { GroupLocation, GroupMapPoint, GroupPoint } from "@/lib/hooks/useGroups";
import { lookupLocation, locationLabel, type LocationType } from "@/lib/locations";
import { countLabel } from "@/lib/counts";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cGroup";
import { translate, type Locale } from "@/lib/i18n/core";
import { BUBBLE_CLASS, edgeArrow, splitZoom, type ClusterNode } from "@/lib/groupMap";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import type { MapAt, MapOpen } from "@/lib/grupperUrl";
import { GroupMapPlaceList, GroupMapPointPreview, MapPopover } from "./GroupMapPreview";
import { groupInitialLook } from "./GroupInitial";

// Initial view framing Denmark (just the camera; not a marker).
const DENMARK_CENTER: [number, number] = [56.1, 10.2];

/**
 * THREE THINGS ON THE MAP, AND EACH LOOKS ITS OWN WAY (Thea, 2026-10-23).
 *
 *  - A GROUP POINT is a place with exactly one group: that group's picture in
 *    a ringed circle. A click opens the group's card; the card opens the group.
 *  - A PLACE is a place with several groups: a purple circle with the count.
 *    They share one coordinate — a group stores a postnummer or a kommune, not
 *    a spot — so no zoom splits them; a click opens them as a list.
 *  - A CLUSTER is several places close together: markercluster's own fading
 *    green / yellow / orange ring with the number of GROUPS under it. A click
 *    zooms in until it comes apart.
 *
 * Nothing opens on hover, and what a click opened stays until a click lands
 * somewhere else (`MapPopover`).
 */
interface PlottedPlace {
  token: string;
  groupCount: number;
  group: GroupMapPoint | null;
  lat: number;
  lon: number;
  type: LocationType;
  locationName: string;
}

// Resolve location tokens to coordinates. Markers sit on their TRUE location;
// overlap is handled by clustering (no artificial spiral spreading, which at
// import scale flung region-level places out into the sea).
function plot(places: GroupLocation[], locale: Locale): PlottedPlace[] {
  const out: PlottedPlace[] = [];
  for (const place of places) {
    if (place.location === null) continue;
    const loc = lookupLocation(place.location);
    if (!loc) continue;
    out.push({
      token: place.location,
      groupCount: place.groupCount,
      group: place.group,
      type: loc.type,
      locationName: locationLabel(loc, locale),
      lat: loc.lat,
      lon: loc.lon,
    });
  }
  return out;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// 40 px drawn, 44 px to hit (WCAG 2.5.5's target size).
const ICON_SIZE = L.point(44, 44);

function clusterIcon(groupCount: number, spoken: string): L.DivIcon {
  return L.divIcon({
    html: `<div><span aria-hidden="true">${groupCount}</span><span class="sr-only">${escapeHtml(spoken)}</span></div>`,
    className: BUBBLE_CLASS,
    iconSize: L.point(40, 40),
  });
}

function placeIcon(groupCount: number, spoken: string): L.DivIcon {
  return L.divIcon({
    html: `<span class="gm-place"><span aria-hidden="true">${groupCount}</span></span><span class="sr-only">${escapeHtml(spoken)}</span>`,
    className: "gm-icon",
    iconSize: ICON_SIZE,
  });
}

function initialsHtml(group: GroupMapPoint): string {
  const look = groupInitialLook(group.id, group.name);
  return `<span class="gm-point gm-initials" aria-hidden="true" style="background:${escapeHtml(look.background)};color:${escapeHtml(look.color)}">${escapeHtml(look.text)}</span>`;
}

/**
 * The picture is the cover's centre at the point's size, `s120` and `s240`
 * for a 2x screen (see `GroupMapPoint`), on the same pulsing grey for every
 * group until it is in. A group with no picture is its initials on its own
 * colour — what the side menu shows for it.
 */
function pointIcon(group: GroupMapPoint): L.DivIcon {
  const name = `<span class="sr-only">${escapeHtml(group.name)}</span>`;
  const srcset = group.imageUrl && group.imageUrl2x ? ` srcset="${escapeHtml(group.imageUrl)} 1x, ${escapeHtml(group.imageUrl2x)} 2x"` : "";
  return L.divIcon({
    html: group.imageUrl
      ? `<span class="gm-point gm-wait"><img src="${escapeHtml(group.imageUrl)}"${srcset} alt=""></span>${name}`
      : `${initialsHtml(group)}${name}`,
    className: "gm-icon",
    iconSize: ICON_SIZE,
  });
}

/**
 * Leaflet rebuilds a marker's HTML each time markercluster puts it back on the
 * map, so the "picture is in" class is set on every add, not once. A cached
 * picture is `complete` at once and skips the pulse. A picture that fails —
 * a network error, a signature that expired while the facet sat in the
 * cache — stops pulsing and stays grey; it is not a group without a picture.
 */
function fadeInWhenLoaded(marker: L.Marker) {
  const el = marker.getElement();
  const point = el?.querySelector<HTMLElement>(".gm-point");
  const img = point?.querySelector("img");
  if (!point || !img) return;
  const done = () => {
    point.classList.remove("gm-wait");
    point.classList.add("gm-loaded");
  };
  // A picture that fails stays the grey circle, still: the initials stand for
  // a group with no picture, not for one that didn't arrive.
  const failed = () => {
    point.classList.remove("gm-wait");
    img.remove();
  };
  if (img.complete && img.naturalWidth > 0) done();
  else if (img.complete) failed();
  else {
    img.addEventListener("load", done, { once: true });
    img.addEventListener("error", failed, { once: true });
  }
}

type Selected = (
  | { kind: "group"; group: GroupMapPoint; latlng: L.LatLng }
  | { kind: "place"; token: string; placeName: string; groupCount: number; latlng: L.LatLng }
) & {
  /**
   * A NEW KEY FOR EVERY CLICK. Clicking the point whose popup is open closes
   * it (the click outside it) and opens it again in one batch; a new key
   * starts it afresh — a list back at its top.
   */
  click: number;
};

let clicks = 0;

/** `groupCount` rides on the marker so a cluster can add its places up. */
type PlaceMarker = L.Marker & { groupCount: number };

// Renders all markers inside a Leaflet markercluster group. Clustering keeps
// the map fast (only visible markers render, so only on-screen pictures load)
// and avoids overlap without displacing markers from their real coordinates.
function ClusterLayer({ places, pins, onSelect }: { places: GroupLocation[]; pins: GroupPoint[]; onSelect: (s: Selected | null) => void }) {
  const locale = useLocale();
  const map = useMap();
  useEffect(() => {
    const t = translate(m, locale);
    const cluster = L.markerClusterGroup({
      chunkedLoading: true,
      showCoverageOnHover: false,
      maxClusterRadius: 55,
      spiderfyOnMaxZoom: true,
      // Our own click, below: zoom until the cluster comes apart.
      zoomToBoundsOnClick: false,
      // A cluster counts GROUPS, not places — "3" over three places holding
      // 160 groups between them was the old reading.
      iconCreateFunction: (c) => {
        const total = c.getAllChildMarkers().reduce((sum, mk) => sum + ((mk as PlaceMarker).groupCount ?? 0), 0);
        return clusterIcon(total, countLabel(total, t.groupWord(total), locale));
      },
    });

    cluster.on("clusterclick", (e) => {
      onSelect(null);
      const c = (e as L.LeafletEvent & { layer: L.MarkerCluster }).layer;
      const zoom = splitZoom(c as unknown as ClusterNode);
      // Every place in it sits on the same point (a kommune and its
      // postnummer can): no zoom splits it, so fan it out instead.
      if (zoom > map.getMaxZoom()) c.spiderfy();
      else map.setView(c.getBounds().getCenter(), Math.max(zoom, map.getZoom() + 1));
    });

    for (const place of plot(places, locale)) {
      const latlng = L.latLng(place.lat, place.lon);
      const group = place.groupCount === 1 ? place.group : null;
      const marker = L.marker(latlng, {
        icon: group
          ? pointIcon(group)
          : placeIcon(place.groupCount, `${place.locationName}, ${countLabel(place.groupCount, t.groupWord(place.groupCount), locale)}`),
      }) as PlaceMarker;
      marker.groupCount = place.groupCount;
      if (group) marker.on("add", () => fadeInWhenLoaded(marker));
      marker.on("click", () =>
        onSelect(
          group
            ? { kind: "group", group, latlng, click: ++clicks }
            : { kind: "place", token: place.token, placeName: place.locationName, groupCount: place.groupCount, latlng, click: ++clicks },
        ),
      );
      cluster.addLayer(marker);
    }

    // A pinned group is its own marker at its own coordinates: the same
    // picture marker and card a one-group place gets.
    for (const group of pins) {
      const latlng = L.latLng(group.point.lat, group.point.lng);
      const marker = L.marker(latlng, { icon: pointIcon(group) }) as PlaceMarker;
      marker.groupCount = 1;
      marker.on("add", () => fadeInWhenLoaded(marker));
      marker.on("click", () => onSelect({ kind: "group", group, latlng, click: ++clicks }));
      cluster.addLayer(marker);
    }

    map.addLayer(cluster);
    return () => {
      map.removeLayer(cluster);
    };
  }, [map, places, pins, locale, onSelect]);

  return null;
}

/**
 * THE MAP'S SIZE FOLLOWS ITS FRAME. Leaflet measures its container once and
 * on window resizes only; `/grupper` sizes the frame to the window after the
 * map has started, and a stale size put points and popups in the wrong place.
 */
function SizeFollower() {
  const map = useMap();
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  return null;
}

/** Reports where the map is after every pan and zoom, for the page's address. */
function MoveReporter({ onMove }: { onMove: (at: MapAt) => void }) {
  const map = useMapEvents({
    moveend: () => {
      const c = map.getCenter();
      onMove({ lat: c.lat, lng: c.lng, zoom: map.getZoom() });
    },
  });
  return null;
}

/** Where a search's results are: the places and the pinned groups. */
export function resultPoints(places: GroupLocation[], pins: GroupPoint[], locale: Locale): L.LatLng[] {
  return [...plot(places, locale).map((p) => L.latLng(p.lat, p.lon)), ...pins.map((g) => L.latLng(g.point.lat, g.point.lng))];
}

/** A search with nothing on the map: no place and no pinned group. */
export function showNoResults(q: string | undefined, places: GroupLocation[], pins: GroupPoint[]): boolean {
  return !!q && places.length === 0 && pins.length === 0;
}

/**
 * A SEARCH WHOSE RESULTS ARE ALL OUT OF VIEW SAYS WHERE THEY ARE (Thea,
 * 2026-10-26): an arrow on the map's edge, pointing at the nearest of them.
 * A click pans there. Only while a search is on and nothing it found is in
 * view — with points on screen there is nothing to point at.
 */
function OffscreenArrow({ map, places, pins, enabled }: { map: L.Map; places: GroupLocation[]; pins: GroupPoint[]; enabled: boolean }) {
  const locale = useLocale();
  const t = useT(m);
  const [arrow, setArrow] = useState<{ x: number; y: number; angle: number; to: L.LatLng } | null>(null);
  useEffect(() => {
    const points = enabled ? resultPoints(places, pins, locale) : [];
    const update = () => {
      const bounds = map.getBounds();
      if (points.length === 0 || points.some((p) => bounds.contains(p))) return setArrow(null);
      const size = map.getSize();
      const middle = L.point(size.x / 2, size.y / 2);
      let to = points[0]!;
      for (const p of points) {
        if (map.latLngToContainerPoint(p).distanceTo(middle) < map.latLngToContainerPoint(to).distanceTo(middle)) to = p;
      }
      setArrow({ ...edgeArrow(size, map.latLngToContainerPoint(to)), to });
    };
    update();
    map.on("moveend zoomend resize", update);
    return () => {
      map.off("moveend zoomend resize", update);
    };
  }, [map, places, pins, locale, enabled]);
  if (!arrow) return null;
  return (
    <button
      type="button"
      aria-label={t.showNearestResult}
      title={t.showNearestResult}
      // Slides there at the same zoom — no zooming out and in on the way
      // (Thea, 2026-10-26) — so the reader sees which way the results lay;
      // straight there for a reader who asked for less motion. `animate:
      // true` is what makes Leaflet slide a distance longer than the map.
      onClick={() =>
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
          ? map.setView(arrow.to, map.getZoom(), { animate: false })
          : map.panTo(arrow.to, { animate: true, duration: 1 })
      }
      className={`absolute z-[1000] -translate-x-1/2 -translate-y-1/2 size-10 rounded-full bg-primary text-primary-foreground border-2 border-surface shadow-md flex items-center justify-center ${BUTTON_EDGE}`}
      style={{ left: arrow.x, top: arrow.y }}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ transform: `rotate(${arrow.angle}deg)` }}>
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </button>
  );
}

/**
 * What a link said was open, found among the places. A group that is no
 * longer alone at its place, or no longer listed to this reader, opens nothing.
 */
export function resolveOpen(open: MapOpen, places: GroupLocation[], locale: Locale, pins: GroupPoint[] = []): Selected | null {
  if (!open) return null;
  if ("group" in open) {
    const pin = pins.find((g) => Number(g.id) === open.group);
    if (pin) return { kind: "group", group: pin, latlng: L.latLng(pin.point.lat, pin.point.lng), click: ++clicks };
  }
  for (const place of plot(places, locale)) {
    const latlng = L.latLng(place.lat, place.lon);
    if ("group" in open && place.groupCount === 1 && place.group && Number(place.group.id) === open.group) {
      return { kind: "group", group: place.group, latlng, click: ++clicks };
    }
    if ("place" in open && place.token === open.place) {
      // A place the search has narrowed to one group is that group's point.
      return place.groupCount === 1 && place.group
        ? { kind: "group", group: place.group, latlng, click: ++clicks }
        : { kind: "place", token: place.token, placeName: place.locationName, groupCount: place.groupCount, latlng, click: ++clicks };
    }
  }
  return null;
}

const EMPTY_PINS: GroupPoint[] = [];

export default function GroupExploreMapInner({
  places,
  pins = EMPTY_PINS,
  parentSlug,
  q,
  publicOnly = false,
  at = null,
  open = null,
  onMove,
  onOpen,
}: {
  places: GroupLocation[];
  /** Pinned groups: each its own marker at its own coordinates. */
  pins?: GroupPoint[];
  /** The admin page's subgroup map: a place's list holds that group's subgroups only. */
  parentSlug?: string;
  /** The search `places` were counted under; a place's list reads with it. */
  q?: string;
  /** Kun offentlige, as `places` were counted; a place's list reads with it. */
  publicOnly?: boolean;
  at?: MapAt | null;
  open?: MapOpen;
  onMove?: (at: MapAt) => void;
  onOpen?: (open: MapOpen) => void;
}) {
  const locale = useLocale();
  const t = useT(m);
  const [map, setMap] = useState<L.Map | null>(null);
  const [selected, setSelected] = useState<Selected | null>(() => resolveOpen(open, places, locale, pins));
  const close = useCallback(() => setSelected(null), []);
  useEffect(() => {
    onOpen?.(selected ? (selected.kind === "group" ? { group: Number(selected.group.id) } : { place: selected.token }) : null);
  }, [selected, onOpen]);
  // A NEW SEARCH, NEW POINTS: what is open stays open while its point is still
  // there — a place narrowed to one group becomes that group's card — and
  // closes when the search took it away. Settled while rendering, so the old
  // card is never drawn over the new points.
  const [pointsOf, setPointsOf] = useState({ places, pins });
  if (pointsOf.places !== places || pointsOf.pins !== pins) {
    setPointsOf({ places, pins });
    if (selected) {
      const next = resolveOpen(selected.kind === "group" ? { group: Number(selected.group.id) } : { place: selected.token }, places, locale, pins);
      const same =
        next &&
        (next.kind === "group"
          ? selected.kind === "group" && selected.group.id === next.group.id
          : selected.kind === "place" && selected.groupCount === next.groupCount);
      if (!same) setSelected(next);
    }
  }
  return (
    // `isolate`: Leaflet stacks its panes at z-index 400 and its controls at
    // 1000, above the app's dialogs (z-50) — the feedback dialog opened behind
    // the map (OSO-941). Its own stacking context keeps them inside the map.
    <div className="relative isolate h-full w-full">
      {/* The bubbles get an outline in Windows high contrast, where their
          fills are dropped. */}
      <style>{`
        .marker-cluster { cursor: pointer; }
        /* One look for every cluster, in the brand's violet: a pale halo round a
           solid centre, the count in the colour made to read on it. The halo
           is what tells it from a single place (gm-place), which has none. */
        .gm-cluster { background-color: color-mix(in srgb, var(--primary) 35%, transparent); }
        .gm-cluster div { background-color: var(--primary); }
        .marker-cluster div { font-weight: 600; color: var(--primary-foreground); transition: transform 150ms ease; }
        /* A cluster answers the pointer: its solid centre grows a little. */
        .marker-cluster:hover div, .marker-cluster:focus-visible div { transform: scale(1.15); }
        .gm-icon { display: flex; align-items: center; justify-content: center; background: none; border: 0; }
        /* The focus ring is the keyboard's: a click left a square round the point it opened (2026-10-27). */
        .gm-icon:focus:not(:focus-visible), .marker-cluster:focus:not(:focus-visible) { outline: none; }
        .gm-point, .gm-place {
          position: relative; display: flex; align-items: center; justify-content: center;
          width: 40px; height: 40px; border-radius: 50%; overflow: hidden; box-sizing: border-box;
          border: 2px solid var(--surface); box-shadow: 0 1px 4px rgba(0,0,0,.35);
        }
        .gm-point { background: var(--border); }
        .gm-point img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity 200ms ease; }
        .gm-point.gm-loaded img { opacity: 1; }
        .gm-point.gm-wait { animation: gm-pulse 1.4s ease-in-out infinite; }
        @keyframes gm-pulse { 50% { opacity: .45; } }
        .gm-initials { font-size: 13px; font-weight: 600; }
        .gm-place { background: var(--primary); color: var(--primary-foreground); font-size: 13px; font-weight: 700; }
        @media (prefers-reduced-motion: reduce) {
          .marker-cluster div, .gm-point img { transition: none; }
          .gm-point.gm-wait { animation: none; }
        }
        @media (forced-colors: active) {
          .marker-cluster, .marker-cluster div { forced-color-adjust: none; background: Canvas; color: CanvasText; }
          .marker-cluster div { border: 2px solid CanvasText; }
          .gm-point, .gm-place { forced-color-adjust: none; background: Canvas; color: CanvasText; border-color: CanvasText; }
          .gm-place { border-color: Highlight; }
        }
      `}</style>
      <MapContainer
        center={at ? [at.lat, at.lng] : DENMARK_CENTER}
        zoom={at?.zoom ?? 7}
        // Off so scrolling the page over the map doesn't hijack into zoom; the
        // +/- control and double-click still zoom.
        scrollWheelZoom={false}
        ref={setMap}
        // Square: the frame around it (its card, `MapFrame`) rounds the corners.
        className="h-full w-full"
        style={{ background: "#aadaff" }}
      >
        <TileLayer attribution={TILES.attribution} url={TILES.url} />
        <ClusterLayer places={places} pins={pins} onSelect={setSelected} />
        <SizeFollower />
        {onMove && <MoveReporter onMove={onMove} />}
      </MapContainer>
      {map && <OffscreenArrow map={map} places={places} pins={pins} enabled={!!q} />}
      {map && selected && (
        <MapPopover
          key={selected.click}
          map={map}
          latlng={selected.latlng}
          label={selected.kind === "group" ? selected.group.name : selected.placeName}
          onClose={close}
        >
          {selected.kind === "group" ? (
            <GroupMapPointPreview group={selected.group} hideParent={!!parentSlug} />
          ) : (
            <GroupMapPlaceList
              token={selected.token}
              parentSlug={parentSlug}
              q={q}
              publicOnly={publicOnly}
              placeName={selected.placeName}
              groupCount={selected.groupCount}
            />
          )}
        </MapPopover>
      )}
      {/* A search with nothing on the map says so over the map, which stays
          where it was rather than giving way to a blank box. */}
      {showNoResults(q, places, pins) && (
        <div role="status" className="absolute inset-x-0 top-3 z-[1000] flex justify-center pointer-events-none">
          <span className="rounded-md bg-surface border border-border px-3 py-1.5 text-sm text-foreground shadow">{t.noGroupsFound}</span>
        </div>
      )}
    </div>
  );
}
