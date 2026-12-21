import { useInfiniteQuery, type QueryClient, type UseInfiniteQueryResult, type InfiniteData } from "@tanstack/react-query";
import { knownInLists } from "../knownInLists";
import { useEffect, useState, type ReactElement } from "react";
import { ActivityIndicator, StyleSheet, View, type FlatListProps } from "react-native";

import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { Button } from "../ui/Button";
import { PageFooter, useOnReturn, useRefresh, type TabProps, TabList } from "../group/ui";
import { Empty } from "../ui/Empty";
import { Segmented } from "../ui/Segmented";
import { useShell } from "../shell/Shell";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/events";
import { EventCard } from "./EventCard";
import type { Scroll } from "../ui/HidingHeader";
import type { EventDoc, EventsMeta } from "./api";
import { formatDistance } from "../geo/distance";
import filterMessages from "../i18n/messages/eventFilters";
import { CARD_INSET } from "../ui/layout";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { LiveText } from "../ui/LiveText";

/** Every event list is keyed under this: an RSVP or a delete invalidates them all. */
export const eventsKey = ["events"] as const;

/**
 * The event as a row of a list read before — Begivenheder, a group's tab —
 * with when that list was read: the same document, so the event's screen
 * starts from it and is there at once (2026-10-23), read again behind it as
 * the list was.
 */
export function knownEvent(qc: QueryClient, id: number): { event: EventDoc; updatedAt: number } | null {
  const listed = knownInLists<EventDoc>(qc, eventsKey, (e) => e.id === id);
  return listed && { event: listed.row, updatedAt: listed.updatedAt };
}

const WHEN = ["upcoming", "past"] as const;

/** A page of an event list, as every list here caches it (`knownInLists` reads `rows`). */
export type EventPage = { rows: EventDoc[]; next: string | null; meta?: EventsMeta };

/**
 * The Begivenheder tab's own list (OSO-2357): the screen reads it, for the
 * place it is measured from and the note on events with no place, and hands
 * it here with what to say when it is empty and under the last page.
 */
export type FilteredList = {
  query: UseInfiniteQueryResult<InfiniteData<EventPage>>;
  /** Not asked yet (the profile area is still being read): the loader, not the empty list. */
  waiting: boolean;
  /** The list of the filters before, while the new one loads: dimmed, under a line that says so. */
  stale: boolean;
  /** A distance on each card; "ca." when measured from the profile area or to a group's pin. */
  distances: { fromArea: boolean } | null;
  empty: ReactElement;
  /** Under the last page: the note on events with no place. */
  end: ReactElement | null;
};

/**
 * THE EVENT LIST (the web's /begivenheder and the group's Begivenheder tab):
 * Kommende / Tidligere, native cards, more by scrolling. The Begivenheder tab
 * hands in its own filtered list instead (`filtered`, OSO-2357); a group's
 * tab keeps Kommende / Tidligere. Creating an event
 * stays on the web (spec 2026-09-25 §2.5 — EventComposer is 900 lines of
 * form); the list re-reads when the reader comes back from it.
 */
