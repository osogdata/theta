import { useInfiniteQuery } from "@tanstack/react-query";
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
 * first time: Alle, 10 km around the profile area, Alle kommende; without an
 * area to search around (a postnummer or a kommune), all of Denmark. + top right is the web's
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
  const areaToken = usableArea(token) ? token : null;
  const areaInfo = lookupLocation(areaToken);
  const area = areaToken ? (areaInfo ? locationLabel(areaInfo, locale) : null) : null;
  const place = filters.place?.kind === "profile" && !areaToken ? null : filters.place;
  const around = isAround(place);

  const query = useInfiniteQuery({
    queryKey: [...eventsKey, "tab", { ...filters, place }],
    // Around the profile area: not before it is known whether there is one.
    enabled: filters.place?.kind !== "profile" || areaKnown,
    // The window is measured as the first page is read, and every later page asks for the same
    // one (a cursor is minted for one window): a refetch, pulled or on return, measures it again.
    initialPageParam: null as { cursor: string; params: EventsParams } | null,
    queryFn: async ({ pageParam }): Promise<EventPage & { params: EventsParams }> => {
      const params = pageParam?.params ?? eventsParams({ ...filters, place }, Date.now());
      const res = await api.filteredEvents({ ...params, cursor: pageParam?.cursor });
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null, meta: res.meta, params };
    },
    getNextPageParam: (last) => (last.next ? { cursor: last.next, params: last.params } : undefined),
  });
  const meta = query.data?.pages[0]?.meta;

  // Back in the app after a while, or on another day: a window measured from "now" is out of date.
  const readAt = query.dataUpdatedAt;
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
      <Empty icon="calendar-outline" title={tf.noneUnplaced} action={{ label: tf.showAllOfDenmark, onPress: () => setFilters({ ...filters, place: null }) }} />
    ) : around ? (
      <Empty
        icon="calendar-outline"
        title={tf.noneWithin(filters.within)}
        text={tf.tryWider}
        action={wider ? { label: tf.searchWithin(wider), onPress: () => setFilters({ ...filters, within: wider }) } : { label: tf.showAllOfDenmark, onPress: () => setFilters({ ...filters, place: null }) }}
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
            distances: around ? { fromArea: place?.kind === "profile" } : null,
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
