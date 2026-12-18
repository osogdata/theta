import { useSyncExternalStore } from "react";
import { lookupLocation } from "@/lib/locations";
import { THETA_TIME_ZONE, zonedDate } from "@/lib/dates";

/**
 * WHAT `/begivenheder`'S FILTERS ARE, AND WHERE THEY ARE KEPT (OSO-2357).
 *
 *     /begivenheder?view=map&mine=1&sted=postnummer:8000&km=25&tid=weekend&sort=tidligst
 *
 * Whose (Alle / Mine), a place and a distance, a time chip and the order, and
 * the view (Liste / Kort / Kalender). The address carries them so a link opens
 * the same page, as `/grupper`'s does (`lib/grupperUrl.ts`); a value at its
 * default is left out, so the plain page stays plain. They are also remembered
 * in this browser (`rememberFilters`): an address with filters in it wins over
 * what was remembered, and with neither a member starts 10 km around their
 * profile's area (`firstVisitState`).
 *
 * A PLACE IS ONE OF FOUR THINGS:
 *  - an area from the local list (`sted=postnummer:8000`), sent as its centre;
 *  - an address hit (`lat=&lng=&sted=<its label>`);
 *  - the member's profile area (`sted=profil`), which the server resolves
 *    (`near=profile`) and names in `meta.origin`;
 *  - Nær mig (`sted=mig`): the browser's position, held in memory only. The
 *    address and the memory keep that it was chosen, never where it was.
 *
 * AN ADDRESS CAN BE SOMEBODY'S HOME. Its point is written to three decimals
 * (about 100 m), and `sted` on this page and `lat`/`lng` anywhere are dropped
 * from what the browser reports to Sentry: breadcrumbs, the replay, and an
 * error's own URL and Referer (`lib/sentry-redact.ts`). The page's request
 * itself still reaches the web server with its query, as any link's does, so
 * an access log can hold it. It is not remembered in the browser: it stays in
 * the address bar's history and nowhere else.
 */

export type EventsView = "list" | "map" | "calendar";
export type Whose = "all" | "mine";
export type TimeChip = "today" | "weekend" | "week" | "month" | "upcoming" | "past" | "dates";
export type EventSort = "soonest" | "nearest";

export const DISTANCES = [5, 10, 25, 50] as const;
export type Distance = (typeof DISTANCES)[number];
export const DEFAULT_DISTANCE: Distance = 10;

export const TIME_CHIPS: readonly TimeChip[] = ["today", "weekend", "week", "month", "upcoming", "past", "dates"];

export type EventPlace =
  | { kind: "area"; token: string }
  | { kind: "point"; lat: number; lng: number; label: string }
  | { kind: "profile" }
  | { kind: "me" }
  | null;

export interface BegivenhederState {
  view: EventsView;
  whose: Whose;
  place: EventPlace;
  within: Distance;
  time: TimeChip;
  /** Vælg datoer: calendar dates, `YYYY-MM-DD`, either may be empty. */
  from: string | null;
  to: string | null;
  /**
   * The order the reader chose by hand, or `null`: then a place orders by
   * Nærmest and no place by time (Tidligere: newest first), see `effectiveSort`.
   */
  sort: EventSort | null;
}

export const DEFAULT_STATE: BegivenhederState = {
  view: "list",
  whose: "all",
  place: null,
  within: DEFAULT_DISTANCE,
  time: "upcoming",
  from: null,
  to: null,
  sort: null,
};

/** A member's first visit: 10 km around their profile's area, which the server resolves or ignores. */
export const FIRST_VISIT_STATE: BegivenhederState = { ...DEFAULT_STATE, place: { kind: "profile" } };

/**
 * THE ORDER THE LIST IS IN (Niels, 2026-12-18): what the reader chose, else
 * Nærmest once there is a place, else time. Tidligere keeps time order
 * (newest first) unless Nærmest is chosen by hand.
 */
export function effectiveSort(state: Pick<BegivenhederState, "place" | "sort" | "time">): EventSort {
  if (!state.place) return "soonest";
  return state.sort ?? (state.time === "past" ? "soonest" : "nearest");
}

/** Areas fine enough for "10 km around": a region or all of Denmark is not. */
export function usableArea(token: string | null | undefined) {
  const area = lookupLocation(token);
  return area && (area.type === "postnummer" || area.type === "kommune") ? area : null;
}

