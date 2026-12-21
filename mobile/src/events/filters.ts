import { THETA_TIME_ZONE, zonedDate } from "../../../next-app/lib/dates";

/**
 * WHAT BEGIVENHEDER IS NARROWED TO (OSO-2357): Alle or Mine, a place and a
 * distance, a time, and the order.
 *
 * The time presets are calendar days in Theta's zone, sent as instants: I dag
 * is now to tomorrow 00:00, I weekenden is Saturday 00:00 (or now, inside the
 * weekend) to Monday 00:00, Næste 7/30 dage now to now + 7/30 days, Vælg
 * datoer the first day's 00:00 to the day after the last. A window's lower
 * bound is "now" because `from` replaces the list's own "still to come".
 *
 * Pure (no store, filterStore.ts keeps them): scripts/check-event-form.cjs
 * runs it under plain node.
 */

export const DISTANCES = [5, 10, 25, 50] as const;
export type Within = (typeof DISTANCES)[number];

export const TIMES = ["today", "weekend", "week", "month", "upcoming", "past", "dates"] as const;
export type TimeChoice = (typeof TIMES)[number];

export type EventSort = "soonest" | "nearest";

/**
 * Around the member's profile area (the server finds it, and says when there
 * is none worth searching around), around a point picked by address search,
 * or the events with no place at all ("Vis dem" under a place's results).
 */
export type Place =
  | { kind: "profile" }
  /** `area`: a town, postnummer or kommune from the app's own list, searched around its centre (so its distances are approximate). */
  | { kind: "point"; lat: number; lng: number; label: string; area?: string }
  | { kind: "unplaced" };

export type EventFilters = {
  whose: "all" | "mine";
  place: Place | null;
  within: Within;
  time: TimeChoice;
  /** "YYYY-MM-DD", for `time: "dates"`; no `to`: from that day on. */
  dates: { from: string; to: string | null } | null;
  /**
   * The order picked by hand, kept until another is picked; `null`: none, so the
   * list starts on Nærmest around a place and in time order otherwise (`listSort`).
   * Stored as `sortPick`: a `sort` stored before there was a default by place
   * says nothing about a pick.
   */
  sortPick: EventSort | null;
};

/**
 * The first opening (OSO-2360, Niels 2026-12-18): Alle, Overalt, Alle kommende, in time order.
 * Members no longer start around their profile area; a remembered choice still wins.
 */
export const FIRST_FILTERS: EventFilters = { whose: "all", place: null, within: 10, time: "upcoming", dates: null, sortPick: null };

/**
 * A profile area the server searches around: a postnummer or a kommune. A
 * region or the whole country is too wide for "10 km around", so it is no place
 * (the backend's `areaIsNarrow`).
 */
export const usableArea = (token: string | null | undefined): token is string => !!token && /^(postnummer|kommune):/.test(token);

/** A place that is a distance from somewhere: what Nærmest and the distance steps need. */
export const isAround = (p: Place | null): p is Exclude<Place, { kind: "unplaced" }> => p !== null && p.kind !== "unplaced";

/**
 * The list's order (Niels, 2026-12-18): the one picked by hand, else Nærmest
 * around a place and time order without one. Under Tidligere time order (the
 * newest first) stays the default. Nærmest needs a place: without one it is time.
 */
export function listSort(f: Pick<EventFilters, "place" | "time" | "sortPick">): EventSort {
  if (!isAround(f.place)) return "soonest";
  return f.sortPick ?? (f.time === "past" ? "soonest" : "nearest");
}

