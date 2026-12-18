"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  EVENT_MAP_CAP,
  flatEvents,
  useV1EventMap,
  useV1EventWindow,
  useV1Events,
  type EventPlaceQuery,
  type EventsPage,
} from "@/lib/hooks/useEvents";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useMyPosition, positionPermission } from "@/lib/hooks/useMyPosition";
import { EventCard } from "@/components/EventCard";
import { EventsMap } from "@/components/EventsMap";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { CalendarView } from "@/components/CalendarView";
import { NOT_READY_CLASS, READY_TRANSITION_CLASS } from "@/components/ui/notReady";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import { Segmented } from "@/components/ui/Segmented";
import common from "@/lib/i18n/messages/common";
import { isThetaError } from "@theta/api-client";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { SECTION_PAGE_TITLE } from "@/components/ui/PageHeader";
import { locationLabel } from "@/lib/locations";
import { THETA_TIME_ZONE, zonedDate } from "@/lib/dates";
import {
  DISTANCES,
  DEFAULT_STATE,
  effectiveSort,
  noteBegivenhederUrlWritten,
  rememberFilters,
  timeWindow,
  usableArea,
  writeBegivenhederUrl,
  type BegivenhederState,
  type EventsView as View,
} from "@/lib/begivenhederUrl";
import { EventFilters } from "./EventFilters";

/**
 * ONE COLLECTION, FOUR LEGACY LISTINGS (§2.8 #66-68)
 *
 * `GET /theta/events`, `/theta/events/public`, `/theta/groups/:id/events` and
 * the `?year=&month=` calendar mode are `GET /events` with `?group=`, `?from=`,
 * `?to=` and `?past=`. The calendar asks for the month it draws — an ISO
 * WINDOW, so a week view would cost nothing — instead of a bespoke mode.
 *
 * FINDING EVENTS (OSO-2357): Alle / Mine, a place and a distance, a time and
 * an order (`lib/begivenhederUrl.ts` keeps them). Liste takes them all; the
 * calendar takes Mine and the place, and its month stands for the time; Kort
 * takes the time only, and opens on the place (OSO-2360).
 *
 * The month window is built in LOCAL time and sent as instants, which is what
 * `?year=&month=` meant all along.
 */
function monthWindow(year: number, month: number): { from: string; to: string } {
  return {
    from: new Date(year, month - 1, 1).toISOString(),
    to: new Date(year, month, 1).toISOString(),
  };
}

/** The day it is in Copenhagen, for "has the date changed". */
function copenhagenDay(ms: number): string {
  const { year, month, day } = zonedDate(new Date(ms).toISOString(), THETA_TIME_ZONE);
  return `${year}-${month}-${day}`;
}

/** The server's capped count: "100+" past its cap. */
function unplacedLabel(page: EventsPage): string {
  return page.unplacedMore ? `${page.unplacedCount ?? 100}+` : String(page.unplacedCount ?? 0);
}

/**
 * BEGIVENHEDER. Before it arrives, `EventsLoading` stands in for it: its head,
 * then the loader where the list lands.
 *
 * `initial` is where it starts (the address, else what this browser
 * remembered, else the plain page: Overalt); from then on the page owns the filters,
 * and writes them to the address and the browser's memory once the reader has
 * changed one (a first visit leaves both alone, so it stays a first visit).
 */