const TIME_PARAM: Record<TimeChip, string> = {
  today: "i-dag",
  weekend: "weekend",
  week: "7-dage",
  month: "30-dage",
  upcoming: "",
  past: "tidligere",
  dates: "datoer",
};
const VIEW_PARAM: Record<EventsView, string> = { list: "", map: "map", calendar: "calendar" };
/** Every parameter this page reads. With none of them, the remembered filters apply. */
const PARAMS = ["view", "mine", "sted", "lat", "lng", "km", "tid", "fra", "til", "sort"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date that exists: `2026-02-31` is not one, though `Date.parse` rolls it over. */
function readDate(raw: string | null): string | null {
  if (!raw || !DATE.test(raw)) return null;
  const ms = Date.parse(`${raw}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === raw ? raw : null;
}

const COORD = /^-?\d{1,3}(\.\d+)?$/;

/** A point to about 100 m: all a "within 5 km" needs, and no closer to anybody's door. */
export function roundPoint(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function readPlace(params: URLSearchParams): EventPlace {
  const rawLat = params.get("lat")?.trim() ?? "";
  const rawLng = params.get("lng")?.trim() ?? "";
  const sted = params.get("sted");
  if (COORD.test(rawLat) && COORD.test(rawLng)) {
    return { kind: "point", lat: roundPoint(Number(rawLat)), lng: roundPoint(Number(rawLng)), label: sted ?? "" };
  }
  if (sted === "profil") return { kind: "profile" };
  if (sted === "mig") return { kind: "me" };
  return usableArea(sted) ? { kind: "area", token: sted! } : null;
}

/** Whether the address says anything about the filters (else the remembered ones apply). */
export function hasFilterParams(params: URLSearchParams): boolean {
  return PARAMS.some((p) => params.has(p));
}

/** A state made consistent: Nærmest and a distance only with a place, dates only with Vælg datoer. */
export function normalise(state: BegivenhederState): BegivenhederState {
  const dates = state.time === "dates";
  return {
    ...state,
    within: state.place && DISTANCES.includes(state.within) ? state.within : DEFAULT_DISTANCE,
    sort: state.place ? state.sort : null,
    from: dates ? state.from : null,
    to: dates ? state.to : null,
  };
}

export function readBegivenhederUrl(params: URLSearchParams): BegivenhederState {
  const view = (Object.keys(VIEW_PARAM) as EventsView[]).find((v) => VIEW_PARAM[v] && VIEW_PARAM[v] === params.get("view"));
  const time = (Object.keys(TIME_PARAM) as TimeChip[]).find((c) => TIME_PARAM[c] && TIME_PARAM[c] === params.get("tid"));
  const km = Number(params.get("km"));
  return normalise({
    view: view ?? "list",
    whose: params.get("mine") === "1" ? "mine" : "all",
    place: readPlace(params),
    within: (DISTANCES as readonly number[]).includes(km) ? (km as Distance) : DEFAULT_DISTANCE,
    time: time ?? "upcoming",
    from: readDate(params.get("fra")),
    to: readDate(params.get("til")),
    sort: params.get("sort") === "naermest" ? "nearest" : params.get("sort") === "tidligst" ? "soonest" : null,
  });
}

/** The query string for a state, `?…` or "". */
export function writeBegivenhederUrl(input: BegivenhederState): string {
  const state = normalise(input);
  const out = new URLSearchParams();
  if (VIEW_PARAM[state.view]) out.set("view", VIEW_PARAM[state.view]);
  if (state.whose === "mine") out.set("mine", "1");
  const place = state.place;
  if (place?.kind === "point") {
    out.set("lat", roundPoint(place.lat).toFixed(3));
    out.set("lng", roundPoint(place.lng).toFixed(3));
    if (place.label) out.set("sted", place.label);
  } else if (place) {
    out.set("sted", place.kind === "area" ? place.token : place.kind === "profile" ? "profil" : "mig");
  }
  if (place && state.within !== DEFAULT_DISTANCE) out.set("km", String(state.within));
  if (TIME_PARAM[state.time]) out.set("tid", TIME_PARAM[state.time]);
  if (state.from) out.set("fra", state.from);
  if (state.to) out.set("til", state.to);
  // Only an order chosen by hand: the default follows the place (`effectiveSort`).
  if (state.sort) out.set("sort", state.sort === "nearest" ? "naermest" : "tidligst");
  // `,` and `:` read better as they are (`sted=postnummer:8000`); neither needs escaping in a value.
  const qs = out.toString().replace(/%2C/gi, ",").replace(/%3A/gi, ":");
  return qs ? `?${qs}` : "";
}

/**
 * The last query the page wrote itself (`?…` or ""), so the page tells its
 * own writes from a link to `/begivenheder` followed while on it, which
 * starts it over (as `/grupper`).
 */
let lastWritten: string | null = null;
export function noteBegivenhederUrlWritten(qs: string): void {
  lastWritten = qs;
}
export function begivenhederUrlWasWritten(qs: string): boolean {
  return lastWritten !== null && lastWritten === qs;
}

// ── Remembered in this browser ───────────────────────────────────────────────

const KEY = "theta.events.filters";
/** What was remembered in this tab, when the storage could not take it. */
let memory: string | null = null;
const listeners = new Set<() => void>();

function readStored(): string {
  if (memory !== null) return memory;
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/** The remembered filters, as an address would say them; `null` when nothing is remembered. */
export function storedFilters(raw: string): BegivenhederState | null {
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  return hasFilterParams(params) || params.has("v") ? readBegivenhederUrl(params) : null;
}

/** Remember the filters in this browser. An address hit is left out (see the header). */
export function rememberFilters(state: BegivenhederState): void {
  const kept = state.place?.kind === "point" ? { ...state, place: null } : state;
  // `v=1` marks the defaults as a choice, so they are not taken for a first visit.
  const qs = writeBegivenhederUrl(kept);
  memory = qs ? `${qs.slice(1)}&v=1` : "v=1";
  try {
    localStorage.setItem(KEY, memory);
  } catch {
    // Held for this tab only.
  }
  for (const listener of listeners) listener();
}

/** Forget them: signing out, or a deleted account (`clearLocalState`). Mine and Nær mig were that person's. */
export function forgetFilters(): void {
  memory = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing kept to forget.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The remembered filters' raw form: `undefined` on the server and while hydrating, then `""` or the string. */
export function useStoredFilters(): string | undefined {
  return useSyncExternalStore(subscribe, readStored, () => undefined);
}

// ── Time windows, in Copenhagen's calendar ───────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far Copenhagen's wall clock is ahead of UTC at `instant`, in ms. */
function copenhagenOffset(instant: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: THETA_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(instant));
  const at = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(at("year"), at("month") - 1, at("day"), at("hour"), at("minute"), at("second"));
  return wall - Math.floor(instant / 1000) * 1000;
}

/** 00:00 in Copenhagen on a calendar date (month 1-based; a day past the month's end rolls over). */
export function copenhagenMidnight(year: number, month: number, day: number): number {
  const wall = Date.UTC(year, month - 1, day);
  // Twice: the offset at the guess can differ from the one at midnight on a DST day.
  const guess = wall - copenhagenOffset(wall);
  return wall - copenhagenOffset(guess);
}

function midnightFromDate(date: string, plusDays = 0): number {
  const [y, m, d] = date.split("-").map(Number);
  return copenhagenMidnight(y!, m!, d! + plusDays);
}

/**
 * What a time chip asks `GET /events` for, at `now` (ms). Instants, not
 * dates: the server compares `starts_at` with them. Kommende sends nothing
 * (the server's own "from now on"), and Tidligere is `past` (newest first).
 *
 * I dag ends at the coming midnight; I weekenden is Saturday 00:00 to Monday
 * 00:00, from now when the weekend has begun; the next 7 and 30 days count
 * from now. Vælg datoer runs from the first date's midnight to the midnight
 * after the last, in whichever order they were typed; an empty Fra is now
 * (with a Til already over, the past back from it), an empty Til leaves the
 * end open.
 */
export function timeWindow(
  state: Pick<BegivenhederState, "time" | "from" | "to">,
  now: number,
): { from?: string; to?: string; past?: boolean } {
  const iso = (ms: number) => new Date(ms).toISOString();
  const today = zonedDate(iso(now), THETA_TIME_ZONE);
  const midnightIn = (days: number) => copenhagenMidnight(today.year, today.month, today.day + days);
  switch (state.time) {
    case "upcoming":
      return {};
    case "past":
      return { past: true };
    case "today":
      return { from: iso(now), to: iso(midnightIn(1)) };
    case "weekend": {
      // 0 Sunday … 6 Saturday.
      if (today.weekday === 6) return { from: iso(now), to: iso(midnightIn(2)) };
      if (today.weekday === 0) return { from: iso(now), to: iso(midnightIn(1)) };
      const saturday = 6 - today.weekday;
      return { from: iso(midnightIn(saturday)), to: iso(midnightIn(saturday + 2)) };
    }
    case "week":
      return { from: iso(now), to: iso(now + 7 * DAY_MS) };
    case "month":
      return { from: iso(now), to: iso(now + 30 * DAY_MS) };
    case "dates": {
      const [first, last] = state.from && state.to && state.from > state.to ? [state.to, state.from] : [state.from, state.to];
      const end = last ? midnightFromDate(last, 1) : null;
      // No Fra and a Til already over: the past, newest first back from Til
      // (the server refuses a window that ends before it starts).
      if (!first && end !== null && end <= now) return { to: iso(end), past: true };
      // No Fra is otherwise from now, as Kommende: not every event there ever was.
      return {
        from: iso(first ? midnightFromDate(first) : now),
        ...(end !== null ? { to: iso(end) } : {}),
      };
    }
  }
}

/** Test seam. */
export function __resetBegivenhederUrl(): void {
  lastWritten = null;
  memory = null;
}