export function EventList({
  group,
  filtered,
  header,
  onCreate,
  empty,
  refreshGroup,
  onScroll,
  listRef,
}: {
  /** A group's slug: that group's events. None: everything the reader may see. */
  group?: string;
  /** The Begivenheder tab: its filters' list in place of Kommende / Tidligere. */
  filtered?: FilteredList;
  header?: ReactElement | null;
  onCreate?: () => void;
  empty?: { upcoming?: string; past?: string };
  refreshGroup?: () => Promise<unknown>;
  /** Under a sliding page header (HidingHeader): its scroll handler. */
  onScroll?: FlatListProps<unknown>["onScroll"];
  /** ...and its tap on the title to the top. */
  listRef?: Scroll["ref"];
}) {
  const t = useTheme();
  const api = useApi();
  const { openPath, dockSpace } = useShell();
  const tm = useT(m);
  const locale = useLocale();
  const [when, setWhen] = useState<"upcoming" | "past">("upcoming");
  const past = when === "past";
  const own = useInfiniteQuery({
    queryKey: [...eventsKey, group ?? "", when],
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<EventPage> => {
      const res = await api.events({ group, past, cursor: pageParam || undefined });
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: !filtered,
  });
  const query = filtered?.query ?? own;
  const distances = filtered?.distances ?? null;
  const stale = filtered?.stale ?? false;
  // A new filter's list starts at the top, where its "Indlæser begivenheder" line is ("Vis dem" is tapped at the bottom).
  useEffect(() => {
    if (stale) listRef?.current?.scrollToOffset?.({ offset: 0, animated: true });
  }, [stale, listRef]);
  const tf = useT(filterMessages);
  const distanceText = (e: EventDoc, fromArea: boolean) => {
    const approximate = fromArea || e.mapPoint?.source === "group";
    // Rounds to nothing: "under 100 m" from a pin to a pin, "ca. 100 m" when either end is an area's or a group's.
    if (e.distanceKm! < 0.1) return approximate ? formatDistance(100, true, locale) : tf.veryNear;
    return formatDistance(e.distanceKm! * 1000, approximate, locale);
  };
  const rows = query.data?.pages.flatMap((p) => p.rows) ?? [];
  useOnReturn(() => void query.refetch());
  const refreshControl = useRefresh(query.refetch, ...(refreshGroup ? [refreshGroup] : []));
  // Nothing for a second, then the loader; the rows fade in when they come.
  // The filtered list may be held back (`waiting`): a query not yet allowed to run is pending, not loading.
  const gate = useLoadGate(filtered ? !filtered.waiting && !query.isPending : !query.isLoading);

  return (
    <TabList
      // The page's grey, the event cards white on it (as on the web).
      style={{ backgroundColor: t.ground }}
      contentContainerStyle={{ paddingBottom: dockSpace }}
      onScroll={onScroll}
      scrollEventThrottle={onScroll ? 16 : undefined}
      listRef={listRef}
      data={gate.show ? rows : []}
      keyExtractor={(e) => String(e.id)}
      ListHeaderComponent={
        <View style={{ paddingBottom: 8 }}>
          {header}
          {stale && (
            <View style={styles.staleLine}>
              <ActivityIndicator size="small" color={t.muted} />
              <LiveText accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: 14 }}>
                {tm.loadingEvents}
              </LiveText>
            </View>
          )}
          {/* The web's row: Kommende / Tidligere on the left, a small "+ Opret" on the right. */}
          {!filtered && (
            <View style={styles.whenRow}>
              <Segmented options={WHEN.map((key) => ({ key, label: tm.when(key) }))} value={when} onChange={setWhen} accessibilityLabel={tm.showWhen} style={{ marginHorizontal: 0, marginVertical: 0 }} />
              {onCreate && (
                <Button label={tm.create} size="small" icon="add" onPress={onCreate} accessibilityLabel={tm.createEvent} />
              )}
            </View>
          )}
        </View>
      }
      renderItem={({ item }) => (
        <Arrive fade={gate.fade}>
          {/* Its own view: Arrive's opacity is its own. */}
          {/* The old rows, while the new ones load: seen dimmed, not pressed and not read; the line says what is happening. */}
          <View
            style={stale ? styles.stale : undefined}
            pointerEvents={stale ? "none" : "auto"}
            accessibilityElementsHidden={stale}
            importantForAccessibility={stale ? "no-hide-descendants" : "auto"}
          >
            {/* A group's upcoming list shows a series by its next date (OSO-1283, OSO-1490); Begivenheder wherever the server collapsed one (`laterOnList`). */}
            <EventCard
              event={item}
              moreDates={filtered ? "listed" : !!group && !past}
              distance={distances && item.distanceKm != null ? distanceText(item, distances.fromArea) : undefined}
              onPress={() => openPath(`/begivenheder/${item.id}`)}
            />
          </View>
        </Arrive>
      )}
      ListEmptyComponent={
        !gate.show ? <Loader /> : query.isError || stale ? null : filtered ? (
          filtered.empty
        ) : (
          <Empty icon="calendar-outline" title={past ? tm.noPastHeading : tm.noUpcomingHeading} text={past ? empty?.past : empty?.upcoming} />
        )
      }
      ListFooterComponent={
        <PageFooter loading={query.isFetchingNextPage} failed={query.isError} onRetry={() => query.refetch()}>
          {gate.show && !stale && !query.hasNextPage ? (filtered?.end ?? null) : null}
        </PageFooter>
      }
      onEndReached={() => query.hasNextPage && !query.isFetchingNextPage && query.fetchNextPage()}
      onEndReachedThreshold={1}
      refreshControl={refreshControl}
    />
  );
}

/** The group page's Begivenheder tab. */
export function GroupEventsTab({ group, header, refreshGroup }: TabProps) {
  const { openPath } = useShell();
  const tm = useT(m);
  return (
    <EventList
      group={group.slug}
      header={header}
      refreshGroup={refreshGroup}
      // Opret begivenhed (/begivenheder/opret, native since OSO-1268), with
      // this group ticked. Creating needs an active membership (`createPost`).
      onCreate={group.can.createPost ? () => openPath(`/begivenheder/opret?gruppe=${group.id}`) : undefined}
      empty={{ upcoming: tm.noUpcomingInGroup, past: tm.noPastInGroup }}
    />
  );
}

const styles = StyleSheet.create({
  pad: { paddingVertical: 32 },
  staleLine: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: CARD_INSET, marginTop: 8 },
  stale: { opacity: 0.45 },
  whenRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginHorizontal: CARD_INSET, marginVertical: 8 },
});