export function EventsView({ initial = DEFAULT_STATE }: { initial?: BegivenhederState }) {
  const t = useT(m);
  const locale = useLocale();
  useTitle(t.heading);
  const { data: currentUser, isLoading: userLoading } = useCurrentUser();
  const signedIn = !!currentUser;
  const [state, setState] = useState(initial);
  const [touched, setTouched] = useState(false);
  const [position, locate, fix] = useMyPosition();
  // "Now" for the time chips: read when a time is chosen, and again when the
  // page comes back on a later day, never per render (the key would move and
  // refetch forever).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === "visible") setNow((was) => (copenhagenDay(Date.now()) === copenhagenDay(was) ? was : Date.now()));
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, []);
  // NÆR MIG REMEMBERED, AND NO POSITION: the page is all of Denmark, and says
  // why once. `ask`: the browser would prompt, which only a press may start
  // (`asked` once the notice's own button was pressed, so its answer is said
  // here, and a press in the Sted panel is answered there only); `denied`:
  // the browser was told never to; `lost`: it could not be found.
  const [notice, setNotice] = useState<"ask" | "asked" | "denied" | "lost" | null>(null);

  const update = (patch: Partial<BegivenhederState>) => {
    setState((s) => ({ ...s, ...patch }));
    setTouched(true);
    setNotice(null);
    if ("time" in patch || "from" in patch || "to" in patch) setNow(() => Date.now());
  };

  // THE ADDRESS AND THE MEMORY FOLLOW THE PAGE, once the reader has chosen.
  useEffect(() => {
    if (!touched) return;
    const next = writeBegivenhederUrl(state);
    noteBegivenhederUrlWritten(next);
    if (next !== window.location.search) {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${next}`);
    }
    rememberFilters(state);
  }, [state, touched]);

  // NÆR MIG REMEMBERED: the position is asked for again only if the browser
  // gives it without asking; otherwise the page starts with no place.
  const wantsPosition = state.place?.kind === "me" && position.status === "idle";
  useEffect(() => {
    if (!wantsPosition) return;
    let live = true;
    void positionPermission().then((permission) => {
      if (!live) return;
      if (permission === "granted") locate();
      else {
        setState((s) => ({ ...s, place: null }));
        setNotice(permission === "prompt" ? "ask" : "denied");
      }
    });
    return () => {
      live = false;
    };
  }, [wantsPosition, locate]);

  // ...and if the browser gave it but could not find it, the same.
  if (state.place?.kind === "me" && !fix && (position.status === "failed" || position.status === "denied" || position.status === "unsupported")) {
    setState((s) => ({ ...s, place: null }));
    setNotice(position.status === "denied" ? "denied" : "lost");
  }

  // WHAT IS ASKED FOR. A signed-out visitor has no Mine and no area of their own.
  const place = state.place;
  const area = place?.kind === "area" ? usableArea(place.token) : null;
  const placeQuery: EventPlaceQuery | null =
    place?.kind === "point"
      ? { lat: place.lat, lng: place.lng }
      : area
        ? { lat: area.lat, lng: area.lon }
        : place?.kind === "profile" && signedIn
          ? { near: "profile" }
          : place?.kind === "me" && fix
            ? { lat: fix.lat, lng: fix.lng }
            : null;
  const mine = signedIn && state.whose === "mine";
  const base = { mine, place: placeQuery, within: state.within };
  const finding = { ...base, ...timeWindow(state, now), nearest: !!placeQuery && effectiveSort(state) === "nearest" };
  // Nær mig asked for again keeps what the last position found on screen.
  const ready = !userLoading && !wantsPosition && !(place?.kind === "me" && !fix);

  const view = state.view;
  // NEVER A BLANK LIST (OSO-2360): a new filter keeps the last answer on
  // screen, dimmed, while it loads; nothing but the cards reads that answer
  // as this filter's (not its place, its count, its emptiness).
  const listQuery = useV1Events(finding, { enabled: ready && view === "list", keepPrevious: true });
  const listAnswer = listQuery.isPlaceholderData ? undefined : listQuery.data;
  // THE MAP (OSO-2360) takes the time only: every event in the window, in one light request.
  const mapQuery = useV1EventMap(timeWindow(state, now), { enabled: view === "map" });
  const mapAnswer = mapQuery.isPlaceholderData ? undefined : mapQuery.data;
  // The calendar reads whole months and the map no list at all, and neither
  // any `meta`: one event's page says where the profile's area is.
  const probeQuery = useV1Events(
    { ...base, limit: 1 },
    { enabled: ready && (view === "calendar" || view === "map") && place?.kind === "profile" && signedIn },
  );
  const [cal, setCal] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  });
  const calQuery = useV1EventWindow({ ...base, ...monthWindow(cal.year, cal.month) }, { enabled: ready && view === "calendar" });

  // WHERE THE SERVER MEASURED FROM. For "Mit område" only it knows; when the
  // profile has no usable area it answers `origin: null` and the page is all
  // of Denmark, which is what the button then says.
  const firstPage: EventsPage | undefined =
    view === "list" ? listAnswer?.pages[0] : probeQuery.data?.pages[0];
  const answered = firstPage !== undefined;
  const origin = firstPage?.origin ?? null;
  const noArea = place?.kind === "profile" && signedIn && answered && !origin;
  const placed = !!placeQuery && !noArea;
  const placeName =
    place?.kind === "point"
      ? place.label || t.placeLabel
      : area
        ? locationLabel(area, locale)
        : place?.kind === "profile" && signedIn
          ? noArea
            ? null
            : (origin?.label ?? t.myArea)
          : place?.kind === "me"
            ? t.nearMe
            : null;
  // Measured from a town, an area or the profile's area, not a point: "ca."
  const approximate = placed && (place?.kind === "area" || place?.kind === "profile" || !!origin?.approximate);
  const originPoint = origin?.point ?? (placeQuery && !("near" in placeQuery) ? placeQuery : null);
  const unplaced = placed && firstPage && (firstPage.unplacedCount ?? 0) > 0 ? unplacedLabel(firstPage) : null;

  const [showUnplaced, setShowUnplaced] = useState(false);
  const unplacedNote =
    view !== "calendar" && unplaced ? (
      <UnplacedEvents
        count={unplaced}
        open={showUnplaced}
        onToggle={() => setShowUnplaced((o) => !o)}
        filters={{ mine, ...timeWindow(state, now), unplaced: true }}
      />
    ) : null;

  const events = flatEvents(listQuery.data);
  const listLoading = !ready || listQuery.isLoading;
  // The last answer, kept while a new filter or Nær mig's position comes in.
  const stale = listQuery.isPlaceholderData || position.status === "locating";
  // The first list comes with its filters: until then, under the page's
  // title, nothing for a second, then the loader (2026-10-23). A new filter
  // after that is a new wait, with its own second.
  const first = useLoadGate(!listLoading || view !== "list", { once: true });
  const gate = useLoadGate(!listLoading);

  const nextDistance = DISTANCES.find((d) => d > state.within);
  // Tidligere by Nærmest: the server reaches back a year, and the page says so.
  // So is Vælg datoer with only a Til that is over: newest first back from it.
  const pastYear = placed && effectiveSort(state) === "nearest" && !!timeWindow(state, now).past;
  // The map takes the time only: its emptiness is the time's, not a place's or Mine's.
  const placedHere = placed && view !== "map";
  const mineHere = mine && view !== "map";
  const emptyHeading =
    view === "map"
      ? t.noneOnMapHeading
      : placedHere
        ? t.noneNearHeading(state.within)
        : mineHere && state.time === "upcoming"
          ? t.noneMineHeading
          : state.time === "past"
            ? t.noPastHeading
            : state.time === "upcoming"
              ? t.noUpcomingHeading
              : t.noneInTimeHeading;
  // WHAT A NEW FILTER FOUND, said to a screen reader once it is in (WCAG
  // 4.1.3): one region, always there, whose words change. A filter's first
  // answer changes them; a refetch behind it (focus, reconnect) does not.
  const settled =
    view === "list"
      ? ready && !listQuery.isPending && !listQuery.isPlaceholderData && !listQuery.isError
      : view === "map"
        ? mapAnswer !== undefined && !mapQuery.isError
        : false;
  const found = view === "map" ? (mapAnswer?.pins.length ?? 0) : events.length;
  const more = view === "map" ? !!mapAnswer?.capped : !!listQuery.hasNextPage;
  const noticeText =
    notice === "lost"
      ? t.nearMeLost
      : notice === "denied" || (notice === "asked" && position.status === "denied")
        ? t.locationDenied
        : notice === "asked" && position.status === "failed"
          ? t.locationFailed
          : notice === "asked" && position.status === "unsupported"
            ? t.locationUnsupported
            : notice
              ? t.nearMeAsk
              : null;
  const announcement =
    position.status === "locating"
      ? t.locating
      : [noticeText, settled ? (found > 0 ? t.resultCount(found, more) : emptyHeading) : null].filter(Boolean).join(" ");
  const empty = (
    <EmptyEvents
      heading={emptyHeading}
      text={
        view === "map"
          ? t.noneOnMap
          : placedHere
            ? t.noneNear
            : mineHere && state.time === "upcoming"
              ? t.noneMine
              : state.time === "past"
                ? t.noPast
                : state.time === "upcoming"
                  ? t.noUpcoming
                  : t.noneInTime
      }
    >
      {placedHere && nextDistance && (
        <Button variant="outline" size="sm" onClick={() => update({ within: nextDistance })}>
          {t.widenTo(nextDistance)}
        </Button>
      )}
      {state.time !== "upcoming" && state.time !== "past" && (
        <Button variant="outline" size="sm" onClick={() => update({ time: "upcoming", from: null, to: null })}>
          {t.showAllUpcoming}
        </Button>
      )}
      {!placedHere && mineHere && state.time === "upcoming" && (
        <Button variant="outline" size="sm" onClick={() => update({ whose: "all" })}>
          {t.showAllEvents}
        </Button>
      )}
    </EmptyEvents>
  );

  return (
    <Card className="p-4 sm:p-6">
      <EventsHead
        view={view}
        onView={(v) => update({ view: v })}
        signedIn={currentUser ? true : userLoading ? undefined : false}
      />

      <EventFilters
        state={state}
        signedIn={signedIn}
        placeName={placeName}
        placed={placed}
        position={position}
        onChange={(patch) => {
          setShowUnplaced(false);
          update(patch);
        }}
        onNearMe={(done) =>
          locate(() => {
            update({ place: { kind: "me" } });
            done();
          })
        }
      />
      {/* Always there, so a screen reader hears it change (`announcement`). */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {/* Seen; the region above says them. */}
      {/* Working, at once: the list under it stays, dimmed, until the answer is in. */}
      {view === "list" && stale && (
        <p className="mb-4 text-sm text-muted-foreground">{position.status === "locating" ? t.locating : t.loading}</p>
      )}
      {noticeText && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
          <p>{noticeText}</p>
          {notice === "ask" && position.status === "idle" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setNotice("asked");
                locate(() => update({ place: { kind: "me" } }));
              }}
            >
              {t.nearMe}
            </Button>
          )}
        </div>
      )}
      {noArea && (
        <p className="mb-4 text-sm text-muted-foreground">
          {t.noProfileArea}{" "}
          {currentUser && (
            <Link href={`/profil/${currentUser.id}`} className="font-medium text-primary underline-offset-2 hover:underline">
              {t.goToProfile}
            </Link>
          )}
        </p>
      )}

      {view === "calendar" && (
        <CalendarView
          events={calQuery.data ?? []}
          year={cal.year}
          month={cal.month}
          onMonthChange={(year, month) => setCal({ year, month })}
          isLoading={!ready || calQuery.isLoading}
        />
      )}

      {view === "map" && (
        <>
          {mapAnswer?.capped && (
            <p role="status" className="mb-3 text-sm text-muted-foreground">
              {t.mapCapped(EVENT_MAP_CAP)}
            </p>
          )}
          {mapQuery.isError ? (
            <LoadFailed error={mapQuery.error} onRetry={() => void mapQuery.refetch()} onWholeDenmark={() => update({ place: null })} />
          ) : (
            <div className="h-[min(600px,70vh)] overflow-hidden rounded-card border border-border">
              <EventsMap
                events={mapQuery.data?.pins ?? []}
                // Mit område's place is the server's: not Denmark first, then a slide there.
                focus={placed ? originPoint : null}
                waiting={place?.kind === "profile" && signedIn && probeQuery.isPending}
                busy={mapQuery.isPending || mapQuery.isPlaceholderData}
              />
            </div>
          )}
          {mapAnswer && mapAnswer.pins.length === 0 && <div className="mt-2">{empty}</div>}
        </>
      )}

      {view === "list" && !first.show && <Loader />}

      {view === "list" && first.show && (
        <div className={first.fade ? "animate-arrive" : undefined}>
          {!gate.show && <Loader />}

          {gate.show && events.length > 0 && (
            <>
              <div
                aria-busy={stale || undefined}
                className={`grid gap-4 sm:grid-cols-2 transition-opacity motion-reduce:transition-none${stale ? " opacity-75" : ""}${gate.fade ? " animate-arrive" : ""}`}
              >
                {events.map((event) => (
                  <EventCard key={event.id} event={event} approximate={approximate} />
                ))}
              </div>
              {/* Cursor paging (§1.3) — the old list asked for `?page=1` and
                  had no way to ask for the second one. */}
              {listQuery.hasNextPage && !listQuery.isPlaceholderData && (
                <div className="text-center mt-4">
                  <button
                    type="button"
                    onClick={() => listQuery.fetchNextPage()}
                    disabled={listQuery.isFetchingNextPage}
                    className="px-4 py-2 text-sm font-medium text-primary hover:underline disabled:opacity-50"
                  >
                    {listQuery.isFetchingNextPage ? t.loading : t.showMoreEvents}
                  </button>
                </div>
              )}
            </>
          )}

          {gate.show && listQuery.isError && events.length === 0 && (
            <LoadFailed error={listQuery.error} onRetry={() => void listQuery.refetch()} onWholeDenmark={() => update({ place: null })} />
          )}
          {gate.show && !listQuery.isError && !listQuery.isPlaceholderData && events.length === 0 && empty}
          {gate.show && pastYear && !listQuery.isPlaceholderData && <p className="mt-4 text-sm text-muted-foreground">{t.pastYear}</p>}
          {gate.show && unplacedNote}
        </div>
      )}
    </Card>
  );
}

/**
 * A list that could not be read, and what to do: a place outside Denmark is
 * the server's refusal of `lat`/`lng` (Nær mig abroad, an edited link);
 * anything else can be tried again.
 */
function LoadFailed({ error, onRetry, onWholeDenmark }: { error: unknown; onRetry: () => void; onWholeDenmark: () => void }) {
  const t = useT(m);
  const tc = useT(common);
  const outside = isThetaError(error) && error.status < 500 && error.fields.some((f) => /\b(lat|lng)\b/.test(f.path));
  return (
    <div role="alert" className="py-12 text-center">
      <p className="text-sm text-foreground">{outside ? t.outsideDenmark : t.loadFailed}</p>
      <div className="mt-4 flex justify-center">
        <Button variant="outline" size="sm" onClick={outside ? onWholeDenmark : onRetry}>
          {outside ? t.showWholeDenmark : tc.tryAgain}
        </Button>
      </div>
    </div>
  );
}

/** Nothing found, and what to try instead. */
function EmptyEvents({ heading, text, children }: { heading: string; text: string; children?: ReactNode }) {
  return (
    // Not a live region: the page's one (`announcement`) says the heading.
    <div className="text-center py-12">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mx-auto text-subtle-foreground mb-4">
        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
      <h2 className="text-lg font-semibold text-foreground mb-1">{heading}</h2>
      <p className="text-sm text-muted-foreground">{text}</p>
      {children && <div className="mt-4 flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}

/**
 * "4 begivenheder uden sted er ikke med. Vis dem" (OSO-2357): a place search
 * leaves out the events with no place, and says how many; "Vis dem" lists
 * them under the results.
 */
function UnplacedEvents({
  count,
  open,
  onToggle,
  filters,
}: {
  count: string;
  open: boolean;
  onToggle: () => void;
  filters: Parameters<typeof useV1Events>[0];
}) {
  const t = useT(m);
  const query = useV1Events(filters, { enabled: open });
  const events = flatEvents(query.data);
  return (
    <section className="mt-6" aria-label={t.unplacedHeading}>
      <p className="text-sm text-muted-foreground">
        {t.unplaced(count)}{" "}
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="font-medium text-primary underline underline-offset-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? t.hideUnplaced : t.showUnplaced}
        </button>
      </p>
      {open && (
        <div className="mt-4">
          {query.isLoading ? (
            <Loader fill={false} />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                {events.map((event) => (
                  <EventCard key={event.id} event={event} />
                ))}
              </div>
              {query.hasNextPage && (
                <div className="text-center mt-4">
                  <button
                    type="button"
                    onClick={() => query.fetchNextPage()}
                    disabled={query.isFetchingNextPage}
                    className="px-4 py-2 text-sm font-medium text-primary hover:underline disabled:opacity-50"
                  >
                    {query.isFetchingNextPage ? t.loading : t.showMoreEvents}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * BEGIVENHEDER BEFORE IT ARRIVES (`NavigationPending`, the page's Suspense
 * fallback): its head as the frame, there at once — the very head the page
 * draws, its switch and button not live yet — and under it nothing for a
 * second, then the loader (2026-10-23). No data asked for: the page does
 * that, once.
 */
export function EventsLoading() {
  return (
    <Card className="p-4 sm:p-6">
      <EventsHead view="list" />
      <Loader />
    </Card>
  );
}

const LIST_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="8" y1="6" x2="21" y2="6" />
    <line x1="8" y1="12" x2="21" y2="12" />
    <line x1="8" y1="18" x2="21" y2="18" />
    <line x1="3" y1="6" x2="3.01" y2="6" />
    <line x1="3" y1="12" x2="3.01" y2="12" />
    <line x1="3" y1="18" x2="3.01" y2="18" />
  </svg>
);

const MAP_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z" />
    <path d="M9 4v14" />
    <path d="M15 6v14" />
  </svg>
);

const CALENDAR_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

/**
 * The page's title, its line, the Liste / Kort / Kalender switch and "Opret
 * begivenhed". Without `onView` they are drawn but not live (`inert`);
 * `signedIn` undefined is the session still loading.
 */
function EventsHead({
  view,
  onView,
  signedIn,
}: {
  view: View;
  onView?: (view: View) => void;
  signedIn?: boolean;
}) {
  const t = useT(m);
  return (
    // Wraps once the title's column would be under 7rem, which a larger
    // text size (OSO-1243) reaches on a phone; at Normal it keeps its line.
    <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
      <div className="grow basis-28 min-w-0">
        <h1 className={SECTION_PAGE_TITLE}>
          {t.heading}
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {signedIn === false ? t.introAnon : t.intro}
        </p>
      </div>
      <div className="flex items-center gap-2" inert={!onView || undefined}>
        {/* The same grey switch as every other "how to see this list"
            (`ui/Segmented`), with pictures for names. */}
        <Segmented
          label={t.viewAs}
          value={view}
          onChange={onView ?? (() => {})}
          options={[
            { value: "list", label: t.listView, icon: LIST_ICON },
            { value: "map", label: t.mapView, icon: MAP_ICON },
            { value: "calendar", label: t.calendarView, icon: CALENDAR_ICON },
          ]}
        />
        {/* Drawn, disabled, while the session loads — see `NOT_READY_CLASS`.
            Appearing only once it had loaded squeezed the text beside it. */}
        {signedIn !== false && (
          // A page of its own, as Opret gruppe (/begivenheder/opret).
          <Link
            href="/begivenheder/opret"
            aria-disabled={!signedIn || undefined}
            tabIndex={signedIn ? undefined : -1}
            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg ${READY_TRANSITION_CLASS} ${signedIn ? "hover:bg-primary-solid-hover" : `${NOT_READY_CLASS} pointer-events-none`}`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span className="hidden sm:inline">{t.createEvent}</span>
            <span className="sm:hidden">{t.create}</span>
          </Link>
        )}
      </div>
    </div>
  );
}
