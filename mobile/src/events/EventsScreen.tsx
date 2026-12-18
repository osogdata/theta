import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { locationLabel, lookupLocation } from "../../../next-app/lib/locations";
import { useProfile } from "../profile/hooks";
import { useApi } from "../dm/hooks";
import { Segmented } from "../ui/Segmented";
import { useShell } from "../shell/Shell";
import { HeaderIconButton } from "../ui/HeaderButtons";
import { HeaderSpace } from "../ui/HidingHeader";
import { TabPage } from "../ui/PageHeader";
import { Empty } from "../ui/Empty";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/events";
import fm from "../i18n/messages/eventFilters";
import { EventList, eventsKey, type EventPage } from "./EventList";
import { EventFilterBar, UnplacedNote } from "./EventFilters";
import { DISTANCES, eventsParams, isAround, usableArea, zoneDay, type EventFilters, type EventsParams, type Place, type TimeChoice } from "./filters";
import { loadFilters, saveFilters } from "./filterStore";

const WHOSE = ["all", "mine"] as const;
/** A window measured from "now" is measured again when the app comes back after this long (or on another day). */
const STALE_WINDOW_MS = 15 * 60_000;
/** The time choices measured from "now". */
const WINDOWED: readonly TimeChoice[] = ["today", "weekend", "week", "month"];

/**
 * The Begivenheder tab's root (the web's /begivenheder): Alle / Mine, then
 * Sted and Tid (OSO-2357). Alle is everything the reader may see, their
 * groups' events and the public ones; Mine the events of the groups they are
 * an active member of, plus the ones they answered Deltager or Interesseret
 * to, organize, made or are invited to (`?whose=mine`). Mine used to be only
 * the answered ones, which is why the tab opened on Alle every time
 * (OSO-1214: Mine alone hid the events you had not answered yet); the wider
 * Mine has your groups' unanswered events in it, so the tab now opens on
 * whatever was chosen last, place and time with it (filterStore.ts). The
 * first time: Alle, Overalt, Alle kommende, in time order (OSO-2360). + top right is the web's
 * "Opret begivenhed", native since OSO-1268 (src/events/EventForm.tsx).
 */
