import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useLayoutEffect, useMemo, useState } from "react";

import { useApi } from "../dm/hooks";
import { Segmented } from "../ui/Segmented";
import { useShell } from "../shell/Shell";
import { HeaderIconButton } from "../ui/HeaderButtons";
import { HeaderSpace } from "../ui/HidingHeader";
import { TabPage } from "../ui/PageHeader";
import { Empty } from "../ui/Empty";
import { useOnReturn } from "../group/ui";
import { useT } from "../i18n";
import m from "../i18n/messages/events";
import fm from "../i18n/messages/eventFilters";
import { EventList, eventsKey, type EventPage } from "./EventList";
import { EventFilterBar, UnplacedNote } from "./EventFilters";
import { DISTANCES, eventsParams, isAround, type EventFilters } from "./filters";
import { loadFilters, saveFilters } from "./filterStore";

const WHOSE = ["all", "mine"] as const;
/** A window measured from "now" is measured again when the tab is come back to after this long. */
const STALE_WINDOW_MS = 15 * 60_000;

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
 * first time: Alle, 10 km around the profile area, Alle kommende; without a
 * usable area the server answers for all of Denmark. + top right is the web's
 * "Opret begivenhed", native since OSO-1268 (src/events/EventForm.tsx).
 */
export function EventsScreen() {
  const navigation = useNavigation();
  const { openPath } = useShell();
  const api = useApi();
  const tm = useT(m);
  const tf = useT(fm);
  const [filters, setFiltersState] = useState(loadFilters);
  // The instant the time window is measured from: a cursor is minted for one window, so it holds while the list is paged.
  const [stamp, setStamp] = useState(Date.now);
  const setFilters = (next: EventFilters) => {
    setFiltersState(next);
    setStamp(Date.now());
    saveFilters(next);
  };
  const params = useMemo(() => eventsParams(filters, stamp), [filters, stamp]);
  useOnReturn(() => {
    if (Date.now() - stamp > STALE_WINDOW_MS) setStamp(Date.now());
  });

  const query = useInfiniteQuery({
    queryKey: [...eventsKey, "tab", params],
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<EventPage> => {
      const res = await api.filteredEvents({ ...params, cursor: pageParam || undefined });
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null, meta: res.meta };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const meta = query.data?.pages[0]?.meta;
  const origin = meta?.origin ?? null;
  // Around the profile area, and the server found none worth searching around: the list is all of Denmark.
  const place = filters.place?.kind === "profile" && meta && meta.origin === null ? null : filters.place;
  const around = isAround(place);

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
            distances: around ? { approximate: origin?.approximate ?? false } : null,
            empty,
            end: unplaced ? <UnplacedNote count={unplaced} onShow={() => setFilters({ ...filters, place: { kind: "unplaced" } })} /> : null,
            moreDates: filters.whose === "mine" && filters.time !== "past",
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
              <EventFilterBar filters={filters} place={place} origin={origin} onChange={setFilters} />
            </>
          }
          onScroll={onScroll}
          listRef={ref}
        />
      )}
    </TabPage>
  );
}
