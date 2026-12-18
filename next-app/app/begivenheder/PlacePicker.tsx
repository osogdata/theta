"use client";

import { useId, useMemo, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { cn } from "@/components/ui/cn";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { usePlaceSearch } from "@/lib/hooks/usePlaces";
import type { MyPosition } from "@/lib/hooks/useMyPosition";
import { locationLabel, searchLocations, type DkLocation } from "@/lib/locations";
import { DISTANCES, roundPoint, type Distance, type EventPlace } from "@/lib/begivenhederUrl";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import { FilterMenu } from "./FilterMenu";

type Option = { kind: "area"; area: DkLocation } | { kind: "address"; label: string; lat: number; lng: number };

const AREA_HITS = 5;

/** The pin, drawn in the button and before Nær mig. */
export const PIN_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
    <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
    <circle cx="12" cy="10" r="2.5" />
  </svg>
);


/**
 * STED (OSO-2357): a button that names the place and the distance ("Aarhus C,
 * 10 km", or "Overalt"), and under it a panel to change them: a search
 * for a town, postnummer or address, Overalt (no place), Nær mig, the
 * member's own area, and the distance. Not modal: a click outside or
 * Escape closes it and gives the focus back to the button.
 *
 * Towns and postnumre come from the list the app carries (`searchLocations`),
 * so they answer at once and whatever the address search is doing; addresses
 * come from `/places/search` under them. Regions are left out: "10 km around
 * Region Midtjylland" means nothing.
 */
export function PlacePicker({
  place,
  label,
  within,
  signedIn,
  position,
  onPlace,
  onWithin,
  onNearMe,
}: {
  place: EventPlace;
  /** What the button says the place is (`null`: all of Denmark). */
  label: string | null;
  within: Distance;
  signedIn: boolean;
  position: MyPosition;
  onPlace: (place: EventPlace) => void;
  onWithin: (within: Distance) => void;
  /** Find the position; `done` once it is in, which closes the panel. */
  onNearMe: (done: () => void) => void;
}) {
  const t = useT(m);
  const current = label ? t.placeWithin(label, within) : t.wholeDenmark;
  return (
    <FilterMenu text={current} label={t.placeButton(current)} panelLabel={t.placeLabel} icon={PIN_ICON} active={!!label}>
      {(close) => (
        <PlacePanel
          place={place}
          within={within}
          signedIn={signedIn}
          position={position}
          onWithin={onWithin}
          choose={(next) => {
            onPlace(next);
            close();
          }}
          onNearMe={() => onNearMe(close)}
        />
      )}
    </FilterMenu>
  );
}

/** The panel's search, Nær mig and Mit område, distance and the way back to all of Denmark. */
function PlacePanel({
  place,
  within,
  signedIn,
  position,
  onWithin,
  choose,
  onNearMe,
}: {
  place: EventPlace;
  within: Distance;
  signedIn: boolean;
  position: MyPosition;
  onWithin: (within: Distance) => void;
  choose: (place: EventPlace) => void;
  onNearMe: () => void;
}) {
  const t = useT(m);
  return (
    <>
      <PlaceSearch onPick={choose} />
      <div className="mt-3 flex flex-wrap gap-2">
        {/* No place: the list from everywhere (OSO-2360), a choice like the others. */}
        <button type="button" onClick={() => choose(null)} aria-pressed={!place} className={chipButton(!place)}>
          {t.wholeDenmark}
        </button>
        <button
          type="button"
          onClick={onNearMe}
          disabled={position.status === "locating"}
          aria-pressed={place?.kind === "me"}
          className={chipButton(place?.kind === "me")}
        >
          {PIN_ICON}
          {position.status === "locating" ? t.locating : t.nearMe}
        </button>
        {signedIn && (
          <button
            type="button"
            onClick={() => choose({ kind: "profile" })}
            aria-pressed={place?.kind === "profile"}
            className={chipButton(place?.kind === "profile")}
          >
            {t.myArea}
          </button>
        )}
      </div>
      <PositionMessage position={position} />
      {/* A distance only around a place: Overalt has none. */}
      {place && (
        <div className="mt-3">
          {/* Seen; the switch says it to a screen reader itself. */}
          <div aria-hidden="true" className="mb-1 text-xs font-medium text-muted-foreground">
            {t.distance}
          </div>
          <Segmented
            label={t.distance}
            value={String(within)}
            onChange={(v) => onWithin(Number(v) as Distance)}
            options={DISTANCES.map((km) => ({ value: String(km), label: t.km(km) }))}
            fill
          />
        </div>
      )}
    </>
  );
}