export function EventsScreen() {
  const navigation = useNavigation();
  const { openPath, me } = useShell();
  const api = useApi();
  const locale = useLocale();
  const tm = useT(m);
  const tf = useT(fm);
  const [filters, setFiltersState] = useState(loadFilters);
  // "Vis dem" is a look at the leftovers: what is stored meanwhile keeps the place it came from.
  const placeBefore = useRef<Place | null>(null);
  const setFilters = (next: EventFilters) => {
    if (next.place?.kind === "unplaced" && filters.place?.kind !== "unplaced") placeBefore.current = filters.place;
    setFiltersState(next);
    saveFilters(next.place?.kind === "unplaced" ? { ...next, place: placeBefore.current } : next);
  };

  // The profile area, from the member's own profile (kept on disk, so mostly there at once):
  // whether there is one to search around and its name, decided before anything is asked.
  const profile = useProfile(me?.id ?? 0);
  const token = profile.data?.baseLocation;
  const areaKnown = profile.data !== undefined || profile.isError || !me;
  // An area this app knows by name too, so the chip can say which.
  const areaToken = usableArea(token) && lookupLocation(token) ? token : null;
  const area = areaToken ? locationLabel(lookupLocation(areaToken)!, locale) : null;
  // Around the profile area, not yet known: the chip stays as it was chosen and the list waits.
  const waiting = filters.place?.kind === "profile" && !areaKnown;
  const place = filters.place?.kind === "profile" && !areaToken && !waiting ? null : filters.place;
  const around = isAround(place);

  const query = useInfiniteQuery({
    // The area in the key: a changed profile area is another list, not the old area's rows.
    // With no place the distance and a picked order change nothing: not in the key, so tapping one refetches nothing.
    queryKey: [...eventsKey, "tab", { ...filters, place, ...(isAround(place) ? {} : { within: null, sortPick: null }) }, place?.kind === "profile" ? areaToken : null],
    enabled: !waiting,
    // A changed filter keeps the list it had, dimmed under "Indlæser begivenheder", until the
    // new one comes (OSO-2360): never a blank list while it loads.
    placeholderData: keepPreviousData,
    // The window is measured as the first page is read, and every later page asks for the same
    // one (a cursor is minted for one window): a refetch, pulled or on return, measures it again.
    initialPageParam: null as { cursor: string; params: EventsParams } | null,
    queryFn: async ({ pageParam }): Promise<EventPage & { params: EventsParams; measuredAt: number }> => {
      const measuredAt = Date.now();
      const params = pageParam?.params ?? eventsParams({ ...filters, place }, measuredAt);
      const res = await api.filteredEvents({ ...params, cursor: pageParam?.cursor });
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null, meta: res.meta, params, measuredAt };
    },
    getNextPageParam: (last) => (last.next ? { cursor: last.next, params: last.params } : undefined),
  });
  const meta = query.data?.pages[0]?.meta;

  // Back in the app after a while, or on another day: a window measured from "now" is out of date.
  // Its clock is the first page's, when the window was measured (a later page does not move it).
  const readAt = query.data?.pages[0]?.measuredAt ?? 0;
  const refetch = query.refetch;
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active" || !readAt || !WINDOWED.includes(filters.time)) return;
      const now = Date.now();
      if (now - readAt > STALE_WINDOW_MS || zoneDay(now) !== zoneDay(readAt)) void refetch();
    });
    return () => sub.remove();
  }, [readAt, refetch, filters.time]);

  // The useNavigation header is not this tab's: its own title is the page's (PageHeader).
  useLayoutEffect(() => {
    navigation.setOptions({ headerShown: false });
  }, [navigation]);

  const wider = DISTANCES.find((km) => km > filters.within);
  const empty =
    place?.kind === "unplaced" ? (
      <Empty icon="calendar-outline" title={tf.noneUnplaced} action={{ label: tf.searchEverywhere, onPress: () => setFilters({ ...filters, place: null }) }} />
    ) : around ? (
      <Empty
        icon="calendar-outline"
        title={tf.noneWithin(filters.within)}
        text={tf.tryWider}
        action={wider ? { label: tf.searchWithin(wider), onPress: () => setFilters({ ...filters, within: wider }) } : { label: tf.searchEverywhere, onPress: () => setFilters({ ...filters, place: null }) }}
      />
    ) : filters.time === "past" ? (
      <Empty icon="calendar-outline" title={tm.noPastHeading} text={tm.noPast} />
    ) : filters.time !== "upcoming" ? (
      <Empty icon="calendar-outline" title={tf.noneInTime} text={tf.tryOtherTime} action={{ label: tf.showUpcoming, onPress: () => setFilters({ ...filters, time: "upcoming" }) }} />
    ) : filters.whose === "mine" ? (
      <Empty icon="calendar-outline" title={tf.noneMine} text={tf.noneMineText} action={{ label: tf.showAll, onPress: () => setFilters({ ...filters, whose: "all" }) }} />
    ) : (
      <Empty icon="calendar-outline" title={tm.noUpcomingHeading} text={tm.noUpcoming} />
    );
  const unplaced = !around || !meta ? 0 : meta.unplacedMore ? "100+" : (meta.unplacedCount ?? 0);

  return (
    <TabPage title={tm.events} actions={<HeaderIconButton icon="add" size={28} label={tm.createEvent} onPress={() => openPath("/begivenheder/opret")} />}>
      {({ onScroll, ref }) => (
        <EventList
          filtered={{
            query,
            waiting,
            stale: query.isPlaceholderData,
            // From an area's centre (the profile's, or a town from the list) a distance is approximate.
            // Not on the old rows while the new list loads: they were measured from the place before.
            distances: around && !query.isPlaceholderData ? { fromArea: place?.kind === "profile" || (place?.kind === "point" && !!place.area) } : null,
            empty,
            end: unplaced ? <UnplacedNote count={unplaced} onShow={() => setFilters({ ...filters, place: { kind: "unplaced" } })} /> : null,
          }}
          header={
            <>
              <HeaderSpace />
              <Segmented
                options={WHOSE.map((key) => ({ key, label: tm.whose(key) }))}
                value={filters.whose}
                onChange={(whose) => setFilters({ ...filters, whose })}
                accessibilityLabel={tm.showWhose}
                fill
              />
              <EventFilterBar filters={filters} place={place} area={area} onChange={setFilters} />
            </>
          }
          onScroll={onScroll}
          listRef={ref}
        />
      )}
    </TabPage>
  );
}