/** The query `GET /events` takes for the Begivenheder tab. */
export type EventsParams = {
  whose?: "mine";
  from?: string;
  to?: string;
  past?: boolean;
  lat?: number;
  lng?: number;
  near?: "profile";
  within?: Within;
  sort?: EventSort;
  placed?: false;
};

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" in Theta's zone, for an instant. */
export function zoneDay(ms: number): string {
  const { year, month, day } = zonedDate(new Date(ms).toISOString(), THETA_TIME_ZONE);
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Monday 0 … Sunday 6, of a "YYYY-MM-DD". */
const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** How far Theta's zone is ahead of UTC at an instant, in ms. */
function zoneOffset(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: THETA_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(new Date(ms));
  const at = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  // `% 24`: an engine that writes midnight as 24 despite h23.
  const wall = Date.UTC(at("year"), at("month") - 1, at("day"), at("hour") % 24, at("minute"));
  return wall - Math.floor(ms / 60_000) * 60_000;
}

/** 00:00 of a "YYYY-MM-DD" in Theta's zone, as an instant. Twice, for the days the clocks change. */
export function zoneMidnight(day: string): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  return utc - zoneOffset(utc - zoneOffset(utc));
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The window a time choice means at `now`. */
export function timeWindow(time: TimeChoice, dates: EventFilters["dates"], now: number): Pick<EventsParams, "from" | "to" | "past"> {
  const today = zoneDay(now);
  switch (time) {
    case "upcoming":
      return {};
    case "past":
      return { past: true };
    case "today":
      return { from: iso(now), to: iso(zoneMidnight(addDays(today, 1))) };
    case "weekend": {
      const wd = weekdayOf(today);
      // Saturday or Sunday: from now to Monday. Monday to Friday: the coming weekend.
      if (wd >= 5) return { from: iso(now), to: iso(zoneMidnight(addDays(today, 7 - wd))) };
      return { from: iso(zoneMidnight(addDays(today, 5 - wd))), to: iso(zoneMidnight(addDays(today, 7 - wd))) };
    }
    case "week":
      return { from: iso(now), to: iso(now + 7 * DAY_MS) };
    case "month":
      return { from: iso(now), to: iso(now + 30 * DAY_MS) };
    case "dates": {
      if (!dates) return {};
      if (!dates.to) return { from: iso(zoneMidnight(dates.from)) };
      const [first, last] = dates.from <= dates.to ? [dates.from, dates.to] : [dates.to, dates.from];
      return { from: iso(zoneMidnight(first)), to: iso(zoneMidnight(addDays(last, 1))) };
    }
  }
}

/** The filters as `GET /events`'s query, at `now`. */
export function eventsParams(f: EventFilters, now: number): EventsParams {
  const p = f.place;
  return {
    ...(f.whose === "mine" ? { whose: "mine" as const } : {}),
    ...timeWindow(f.time, f.dates, now),
    ...(p?.kind === "point" ? { lat: p.lat, lng: p.lng, within: f.within } : {}),
    ...(p?.kind === "profile" ? { near: "profile" as const, within: f.within } : {}),
    ...(p?.kind === "unplaced" ? { placed: false as const } : {}),
    ...(listSort(f) === "nearest" ? { sort: "nearest" as const } : {}),
  };
}

/** A real calendar day, "YYYY-MM-DD": "2026-13-45" from a damaged store would make an invalid instant. */
const isDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v;
};

/** What is stored, checked field by field: a field that does not read falls back to the first opening's. */
export function readFilters(raw: string | null): EventFilters | null {
  if (!raw) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const place = v.place as Record<string, unknown> | null;
  const okPlace: Place | null =
    place === null
      ? null
      : place?.kind === "profile"
        ? { kind: "profile" }
        : place?.kind === "point" && typeof place.lat === "number" && typeof place.lng === "number" && typeof place.label === "string"
          ? { kind: "point", lat: place.lat, lng: place.lng, label: place.label, ...(typeof place.area === "string" ? { area: place.area } : {}) }
          : FIRST_FILTERS.place;
  const dates = v.dates as Record<string, unknown> | null;
  const okDates = dates && isDay(dates.from) && (dates.to === null || isDay(dates.to)) ? { from: dates.from, to: dates.to } : null;
  const time = TIMES.includes(v.time as TimeChoice) ? (v.time as TimeChoice) : FIRST_FILTERS.time;
  return {
    whose: v.whose === "mine" ? "mine" : "all",
    place: okPlace,
    within: DISTANCES.includes(v.within as Within) ? (v.within as Within) : FIRST_FILTERS.within,
    time: time === "dates" && !okDates ? FIRST_FILTERS.time : time,
    dates: okDates,
    sortPick: v.sortPick === "nearest" || v.sortPick === "soonest" ? v.sortPick : null,
  };
}