/** Overalt, Nær mig and Mit område: a small outlined button, its chosen state told by edge and weight as well as fill. */
function chipButton(chosen: boolean): string {
  return cn(
    "inline-flex min-h-9 items-center gap-1.5 rounded-control border px-3 py-1.5 text-sm transition-colors disabled:opacity-60",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    chosen
      ? `border-primary bg-primary-muted font-semibold text-primary-muted-foreground ${CHOSEN_FILL}`
      : "border-border bg-surface text-foreground hover:bg-surface-2",
  );
}

/** Why Nær mig did not work, and what to do instead. */
export function PositionMessage({ position }: { position: MyPosition }) {
  const t = useT(m);
  const text =
    position.status === "denied"
      ? t.locationDenied
      : position.status === "failed"
        ? t.locationFailed
        : position.status === "unsupported"
          ? t.locationUnsupported
          : null;
  if (!text) return null;
  return (
    <p role="alert" className="mt-2 text-sm text-destructive">
      {text}
    </p>
  );
}

/** The search field and its suggestions (a combobox: arrows move, Enter picks, Escape closes the panel). */
function PlaceSearch({ onPick }: { onPick: (place: EventPlace) => void }) {
  const t = useT(m);
  const locale = useLocale();
  const ids = useId();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const debounced = useDebounced(query, 250);
  const search = usePlaceSearch(debounced);
  const typed = query.trim().length >= 2;
  const areas = useMemo(
    () => searchLocations(query, AREA_HITS * 2).filter((a) => a.type === "postnummer" || a.type === "kommune").slice(0, AREA_HITS),
    [query],
  );
  const options: Option[] = [
    ...areas.map((area) => ({ kind: "area" as const, area })),
    ...(typed ? (search.data ?? []) : []).map((h) => ({ kind: "address" as const, label: h.label, lat: h.point.lat, lng: h.point.lng })),
  ];
  const listId = `${ids}-list`;
  const optionId = (i: number) => `${listId}-${i}`;
  const shown = typed && options.length > 0;
  const settled = debounced.trim() === query.trim() && !search.isFetching;
  const unavailable = isThetaError(search.error, "placesUnavailable");
  const at = Math.min(highlight, Math.max(0, options.length - 1));

  const pick = (o: Option) =>
    onPick(o.kind === "area" ? { kind: "area", token: o.area.token } : { kind: "point", lat: roundPoint(o.lat), lng: roundPoint(o.lng), label: o.label });

  return (
    <div>
      <label htmlFor={`${ids}-input`} className="mb-1 block text-xs font-medium text-muted-foreground">
        {t.placeSearch}
      </label>
      <Input
        id={`${ids}-input`}
        // The panel opens to type in it.
        autoFocus
        value={query}
        autoComplete="off"
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown ? optionId(at) : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setHighlight(0);
        }}
        onKeyDown={(e) => {
          if (!shown) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlight(Math.min(at + 1, options.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight(Math.max(at - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(options[at]!);
          }
        }}
      />
      <ul id={listId} role="listbox" aria-label={t.placeSearch} className={shown ? "mt-1 max-h-56 overflow-auto rounded-control border border-border" : "hidden"}>
        {shown &&
          options.map((o, i) => (
            <li key={o.kind === "area" ? o.area.token : `${o.label}-${o.lat}-${o.lng}`} role="presentation">
              <button
                type="button"
                role="option"
                id={optionId(i)}
                aria-selected={i === at}
                tabIndex={-1}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(o)}
                // The active one: a bar at its start and its weight, not its fill alone.
                className={cn(
                  "w-full border-l-[3px] px-3 py-1.5 text-left text-sm text-foreground",
                  i === at ? `border-primary bg-muted font-medium ${CHOSEN_FILL}` : "border-transparent",
                )}
              >
                {o.kind === "area" ? locationLabel(o.area, locale) : o.label}
              </button>
            </li>
          ))}
      </ul>
      {typed && settled && (unavailable ? (
        <p role="status" className="mt-1 text-sm text-muted-foreground">{t.placesUnavailable}</p>
      ) : (
        options.length === 0 && search.isSuccess && <p role="status" className="mt-1 text-sm text-muted-foreground">{t.placeNoHits}</p>
      ))}
    </div>
  );
}
